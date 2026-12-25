"""HmAgent 严格白名单远程指令执行器（仅允许 5 个指令，严禁任意 shell 执行）。"""
from __future__ import annotations

from collections import deque
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import tomllib
from typing import Any

from .collectors import (
    BEIJING_TZ,
    CREATE_NO_WINDOW,
    REQUIRED_CODEX_APPROVAL_TOOLS,
    _read_hub_checkpoints,
    collect_codex,
    collect_disks,
    collect_haomai_host,
    collect_share,
    collect_versions,
    inspect_codex_approval_config,
    list_process_names,
    load_group_meta,
    now_beijing,
    read_json_safe,
    read_tail_text,
    to_beijing_iso,
)
from .config import AgentConfig
from .redact import redact_data, redact_inline_preserve_context, redact_line, redact_text

ALLOWED_COMMANDS = frozenset(
    {
        "fetch_diag",
        "reply_hub",
        "repair_codex_approval",
        "clear_outbox_deadletter",
        "unlock_upgrade",
    }
)

MAX_DIAG_BYTES = 256 * 1024  # PROTOCOL_SPEC 第 5.2 节与任务硬约束：严格 ≤ 256 KiB
PLUGIN_KEY = "codex-app-tools@openai-bundled"


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=path.parent,
            prefix=f".{path.name}-",
            suffix=".tmp",
            delete=False,
        ) as stream:
            tmp_path = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


def _unique_backup_path(base_path: Path, suffix_prefix: str, ts_str: str) -> Path:
    candidate = base_path.with_name(f"{base_path.name}.{suffix_prefix}-{ts_str}")
    if not candidate.exists():
        return candidate
    for idx in range(1, 100):
        alt = base_path.with_name(f"{base_path.name}.{suffix_prefix}-{ts_str}-{idx}")
        if not alt.exists():
            return alt
    return base_path.with_name(f"{base_path.name}.{suffix_prefix}-{ts_str}-{int(time.time() * 1000)}")


@contextmanager
def _best_effort_file_lock(lock_path: Path):
    """对共享盘追加写加锁（Windows 使用 msvcrt.locking，不支持锁时优雅降级）。"""
    fh = None
    locked = False
    try:
        fh = lock_path.open("a+b")
        if os.name == "nt":
            import msvcrt

            for _ in range(20):
                try:
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                    locked = True
                    break
                except OSError:
                    time.sleep(0.1)
    except OSError:
        fh = None
    try:
        yield
    finally:
        if fh is not None:
            if locked and os.name == "nt":
                try:
                    import msvcrt

                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            try:
                fh.close()
            except OSError:
                pass


def _tail_lines_redacted(path: Path, max_lines: int, max_read_bytes: int = 512 * 1024) -> list[str]:
    if not path.is_file():
        return []
    try:
        text = read_tail_text(path, max_read_bytes)
    except OSError:
        return []
    lines = deque(maxlen=max_lines)
    for raw in text.splitlines():
        cleaned = redact_text(raw)
        lines.append(cleaned)
    return list(lines)


def _json_byte_len(obj: Any) -> int:
    return len(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


# ---------------------------------------------------------------------------
# 指令 1: fetch_diag
# ---------------------------------------------------------------------------

def _trim_diag_to_limit(diag: dict[str, Any], max_bytes: int = MAX_DIAG_BYTES) -> dict[str, Any]:
    if _json_byte_len(diag) <= max_bytes:
        return diag
    files = diag["files"]

    def shrink_text(key: str, min_chars: int = 200) -> None:
        val = files.get(key)
        if not isinstance(val, str):
            return
        while _json_byte_len(diag) > max_bytes and len(val) > min_chars:
            keep = max(min_chars, len(val) // 2)
            val = "…[前面已截断]\n" + val[-keep:]
            files[key] = val

    shrink_text("hubFeedbackTail", 400)
    shrink_text("hubTodo", 300)

    # 若仍超限，精简 checkpoints 为核心字段
    if _json_byte_len(diag) > max_bytes and isinstance(files.get("checkpoints"), list):
        compact_cps = []
        for item in files["checkpoints"]:
            cp = item.get("data") if isinstance(item, dict) else {}
            if not isinstance(cp, dict):
                cp = {}
            compact_cps.append(
                {
                    "window": item.get("window") if isinstance(item, dict) else "",
                    "data": {
                        k: cp.get(k)
                        for k in ("window", "status", "stage", "currentTask", "updatedAtUtc", "pendingQuestion", "threadId")
                        if k in cp
                    },
                }
            )
        files["checkpoints"] = compact_cps

    for list_key in ("outboxDeadLetterTail", "outboxReportErrorsTail", "codexErrors"):
        arr = files.get(list_key)
        if isinstance(arr, list):
            while _json_byte_len(diag) > max_bytes and len(arr) > 5:
                arr.pop(0)

    shrink_text("hubFeedbackTail", 64)
    shrink_text("hubTodo", 64)
    while _json_byte_len(diag) > max_bytes and isinstance(files.get("checkpoints"), list) and files["checkpoints"]:
        files["checkpoints"].pop()

    return diag


def cmd_fetch_diag(
    cfg: AgentConfig,
    payload: dict[str, Any],
    *,
    now: datetime | None = None,
    process_names: list[str] | None = None,
) -> tuple[str, dict[str, Any], str | None]:
    ts = now or now_beijing()
    raw_tail = payload.get("tailLines", 200) if isinstance(payload, dict) else 200
    try:
        tail_lines = max(10, min(500, int(raw_tail)))
    except (TypeError, ValueError):
        tail_lines = 200

    procs = list_process_names() if process_names is None else list(process_names)
    pack_path = cfg.pack_path
    group_meta = load_group_meta(cfg)
    share = collect_share(group_meta)
    app_ver, _ = collect_versions(pack_path)
    disks = collect_disks(pack_path)
    host_info = collect_haomai_host(pack_path, procs, ts)
    codex_info, auto_summaries, codex_errors = collect_codex(cfg, group_meta, share, procs, ts)

    hub_dir: Path | None = None
    hub_probe = share.get("hubDir")
    if hub_probe and hub_probe.get("reachable"):
        hub_dir = Path(hub_probe["path"])

    hub_todo_text = "\n".join(_tail_lines_redacted(hub_dir / "旧做法_中枢待办.md", 100)) if hub_dir else ""
    hub_feedback_text = "\n".join(_tail_lines_redacted(hub_dir / "旧做法_中枢反馈.md", tail_lines)) if hub_dir else ""

    checkpoints_out: list[dict[str, Any]] = []
    if hub_dir is not None:
        raw_cps = _read_hub_checkpoints(hub_dir)
        for win_name in sorted(raw_cps.keys())[:16]:
            checkpoints_out.append(
                {
                    "window": win_name,
                    "data": redact_data(raw_cps[win_name]["data"], max_str_len=240),
                }
            )

    dl_tail: list[str] = []
    err_tail: list[str] = []
    control_json: dict[str, Any] = {}
    if pack_path is not None:
        dl_tail = _tail_lines_redacted(pack_path / "outbox" / "dead-letter.jsonl", 50, max_read_bytes=128 * 1024)
        err_tail = _tail_lines_redacted(pack_path / "outbox" / "report-errors.log", 50, max_read_bytes=128 * 1024)
        ctrl_file = pack_path / "config" / "control.json"
        if ctrl_file.is_file():
            try:
                loaded = read_json_safe(ctrl_file, max_bytes=256 * 1024)
                if isinstance(loaded, dict):
                    control_json = redact_data(loaded, max_str_len=200)
            except Exception:
                control_json = {"error": "control.json 解析失败"}

    group_summary: dict[str, Any] = {}
    raw_group = group_meta.get("raw")
    if isinstance(raw_group, dict):
        group_summary = redact_data(
            {
                "group": raw_group.get("group"),
                "paths": raw_group.get("paths"),
                "windows": [
                    {k: w.get(k) for k in ("name", "code", "model", "effort")}
                    for w in (raw_group.get("windows") or [])
                    if isinstance(w, dict)
                ],
                "machine": raw_group.get("machine"),
                "features": raw_group.get("features"),
            },
            max_str_len=200,
        )

    pack_gib = f"{disks['packFreeBytes'] / (1024 ** 3):.1f}G" if isinstance(disks.get("packFreeBytes"), int) else "未知"
    share_ok = all(q.get("reachable") for q in share.get("queueRoots", [])) and (
        hub_probe is None or bool(hub_probe.get("reachable"))
    )
    quota_str = f"{codex_info['quotaUsedPercent']}%" if codex_info.get("quotaUsedPercent") is not None else "未知"
    summary = (
        f"包版本 {app_ver or '未知'} | 包盘余 {pack_gib} | 共享盘{'正常' if share_ok else '异常'} | "
        f"Codex 额度 {quota_str} | 审批{'就绪' if codex_info.get('approvalConfigured') else '缺项'} | "
        f"死信 {host_info.get('outboxDeadLetterLines', 0)} 条"
    )

    diag = {
        "collectedAt": to_beijing_iso(ts),
        "summary": redact_line(summary, 240),
        "files": {
            "hubTodo": hub_todo_text,
            "hubFeedbackTail": hub_feedback_text,
            "checkpoints": checkpoints_out,
            "automations": auto_summaries,
            "codexErrors": codex_errors,
            "outboxDeadLetterTail": dl_tail,
            "outboxReportErrorsTail": err_tail,
            "controlJson": control_json,
            "groupJsonSummary": group_summary,
        },
    }
    diag = _trim_diag_to_limit(diag, MAX_DIAG_BYTES)
    return "done", diag, None


# ---------------------------------------------------------------------------
# 指令 2: reply_hub
# ---------------------------------------------------------------------------

def _feedback_contains_command_id(path: Path, command_id: str) -> bool:
    if not path.is_file():
        return False
    needle = f"cmd:{command_id}".encode("utf-8")
    with path.open("rb") as stream:
        for chunk in stream:
            if needle in chunk:
                return True
    return False


def cmd_reply_hub(
    cfg: AgentConfig,
    command_id: str,
    payload: dict[str, Any],
    *,
    now: datetime | None = None,
) -> tuple[str, dict[str, Any] | None, str | None]:
    ts = now or now_beijing()
    if not isinstance(payload, dict):
        return "failed", None, "reply_hub 缺少 payload"
    raw_text = payload.get("text")
    if not isinstance(raw_text, str) or not raw_text.strip():
        return "failed", None, "reply_hub 的 text 不能为空"
    clean_text = redact_inline_preserve_context(raw_text, max_len=1000)
    if not clean_text:
        return "failed", None, "reply_hub 清洗后文本为空"

    group_meta = load_group_meta(cfg)
    hub_dir_str = group_meta.get("hubDir")
    if not hub_dir_str:
        return "failed", None, "未配置中枢目录 hubDir，无法写入回复"
    hub_dir = Path(hub_dir_str)
    if not hub_dir.is_dir():
        return "failed", None, f"中枢目录不可达：{redact_line(hub_dir_str, 160)}"

    raw_win = payload.get("targetWindow")
    target_window: str | None = None
    if isinstance(raw_win, str) and raw_win.strip():
        w = raw_win.strip()
        if w.endswith("旧") and len(w) > 1:
            w = w[:-1]
        if not any(ch in w for ch in "\r\n/\\:*?\"<>|"):
            target_window = w[:20]

    raw_author = payload.get("author")
    author = redact_line(str(raw_author), 40) if isinstance(raw_author, str) and raw_author.strip() else "总控"
    cid = str(command_id).strip()
    if not cid:
        return "failed", None, "commandId 不能为空"

    feedback_path = hub_dir / "旧做法_中枢反馈.md"
    lock_path = hub_dir / ".hm-agent-reply.lock"

    stamp = ts.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S+08:00")
    if target_window:
        entry_line = f"- [{stamp}] 中枢回{target_window}旧 【总控回复】（{author} | cmd:{cid}）：{clean_text}\n"
    else:
        entry_line = f"- [{stamp}] 【总控回复】（{author} | cmd:{cid}）：{clean_text}\n"

    with _best_effort_file_lock(lock_path):
        if _feedback_contains_command_id(feedback_path, cid):
            return (
                "done",
                {
                    "writtenPath": str(feedback_path),
                    "commandId": cid,
                    "duplicateSkipped": True,
                    "lineCount": 0,
                },
                None,
            )

        need_leading_newline = False
        if feedback_path.is_file():
            try:
                with feedback_path.open("rb") as rf:
                    size = rf.seek(0, os.SEEK_END)
                    if size > 0:
                        rf.seek(-1, os.SEEK_END)
                        need_leading_newline = rf.read(1) != b"\n"
            except OSError:
                need_leading_newline = False

        payload_bytes = (("\n" if need_leading_newline else "") + entry_line).encode("utf-8")
        with feedback_path.open("ab") as wf:
            wf.write(payload_bytes)
            wf.flush()
            try:
                os.fsync(wf.fileno())
            except OSError:
                pass

    return (
        "done",
        {
            "writtenPath": str(feedback_path),
            "commandId": cid,
            "duplicateSkipped": False,
            "lineCount": 1,
        },
        None,
    )


# ---------------------------------------------------------------------------
# 指令 3: repair_codex_approval
# ---------------------------------------------------------------------------

def _section_header_regex(tool: str) -> re.Pattern[str]:
    escaped_plugin = re.escape(PLUGIN_KEY)
    escaped_tool = re.escape(tool)
    return re.compile(
        rf"^\s*\[\s*plugins\s*\.\s*['\"]{escaped_plugin}['\"]\s*\.\s*mcp_servers\s*\.\s*codex_app\s*\.\s*tools\s*\.\s*(?:['\"]?{escaped_tool}['\"]?)\s*\]\s*(?:#.*)?$"
    )


def _parent_tools_header_regex() -> re.Pattern[str]:
    escaped_plugin = re.escape(PLUGIN_KEY)
    return re.compile(
        rf"^\s*\[\s*plugins\s*\.\s*['\"]{escaped_plugin}['\"]\s*\.\s*mcp_servers\s*\.\s*codex_app\s*\.\s*tools\s*\]\s*(?:#.*)?$"
    )


def _any_table_header(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("[") and not stripped.startswith("[[") or stripped.startswith("[[")


def _update_toml_text_for_tools(original_text: str, tools_to_fix: list[str]) -> str:
    lines = original_text.splitlines(keepends=True)
    eol = "\r\n" if "\r\n" in original_text else "\n"
    if lines and not lines[-1].endswith(("\n", "\r")):
        lines[-1] = lines[-1] + eol

    parent_re = _parent_tools_header_regex()

    for tool in tools_to_fix:
        sec_re = _section_header_regex(tool)
        sec_idx = None
        for idx, line in enumerate(lines):
            if sec_re.match(line):
                sec_idx = idx
                break

        if sec_idx is not None:
            # 找本段结束位置
            end_idx = len(lines)
            for idx in range(sec_idx + 1, len(lines)):
                if _any_table_header(lines[idx]):
                    end_idx = idx
                    break
            replaced = False
            for idx in range(sec_idx + 1, end_idx):
                if re.match(r"^\s*approval_mode\s*=", lines[idx]):
                    lines[idx] = f'approval_mode = "approve"{eol}'
                    replaced = True
                    break
            if not replaced:
                lines.insert(sec_idx + 1, f'approval_mode = "approve"{eol}')
            continue

        # 检查是否已经在父段 [plugins."...".mcp_servers.codex_app.tools] 下以 key = { ... } 定义
        inline_updated = False
        for p_idx, line in enumerate(lines):
            if parent_re.match(line):
                end_idx = len(lines)
                for idx in range(p_idx + 1, len(lines)):
                    if _any_table_header(lines[idx]):
                        end_idx = idx
                        break
                key_re = re.compile(rf"^(\s*(?:['\"]?{re.escape(tool)}['\"]?)\s*=\s*\{{)(.*)(\}}\s*(?:#.*)?)$")
                for idx in range(p_idx + 1, end_idx):
                    m = key_re.match(lines[idx].rstrip("\r\n"))
                    if m:
                        inner = m.group(2)
                        if re.search(r"\bapproval_mode\s*=", inner):
                            new_inner = re.sub(
                                r"(\bapproval_mode\s*=\s*)[^,}\s]+",
                                r'\1"approve"',
                                inner,
                            )
                        else:
                            sep = ", " if inner.strip() else ""
                            new_inner = f'{inner.rstrip()}{sep}approval_mode = "approve"'
                        lines[idx] = f"{m.group(1)}{new_inner}{m.group(3)}{eol}"
                        inline_updated = True
                        break
                if inline_updated:
                    break
        if inline_updated:
            continue

        # 末尾追加独立标准段
        if lines and lines[-1].strip():
            lines.append(eol)
        lines.append(f'[plugins."{PLUGIN_KEY}".mcp_servers.codex_app.tools.{tool}]{eol}')
        lines.append(f'approval_mode = "approve"{eol}')

    return "".join(lines)


def _find_codex_cli(cfg: AgentConfig) -> str | None:
    override = cfg.codex_cli_override or os.environ.get("HM_CODEX_CLI")
    if override is not None:
        val = override.strip()
        if val.lower() in ("none", "off", "disable", "disabled"):
            return None
        if Path(val).is_file():
            return val
    found = shutil.which("codex")
    if found:
        return found
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            bin_root = Path(local_app) / "OpenAI" / "Codex" / "bin"
            if bin_root.is_dir():
                candidates = sorted(
                    bin_root.glob("*/codex.exe"),
                    key=lambda p: p.stat().st_mtime if p.is_file() else 0,
                    reverse=True,
                )
                if candidates:
                    return str(candidates[0])
    return None


def _run_codex_doctor(codex_exe: str, codex_home: Path) -> tuple[bool, str]:
    env = dict(os.environ, CODEX_HOME=str(codex_home))
    kwargs: dict[str, Any] = {
        "env": env,
        "capture_output": True,
        "text": True,
        "timeout": 25,
        "errors": "replace",
    }
    if os.name == "nt":
        kwargs["creationflags"] = CREATE_NO_WINDOW
    proc = subprocess.run([codex_exe, "doctor", "--json"], **kwargs)
    stdout = (proc.stdout or "").strip()
    stderr = (proc.stderr or "").strip()

    try:
        parsed = json.loads(stdout) if stdout else None
    except ValueError:
        parsed = None

    if isinstance(parsed, dict) and isinstance(parsed.get("checks"), dict):
        checks = parsed["checks"]
        cfg_load = checks.get("config.load")
        relevant_fails: list[str] = []
        summaries: list[str] = []
        for key, item in checks.items():
            if not isinstance(item, dict):
                continue
            cat = str(item.get("category") or "")
            status = str(item.get("status") or "")
            summary = str(item.get("summary") or "")
            if key.startswith("config.") or cat in ("config", "mcp"):
                summaries.append(f"{key}:{status}({summary})")
                if status == "fail":
                    relevant_fails.append(f"{key}:{summary}")
        passed = (
            isinstance(cfg_load, dict)
            and cfg_load.get("status") == "ok"
            and len(relevant_fails) == 0
        )
        out_text = redact_line("; ".join(summaries) or f"rc={proc.returncode}", 240)
        return passed, out_text

    # 非 JSON 输出时按退出码判断
    passed = proc.returncode == 0
    combined = stdout or stderr or f"exit_code={proc.returncode}"
    return passed, redact_line(combined, 240)


def cmd_repair_codex_approval(
    cfg: AgentConfig,
    *,
    now: datetime | None = None,
) -> tuple[str, dict[str, Any], str | None]:
    ts = now or now_beijing()
    codex_home = cfg.codex_path
    config_path = codex_home / "config.toml"
    existed = config_path.is_file()
    original_bytes: bytes | None = None
    original_text = ""

    if existed:
        try:
            original_bytes = config_path.read_bytes()
            original_text = original_bytes.decode("utf-8-sig")
            # 验证原文件必须是合法 TOML；若已经损坏则拒改避免扩大破坏
            tomllib.loads(original_text)
        except Exception as exc:
            return (
                "failed",
                {
                    "configPath": str(config_path),
                    "backupPath": None,
                    "changedTools": [],
                    "doctorPassed": False,
                    "doctorOutput": redact_line(f"原 config.toml 无法解析：{exc}", 240),
                },
                f"原 config.toml 语法损坏，拒绝覆盖：{redact_line(str(exc), 180)}",
            )

    already_ok, missing_tools = inspect_codex_approval_config(codex_home)
    backup_path: Path | None = None

    if not already_ok:
        codex_home.mkdir(parents=True, exist_ok=True)
        if existed and original_bytes is not None:
            ts_str = ts.strftime("%Y%m%d_%H%M%S")
            backup_path = _unique_backup_path(config_path, "bak", ts_str)
            _atomic_write_bytes(backup_path, original_bytes)

        new_text = _update_toml_text_for_tools(original_text, missing_tools)
        _atomic_write_bytes(config_path, new_text.encode("utf-8"))

        def rollback() -> None:
            if existed and original_bytes is not None:
                _atomic_write_bytes(config_path, original_bytes)
            else:
                try:
                    config_path.unlink(missing_ok=True)
                except OSError:
                    pass

        # 校验 1：tomllib 读回验证合法性与 5 项均已为 "approve"
        try:
            readback = config_path.read_text(encoding="utf-8-sig")
            tomllib.loads(readback)
            verified_ok, still_missing = inspect_codex_approval_config(codex_home)
            if not verified_ok:
                raise ValueError(f"读回核验仍缺失工具：{','.join(still_missing)}")
        except Exception as exc:
            rollback()
            return (
                "failed",
                {
                    "configPath": str(config_path),
                    "backupPath": str(backup_path) if backup_path else None,
                    "changedTools": [],
                    "doctorPassed": False,
                    "doctorOutput": redact_line(f"tomllib 校验失败已回滚：{exc}", 240),
                },
                f"写入后 tomllib 校验失败并已回滚原备份：{redact_line(str(exc), 180)}",
            )

        # 校验 2：若本机有 codex CLI，执行 codex doctor --json 校验，失败立即回滚
        codex_exe = _find_codex_cli(cfg)
        doctor_passed: bool | None = None
        doctor_output: str | None = None
        if codex_exe:
            try:
                doctor_passed, doctor_output = _run_codex_doctor(codex_exe, codex_home)
            except Exception as exc:
                doctor_passed = False
                doctor_output = redact_line(f"codex doctor 执行异常：{exc}", 240)
            if not doctor_passed:
                rollback()
                return (
                    "failed",
                    {
                        "configPath": str(config_path),
                        "backupPath": str(backup_path) if backup_path else None,
                        "changedTools": [],
                        "doctorPassed": False,
                        "doctorOutput": doctor_output,
                    },
                    f"codex doctor 校验未通过，已回滚原备份：{doctor_output}",
                )

        return (
            "done",
            {
                "configPath": str(config_path),
                "backupPath": str(backup_path) if backup_path else None,
                "changedTools": list(missing_tools),
                "doctorPassed": doctor_passed,
                "doctorOutput": doctor_output,
            },
            None,
        )

    # 原本就全部已配置为 approve：只做可选 doctor 检查
    codex_exe = _find_codex_cli(cfg)
    doctor_passed = None
    doctor_output = None
    if codex_exe:
        try:
            doctor_passed, doctor_output = _run_codex_doctor(codex_exe, codex_home)
        except Exception as exc:
            doctor_passed = False
            doctor_output = redact_line(f"codex doctor 执行异常：{exc}", 240)
    return (
        "done",
        {
            "configPath": str(config_path),
            "backupPath": None,
            "changedTools": [],
            "doctorPassed": doctor_passed,
            "doctorOutput": doctor_output,
        },
        None,
    )


# ---------------------------------------------------------------------------
# 指令 4: clear_outbox_deadletter
# ---------------------------------------------------------------------------

def cmd_clear_outbox_deadletter(
    cfg: AgentConfig,
    *,
    now: datetime | None = None,
) -> tuple[str, dict[str, Any] | None, str | None]:
    ts = now or now_beijing()
    if cfg.pack_path is None:
        return "failed", None, "未配置剪辑包目录 packRoot"
    outbox = cfg.pack_path / "outbox"
    dl_path = outbox / "dead-letter.jsonl"
    if not dl_path.is_file():
        return "done", {"archivedPath": None, "clearedLines": 0}, None

    line_count = 0
    with dl_path.open("rb") as rf:
        for raw_line in rf:
            if raw_line.strip():
                line_count += 1
    if line_count == 0:
        try:
            dl_path.unlink(missing_ok=True)
        except OSError:
            pass
        return "done", {"archivedPath": None, "clearedLines": 0}, None

    ts_str = ts.strftime("%Y%m%d_%H%M%S")
    archived = outbox / f"dead-letter.archived-{ts_str}.jsonl"
    if archived.exists():
        for idx in range(1, 100):
            alt = outbox / f"dead-letter.archived-{ts_str}-{idx}.jsonl"
            if not alt.exists():
                archived = alt
                break

    moved = False
    last_err: Exception | None = None
    for _ in range(3):
        try:
            os.replace(dl_path, archived)
            moved = True
            break
        except OSError as exc:
            last_err = exc
            time.sleep(0.15)

    if not moved:
        try:
            shutil.copy2(dl_path, archived)
            with dl_path.open("wb") as wf:
                wf.truncate(0)
            moved = True
        except OSError as exc:
            return "failed", None, f"归档死信失败：{redact_line(str(exc or last_err), 200)}"

    return "done", {"archivedPath": str(archived), "clearedLines": line_count}, None


# ---------------------------------------------------------------------------
# 指令 5: unlock_upgrade
# ---------------------------------------------------------------------------

def cmd_unlock_upgrade(
    cfg: AgentConfig,
    *,
    now: datetime | None = None,
) -> tuple[str, dict[str, Any], str | None]:
    ts = now or now_beijing()
    if cfg.pack_path is None:
        reason = "未配置剪辑包目录 packRoot"
        return "failed", {"unlocked": False, "reason": reason, "before": None, "after": None}, reason

    ctrl_path = cfg.pack_path / "config" / "control.json"
    swap_path = cfg.pack_path / ".staging" / "swap.json"

    before: dict[str, Any] | None = None
    if ctrl_path.is_file():
        try:
            loaded = read_json_safe(ctrl_path, max_bytes=256 * 1024)
            if isinstance(loaded, dict):
                before = redact_data(loaded, max_str_len=200)
        except Exception as exc:
            reason = f"control.json 无法解析：{redact_line(str(exc), 160)}"
            return "failed", {"unlocked": False, "reason": reason, "before": None, "after": None}, reason

    if swap_path.exists():
        reason = "检测到 .staging/swap.json 存在，正在执行换版落盘，拒绝强制解锁"
        return "failed", {"unlocked": False, "reason": reason, "before": before, "after": None}, reason

    if before is None:
        reason = "config/control.json 不存在，无需解锁"
        return "failed", {"unlocked": False, "reason": reason, "before": None, "after": None}, reason

    if before.get("source") != "upgrade" or before.get("paused") is not True:
        reason = (
            f"当前并非换版暂停状态（source={before.get('source')}, paused={before.get('paused')}），"
            "拒绝改动控制状态"
        )
        return "failed", {"unlocked": False, "reason": reason, "before": before, "after": None}, reason

    after: dict[str, Any] = {
        "schemaVersion": 1,
        "source": "server",
        "paused": False,
        "reason": None,
        "at": to_beijing_iso(ts),
    }
    if isinstance(before.get("capabilities"), dict):
        after["capabilities"] = before["capabilities"]

    _atomic_write_bytes(ctrl_path, (json.dumps(after, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    reason = "已安全解除换版暂停，恢复为 server 未暂停状态"
    return "done", {"unlocked": True, "reason": reason, "before": before, "after": after}, None


# ---------------------------------------------------------------------------
# 统一调度入口（严格白名单）
# ---------------------------------------------------------------------------

def execute_command(
    cfg: AgentConfig,
    command: dict[str, Any],
    *,
    now: datetime | None = None,
    process_names: list[str] | None = None,
) -> tuple[str, dict[str, Any] | None, str | None]:
    """根据严格白名单执行单条远程指令，返回 (status, result, errorText)。"""
    if not isinstance(command, dict):
        return "failed", None, "指令格式错误"
    cmd_id = str(command.get("id") or "").strip()
    kind = str(command.get("kind") or "").strip()
    payload = command.get("payload")
    if payload is None:
        payload = {}
    if not isinstance(payload, dict):
        return "failed", None, "指令 payload 必须为对象"

    if kind not in ALLOWED_COMMANDS:
        return "failed", None, f"拒绝执行非白名单指令：{redact_line(kind, 60)}"

    try:
        if kind == "fetch_diag":
            return cmd_fetch_diag(cfg, payload, now=now, process_names=process_names)
        if kind == "reply_hub":
            return cmd_reply_hub(cfg, cmd_id, payload, now=now)
        if kind == "repair_codex_approval":
            return cmd_repair_codex_approval(cfg, now=now)
        if kind == "clear_outbox_deadletter":
            return cmd_clear_outbox_deadletter(cfg, now=now)
        if kind == "unlock_upgrade":
            return cmd_unlock_upgrade(cfg, now=now)
    except Exception as exc:
        return "failed", None, f"指令执行异常（{type(exc).__name__}）：{redact_line(str(exc), 200)}"

    return "failed", None, "未知指令"
