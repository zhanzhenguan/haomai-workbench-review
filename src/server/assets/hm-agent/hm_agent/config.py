"""HmAgent 独立本机配置读写与自动探测（优先 %LocalAppData%\\HmAgent，绝不把凭据写进剪辑包目录）。"""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import tempfile
from typing import Any

MACHINE_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{1,120}$")
TOKEN_RE = re.compile(r"^hma_[0-9a-f]{64}$")
DEFAULT_PACK_CANDIDATES = (
    Path(r"D:\HmEdit"),
    Path(r"C:\HmEdit"),
    Path(r"E:\HmEdit"),
)
DEFAULT_PACK_SCAN_ROOTS = (
    Path("D:\\"),
    Path("E:\\"),
    Path("C:\\"),
)


def local_config_path() -> Path:
    """推荐的零提权本机配置路径：Windows 为 %LocalAppData%\\HmAgent\\config.json。"""
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(local_app) / "HmAgent" / "config.json"
    return Path.home() / ".config" / "hm-agent" / "config.json"


def legacy_programdata_config_path() -> Path:
    """兼容旧版 %ProgramData%\\HmAgent\\config.json 路径。"""
    if os.name == "nt":
        program_data = os.environ.get("ProgramData") or r"C:\ProgramData"
        return Path(program_data) / "HmAgent" / "config.json"
    return Path.home() / ".config" / "hm-agent" / "config.json"


def default_config_path() -> Path:
    """默认本机独立配置路径：优先 %LocalAppData%\\HmAgent\\config.json。"""
    return local_config_path()


def resolve_default_config_path() -> Path:
    """解析默认配置文件：优先 %LocalAppData%\\HmAgent\\config.json，缺失时兼容回退旧 ProgramData 路径。"""
    primary = local_config_path()
    if primary.is_file():
        return primary
    legacy = legacy_programdata_config_path()
    if legacy != primary and legacy.is_file():
        return legacy
    return primary


def is_default_config_path(path: Path) -> bool:
    norm = os.path.normcase(os.path.abspath(str(path)))
    for candidate in (local_config_path(), legacy_programdata_config_path()):
        if norm == os.path.normcase(os.path.abspath(str(candidate))):
            return True
    return False


def default_codex_home() -> Path:
    """默认 Codex 主目录：优先 CODEX_HOME 环境变量，其次 ~/.codex。"""
    env_home = os.environ.get("CODEX_HOME")
    if env_home and env_home.strip():
        return Path(env_home.strip())
    return Path.home() / ".codex"


def _has_group_config(path: Path) -> bool:
    try:
        return path.is_dir() and (path / "config" / "group.json").is_file()
    except OSError:
        return False


def _looks_like_pack_root(path: Path) -> bool:
    try:
        if not path.is_dir():
            return False
        return (
            (path / "config" / "group.json").is_file()
            or (path / "app" / "VERSION").is_file()
            or (path / "outbox").is_dir()
        )
    except OSError:
        return False


def detect_pack_root(
    candidates: tuple[Path, ...] = DEFAULT_PACK_CANDIDATES,
    *,
    scan_roots: tuple[Path, ...] | list[Path] | None = None,
) -> str | None:
    """自动探测受管剪辑包目录：
    1. 优先固定标准目录（D:\\HmEdit、C:\\HmEdit、E:\\HmEdit）中存在 config\\group.json 的目录；
    2. 其次扫描 D:\\HmEdit*、E:\\HmEdit*、C:\\HmEdit* 中含 config\\group.json 的目录，若恰好找到 1 个则自动选用；
    3. 最后回退标准目录中存在 app\\VERSION 或 outbox 的目录。
    """
    for candidate in candidates:
        if _has_group_config(candidate):
            return str(candidate)

    roots = DEFAULT_PACK_SCAN_ROOTS if scan_roots is None else tuple(scan_roots)
    matched_with_group: list[Path] = []
    seen: set[str] = set()
    for root in roots:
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
                        cand = Path(entry.path)
                        key = os.path.normcase(os.path.abspath(str(cand)))
                        if key in seen:
                            continue
                        seen.add(key)
                        if _has_group_config(cand):
                            matched_with_group.append(cand)
                    except OSError:
                        continue
        except OSError:
            continue

    if len(matched_with_group) == 1:
        return str(matched_with_group[0])

    for candidate in candidates:
        if _looks_like_pack_root(candidate):
            return str(candidate)
    return None


def sanitize_machine_id(raw: str | None) -> str:
    """规范化 machineId，保证满足 ^[a-zA-Z0-9._-]{1,120}$。"""
    text = (raw or "").strip()
    if text and MACHINE_ID_RE.fullmatch(text):
        return text
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", text).strip(".-_")
    if cleaned and MACHINE_ID_RE.fullmatch(cleaned):
        return cleaned[:120]
    host = socket.gethostname() or os.environ.get("COMPUTERNAME") or "win-pc"
    host_clean = re.sub(r"[^a-zA-Z0-9._-]+", "-", host).strip(".-_").lower()
    if host_clean and MACHINE_ID_RE.fullmatch(f"win-{host_clean}"[:120]):
        return f"win-{host_clean}"[:120]
    digest = hashlib.sha256(host.encode("utf-8", errors="ignore")).hexdigest()[:12]
    return f"win-{digest}"


def normalize_server_origin(origin: str) -> str:
    value = (origin or "").strip().rstrip("/")
    if not value:
        return ""
    if not re.match(r"^https?://", value, re.IGNORECASE):
        raise ValueError("serverOrigin 必须以 http:// 或 https:// 开头")
    return value


def _is_inside_directory(target: Path, parent: Path) -> bool:
    try:
        target_res = target.resolve(strict=False)
        parent_res = parent.resolve(strict=False)
        return target_res == parent_res or target_res.is_relative_to(parent_res)
    except (OSError, ValueError):
        t_norm = os.path.normcase(os.path.abspath(str(target)))
        p_norm = os.path.normcase(os.path.abspath(str(parent))).rstrip("\\/") + os.sep
        return t_norm == p_norm.rstrip("\\/") or t_norm.startswith(p_norm)


def ensure_config_outside_pack(config_path: Path, pack_root: str | None) -> None:
    """强制红线：绝不把 Machine Key 配置写进剪辑包目录。"""
    if not pack_root:
        return
    if _is_inside_directory(config_path, Path(pack_root)):
        raise ValueError(f"安全红线：禁止将监工配置文件写入剪辑包目录内 ({config_path})")


@dataclass
class AgentConfig:
    server_origin: str = ""
    token: str = ""
    machine_id: str = ""
    pack_root: str | None = None
    codex_home: str = ""
    heartbeat_interval_sec: int = 60
    config_path: Path = field(default_factory=default_config_path)
    log_path: Path | None = None
    group_id: str | None = None
    group_name: str | None = None
    managed_by_haomai: bool | None = None
    hub_dir_override: str | None = None
    queue_roots_override: list[str] | None = None
    rogue_scan_roots: list[str] | None = None
    codex_cli_override: str | None = None

    def __post_init__(self) -> None:
        self.server_origin = normalize_server_origin(self.server_origin) if self.server_origin else ""
        self.token = (self.token or "").strip()
        self.machine_id = sanitize_machine_id(self.machine_id)
        if self.pack_root is not None:
            stripped = str(self.pack_root).strip()
            self.pack_root = stripped or None
        if not self.codex_home or not str(self.codex_home).strip():
            self.codex_home = str(default_codex_home())
        else:
            self.codex_home = str(self.codex_home).strip()
        try:
            interval = int(self.heartbeat_interval_sec)
        except (TypeError, ValueError):
            interval = 60
        self.heartbeat_interval_sec = max(10, min(600, interval))
        if not isinstance(self.config_path, Path):
            self.config_path = Path(self.config_path)
        if self.log_path is None:
            self.log_path = self.config_path.parent / "agent.log"
        elif not isinstance(self.log_path, Path):
            self.log_path = Path(self.log_path)
        if self.group_id is not None:
            self.group_id = str(self.group_id).strip() or None
        if self.group_name is not None:
            self.group_name = str(self.group_name).strip() or None

    @property
    def pack_path(self) -> Path | None:
        return Path(self.pack_root) if self.pack_root else None

    @property
    def codex_path(self) -> Path:
        return Path(self.codex_home)

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "schemaVersion": 1,
            "serverOrigin": self.server_origin,
            "token": self.token,
            "machineId": self.machine_id,
            "packRoot": self.pack_root,
            "codexHome": self.codex_home,
            "heartbeatIntervalSec": self.heartbeat_interval_sec,
        }
        if self.group_id is not None:
            data["groupId"] = self.group_id
        if self.group_name is not None:
            data["groupName"] = self.group_name
        if self.managed_by_haomai is not None:
            data["managedByHaomai"] = bool(self.managed_by_haomai)
        if self.hub_dir_override:
            data["hubDirOverride"] = self.hub_dir_override
        if self.queue_roots_override:
            data["queueRootsOverride"] = list(self.queue_roots_override)
        return data

    def validate_for_online(self) -> None:
        if not self.server_origin:
            raise ValueError("配置缺少 serverOrigin")
        if not self.token:
            raise ValueError("配置缺少 token")
        if not TOKEN_RE.fullmatch(self.token):
            raise ValueError("配置 token 格式不合法（应为 hma_<64位小写hex>）")
        if not MACHINE_ID_RE.fullmatch(self.machine_id):
            raise ValueError("配置 machineId 格式不合法（仅允许 1~120 位 [a-zA-Z0-9._-]）")


def load_config(
    config_path: str | Path | None = None,
    *,
    auto_detect_pack: bool = True,
    overrides: dict[str, Any] | None = None,
) -> AgentConfig:
    """加载本机配置文件；未指定路径时优先 %LocalAppData%\\HmAgent\\config.json 并兼容回退 ProgramData 旧路径。"""
    path = Path(config_path) if config_path else resolve_default_config_path()
    raw: dict[str, Any] = {}
    if path.is_file():
        loaded = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(loaded, dict):
            raise ValueError(f"配置文件格式错误（应为 JSON 对象）：{path}")
        raw = loaded

    merged = dict(raw)
    if overrides:
        for key, value in overrides.items():
            if value is not None:
                merged[key] = value

    pack_root = merged.get("packRoot")
    if (not isinstance(pack_root, str) or not pack_root.strip()) and auto_detect_pack:
        pack_root = detect_pack_root()

    raw_queue_override = merged.get("queueRootsOverride")
    queue_override: list[str] | None = None
    if isinstance(raw_queue_override, list):
        queue_override = [str(item).strip() for item in raw_queue_override if str(item).strip()] or None

    raw_scan_roots = merged.get("rogueScanRoots")
    scan_roots: list[str] | None = None
    if isinstance(raw_scan_roots, list):
        scan_roots = [str(item).strip() for item in raw_scan_roots if str(item).strip()]

    log_override = merged.get("logPath")
    log_path = Path(log_override) if isinstance(log_override, str) and log_override.strip() else None

    managed = merged.get("managedByHaomai") if isinstance(merged.get("managedByHaomai"), bool) else None

    return AgentConfig(
        server_origin=str(merged.get("serverOrigin") or ""),
        token=str(merged.get("token") or ""),
        machine_id=str(merged.get("machineId") or ""),
        pack_root=pack_root if isinstance(pack_root, str) and pack_root.strip() else None,
        codex_home=str(merged.get("codexHome") or "") or str(default_codex_home()),
        heartbeat_interval_sec=merged.get("heartbeatIntervalSec", 60),
        config_path=path,
        log_path=log_path,
        group_id=str(merged["groupId"]).strip() if merged.get("groupId") is not None and str(merged.get("groupId")).strip() else None,
        group_name=str(merged["groupName"]).strip() if merged.get("groupName") is not None and str(merged.get("groupName")).strip() else None,
        managed_by_haomai=managed,
        hub_dir_override=str(merged["hubDirOverride"]).strip()
        if isinstance(merged.get("hubDirOverride"), str) and merged["hubDirOverride"].strip()
        else None,
        queue_roots_override=queue_override,
        rogue_scan_roots=scan_roots,
        codex_cli_override=str(merged["codexCliOverride"]).strip()
        if isinstance(merged.get("codexCliOverride"), str) and merged["codexCliOverride"].strip()
        else None,
    )


def save_config(cfg: AgentConfig, config_path: str | Path | None = None) -> Path:
    """原子保存本机配置，拒绝写入剪辑包目录内。"""
    target = Path(config_path) if config_path else cfg.config_path
    ensure_config_outside_pack(target, cfg.pack_root)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(cfg.to_dict(), ensure_ascii=False, indent=2) + "\n"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=".config-",
            suffix=".tmp",
            delete=False,
        ) as stream:
            tmp_path = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
    return target
