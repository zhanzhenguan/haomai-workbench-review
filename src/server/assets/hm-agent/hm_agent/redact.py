"""严格凭据与口播正文脱敏（参考 D:\\HmDist\\src\\app\\pipeline\\hm_report.py 并针对监工加固）。"""
from __future__ import annotations

import re
from typing import Any

# 凭据、Cookie、JWT、带密 URL、签名 URL 参数等敏感模式
SENSITIVE_LINE_RE = re.compile(
    r"(?i)"
    r"(?:\b(?:authorization|cookie|set-cookie|password|passwd|secret|api[-_ ]?key|"
    r"(?:access|refresh|auth|bearer|session|id)[-_ ]?token|token|credential|x-api-key)\b\s*[:=]"
    r"|\bbearer\s+[a-z0-9._~+/=-]{8,}"
    r"|\bhma_[0-9a-f]{32,}\b"
    r"|\b(?:sk|rk|ghp|gho|ghu|ghs|github_pat|xox[baprs]|AIza)[-_]?[a-z0-9_-]{10,}"
    r"|[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{12,}"
    r"|密码\s*[:：=]|验证码\s*[:：=]|钥匙\s*[:：=]|密钥\s*[:：=]|口令\s*[:：=]|令牌"
    r"|://[^/\s:@]+:[^@\s]+@"
    r"|[?&](?:x-signature|x-amz-signature|x-cos-signature|q-signature|q-ak|q-sign-time|"
    r"sig|signature|access_token|token|auth|api_key|apikey|key)=[^&\s\"'<>]+)"
)

# 行内特定凭据模式（可用于局部脱敏，如在需要保留上下文的场景或双重清理）
SENSITIVE_INLINE_PATTERNS = (
    re.compile(r"(?i)\bhma_[0-9a-f]{32,}\b"),
    re.compile(r"(?i)\b(?:sk|rk|ghp|gho|ghu|ghs|github_pat|xox[baprs]|AIza)[-_]?[a-z0-9_-]{10,}"),
    re.compile(r"[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{12,}"),
    re.compile(r"(?i)(https?://)([^/\s:@]+):([^@\s]+)@"),
    re.compile(
        r"(?i)([?&](?:x-signature|x-amz-signature|x-cos-signature|q-signature|q-ak|"
        r"q-sign-time|sig|signature|access_token|token|auth|api_key|apikey|key)=)[^&\s\"'<>]+"
    ),
    re.compile(r"(?i)(bearer\s+)[a-z0-9._~+/=-]{8,}"),
)

# 参考 hm_report.py 的 LONG_VALUE：含字母和数字的 24+ 字符长串（放行标准 UUID 与带 .N 后缀的 taskId）
UUID_OR_TASK_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:\.\d{1,2})?$"
)
LONG_VALUE_RE = re.compile(
    r"(?<![a-zA-Z0-9])(?=[a-zA-Z0-9_+/-]{24,}(?:=|\b))"
    r"(?=[a-zA-Z0-9_+/-]*[a-zA-Z])(?=[a-zA-Z0-9_+/-]*[0-9])"
    r"[a-zA-Z0-9_+/-]{24,}=*"
)

# JSON 键名黑名单：凭据键与完整口播正文/字幕/提示词键
SENSITIVE_KEY_RE = re.compile(
    r"(?i)(?:authorization|cookie|password|passwd|secret|api[-_ ]?key|"
    r"token|credential|authHeader|signature|signedUrl|presigned)"
)
CONTENT_BODY_KEY_RE = re.compile(
    r"(?i)^(?:agenda|captions|captionDisplayUnits|documentClauseText|transcript|"
    r"prompt|messages|environment|spokenText|fullScript|scriptText|oralCopy|"
    r"copyText|copyDocx|rawCopy|narration|subtitleText|subtitles|headers|cookies)$"
)


def _replace_long_value(match: re.Match[str]) -> str:
    token = match.group(0)
    # 放行纯路径中段或标准 UUID / 任务号
    if "/" in token:
        parts = [p for p in token.split("/") if p]
        if all(len(p) < 24 or UUID_OR_TASK_RE.fullmatch(p) for p in parts):
            return token
    if UUID_OR_TASK_RE.fullmatch(token):
        return token
    return "[已略]"


def redact_single_line(line: str) -> str:
    """对单行文本做严格脱敏，敏感凭据整行遮盖，长随机值局部遮盖。"""
    if not line:
        return ""
    if SENSITIVE_LINE_RE.search(line):
        return "[敏感行已略]"
    # 兜底：哪怕未命中关键词，检查敏感词独立出现（兼容 hm_report.py 口径）
    if re.search(r"(?i)\b(?:authorization|cookie|password|passwd|secret|api[-_ ]?key|credential)\b", line):
        return "[敏感行已略]"
    if any(word in line for word in ("密码", "验证码", "钥匙", "密钥", "口令", "令牌")):
        return "[敏感行已略]"
    cleaned = LONG_VALUE_RE.sub(_replace_long_value, line)
    return cleaned


def redact_text(text: str | None, max_len: int | None = None) -> str:
    """多行文本脱敏，保持行结构，可选总长度截断。"""
    if not isinstance(text, str):
        return "" if text is None else str(text)
    out_lines = [redact_single_line(line) for line in text.splitlines()]
    result = "\n".join(out_lines)
    if max_len is not None and max_len > 0 and len(result) > max_len:
        return result[: max(1, max_len - 1)] + "…"
    return result


def redact_line(text: str | None, max_len: int = 240) -> str:
    """压平为单行、执行严格脱敏并按长度上限截断。"""
    if not isinstance(text, str):
        return ""
    compact = " ".join(text.split())
    if not compact:
        return ""
    cleaned = redact_single_line(compact)
    if max_len > 0 and len(cleaned) > max_len:
        return cleaned[: max(1, max_len - 1)] + "…"
    return cleaned


def redact_inline_preserve_context(text: str, max_len: int = 1000) -> str:
    """用于管理员回复等需保留正常业务文字、同时剥除任何意外粘贴的凭据/签名 URL 的场景。"""
    if not isinstance(text, str):
        return ""
    cleaned = " ".join(text.split())
    for idx, pattern in enumerate(SENSITIVE_INLINE_PATTERNS):
        if idx == 3:
            cleaned = pattern.sub(r"\1[已略]@", cleaned)
        elif idx in (4, 5):
            cleaned = pattern.sub(r"\1[已略]", cleaned)
        else:
            cleaned = pattern.sub("[已略]", cleaned)
    cleaned = re.sub(
        r"(?i)(\b(?:authorization|cookie|password|passwd|secret|api[-_ ]?key|token)\s*[:=]\s*)[^\s,;\"']+",
        r"\1[已略]",
        cleaned,
    )
    if max_len > 0 and len(cleaned) > max_len:
        return cleaned[: max(1, max_len - 1)] + "…"
    return cleaned


def is_sensitive_key(key: str) -> bool:
    return bool(SENSITIVE_KEY_RE.search(key) or CONTENT_BODY_KEY_RE.fullmatch(key))


def redact_data(value: Any, *, max_str_len: int = 400, max_depth: int = 8) -> Any:
    """递归脱敏 JSON 兼容数据结构：删除凭据键与口播正文键，脱敏全部字符串值。"""
    if max_depth <= 0:
        return "[嵌套已略]"
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for k, v in value.items():
            key_str = str(k)
            if is_sensitive_key(key_str):
                continue
            result[key_str] = redact_data(v, max_str_len=max_str_len, max_depth=max_depth - 1)
        return result
    if isinstance(value, list):
        return [redact_data(item, max_str_len=max_str_len, max_depth=max_depth - 1) for item in value]
    if isinstance(value, str):
        return redact_text(value, max_len=max_str_len)
    return value
