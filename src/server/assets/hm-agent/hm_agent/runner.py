"""HmAgent 守护进程主循环、单实例锁、轮转日志与 CLI 入口。"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import signal
import sys
import time
from typing import Any

from . import AGENT_VERSION
from .client import AgentAuthError, AgentClientError, AgentHttpClient, AgentTransientError
from .collectors import QueueScanCache, collect_heartbeat_snapshot
from .commands import execute_command
from .config import AgentConfig, is_default_config_path, load_config
from .redact import redact_line

LOG_MAX_BYTES = 5 * 1024 * 1024  # 5 MiB 轮转上限
LOG_BACKUP_COUNT = 2
GLOBAL_MUTEX_NAME = "Global\\HaomaiEditingAgent"
LOCAL_DEFAULT_MUTEX_NAME = "Local\\HaomaiEditingAgent"
STATE_CHANGING_COMMANDS = frozenset(
    {"reply_hub", "repair_codex_approval", "clear_outbox_deadletter", "unlock_upgrade"}
)


def _open_existing_win32_mutex(name: str) -> bool:
    if os.name != "nt":
        return False
    SYNCHRONIZE = 0x00100000
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenMutexW.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_wchar_p]
        kernel32.OpenMutexW.restype = ctypes.c_void_p
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_int
        handle = kernel32.OpenMutexW(SYNCHRONIZE, False, name)
        if handle:
            kernel32.CloseHandle(handle)
            return True
    except Exception:
        return False
    return False


class SingleInstanceLock:
    """单实例互斥锁：默认路径使用 Global\\HaomaiEditingAgent（无权限时回退 Local\\HaomaiEditingAgent）
    + 配置文件同目录排他锁文件双保险；自定义 --config 路径独立隔离，方便测试与沙箱联调。"""

    def __init__(self, key_path: Path) -> None:
        self.key_path = Path(key_path)
        self.is_default = is_default_config_path(self.key_path)
        norm = os.path.normcase(os.path.abspath(str(self.key_path)))
        digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:16]
        if self.is_default:
            self.mutex_candidates = (GLOBAL_MUTEX_NAME, LOCAL_DEFAULT_MUTEX_NAME)
        else:
            self.mutex_candidates = (f"Local\\HaomaiEditingAgent-{digest}",)
        self.mutex_name = self.mutex_candidates[0]
        self.lock_file = self.key_path.parent / "agent.lock"
        self.pid_file = self.key_path.parent / "agent.pid"
        self._mutex_handle: Any = None
        self._fh: Any = None

    def acquire(self) -> bool:
        # 1) Windows 命名互斥体（进程崩溃退出由内核自动释放）
        if os.name == "nt":
            ERROR_ALREADY_EXISTS = 183
            ERROR_ACCESS_DENIED = 5
            try:
                kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
                kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
                kernel32.CreateMutexW.restype = ctypes.c_void_p
                kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
                kernel32.CloseHandle.restype = ctypes.c_int
                for candidate in self.mutex_candidates:
                    handle = kernel32.CreateMutexW(None, False, candidate)
                    err = ctypes.get_last_error()
                    if handle and err == ERROR_ALREADY_EXISTS:
                        kernel32.CloseHandle(handle)
                        return False
                    if handle:
                        self.mutex_name = candidate
                        self._mutex_handle = handle
                        break
                    if err == ERROR_ACCESS_DENIED:
                        continue
            except Exception:
                pass

        # 2) 文件排他锁（跨平台 & 补充保护）
        try:
            self.lock_file.parent.mkdir(parents=True, exist_ok=True)
            self._fh = self.lock_file.open("a+b")
            if os.name == "nt":
                import msvcrt

                self._fh.seek(0)
                msvcrt.locking(self._fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self._fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                self.pid_file.write_text(f"{os.getpid()}\n", encoding="ascii")
            except OSError:
                pass
            return True
        except OSError:
            self.release()
            return False

    def is_running(self) -> tuple[bool, int | None]:
        """无副作用探测目标配置对应的监工是否正在运行，返回 (running, pid)。"""
        pid: int | None = None
        if self.pid_file.is_file():
            try:
                raw = self.pid_file.read_text(encoding="ascii", errors="ignore").strip()
                if raw.isdigit():
                    pid = int(raw)
            except OSError:
                pid = None

        if os.name == "nt":
            for candidate in self.mutex_candidates:
                if _open_existing_win32_mutex(candidate):
                    return True, pid

        if not self.lock_file.is_file():
            return False, None

        fh = None
        try:
            fh = self.lock_file.open("r+b")
            if os.name == "nt":
                import msvcrt

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            return False, None
        except OSError:
            return True, pid
        finally:
            if fh is not None:
                try:
                    fh.close()
                except OSError:
                    pass

    def release(self) -> None:
        if self._fh is not None:
            try:
                if os.name == "nt":
                    import msvcrt

                    self._fh.seek(0)
                    msvcrt.locking(self._fh.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(self._fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                self._fh.close()
            except OSError:
                pass
            self._fh = None
            try:
                self.pid_file.unlink(missing_ok=True)
            except OSError:
                pass

        if self._mutex_handle is not None and os.name == "nt":
            try:
                kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
                kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
                kernel32.CloseHandle.restype = ctypes.c_int
                kernel32.CloseHandle(self._mutex_handle)
            except Exception:
                pass
            self._mutex_handle = None


def setup_logger(log_path: Path | None, *, verbose: bool = False) -> logging.Logger:
    logger = logging.getLogger("hm_agent")
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.propagate = False
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        try:
            handler.close()
        except Exception:
            pass

    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    if log_path is not None:
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            fh = RotatingFileHandler(
                str(log_path),
                maxBytes=LOG_MAX_BYTES,
                backupCount=LOG_BACKUP_COUNT,
                encoding="utf-8",
            )
            fh.setFormatter(fmt)
            logger.addHandler(fh)
        except OSError:
            pass

    if verbose or not logger.handlers:
        sh = logging.StreamHandler(sys.stderr)
        sh.setFormatter(fmt)
        logger.addHandler(sh)
    return logger


def _report_command_result_with_retry(
    client: AgentHttpClient,
    cmd_id: str,
    status: str,
    result: dict[str, Any] | None,
    error_text: str | None,
    logger: logging.Logger,
    *,
    retries: int = 3,
    sleep_fn=time.sleep,
) -> bool:
    for attempt in range(retries):
        try:
            client.post_command_result(cmd_id, status, result, error_text)
            return True
        except AgentTransientError as exc:
            logger.warning("回传指令 %s 结果临时失败（第 %d/%d 次）：%s", cmd_id, attempt + 1, retries, exc)
            if attempt + 1 < retries:
                sleep_fn(min(10, 2 * (attempt + 1)))
        except (AgentAuthError, AgentClientError) as exc:
            logger.error("回传指令 %s 结果被拒绝：%s", cmd_id, exc)
            return False
    return False


def run_once(
    cfg: AgentConfig,
    client: AgentHttpClient,
    logger: logging.Logger,
    *,
    queue_cache: QueueScanCache | None = None,
    sleep_fn=time.sleep,
) -> tuple[dict[str, Any], list[dict[str, Any]], bool]:
    """执行单轮心跳 + 串行执行回传收到的指令。返回 (heartbeat_resp, executed_summaries, need_quick_refresh)。"""
    snapshot = collect_heartbeat_snapshot(cfg, queue_cache=queue_cache)
    resp = client.post_heartbeat(snapshot)

    commands = resp.get("commands")
    executed: list[dict[str, Any]] = []
    need_quick_refresh = False

    if isinstance(commands, list) and commands:
        for cmd in commands[:5]:
            if not isinstance(cmd, dict):
                continue
            cmd_id = str(cmd.get("id") or "").strip()
            kind = str(cmd.get("kind") or "").strip()
            if not cmd_id:
                continue
            logger.info("收到远程指令 id=%s kind=%s，开始执行", cmd_id, kind)
            status, result, error_text = execute_command(cfg, cmd)
            logger.info("指令执行结束 id=%s kind=%s status=%s", cmd_id, kind, status)
            reported = _report_command_result_with_retry(
                client, cmd_id, status, result, error_text, logger, sleep_fn=sleep_fn
            )
            executed.append(
                {
                    "id": cmd_id,
                    "kind": kind,
                    "status": status,
                    "reported": reported,
                    "errorText": error_text,
                }
            )
            if kind in STATE_CHANGING_COMMANDS and status == "done":
                need_quick_refresh = True

    return resp, executed, need_quick_refresh


def run_daemon(
    cfg: AgentConfig,
    logger: logging.Logger,
    *,
    client: AgentHttpClient | None = None,
    sleep_fn=time.sleep,
) -> int:
    cfg.validate_for_online()
    http_client = client or AgentHttpClient(cfg)
    queue_cache = QueueScanCache()

    stopping = False

    def _handle_stop(signum, _frame):
        nonlocal stopping
        logger.info("收到停止信号 (%s)，准备退出", signum)
        stopping = True

    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_stop)
            except (ValueError, OSError):
                pass

    interval_sec = cfg.heartbeat_interval_sec
    backoff_sec = 5
    logger.info(
        "HmAgent %s 启动（machineId=%s, packRoot=%s, interval=%ds）",
        AGENT_VERSION,
        cfg.machine_id,
        cfg.pack_root or "未探测到",
        interval_sec,
    )

    while not stopping:
        wait_sec = interval_sec
        try:
            resp, executed, quick_refresh = run_once(cfg, http_client, logger, queue_cache=queue_cache, sleep_fn=sleep_fn)
            backoff_sec = 5  # 成功即重置退避
            srv_interval = resp.get("heartbeatIntervalSec")
            if isinstance(srv_interval, int) and 15 <= srv_interval <= 600:
                interval_sec = srv_interval
            group_info = resp.get("group") if isinstance(resp.get("group"), dict) else {}
            logger.info(
                "心跳成功 group=%s cmds=%d next=%ds",
                group_info.get("name") or group_info.get("id") or "-",
                len(executed),
                2 if quick_refresh else interval_sec,
            )
            wait_sec = 2 if quick_refresh else interval_sec
        except AgentAuthError as exc:
            logger.error("机器凭据鉴权失败（%s），请检查或重新签发 Machine Key：%s", exc.code or exc.status, exc)
            wait_sec = min(300, max(interval_sec, backoff_sec * 4))
            backoff_sec = min(60, backoff_sec * 2)
        except AgentTransientError as exc:
            logger.warning("心跳临时失败，将在 %ds 后重连：%s", backoff_sec, exc)
            wait_sec = backoff_sec
            backoff_sec = min(60, backoff_sec * 2)
        except AgentClientError as exc:
            logger.error("心跳请求被服务端拒绝：%s", exc)
            wait_sec = interval_sec
        except Exception as exc:
            logger.exception("主循环捕获未预期异常（已隔离不退出）：%s", redact_line(str(exc), 200))
            wait_sec = min(60, backoff_sec)
            backoff_sec = min(60, backoff_sec * 2)

        # 分段睡眠以便快速响应停止信号
        deadline = time.monotonic() + wait_sec
        while not stopping and time.monotonic() < deadline:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            sleep_fn(min(1.0, remaining))

    logger.info("HmAgent 已安全停止")
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="hm_agent", description="好麦独立剪辑监工（HmAgent）")
    parser.add_argument("--config", help="指定独立配置文件路径（默认 %%LocalAppData%%\\HmAgent\\config.json）")
    parser.add_argument("--once", action="store_true", help="发送单次心跳并处理返回指令后立即退出")
    parser.add_argument("--dry-run", action="store_true", help="仅采集客观事实并打印脱敏 JSON，不发网络请求、不写文件")
    parser.add_argument("--check-running", action="store_true", help="检查目标配置的监工是否正在运行（0=运行中，1=未运行）")
    parser.add_argument("--pack-root", help="临时覆盖受管剪辑包根目录（适用于 --dry-run 或测试）")
    parser.add_argument("--codex-home", help="临时覆盖 Codex 主目录（默认 ~/.codex）")
    parser.add_argument("--hub-dir", help="临时覆盖共享盘中枢目录（仅只读演练或测试）")
    parser.add_argument("--queue-root", action="append", dest="queue_roots", help="临时覆盖共享盘队列根（可多次传入）")
    parser.add_argument("--interval", type=int, help="覆盖心跳间隔秒数（10..600）")
    parser.add_argument("--no-lock", action="store_true", help="跳过单实例互斥锁（仅供测试）")
    parser.add_argument("--verbose", action="store_true", help="同时向 stderr 输出详细日志")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    overrides: dict[str, Any] = {}
    if args.pack_root:
        overrides["packRoot"] = args.pack_root
    if args.codex_home:
        overrides["codexHome"] = args.codex_home
    if args.hub_dir:
        overrides["hubDirOverride"] = args.hub_dir
    if args.queue_roots:
        overrides["queueRootsOverride"] = args.queue_roots
    if args.interval is not None:
        overrides["heartbeatIntervalSec"] = args.interval

    try:
        cfg = load_config(args.config, auto_detect_pack=not bool(args.pack_root), overrides=overrides)
    except Exception as exc:
        print(f"配置加载失败：{exc}", file=sys.stderr)
        return 2

    if args.check_running:
        lock = SingleInstanceLock(cfg.config_path)
        running, pid = lock.is_running()
        print(
            json.dumps(
                {
                    "running": running,
                    "pid": pid,
                    "configPath": str(cfg.config_path),
                    "mutex": lock.mutex_name,
                },
                ensure_ascii=False,
            )
        )
        return 0 if running else 1

    if args.dry_run:
        snapshot = collect_heartbeat_snapshot(cfg)
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
        return 0

    try:
        cfg.validate_for_online()
    except ValueError as exc:
        print(f"配置校验失败：{exc}", file=sys.stderr)
        return 2

    logger = setup_logger(cfg.log_path, verbose=args.verbose or args.once)

    if args.once:
        try:
            client = AgentHttpClient(cfg)
            resp, executed, _ = run_once(cfg, client, logger)
            print(
                json.dumps(
                    {
                        "ok": True,
                        "group": resp.get("group"),
                        "serverTime": resp.get("serverTime"),
                        "heartbeatIntervalSec": resp.get("heartbeatIntervalSec"),
                        "executedCommands": executed,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return 0
        except Exception as exc:
            logger.error("单次心跳失败：%s", exc)
            print(json.dumps({"ok": False, "error": redact_line(str(exc), 240)}, ensure_ascii=False), file=sys.stderr)
            return 1

    lock = None
    if not args.no_lock:
        lock = SingleInstanceLock(cfg.config_path)
        if not lock.acquire():
            logger.warning("检测到已有 HmAgent 实例在运行（%s），本次启动自动退出", cfg.config_path)
            return 0

    try:
        return run_daemon(cfg, logger)
    finally:
        if lock is not None:
            lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
