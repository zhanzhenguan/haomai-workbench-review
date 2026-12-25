"""HmAgent 客观事实采集器：每项独立容错，大文件尾部读取防 OOM，共享盘严格只读。"""
from __future__ import annotations

from collections import deque
import csv
import ctypes
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import ntpath
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import time
import tomllib
from typing import Any

from . import AGENT_VERSION, SCHEMA_VERSION
from .config import AgentConfig
from .redact import redact_line, redact_text

BEIJING_TZ = timezone(timedelta(hours=8))

REQUIRED_CODEX_APPROVAL_TOOLS = (
    "automation_update",
    "send_message_to_thread",
    "list_threads",
    "create_thread",
    "list_projects",
)

ROLLOUT_TAIL_BYTES = 2 * 1024 * 1024  # 单个 rollout 最多只读末尾 2 MiB，严防 OOM
FEEDBACK_TAIL_BYTES = 512 * 1024
TODO_TAIL_BYTES = 256 * 1024
ROLLOUT_MAX_FILES = 12
RECENT_ERROR_WINDOW = timedelta(hours=2)

EVENT_FILE_RE = re.compile(r"^\d{8}-[a-z]+\.jsonl$")
UUID_STR = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
BATCH_ID_RE = re.compile(rf"^{UUID_STR}$")
TASK_ID_RE = re.compile(rf"^{UUID_STR}(?:\.(?:[1-9]|1[0-9]|20))?$")
ROLLOUT_THREAD_RE = re.compile(rf"rollout-.*-({UUID_STR})\.jsonl$", re.IGNORECASE)

# 兼容 D:\HmDist\src\app\pipeline\hm_hub_feedback.py 的日期匹配
FEEDBACK_DATE_RE = re.compile(
    r"(?<!\d)(?:(20\d\d)[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?[ T，,]+"
    r"(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?(?:\.\d+)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?"
)
TODO_LINE_RE = re.compile(
    r"^\s*[-*•]?\s*[\[\(【（]?"
    r"(?P<dt>20\d\d[-/.]\d{1,2}[-/.]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:Z|[+-]\d{2}:?\d{2}))?)"
    r"[\]\)】）]?\s*"
    r"(?:【(?P<tag1>[^】]{1,40})】|\[(?P<tag2>[^\]]{1,40})\])\s*(?P<body>.+)$"
)

HTTP_ERROR_RE = re.compile(
    r"(?i)(?:\bhttp\s*(?:400|429|500|502|503|504)\b"
    r"|status[_ ]?(?:code)?\s*[:=]\s*(?:400|429|50[0234])"
    r"|unexpected\s+status\s+(?:400|429|5\d\d)"
    r"|400\s+bad\s+request"
    r"|stream\s+disconnected"
    r"|connection\s+(?:reset|refused|closed|aborted|timed?\s*out)"
    r"|broken\s+pipe|network\s+disconnect"
    r"|fall(?:ing)?\s+back\s+to\s+http|掉到\s*http|请求\s*400|http\s*降级)"
)
APPROVAL_DENIED_RE = re.compile(
    r"(?i)(?:approval\s+policy\s+is\s+never|requires?\s+approval|approval\s+denied|批准被拒)"
)
QUOTA_EXHAUSTED_RE = re.compile(
    r"(?i)(?:usage\s+limit|quota\s+exceeded|rate[_\s-]*limit[_\s-]*exceeded|"
    r"insufficient[_\s-]*quota|hit\s+your\s+usage\s+limit|额度已用尽|额度用完)"
)

FALLBACK_WINDOW_NAMES = ("甲", "乙", "丙", "丁", "戊", "己", "庚", "辛")
RES_PACK_NAMES = ("v5", "render", "ocr", "asr")
CREATE_NO_WINDOW = 0x08000000


def now_beijing() -> datetime:
    return datetime.now(BEIJING_TZ)


def to_beijing_iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=BEIJING_TZ)
    return dt.astimezone(BEIJING_TZ).isoformat(timespec="seconds")


def parse_iso_datetime(value: Any, default_tz: timezone = BEIJING_TZ) -> datetime | None:
    if isinstance(value, (int, float)):
        # 支持毫秒或秒级 Unix 时间戳（automation.toml updated_at 为毫秒）
        try:
            ts = float(value)
            if ts > 1e12:
                ts /= 1000.0
            if ts <= 0:
                return None
            return datetime.fromtimestamp(ts, tz=default_tz)
        except (OSError, OverflowError, ValueError):
            return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=default_tz)
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    # 处理如 "2026-12-08 12:01:09 +0800" 或 "+08:00"
    text = re.sub(r"\s+([+-]\d{2}:?\d{2}|Z)$", r"\1", text)
    if re.search(r"[+-]\d{4}$", text):
        text = text[:-2] + ":" + text[-2:]
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=default_tz)


def format_os_error(exc: BaseException) -> str:
    winerr = getattr(exc, "winerror", None)
    if winerr is not None:
        msg = getattr(exc, "strerror", None) or str(exc)
        return redact_line(f"WinError {winerr}: {msg}", 240)
    errno = getattr(exc, "errno", None)
    if errno is not None:
        msg = getattr(exc, "strerror", None) or str(exc)
        return redact_line(f"OSError {errno}: {msg}", 240)
    return redact_line(f"{type(exc).__name__}: {exc}", 240)


def read_json_safe(path: Path, max_bytes: int = 8 * 1024 * 1024) -> Any:
    st = path.stat()
    if st.st_size > max_bytes:
        raise ValueError(f"JSON 文件超过读取上限 ({st.st_size} bytes)")
    with path.open("rb") as stream:
        raw = stream.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise ValueError("JSON 文件读取超限")
    return json.loads(raw.decode("utf-8-sig"))


def read_tail_text(path: Path, max_bytes: int) -> str:
    """尾部安全读取文本（避免大文件 OOM），截断时丢弃首个可能残缺的半行。"""
    with path.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        truncated = size > max_bytes
        if truncated:
            stream.seek(size - max_bytes)
            stream.readline()  # 丢弃首半行
        else:
            stream.seek(0)
        data = stream.read(max_bytes)
    return data.decode("utf-8-sig", errors="replace")


def read_version_file(path: Path) -> str | None:
    try:
        val = (path / "VERSION").read_text(encoding="utf-8-sig").strip()
        return val[:60] if val else None
    except OSError:
        return None


def norm_path_key(path: str | Path) -> str:
    return ntpath.normpath(str(path)).replace("\\", "/").rstrip("/").lower()


# ---------------------------------------------------------------------------
# 1. 主机、磁盘与进程检测
# ---------------------------------------------------------------------------

def get_uptime_seconds() -> int | None:
    try:
        if os.name == "nt":
            get_tick64 = ctypes.windll.kernel32.GetTickCount64
            get_tick64.restype = ctypes.c_uint64
            return int(get_tick64() // 1000)
        proc_uptime = Path("/proc/uptime")
        if proc_uptime.is_file():
            return int(float(proc_uptime.read_text(encoding="ascii").split()[0]))
    except Exception:
        return None
    return None


def get_host_name() -> str:
    try:
        name = socket.gethostname() or os.environ.get("COMPUTERNAME") or "unknown"
        return redact_line(name, 120) or "unknown"
    except Exception:
        return "unknown"


def _list_processes_win32_toolhelp() -> list[str]:
    """零子进程、零黑窗列出 Windows 进程镜像名。"""
    TH32CS_SNAPPROCESS = 0x00000002
    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", ctypes.c_uint32),
            ("cntUsage", ctypes.c_uint32),
            ("th32ProcessID", ctypes.c_uint32),
            ("th32DefaultHeapID", ctypes.c_void_p),
            ("th32ModuleID", ctypes.c_uint32),
            ("cntThreads", ctypes.c_uint32),
            ("th32ParentProcessID", ctypes.c_uint32),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", ctypes.c_uint32),
            ("szExeFile", ctypes.c_wchar * 260),
        ]

    kernel32 = ctypes.windll.kernel32
    kernel32.CreateToolhelp32Snapshot.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
    kernel32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
    kernel32.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32FirstW.restype = ctypes.c_int
    kernel32.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.restype = ctypes.c_int
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int

    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snapshot is None or snapshot == INVALID_HANDLE_VALUE:
        raise OSError("CreateToolhelp32Snapshot 失败")
    names: list[str] = []
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        if kernel32.Process32FirstW(snapshot, ctypes.byref(entry)):
            while True:
                if entry.szExeFile:
                    names.append(entry.szExeFile)
                if not kernel32.Process32NextW(snapshot, ctypes.byref(entry)):
                    break
    finally:
        kernel32.CloseHandle(snapshot)
    return names


def list_process_names() -> list[str]:
    if os.name == "nt":
        try:
            return _list_processes_win32_toolhelp()
        except Exception:
            pass
        try:
            proc = subprocess.run(
                ["tasklist", "/FO", "CSV", "/NH"],
                capture_output=True,
                text=True,
                timeout=8,
                creationflags=CREATE_NO_WINDOW,
                errors="replace",
            )
            if proc.returncode == 0:
                names: list[str] = []
                for row in csv.reader(io.StringIO(proc.stdout)):
                    if row and row[0].strip():
                        names.append(row[0].strip())
                return names
        except Exception:
            return []
    else:
        try:
            proc = subprocess.run(["ps", "-A", "-o", "comm="], capture_output=True, text=True, timeout=5)
            if proc.returncode == 0:
                return [line.strip() for line in proc.stdout.splitlines() if line.strip()]
        except Exception:
            return []
    return []


def _count_matching_processes(names: list[str], predicate) -> int:
    return sum(1 for item in names if predicate(item.lower()))


def is_haomai_process(name_lower: str) -> bool:
    if "hm_agent" in name_lower or "hmagent" in name_lower:
        return False
    return ("haomai" in name_lower) or ("好麦" in name_lower)


def is_codex_process(name_lower: str) -> bool:
    if "hm_agent" in name_lower or "hmagent" in name_lower:
        return False
    base = name_lower[:-4] if name_lower.endswith(".exe") else name_lower
    return base == "codex" or base.startswith("codex ") or base.startswith("openai codex")


def collect_disks(pack_root: Path | None) -> dict[str, int | None]:
    pack_free: int | None = None
    system_free: int | None = None
    if pack_root is not None:
        try:
            target = pack_root if pack_root.exists() else Path(pack_root.anchor or str(pack_root))
            pack_free = int(shutil.disk_usage(target).free)
        except OSError:
            pack_free = None
    try:
        sys_drive = (os.environ.get("SystemDrive", "C:") + "\\") if os.name == "nt" else "/"
        system_free = int(shutil.disk_usage(sys_drive).free)
    except OSError:
        system_free = None
    return {"packFreeBytes": pack_free, "systemFreeBytes": system_free}


def collect_versions(pack_root: Path | None) -> tuple[str | None, dict[str, str | None]]:
    res_versions: dict[str, str | None] = {name: None for name in RES_PACK_NAMES}
    if pack_root is None:
        return None, res_versions
    app_ver = read_version_file(pack_root / "app")
    for name in RES_PACK_NAMES:
        res_versions[name] = read_version_file(pack_root / "res" / name)
    return app_ver, res_versions


# ---------------------------------------------------------------------------
# 2. 同机好麦状态（outbox / dead-letter / control.json）
# ---------------------------------------------------------------------------

def _count_newlines_from_offset(path: Path, offset: int) -> int:
    count = 0
    with path.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        if offset >= size:
            return 0
        stream.seek(max(0, offset))
        while True:
            chunk = stream.read(65536)
            if not chunk:
                break
            count += chunk.count(b"\n")
    return count


def collect_haomai_host(
    pack_root: Path | None,
    process_names: list[str],
    now: datetime,
) -> dict[str, Any]:
    pid_count = _count_matching_processes(process_names, is_haomai_process)
    result: dict[str, Any] = {
        "running": pid_count > 0,
        "pidCount": pid_count,
        "outboxPendingLines": 0,
        "outboxDeadLetterLines": 0,
        "lastDeadLetterReason": None,
        "lastSentAt": None,
        "controlPaused": False,
        "controlSource": None,
        "controlReason": None,
        "upgradeStuckMinutes": None,
    }
    if pack_root is None:
        return result

    outbox_dir = pack_root / "outbox"
    # 1) outbox 待发条数（对照 outbox/.sent.json 游标）
    try:
        if outbox_dir.is_dir():
            sent_offsets: dict[str, int] = {}
            sent_path = outbox_dir / ".sent.json"
            if sent_path.is_file():
                try:
                    sent_stat = sent_path.stat()
                    sent_raw = read_json_safe(sent_path, max_bytes=4 * 1024 * 1024)
                    if isinstance(sent_raw, dict):
                        scopes = sent_raw.get("scopes")
                        if isinstance(scopes, dict) and scopes:
                            result["lastSentAt"] = to_beijing_iso(
                                datetime.fromtimestamp(sent_stat.st_mtime, tz=BEIJING_TZ)
                            )
                            for scope_map in scopes.values():
                                if not isinstance(scope_map, dict):
                                    continue
                                for fname, cursor in scope_map.items():
                                    if isinstance(cursor, dict) and isinstance(cursor.get("offset"), int):
                                        off = max(0, cursor["offset"])
                                        prev = sent_offsets.get(fname, -1)
                                        if off > prev:
                                            sent_offsets[fname] = off
                except Exception:
                    pass

            pending_total = 0
            with os.scandir(outbox_dir) as entries:
                for entry in entries:
                    if not entry.is_file(follow_symlinks=False):
                        continue
                    if not EVENT_FILE_RE.fullmatch(entry.name):
                        continue
                    try:
                        size = entry.stat(follow_symlinks=False).st_size
                        offset = sent_offsets.get(entry.name, 0)
                        if offset > size:
                            offset = 0
                        pending_total += _count_newlines_from_offset(Path(entry.path), offset)
                    except OSError:
                        continue
            result["outboxPendingLines"] = pending_total
    except Exception:
        pass

    # 2) outbox/dead-letter.jsonl 行数与最后拒收原因
    try:
        dl_path = outbox_dir / "dead-letter.jsonl"
        if dl_path.is_file():
            dl_lines = 0
            last_nonempty = ""
            with dl_path.open("rb") as stream:
                for raw_line in stream:
                    stripped = raw_line.strip()
                    if not stripped:
                        continue
                    dl_lines += 1
                    last_nonempty = stripped.decode("utf-8-sig", errors="replace")
            result["outboxDeadLetterLines"] = dl_lines
            if last_nonempty:
                reason_text: str | None = None
                try:
                    parsed = json.loads(last_nonempty)
                    if isinstance(parsed, dict) and parsed.get("reason"):
                        reason_text = redact_line(str(parsed["reason"]), 240)
                except ValueError:
                    pass
                result["lastDeadLetterReason"] = reason_text or redact_line(last_nonempty, 240) or None
    except Exception:
        pass

    # 3) config/control.json
    try:
        ctrl_path = pack_root / "config" / "control.json"
        if ctrl_path.is_file():
            ctrl_stat = ctrl_path.stat()
            ctrl = read_json_safe(ctrl_path, max_bytes=1 * 1024 * 1024)
            if isinstance(ctrl, dict):
                paused = bool(ctrl.get("paused"))
                source = ctrl.get("source")
                reason = ctrl.get("reason")
                result["controlPaused"] = paused
                result["controlSource"] = redact_line(str(source), 60) if isinstance(source, str) and source.strip() else None
                result["controlReason"] = redact_line(str(reason), 240) if isinstance(reason, str) and reason.strip() else None
                if paused and result["controlSource"] == "upgrade":
                    mtime_dt = datetime.fromtimestamp(ctrl_stat.st_mtime, tz=BEIJING_TZ)
                    ref_dt = mtime_dt
                    at_dt = parse_iso_datetime(ctrl.get("at"))
                    if at_dt is not None and at_dt <= now and at_dt < ref_dt:
                        # 兼容 mtime 刚落地但 at 标明更早进入升级锁定的情况
                        ref_dt = at_dt
                    stuck = max(0, int((now - ref_dt).total_seconds() // 60))
                    result["upgradeStuckMinutes"] = stuck
    except Exception:
        pass

    return result


# ---------------------------------------------------------------------------
# 3. 组配置读取与共享盘探针
# ---------------------------------------------------------------------------

def load_group_meta(cfg: AgentConfig) -> dict[str, Any]:
    """只读加载 group.json 的关键路径与窗口列表，失败返回空结构。"""
    meta: dict[str, Any] = {
        "groupName": None,
        "groupId": None,
        "queueRoots": [],
        "hubDir": None,
        "windows": [],
        "hubThreadTitle": None,
        "raw": None,
    }
    if cfg.pack_path is not None:
        gpath = cfg.pack_path / "config" / "group.json"
        if gpath.is_file():
            try:
                raw = read_json_safe(gpath, max_bytes=2 * 1024 * 1024)
                if isinstance(raw, dict):
                    meta["raw"] = raw
                    grp = raw.get("group") or {}
                    if isinstance(grp, dict):
                        meta["groupName"] = grp.get("name")
                        meta["groupId"] = grp.get("id")
                    paths = raw.get("paths") or {}
                    if isinstance(paths, dict):
                        qroots = paths.get("queueRoots")
                        if isinstance(qroots, list):
                            meta["queueRoots"] = [str(p).strip() for p in qroots if isinstance(p, str) and p.strip()]
                        hub_dir = paths.get("hubDir")
                        if isinstance(hub_dir, str) and hub_dir.strip():
                            meta["hubDir"] = hub_dir.strip()
                    windows = raw.get("windows")
                    if isinstance(windows, list):
                        meta["windows"] = [w for w in windows if isinstance(w, dict) and isinstance(w.get("name"), str)]
                    codex = raw.get("codex") or {}
                    if isinstance(codex, dict) and isinstance(codex.get("hubThreadTitle"), str):
                        meta["hubThreadTitle"] = codex["hubThreadTitle"].strip()
            except Exception:
                pass
    if cfg.queue_roots_override:
        meta["queueRoots"] = list(cfg.queue_roots_override)
    if cfg.hub_dir_override:
        meta["hubDir"] = cfg.hub_dir_override
    return meta


def probe_directory(path_str: str, include_latency: bool = True) -> dict[str, Any]:
    t0 = time.perf_counter()
    try:
        with os.scandir(path_str) as it:
            next(it, None)
        latency_ms = int(round((time.perf_counter() - t0) * 1000))
        if include_latency:
            return {"path": path_str, "reachable": True, "latencyMs": latency_ms, "error": None}
        return {"path": path_str, "reachable": True, "error": None}
    except OSError as exc:
        err = format_os_error(exc)
        if include_latency:
            return {"path": path_str, "reachable": False, "latencyMs": None, "error": err}
        return {"path": path_str, "reachable": False, "error": err}


def collect_share(group_meta: dict[str, Any]) -> dict[str, Any]:
    queue_probes = [probe_directory(p, include_latency=True) for p in group_meta.get("queueRoots", [])]
    hub_path = group_meta.get("hubDir")
    hub_probe = probe_directory(hub_path, include_latency=False) if hub_path else None
    return {"queueRoots": queue_probes, "hubDir": hub_probe}


# ---------------------------------------------------------------------------
# 4. 旧包混跑检测（roguePacks）
# ---------------------------------------------------------------------------

def _infer_pack_root_from_subpath(raw_path: str) -> str | None:
    if not raw_path or not isinstance(raw_path, str):
        return None
    norm = ntpath.normpath(raw_path.strip())
    # 只认本地盘符路径（如 D:\HmEdit-old\work\jia\...）
    if not re.match(r"^[a-zA-Z]:\\", norm):
        return None
    parts = norm.split("\\")
    for idx, part in enumerate(parts):
        if part.lower() in ("work", "data", "outbox", "app", "config") and idx >= 2:
            return "\\".join(parts[:idx])
    return None


def _latest_activity_mtime(directory: Path) -> float | None:
    latest: float | None = None
    for rel in ("outbox", "work", "data", "config", "app"):
        sub = directory / rel
        try:
            if not sub.exists():
                continue
            st = sub.stat()
            if latest is None or st.st_mtime > latest:
                latest = st.st_mtime
            if sub.is_dir():
                with os.scandir(sub) as it:
                    for idx, entry in enumerate(it):
                        if idx >= 40:
                            break
                        try:
                            est = entry.stat(follow_symlinks=False)
                            if latest is None or est.st_mtime > latest:
                                latest = est.st_mtime
                        except OSError:
                            continue
        except OSError:
            continue
    return latest


def collect_rogue_packs(
    cfg: AgentConfig,
    group_meta: dict[str, Any],
    share_status: dict[str, Any],
    app_version: str | None,
    now: datetime,
) -> list[dict[str, Any]]:
    managed_key = norm_path_key(cfg.pack_root) if cfg.pack_root else None
    managed_queues = {norm_path_key(p) for p in group_meta.get("queueRoots", [])}
    managed_hub = norm_path_key(group_meta["hubDir"]) if group_meta.get("hubDir") else None

    found: dict[str, dict[str, Any]] = {}
    recent_cutoff = (now - timedelta(hours=72)).timestamp()

    def add_rogue(path_str: str, version: str | None, reason: str) -> None:
        key = norm_path_key(path_str)
        if not key or key == managed_key or key in found:
            return
        if len(found) >= 10:
            return
        found[key] = {
            "path": redact_line(path_str, 200),
            "version": version[:60] if isinstance(version, str) and version else None,
            "reason": redact_line(reason, 240),
        }

    # A. 扫描本地盘根上的 HmEdit* 目录
    scan_roots = (
        [Path(p) for p in cfg.rogue_scan_roots]
        if cfg.rogue_scan_roots is not None
        else ([Path(r"D:\\"), Path(r"E:\\"), Path(r"C:\\")] if os.name == "nt" else [])
    )
    for root in scan_roots:
        try:
            if not root.is_dir():
                continue
            with os.scandir(root) as it:
                for entry in it:
                    try:
                        if not entry.is_dir(follow_symlinks=False):
                            continue
                        if not entry.name.lower().startswith("hmedit"):
                            continue
                        candidate = Path(entry.path)
                        if managed_key and norm_path_key(candidate) == managed_key:
                            continue
                        has_pack_markers = (
                            (candidate / "app" / "VERSION").is_file()
                            or (candidate / "config" / "group.json").is_file()
                            or (candidate / "outbox").is_dir()
                            or (candidate / "work").is_dir()
                        )
                        if not has_pack_markers:
                            continue
                        ver = read_version_file(candidate / "app")
                        same_share = False
                        cg = candidate / "config" / "group.json"
                        if cg.is_file():
                            try:
                                raw = read_json_safe(cg, max_bytes=1 * 1024 * 1024)
                                paths = raw.get("paths") if isinstance(raw, dict) else None
                                if isinstance(paths, dict):
                                    c_queues = {
                                        norm_path_key(q)
                                        for q in (paths.get("queueRoots") or [])
                                        if isinstance(q, str)
                                    }
                                    c_hub = norm_path_key(paths["hubDir"]) if isinstance(paths.get("hubDir"), str) else None
                                    if (managed_queues and c_queues & managed_queues) or (managed_hub and c_hub == managed_hub):
                                        same_share = True
                            except Exception:
                                pass
                        last_mtime = _latest_activity_mtime(candidate)
                        recently_active = last_mtime is not None and last_mtime >= recent_cutoff
                        diff_version = ver is not None and app_version is not None and ver != app_version
                        if same_share and recently_active:
                            add_rogue(str(candidate), ver, "同共享盘发现未受管剪辑包近期活跃写入")
                        elif same_share:
                            add_rogue(str(candidate), ver, "同共享盘存在未受管剪辑包目录")
                        elif recently_active:
                            add_rogue(str(candidate), ver, "本机发现未受管剪辑包目录且近期有活动")
                        elif diff_version:
                            add_rogue(str(candidate), ver, f"本机残留不同版本剪辑包目录（{ver}）")
                    except OSError:
                        continue
        except OSError:
            continue

    # B. 检查共享盘中枢断点里的 workDirectory / jobDirectory
    hub_probe = share_status.get("hubDir")
    if hub_probe and hub_probe.get("reachable") and managed_key:
        hub_dir = Path(hub_probe["path"])
        try:
            with os.scandir(hub_dir) as it:
                for entry in it:
                    if not entry.is_file(follow_symlinks=False):
                        continue
                    if not entry.name.endswith("旧_断点.json"):
                        continue
                    try:
                        st = entry.stat(follow_symlinks=False)
                        if st.st_mtime < recent_cutoff:
                            continue
                        cp = read_json_safe(Path(entry.path), max_bytes=2 * 1024 * 1024)
                        if not isinstance(cp, dict):
                            continue
                        for field_name in ("workDirectory", "jobDirectory"):
                            val = cp.get(field_name)
                            inferred = _infer_pack_root_from_subpath(val) if isinstance(val, str) else None
                            if inferred and norm_path_key(inferred) != managed_key:
                                ver = read_version_file(Path(inferred) / "app")
                                add_rogue(inferred, ver, f"中枢断点（{entry.name}）指向未受管目录")
                    except Exception:
                        continue
        except OSError:
            pass

    # C. 检查队列 worker.json / .concurrent-v2/control.json 的活跃记录
    if managed_key:
        for qprobe in share_status.get("queueRoots", []):
            if not qprobe.get("reachable"):
                continue
            qroot = Path(qprobe["path"])
            for rel in ("worker.json", ".concurrent-v2/control.json"):
                target = qroot / rel
                try:
                    if not target.is_file():
                        continue
                    data = read_json_safe(target, max_bytes=8 * 1024 * 1024)
                    if not isinstance(data, dict):
                        continue
                    candidates: list[str] = []
                    for key in ("packRoot", "workDirectory", "root"):
                        if isinstance(data.get(key), str):
                            candidates.append(data[key])
                    for slot in data.get("slots") or []:
                        if isinstance(slot, dict):
                            for key in ("packRoot", "workDirectory", "root"):
                                if isinstance(slot.get(key), str):
                                    candidates.append(slot[key])
                    for raw_dir in candidates:
                        inferred = _infer_pack_root_from_subpath(raw_dir) or (
                            raw_dir.strip() if re.match(r"^[a-zA-Z]:\\", raw_dir.strip()) else None
                        )
                        if inferred and norm_path_key(inferred) != managed_key:
                            ver = read_version_file(Path(inferred) / "app")
                            add_rogue(inferred, ver, "队列中检测到未受管目录活跃写入")
                except Exception:
                    continue

    return list(found.values())[:10]


# ---------------------------------------------------------------------------
# 5. 直读 ~/.codex/ 真相（config.toml + automations + rollout 尾部）
# ---------------------------------------------------------------------------

def inspect_codex_approval_config(codex_home: Path) -> tuple[bool, list[str]]:
    cfg_path = codex_home / "config.toml"
    if not cfg_path.is_file():
        return False, list(REQUIRED_CODEX_APPROVAL_TOOLS)
    try:
        data = tomllib.loads(cfg_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return False, list(REQUIRED_CODEX_APPROVAL_TOOLS)
    tools_tbl = (
        (data.get("plugins") or {})
        .get("codex-app-tools@openai-bundled", {})
        .get("mcp_servers", {})
        .get("codex_app", {})
        .get("tools", {})
    )
    if not isinstance(tools_tbl, dict):
        tools_tbl = {}
    missing: list[str] = []
    for tool in REQUIRED_CODEX_APPROVAL_TOOLS:
        entry = tools_tbl.get(tool)
        if not isinstance(entry, dict) or entry.get("approval_mode") != "approve":
            missing.append(tool)
    return len(missing) == 0, missing


def read_codex_automations(codex_home: Path) -> list[dict[str, Any]]:
    auto_root = codex_home / "automations"
    if not auto_root.is_dir():
        return []
    items: list[dict[str, Any]] = []
    try:
        for path in sorted(auto_root.glob("*/automation.toml")):
            try:
                data = tomllib.loads(path.read_text(encoding="utf-8-sig"))
            except Exception:
                items.append(
                    {
                        "id": path.parent.name,
                        "name": path.parent.name,
                        "status": "UNKNOWN",
                        "threadId": None,
                        "updatedAt": None,
                        "prompt": "",
                    }
                )
                continue
            raw_status = str(data.get("status") or "").upper()
            status = raw_status if raw_status in ("ACTIVE", "PAUSED") else "UNKNOWN"
            auto_id = str(data.get("id") or path.parent.name)
            name = str(data.get("name") or auto_id)
            thread_id = data.get("target_thread_id")
            updated_dt = parse_iso_datetime(data.get("updated_at"))
            items.append(
                {
                    "id": auto_id,
                    "name": name,
                    "status": status,
                    "threadId": str(thread_id).strip() if isinstance(thread_id, str) and thread_id.strip() else None,
                    "updatedAt": updated_dt,
                    "prompt": str(data.get("prompt") or ""),
                }
            )
    except OSError:
        return []
    return items


def _iter_rollout_files(codex_home: Path) -> list[tuple[Path, float, str | None]]:
    sessions_dir = codex_home / "sessions"
    if not sessions_dir.is_dir():
        return []
    found: list[tuple[Path, float, str | None]] = []
    for dirpath, _dirnames, filenames in os.walk(sessions_dir):
        for fname in filenames:
            if not (fname.startswith("rollout-") and fname.endswith(".jsonl")):
                continue
            full = Path(dirpath) / fname
            try:
                mtime = full.stat().st_mtime
            except OSError:
                continue
            m = ROLLOUT_THREAD_RE.search(fname)
            tid = m.group(1).lower() if m else None
            found.append((full, mtime, tid))
    found.sort(key=lambda item: item[1], reverse=True)
    return found


def _extract_error_candidates_from_row(row: dict[str, Any]) -> tuple[list[str], list[str]]:
    """返回 (runtime_error_texts, tool_output_texts)，区分 Codex 运行时错误与普通工具输出避免源码误报。"""
    runtime_texts: list[str] = []
    tool_texts: list[str] = []
    row_type = str(row.get("type") or "")
    payload = row.get("payload")
    payload_dict = payload if isinstance(payload, dict) else {}
    p_type = str(payload_dict.get("type") or "")

    # 1) 显式运行时错误事件（HTTP 400 / 断连 / 限流 / 审批拒绝对此生效）
    if row_type in ("error", "stream_error", "warning") or p_type in (
        "error",
        "stream_error",
        "turn_aborted",
        "warning",
        "mcp_tool_call_error",
        "tool_error",
        "rate_limit",
    ):
        for container in (row, payload_dict):
            for key in ("message", "error", "error_message", "reason", "detail", "text"):
                val = container.get(key)
                if isinstance(val, str) and val.strip():
                    runtime_texts.append(val.strip()[:1200])
                elif isinstance(val, dict):
                    msg = val.get("message") or val.get("error") or val.get("reason")
                    if isinstance(msg, str) and msg.strip():
                        runtime_texts.append(msg.strip()[:1200])

    # 2) 工具调用输出（仅用于识别 MCP 审批拦截，不把读代码/测试输出误计为 Codex HTTP 异常）
    if p_type in ("function_call_output", "custom_tool_call_output", "mcp_tool_call_end"):
        out = payload_dict.get("output")
        if isinstance(out, str) and out.strip():
            tool_texts.append(out[:1200])
        elif isinstance(out, list):
            for item in out[:6]:
                if isinstance(item, dict) and isinstance(item.get("text"), str):
                    tool_texts.append(item["text"][:1200])
        elif isinstance(out, dict):
            for key in ("error", "message", "text"):
                if isinstance(out.get(key), str):
                    tool_texts.append(out[key][:1200])
        if isinstance(payload_dict.get("error"), str):
            runtime_texts.append(payload_dict["error"][:1200])

    # 3) item_completed 里的显式错误对象
    if p_type == "item_completed":
        item = payload_dict.get("item")
        if isinstance(item, dict):
            if isinstance(item.get("error"), str) and item["error"].strip():
                runtime_texts.append(item["error"][:1200])
            elif isinstance(item.get("error"), dict):
                msg = item["error"].get("message")
                if isinstance(msg, str) and msg.strip():
                    runtime_texts.append(msg[:1200])

    # 4) 兜底：顶层或 payload 显式携带 error 字段
    if not runtime_texts:
        for container in (row, payload_dict):
            err_val = container.get("error")
            if isinstance(err_val, str) and err_val.strip():
                runtime_texts.append(err_val[:1200])
            elif isinstance(err_val, dict):
                msg = err_val.get("message") or err_val.get("detail")
                if isinstance(msg, str) and msg.strip():
                    runtime_texts.append(msg[:1200])

    return runtime_texts, tool_texts


def parse_rollout_tail(
    path: Path,
    now: datetime,
    *,
    max_tail_bytes: int = ROLLOUT_TAIL_BYTES,
) -> dict[str, Any]:
    """严格只 seek 读取 rollout 文件末尾 max_tail_bytes 字节，逐行流式解析防止 OOM。"""
    st = path.stat()
    mtime_dt = datetime.fromtimestamp(st.st_mtime, tz=BEIJING_TZ)
    cutoff = now - RECENT_ERROR_WINDOW
    future_limit = now + timedelta(minutes=5)

    last_activity: datetime | None = None
    quota_used: float | None = None
    quota_ts: datetime | None = None
    quota_exhausted = False
    http_errors = 0
    approval_denied = 0
    error_entries: list[tuple[datetime, str]] = []

    with path.open("rb") as stream:
        size = stream.seek(0, os.SEEK_END)
        if size > max_tail_bytes:
            stream.seek(size - max_tail_bytes)
            stream.readline()  # 丢弃可能被截断的首行
        else:
            stream.seek(0)

        for raw_line in stream:
            if not raw_line.strip():
                continue
            try:
                row = json.loads(raw_line.decode("utf-8", errors="replace"))
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue

            ts = parse_iso_datetime(row.get("timestamp") or row.get("at"))
            if ts is not None and ts <= future_limit:
                if last_activity is None or ts > last_activity:
                    last_activity = ts
            effective_ts = ts or mtime_dt

            payload = row.get("payload")
            payload_dict = payload if isinstance(payload, dict) else {}
            p_type = payload_dict.get("type")

            if p_type == "token_count":
                limits = payload_dict.get("rate_limits")
                if isinstance(limits, dict):
                    vals: list[float] = []
                    for bucket in ("primary", "secondary"):
                        b = limits.get(bucket)
                        if isinstance(b, dict):
                            up = b.get("used_percent")
                            if type(up) in (int, float) and 0 <= float(up) <= 100:
                                vals.append(float(up))
                    if vals and (quota_ts is None or effective_ts >= quota_ts):
                        quota_used = max(vals)
                        quota_ts = effective_ts
                        if limits.get("rate_limit_reached_type"):
                            quota_exhausted = True
                        if quota_used >= 99:
                            quota_exhausted = True

            # 统计近 2 小时内的错误（区分 Codex 运行时错误与普通工具输出，避免把读取测试代码误报为 HTTP 异常）
            if cutoff <= effective_ts <= future_limit:
                runtime_texts, tool_texts = _extract_error_candidates_from_row(row)
                snippet_source: str | None = None
                if runtime_texts:
                    joined = "\n".join(runtime_texts)
                    if APPROVAL_DENIED_RE.search(joined):
                        approval_denied += 1
                    if HTTP_ERROR_RE.search(joined):
                        http_errors += 1
                    if QUOTA_EXHAUSTED_RE.search(joined):
                        quota_exhausted = True
                    snippet_source = joined
                if tool_texts:
                    tool_joined = "\n".join(tool_texts)
                    if APPROVAL_DENIED_RE.search(tool_joined):
                        approval_denied += 1
                        snippet_source = snippet_source or tool_joined
                if snippet_source:
                    first_err_line = next(
                        (
                            ln.strip()
                            for ln in snippet_source.splitlines()
                            if ln.strip()
                            and (
                                APPROVAL_DENIED_RE.search(ln)
                                or HTTP_ERROR_RE.search(ln)
                                or QUOTA_EXHAUSTED_RE.search(ln)
                                or re.search(r"(?i)error|exception|failed|失败|拒绝|超时", ln)
                            )
                        ),
                        snippet_source.splitlines()[0].strip() if snippet_source.splitlines() else "",
                    )
                    snippet = redact_line(first_err_line, 240)
                    if snippet:
                        error_entries.append((effective_ts, snippet))

    return {
        "lastActivityAt": last_activity or mtime_dt,
        "quotaUsedPercent": quota_used,
        "quotaTs": quota_ts,
        "quotaExhausted": quota_exhausted,
        "recentHttpErrors": http_errors,
        "recentApprovalDenied": approval_denied,
        "errors": error_entries[-20:],
    }


def _read_hub_checkpoints(hub_dir: Path | None) -> dict[str, dict[str, Any]]:
    if hub_dir is None:
        return {}
    checkpoints: dict[str, dict[str, Any]] = {}
    try:
        with os.scandir(hub_dir) as it:
            for entry in it:
                if not entry.is_file(follow_symlinks=False):
                    continue
                if not entry.name.endswith("旧_断点.json"):
                    continue
                win_name = entry.name[: -len("旧_断点.json")]
                if not win_name:
                    continue
                try:
                    st = entry.stat(follow_symlinks=False)
                    data = read_json_safe(Path(entry.path), max_bytes=2 * 1024 * 1024)
                    if isinstance(data, dict):
                        checkpoints[win_name] = {
                            "data": data,
                            "mtime": datetime.fromtimestamp(st.st_mtime, tz=BEIJING_TZ),
                        }
                except Exception:
                    continue
    except OSError:
        return {}
    return checkpoints


def _read_hub_thread_binding(hub_dir: Path | None) -> str | None:
    if hub_dir is None:
        return None
    path = hub_dir / "中枢对话.json"
    try:
        if not path.is_file():
            return None
        data = read_json_safe(path, max_bytes=256 * 1024)
        if isinstance(data, dict) and isinstance(data.get("threadId"), str):
            return data["threadId"].strip().lower()
    except Exception:
        return None
    return None


def _match_window_automation(
    win_name: str,
    automations: list[dict[str, Any]],
    cp_data: dict[str, Any] | None,
) -> dict[str, Any] | None:
    cp_auto_id = str(cp_data.get("automationId") or "").strip() if cp_data else ""
    cp_tid = str(cp_data.get("threadId") or "").strip().lower() if cp_data else ""
    # 1) 优先精确匹配名称（沿用 hm_hub_heartbeat.py 口径："旧" in title and name in title）
    name_matches = [
        a for a in automations if isinstance(a.get("name"), str) and "旧" in a["name"] and win_name in a["name"]
    ]
    if len(name_matches) == 1:
        return name_matches[0]
    if len(name_matches) > 1:
        if cp_auto_id:
            for a in name_matches:
                if a["id"] == cp_auto_id:
                    return a
        active = [a for a in name_matches if a["status"] == "ACTIVE"]
        return active[0] if active else name_matches[0]
    # 2) 次选断点登记的 automationId 或 threadId
    if cp_auto_id:
        for a in automations:
            if a["id"] == cp_auto_id:
                return a
    if cp_tid:
        for a in automations:
            if (a.get("threadId") or "").lower() == cp_tid:
                return a
    return None


def _match_hub_automation(
    automations: list[dict[str, Any]],
    hub_thread_id: str | None,
    hub_thread_title: str | None,
    window_names: list[str],
) -> dict[str, Any] | None:
    if hub_thread_id:
        for a in automations:
            if (a.get("threadId") or "").lower() == hub_thread_id.lower():
                return a
    candidates: list[dict[str, Any]] = []
    for a in automations:
        title = str(a.get("name") or "")
        prompt = str(a.get("prompt") or "")
        # 排除明显属于某单窗口的心跳
        if any(f"{w}旧" in title for w in window_names):
            continue
        if (hub_thread_title and hub_thread_title in title) or ("中枢" in title) or ("中枢巡检" in prompt):
            candidates.append(a)
    if not candidates:
        return None
    candidates.sort(
        key=lambda a: (
            1 if a["status"] == "ACTIVE" else 0,
            a["updatedAt"].timestamp() if isinstance(a.get("updatedAt"), datetime) else 0.0,
        ),
        reverse=True,
    )
    return candidates[0]


def collect_codex(
    cfg: AgentConfig,
    group_meta: dict[str, Any],
    share_status: dict[str, Any],
    process_names: list[str],
    now: datetime,
) -> tuple[dict[str, Any], list[dict[str, Any]], list[str]]:
    """采集 Codex 真相，同时返回原始 automations 摘要与近 20 条错误供 fetch_diag 复用。"""
    codex_home = cfg.codex_path
    proc_running = _count_matching_processes(process_names, is_codex_process) > 0
    approval_ok, missing_tools = inspect_codex_approval_config(codex_home)
    automations = read_codex_automations(codex_home)

    hub_dir: Path | None = None
    hub_probe = share_status.get("hubDir")
    if hub_probe and hub_probe.get("reachable"):
        hub_dir = Path(hub_probe["path"])

    checkpoints = _read_hub_checkpoints(hub_dir)
    hub_thread_id = _read_hub_thread_binding(hub_dir)

    # 窗口名单：若显式覆盖了 hubDir 且有断点则以该中枢断点为准，否则优先 group.json
    if cfg.hub_dir_override and checkpoints:
        window_names = sorted(checkpoints.keys())
    else:
        window_names = [w["name"] for w in group_meta.get("windows", []) if isinstance(w.get("name"), str)]
        if not window_names and checkpoints:
            window_names = sorted(checkpoints.keys())
    window_names = window_names[:16]

    hub_auto = _match_hub_automation(automations, hub_thread_id, group_meta.get("hubThreadTitle"), window_names)

    # 汇总需关注的 threadId
    watched_threads: set[str] = set()
    if hub_auto and hub_auto.get("threadId"):
        watched_threads.add(hub_auto["threadId"].lower())
    elif hub_thread_id:
        watched_threads.add(hub_thread_id.lower())

    win_matches: dict[str, dict[str, Any] | None] = {}
    for wname in window_names:
        cp_entry = checkpoints.get(wname)
        cp_data = cp_entry["data"] if cp_entry else None
        matched = _match_window_automation(wname, automations, cp_data)
        win_matches[wname] = matched
        if matched and matched.get("threadId"):
            watched_threads.add(matched["threadId"].lower())
        elif cp_data and isinstance(cp_data.get("threadId"), str) and cp_data["threadId"].strip():
            watched_threads.add(cp_data["threadId"].strip().lower())

    # 定位并尾部读取 rollout-*.jsonl
    rollout_files = _iter_rollout_files(codex_home)
    thread_to_file: dict[str, Path] = {}
    for rpath, _mtime, tid in rollout_files:
        if tid and tid not in thread_to_file:
            thread_to_file[tid] = rpath

    files_to_scan: list[tuple[Path, str | None]] = []
    seen_paths: set[str] = set()
    for tid in watched_threads:
        rpath = thread_to_file.get(tid)
        if rpath is not None:
            key = norm_path_key(rpath)
            if key not in seen_paths:
                seen_paths.add(key)
                files_to_scan.append((rpath, tid))
    for rpath, _mtime, tid in rollout_files[:ROLLOUT_MAX_FILES]:
        key = norm_path_key(rpath)
        if key not in seen_paths:
            seen_paths.add(key)
            files_to_scan.append((rpath, tid))

    thread_stats: dict[str, dict[str, Any]] = {}
    best_quota: float | None = None
    best_quota_ts: datetime | None = None
    quota_exhausted = False
    total_http_errors = 0
    total_approval_denied = 0
    all_errors: list[tuple[datetime, str]] = []

    for rpath, tid in files_to_scan:
        try:
            parsed = parse_rollout_tail(rpath, now)
        except Exception:
            continue
        if tid:
            thread_stats[tid] = parsed
        total_http_errors += parsed["recentHttpErrors"]
        total_approval_denied += parsed["recentApprovalDenied"]
        if parsed["quotaExhausted"]:
            quota_exhausted = True
        if parsed["quotaUsedPercent"] is not None:
            qts = parsed["quotaTs"] or parsed["lastActivityAt"]
            if best_quota_ts is None or (qts is not None and qts >= best_quota_ts):
                best_quota = parsed["quotaUsedPercent"]
                best_quota_ts = qts
        all_errors.extend(parsed["errors"])

    if best_quota is not None and best_quota >= 99:
        quota_exhausted = True

    all_errors.sort(key=lambda item: item[0])
    last_error_snippet = all_errors[-1][1] if all_errors else None
    recent_error_lines = [f"[{to_beijing_iso(ts)}] {msg}" for ts, msg in all_errors[-20:]]

    # 组装 hubAutomation
    hub_automation_obj: dict[str, Any] | None = None
    if hub_auto is not None:
        tid = hub_auto.get("threadId")
        t_stat = thread_stats.get(tid.lower()) if tid else None
        last_act = (t_stat["lastActivityAt"] if t_stat else None) or hub_auto.get("updatedAt")
        hub_automation_obj = {
            "status": hub_auto["status"],
            "id": hub_auto["id"],
            "threadId": tid,
            "lastActivityAt": to_beijing_iso(last_act),
        }
    elif hub_dir is not None or automations or hub_thread_id:
        t_stat = thread_stats.get(hub_thread_id.lower()) if hub_thread_id else None
        hub_automation_obj = {
            "status": "MISSING",
            "id": None,
            "threadId": hub_thread_id,
            "lastActivityAt": to_beijing_iso(t_stat["lastActivityAt"]) if t_stat else None,
        }

    # 组装 windows[]
    window_rows: list[dict[str, Any]] = []
    for wname in window_names:
        matched = win_matches.get(wname)
        cp_entry = checkpoints.get(wname)
        cp_data = cp_entry["data"] if cp_entry else None
        cp_mtime = cp_entry["mtime"] if cp_entry else None

        tid = (matched.get("threadId") if matched else None) or (
            str(cp_data["threadId"]).strip()
            if cp_data and isinstance(cp_data.get("threadId"), str) and cp_data["threadId"].strip()
            else None
        )
        t_stat = thread_stats.get(tid.lower()) if tid else None

        current_task = cp_data.get("currentTask") if isinstance(cp_data, dict) else None
        cp_busy = bool(current_task)
        cp_task_id: str | None = None
        if isinstance(current_task, dict):
            raw_tid = current_task.get("taskId") or current_task.get("id")
            if isinstance(raw_tid, str) and raw_tid.strip():
                cp_task_id = redact_line(raw_tid, 80)
        elif isinstance(current_task, str) and current_task.strip():
            cp_task_id = redact_line(current_task, 80)

        cp_stage: str | None = None
        if isinstance(cp_data, dict):
            raw_stage = (
                (current_task.get("stage") if isinstance(current_task, dict) else None)
                or cp_data.get("currentStage")
                or cp_data.get("stage")
            )
            if isinstance(raw_stage, str) and raw_stage.strip():
                cp_stage = redact_line(raw_stage, 120)

        cp_updated_dt = None
        if isinstance(cp_data, dict):
            cp_updated_dt = parse_iso_datetime(cp_data.get("updatedAtUtc") or cp_data.get("updatedAt"))
        if cp_updated_dt is None:
            cp_updated_dt = cp_mtime

        last_issue: str | None = None
        if t_stat and t_stat["errors"]:
            last_issue = t_stat["errors"][-1][1]
        elif isinstance(cp_data, dict):
            for key in ("pendingQuestion", "lastError", "blockReason"):
                val = cp_data.get(key)
                if isinstance(val, str) and val.strip():
                    last_issue = redact_line(val, 240)
                    break

        last_sess_act = (t_stat["lastActivityAt"] if t_stat else None) or (
            matched.get("updatedAt") if matched else None
        )

        window_rows.append(
            {
                "name": wname,
                "automationStatus": matched["status"] if matched else "MISSING",
                "automationId": matched["id"] if matched else None,
                "threadId": tid,
                "lastSessionActivityAt": to_beijing_iso(last_sess_act),
                "checkpointBusy": cp_busy,
                "checkpointTaskId": cp_task_id,
                "checkpointStage": cp_stage,
                "checkpointUpdatedAt": to_beijing_iso(cp_updated_dt),
                "lastIssue": last_issue,
            }
        )

    quota_val: int | float | None = None
    if best_quota is not None:
        rounded = round(best_quota, 2)
        quota_val = int(rounded) if rounded.is_integer() else rounded

    codex_snapshot = {
        "processRunning": proc_running,
        "approvalConfigured": approval_ok,
        "missingApprovalTools": missing_tools,
        "quotaUsedPercent": quota_val,
        "quotaExhausted": quota_exhausted,
        "recentHttpErrors": total_http_errors,
        "recentApprovalDenied": total_approval_denied,
        "lastErrorSnippet": last_error_snippet,
        "hubAutomation": hub_automation_obj,
        "windows": window_rows,
    }
    auto_summaries = [
        {
            "id": a["id"],
            "name": redact_line(a["name"], 120),
            "status": a["status"],
            "threadId": a["threadId"],
        }
        for a in automations[:32]
    ]
    return codex_snapshot, auto_summaries, recent_error_lines


# ---------------------------------------------------------------------------
# 6. 直读共享盘中枢真相（心跳值班.json / 待办 / 反馈未答提问）
# ---------------------------------------------------------------------------

def _parse_feedback_when(match: re.Match[str] | None, now: datetime) -> datetime | None:
    if not match:
        return None
    year, month, day, hour, minute, second, zone = match.groups()
    z = zone or ""
    if re.fullmatch(r"[+-]\d{4}", z):
        z = z[:-2] + ":" + z[-2:]
    if z == "Z":
        z = "+00:00"
    try:
        dt = datetime.fromisoformat(
            f"{year or now.year}-{int(month):02d}-{int(day):02d}T"
            f"{int(hour):02d}:{minute}:{second or '00'}{z}"
        )
        dt = dt if dt.tzinfo else dt.replace(tzinfo=now.tzinfo or BEIJING_TZ)
        if not year and dt > now + timedelta(days=1):
            dt = dt.replace(year=dt.year - 1)
        return dt.astimezone(BEIJING_TZ)
    except ValueError:
        return None


def parse_unanswered_feedback(
    feedback_path: Path,
    window_names: list[str],
    now: datetime,
) -> tuple[list[dict[str, str]], datetime | None]:
    """兼容 hm_hub_feedback.py 的未答提问解析，同时识别 【总控回复】。"""
    if not feedback_path.is_file():
        return [], None
    st = feedback_path.stat()
    modified = min(datetime.fromtimestamp(st.st_mtime, tz=BEIJING_TZ), now)
    text = read_tail_text(feedback_path, FEEDBACK_TAIL_BYTES)

    names_list = list(dict.fromkeys([n for n in window_names if n] + list(FALLBACK_WINDOW_NAMES)))
    names_pattern = "|".join(re.escape(name) for name in sorted(names_list, key=len, reverse=True))
    marker = re.compile(
        rf"^(?:(?P<ask>{names_pattern})旧\s*问(?:中枢)?(?=$|[\s：:（(\[【|｜—-])|"
        rf"(?:【总控回复】\s*)?中枢\s*回\s*(?P<reply>{names_pattern})旧(?=$|[\s：:（(\[【|｜—-])|"
        rf"【总控回复】\s*(?:回\s*)?(?P<ctrl_reply>{names_pattern})旧(?=$|[\s：:（(\[【|｜—-]))"
    )

    pending: dict[str, list[dict[str, Any]]] = {name: [] for name in names_list}
    continuation: dict[str, Any] | None = None
    header_time: datetime | None = None
    latest_time: datetime | None = None

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        line = raw_line.strip()
        if not line:
            continue
        heading = line.startswith("#")
        body = line.lstrip("#*- \t").strip()
        stripped_open = body.lstrip("[【（(")
        prefix = FEEDBACK_DATE_RE.match(stripped_open)
        prefix_dt = _parse_feedback_when(prefix, now) if prefix else None
        if prefix_dt and (latest_time is None or prefix_dt > latest_time):
            latest_time = prefix_dt
        if prefix:
            body = stripped_open[prefix.end() :].lstrip(" ]】）)｜|：:—-")
        else:
            any_dt = _parse_feedback_when(FEEDBACK_DATE_RE.search(line), now)
            if any_dt and (latest_time is None or any_dt > latest_time):
                latest_time = any_dt

        match = marker.match(body)
        if not match:
            if prefix and not body:
                header_time = prefix_dt
            elif heading:
                header_time = _parse_feedback_when(FEEDBACK_DATE_RE.search(line), now)
            elif continuation is not None and not continuation["excerpt"]:
                continuation["excerpt"] = redact_line(body, 240)
            continuation = None
            continue

        continuation = None
        reply_win = match.group("reply") or match.group("ctrl_reply")
        if reply_win:
            pending.setdefault(reply_win, []).clear()
            header_time = None
            continue

        ask_win = match.group("ask")
        tail = body[match.end() :].strip()
        meta = re.match(r"^[（(【\[]([^）)】\]]*)[）)】\]]", tail)
        stamp = prefix_dt
        if meta:
            stamp = stamp or _parse_feedback_when(FEEDBACK_DATE_RE.search(meta.group(1)), now)
            tail = tail[meta.end() :]
        else:
            after = FEEDBACK_DATE_RE.match(tail.lstrip("：: "))
            if after:
                stamp = stamp or _parse_feedback_when(after, now)
                tail = tail.lstrip("：: ")[after.end() :]

        excerpt = redact_line(tail.lstrip("：:｜|—- ").strip(), 240)
        item = {
            "window": ask_win,
            "stamp": stamp or header_time or modified,
            "excerpt": excerpt,
            "key": hashlib.sha256(f"{line_no}\n{line}".encode("utf-8")).hexdigest()[:16],
        }
        pending.setdefault(ask_win, []).append(item)
        header_time = None
        if not excerpt:
            continuation = item

    results: list[dict[str, str]] = []
    for queue in pending.values():
        for item in queue:
            results.append(
                {
                    "window": item["window"],
                    "since": to_beijing_iso(item["stamp"]) or to_beijing_iso(modified) or "",
                    "excerpt": item["excerpt"] or "（未填写问题详情）",
                }
            )
    results.sort(key=lambda r: r["since"])
    return results[:20], latest_time or modified


def parse_recent_todos(todo_path: Path, now: datetime, limit: int = 10) -> list[dict[str, str]]:
    if not todo_path.is_file():
        return []
    text = read_tail_text(todo_path, TODO_TAIL_BYTES)
    entries: deque[dict[str, str]] = deque(maxlen=limit)
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = TODO_LINE_RE.match(line)
        if not m:
            continue
        dt = parse_iso_datetime(m.group("dt"))
        tag = redact_line((m.group("tag1") or m.group("tag2") or "").strip(), 40)
        body = redact_line(m.group("body").strip(), 240)
        if not tag or not body:
            continue
        entries.append(
            {
                "at": to_beijing_iso(dt) or to_beijing_iso(now) or "",
                "tag": tag,
                "line": body,
            }
        )
    return list(entries)


def collect_hub(
    group_meta: dict[str, Any],
    share_status: dict[str, Any],
    now: datetime,
) -> dict[str, Any] | None:
    hub_probe = share_status.get("hubDir")
    if not hub_probe or not hub_probe.get("reachable"):
        return None
    hub_dir = Path(hub_probe["path"])

    working = True
    stopped_windows: list[str] = []
    shift_path = hub_dir / "心跳值班.json"
    if shift_path.is_file():
        try:
            state = read_json_safe(shift_path, max_bytes=2 * 1024 * 1024)
            if isinstance(state, dict):
                if isinstance(state.get("working"), bool):
                    working = state["working"]
                sw = state.get("stoppedWindows")
                if isinstance(sw, list):
                    stopped_windows = [str(w) for w in sw if isinstance(w, str) and w.strip()][:16]
        except Exception:
            pass

    window_names = [w["name"] for w in group_meta.get("windows", []) if isinstance(w.get("name"), str)]
    if not window_names:
        window_names = sorted(_read_hub_checkpoints(hub_dir).keys())

    unanswered: list[dict[str, str]] = []
    last_feedback_dt: datetime | None = None
    try:
        unanswered, last_feedback_dt = parse_unanswered_feedback(hub_dir / "旧做法_中枢反馈.md", window_names, now)
    except Exception:
        unanswered, last_feedback_dt = [], None

    recent_todos: list[dict[str, str]] = []
    try:
        recent_todos = parse_recent_todos(hub_dir / "旧做法_中枢待办.md", now, limit=10)
    except Exception:
        recent_todos = []

    return {
        "working": working,
        "stoppedWindows": stopped_windows,
        "unansweredQuestions": unanswered[:20],
        "recentTodos": recent_todos[:10],
        "lastFeedbackAt": to_beijing_iso(last_feedback_dt),
    }


# ---------------------------------------------------------------------------
# 7. 直读共享盘队列真相（纯只读 + 内存终态缓存，绝不写共享盘）
# ---------------------------------------------------------------------------

class QueueScanCache:
    """进程内纯内存缓存：跳过 48h 之前的旧终态任务，减少 SMB I/O 且绝不写共享盘。"""

    def __init__(self) -> None:
        # root_key -> {"old_terminal": set[str], "revision": int | None}
        self._by_root: dict[str, dict[str, Any]] = {}

    def get_old_terminal(self, root_key: str, retries_tasks: set[str]) -> set[str]:
        entry = self._by_root.get(root_key)
        if not entry:
            return set()
        return entry["old_terminal"] - retries_tasks

    def update(self, root_key: str, old_terminal: set[str]) -> None:
        self._by_root[root_key] = {"old_terminal": set(old_terminal)}


def _is_safe_subdir(entry: os.DirEntry[str]) -> bool:
    try:
        if not entry.is_dir(follow_symlinks=False):
            return False
        if hasattr(entry, "is_junction") and entry.is_junction():
            return False
        st = entry.stat(follow_symlinks=False)
        if getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x0400):
            return False
        return True
    except OSError:
        return False


def _iter_queue_task_dirs(root: Path):
    tasks_dir = root / "tasks"
    if tasks_dir.is_dir():
        try:
            with os.scandir(tasks_dir) as scan:
                for entry in scan:
                    if BATCH_ID_RE.fullmatch(entry.name) and _is_safe_subdir(entry):
                        yield Path(entry.path)
        except OSError:
            pass

    batches_dir = root / "batches"
    if batches_dir.is_dir():
        try:
            with os.scandir(batches_dir) as scan:
                for b_entry in scan:
                    if not (BATCH_ID_RE.fullmatch(b_entry.name) and _is_safe_subdir(b_entry)):
                        continue
                    items_dir = Path(b_entry.path) / "items"
                    if not items_dir.is_dir():
                        continue
                    prefix = b_entry.name + "."
                    try:
                        with os.scandir(items_dir) as iscan:
                            for i_entry in iscan:
                                if (
                                    i_entry.name.startswith(prefix)
                                    and TASK_ID_RE.fullmatch(i_entry.name)
                                    and _is_safe_subdir(i_entry)
                                ):
                                    yield Path(i_entry.path)
                    except OSError:
                        continue
        except OSError:
            pass


def collect_queue(
    group_meta: dict[str, Any],
    share_status: dict[str, Any],
    now: datetime,
    cache: QueueScanCache | None = None,
) -> dict[str, Any] | None:
    probes = share_status.get("queueRoots", [])
    if not probes:
        return None

    today_start = now.astimezone(BEIJING_TZ).replace(hour=0, minute=0, second=0, microsecond=0)
    old_cutoff = today_start - timedelta(hours=24)

    # 窗口名反查表：来自 group.json
    worker_to_window: dict[str, str] = {}
    for w in group_meta.get("windows", []):
        if isinstance(w.get("worker"), str) and isinstance(w.get("name"), str):
            worker_to_window[w["worker"]] = w["name"]

    queued = 0
    held = 0
    delivered_today = 0
    returned_today = 0
    oldest_queued_dt: datetime | None = None
    active_claims: list[dict[str, Any]] = []
    scan_errors: list[str] = []

    for probe in probes:
        if not probe.get("reachable"):
            scan_errors.append(probe.get("error") or f"{probe['path']} 不可达")
            continue
        root = Path(probe["path"])
        root_key = norm_path_key(root)
        try:
            # 1) 读取 .concurrent-v2/control.json
            slots_by_task: dict[str, dict[str, Any]] = {}
            retries_tasks: set[str] = set()
            local_workers = dict(worker_to_window)
            ctrl_path = root / ".concurrent-v2" / "control.json"
            if ctrl_path.is_file():
                ctrl = read_json_safe(ctrl_path, max_bytes=16 * 1024 * 1024)
                if isinstance(ctrl, dict):
                    for w in ctrl.get("workers") or []:
                        if isinstance(w, dict) and isinstance(w.get("workerId"), str) and isinstance(w.get("name"), str):
                            local_workers.setdefault(w["workerId"], w["name"])
                    for slot in ctrl.get("slots") or []:
                        if isinstance(slot, dict) and isinstance(slot.get("taskId"), str):
                            slots_by_task[slot["taskId"]] = slot
                    retries = ctrl.get("terminalRetries")
                    if isinstance(retries, dict):
                        for receipt in retries.values():
                            if isinstance(receipt, dict) and isinstance(receipt.get("taskId"), str):
                                retries_tasks.add(receipt["taskId"])

            cached_old = cache.get_old_terminal(root_key, retries_tasks) if cache else set()
            next_old: set[str] = set()

            for task_dir in _iter_queue_task_dirs(root):
                task_id = task_dir.name
                slot = slots_by_task.get(task_id)
                if slot is None and task_id in cached_old:
                    next_old.add(task_id)
                    continue
                status_file = task_dir / "status.json"
                try:
                    row = read_json_safe(status_file, max_bytes=1 * 1024 * 1024)
                except Exception:
                    continue
                if not isinstance(row, dict):
                    continue
                status = str(row.get("status") or "")
                updated_dt = parse_iso_datetime(row.get("updatedAt"))
                cancelled = isinstance(row.get("cancellation"), dict) and row["cancellation"].get("effectiveStatus") == "cancelled"

                if status == "queued" and slot is None:
                    queued += 1
                    if updated_dt is not None and updated_dt <= now:
                        if oldest_queued_dt is None or updated_dt < oldest_queued_dt:
                            oldest_queued_dt = updated_dt
                elif (status in ("editing", "delivering") or slot is not None) and status not in ("completed", "unmatched", "failed"):
                    held += 1
                    win_name = "未知"
                    claimed_dt = None
                    if slot is not None:
                        wid = str(slot.get("workerId") or "")
                        win_name = local_workers.get(wid) or wid[:16] or "未知"
                        claimed_dt = parse_iso_datetime(slot.get("claimedAt"))
                    elif isinstance(row.get("workerId"), str):
                        win_name = local_workers.get(row["workerId"]) or row["workerId"][:16]
                    title = task_id
                    req_file = task_dir / "request.json"
                    if req_file.is_file():
                        try:
                            req = read_json_safe(req_file, max_bytes=512 * 1024)
                            if isinstance(req, dict) and isinstance(req.get("title"), str) and req["title"].strip():
                                title = redact_line(req["title"], 120)
                        except Exception:
                            pass
                    ref_dt = updated_dt or claimed_dt or now
                    idle_minutes = max(0, int((now - ref_dt).total_seconds() // 60))
                    active_claims.append(
                        {
                            "window": win_name,
                            "taskId": task_id,
                            "title": title,
                            "claimedAt": to_beijing_iso(claimed_dt or updated_dt or now),
                            "idleMinutes": idle_minutes,
                        }
                    )
                elif status == "completed" and not cancelled:
                    if updated_dt is not None:
                        if updated_dt >= today_start and updated_dt <= now + timedelta(minutes=5):
                            delivered_today += 1
                        elif updated_dt < old_cutoff and slot is None:
                            next_old.add(task_id)
                elif status == "unmatched":
                    if updated_dt is not None:
                        if updated_dt >= today_start and updated_dt <= now + timedelta(minutes=5):
                            returned_today += 1
                        elif updated_dt < old_cutoff and slot is None:
                            next_old.add(task_id)
                elif status == "failed":
                    if updated_dt is not None and updated_dt < old_cutoff and slot is None:
                        next_old.add(task_id)

            if cache is not None:
                cache.update(root_key, next_old)
        except Exception as exc:
            scan_errors.append(format_os_error(exc))

    oldest_queued_minutes: int | None = None
    if oldest_queued_dt is not None:
        oldest_queued_minutes = max(0, int((now - oldest_queued_dt).total_seconds() // 60))

    active_claims.sort(key=lambda c: (-c["idleMinutes"], c["taskId"]))
    scan_error = redact_line("；".join(scan_errors), 240) if scan_errors else None

    return {
        "queued": queued,
        "held": held,
        "deliveredToday": delivered_today,
        "returnedToday": returned_today,
        "oldestQueuedMinutes": oldest_queued_minutes,
        "activeClaims": active_claims[:20],
        "scanError": scan_error,
    }


# ---------------------------------------------------------------------------
# 8. 顶层汇总入口
# ---------------------------------------------------------------------------

def collect_heartbeat_snapshot(
    cfg: AgentConfig,
    *,
    now: datetime | None = None,
    process_names: list[str] | None = None,
    queue_cache: QueueScanCache | None = None,
) -> dict[str, Any]:
    """采集完整心跳快照，严格符合 PROTOCOL_SPEC 第 4.1 节 Schema，单项失败绝不拖垮整次心跳。"""
    ts = now or now_beijing()
    procs = list_process_names() if process_names is None else list(process_names)

    try:
        host_name = get_host_name()
    except Exception:
        host_name = "unknown"

    try:
        uptime_sec = get_uptime_seconds()
    except Exception:
        uptime_sec = None

    pack_path = cfg.pack_path

    try:
        app_version, res_versions = collect_versions(pack_path)
    except Exception:
        app_version, res_versions = None, {name: None for name in RES_PACK_NAMES}

    try:
        disks = collect_disks(pack_path)
    except Exception:
        disks = {"packFreeBytes": None, "systemFreeBytes": None}

    try:
        group_meta = load_group_meta(cfg)
    except Exception:
        group_meta = {"queueRoots": [], "hubDir": None, "windows": []}

    try:
        share = collect_share(group_meta)
    except Exception:
        share = {"queueRoots": [], "hubDir": None}

    try:
        haomai_host = collect_haomai_host(pack_path, procs, ts)
    except Exception:
        haomai_host = {
            "running": False,
            "pidCount": 0,
            "outboxPendingLines": 0,
            "outboxDeadLetterLines": 0,
            "lastDeadLetterReason": None,
            "lastSentAt": None,
            "controlPaused": False,
            "controlSource": None,
            "controlReason": None,
            "upgradeStuckMinutes": None,
        }

    try:
        rogue_packs = collect_rogue_packs(cfg, group_meta, share, app_version, ts)
    except Exception:
        rogue_packs = []

    try:
        codex_data, _, _ = collect_codex(cfg, group_meta, share, procs, ts)
    except Exception:
        codex_data = {
            "processRunning": False,
            "approvalConfigured": False,
            "missingApprovalTools": list(REQUIRED_CODEX_APPROVAL_TOOLS),
            "quotaUsedPercent": None,
            "quotaExhausted": False,
            "recentHttpErrors": 0,
            "recentApprovalDenied": 0,
            "lastErrorSnippet": None,
            "hubAutomation": None,
            "windows": [],
        }

    try:
        hub_data = collect_hub(group_meta, share, ts)
    except Exception:
        hub_data = None

    try:
        queue_data = collect_queue(group_meta, share, ts, cache=queue_cache)
    except Exception:
        queue_data = None

    return {
        "schemaVersion": SCHEMA_VERSION,
        "agentVersion": AGENT_VERSION,
        "machineId": cfg.machine_id,
        "hostName": host_name,
        "at": to_beijing_iso(ts),
        "uptimeSeconds": uptime_sec,
        "packRoot": str(pack_path) if pack_path is not None else None,
        "appVersion": app_version,
        "resVersions": res_versions,
        "disks": disks,
        "share": share,
        "haomaiHost": haomai_host,
        "roguePacks": rogue_packs,
        "codex": codex_data,
        "hub": hub_data,
        "queue": queue_data,
    }
