"""HmAgent 顶层启动入口（兼容嵌入式 Python ._pth 忽略 PYTHONPATH 的场景）。"""
from __future__ import annotations

from pathlib import Path
import sys

ROOT = str(Path(__file__).resolve().parent)
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from hm_agent.runner import main

if __name__ == "__main__":
    raise SystemExit(main())
