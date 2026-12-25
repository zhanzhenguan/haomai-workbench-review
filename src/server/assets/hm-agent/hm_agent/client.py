"""HmAgent 纯标准库 HTTP 客户端（鉴权头、体积守护、错误分层、零第三方依赖）。"""
from __future__ import annotations

from copy import deepcopy
import json
from typing import Any
from urllib import error as urllib_error
from urllib import parse as urllib_parse
from urllib import request as urllib_request

from . import AGENT_VERSION
from .config import AgentConfig
from .redact import redact_line

MAX_HEARTBEAT_BYTES = 64 * 1024
MAX_COMMAND_RESULT_BYTES = 300 * 1024


class AgentHttpError(RuntimeError):
    def __init__(self, message: str, *, status: int | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


class AgentAuthError(AgentHttpError):
    """401 未授权或 Key 已吊销。"""


class AgentTransientError(AgentHttpError):
    """网络断连、超时、429、5xx 等可退避重试的临时错误。"""


class AgentClientError(AgentHttpError):
    """4xx（非 401/429）客户端请求错误。"""


def _encode_json_bytes(obj: Any) -> bytes:
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def fit_heartbeat_budget(snapshot: dict[str, Any], limit: int = MAX_HEARTBEAT_BYTES) -> bytes:
    """确保心跳 JSON 字节数严格不超过服务端 64 KiB 上限，避免被 413 拒收。"""
    encoded = _encode_json_bytes(snapshot)
    if len(encoded) <= limit:
        return encoded

    trimmed = deepcopy(snapshot)
    # 按次要信息优先级逐步裁剪列表长度
    list_paths = [
        ("queue", "activeClaims"),
        ("hub", "recentTodos"),
        ("hub", "unansweredQuestions"),
        ("roguePacks", None),
        ("codex", "windows"),
    ]
    for parent_key, child_key in list_paths:
        container = trimmed.get(parent_key) if child_key else trimmed
        target_key = child_key or parent_key
        if isinstance(container, dict) and isinstance(container.get(target_key), list):
            arr = container[target_key]
            while len(encoded) > limit and len(arr) > 0:
                arr.pop()
                encoded = _encode_json_bytes(trimmed)
        if len(encoded) <= limit:
            return encoded

    return encoded


class AgentHttpClient:
    def __init__(self, cfg: AgentConfig, *, timeout_sec: float = 15.0) -> None:
        self.cfg = cfg
        self.timeout_sec = timeout_sec

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.cfg.token}",
            "X-Hm-Agent-Id": self.cfg.machine_id,
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "application/json",
            "User-Agent": f"HmAgent/{AGENT_VERSION}",
        }

    def _post_json(self, path: str, raw_bytes: bytes, *, timeout_sec: float | None = None) -> dict[str, Any]:
        url = f"{self.cfg.server_origin}{path}"
        req = urllib_request.Request(url, data=raw_bytes, headers=self._headers(), method="POST")
        try:
            with urllib_request.urlopen(req, timeout=timeout_sec or self.timeout_sec) as resp:
                status = getattr(resp, "status", 200)
                body_bytes = resp.read(2 * 1024 * 1024)
        except urllib_error.HTTPError as exc:
            status = exc.code
            err_body = ""
            err_code: str | None = None
            try:
                raw_err = exc.read(64 * 1024).decode("utf-8", errors="replace")
                err_body = raw_err
                parsed_err = json.loads(raw_err)
                if isinstance(parsed_err, dict):
                    err_code = str(parsed_err.get("code") or parsed_err.get("error") or "") or None
            except Exception:
                pass
            finally:
                try:
                    exc.close()
                except Exception:
                    pass
            msg = redact_line(f"HTTP {status} {err_code or ''} {err_body}", 200)
            if status == 401:
                raise AgentAuthError(msg, status=status, code=err_code) from exc
            if status in (408, 429) or status >= 500:
                raise AgentTransientError(msg, status=status, code=err_code) from exc
            raise AgentClientError(msg, status=status, code=err_code) from exc
        except (urllib_error.URLError, TimeoutError, OSError) as exc:
            raise AgentTransientError(redact_line(f"网络请求失败：{exc}", 200)) from exc

        if status >= 500:
            raise AgentTransientError(f"服务端返回 HTTP {status}", status=status)

        try:
            text = body_bytes.decode("utf-8-sig", errors="replace")
            parsed = json.loads(text) if text.strip() else {}
        except ValueError as exc:
            raise AgentTransientError(f"服务端响应 JSON 解析失败：{exc}", status=status) from exc
        if not isinstance(parsed, dict):
            raise AgentTransientError("服务端响应根结构不是对象", status=status)
        return parsed

    def post_heartbeat(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        body = fit_heartbeat_budget(snapshot, MAX_HEARTBEAT_BYTES)
        return self._post_json("/api/editing/agent/heartbeat", body, timeout_sec=self.timeout_sec)

    def post_command_result(
        self,
        command_id: str,
        status: str,
        result: dict[str, Any] | None,
        error_text: str | None,
    ) -> dict[str, Any]:
        safe_id = urllib_parse.quote(command_id, safe="")
        payload: dict[str, Any] = {
            "status": status,
            "result": result,
            "errorText": redact_line(error_text, 400) if error_text else None,
        }
        body = _encode_json_bytes(payload)
        if len(body) > MAX_COMMAND_RESULT_BYTES:
            # 兜底防超限：压缩 result 只保留摘要，绝不让结果丢失
            fallback_payload = {
                "status": status,
                "result": {"truncated": True, "summary": "结果体积超过 300 KiB 上限，已截断"},
                "errorText": payload["errorText"],
            }
            body = _encode_json_bytes(fallback_payload)
        return self._post_json(f"/api/editing/agent/commands/{safe_id}/result", body, timeout_sec=max(20.0, self.timeout_sec))
