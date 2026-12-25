"""支持 `python -m hm_agent` 直接启动。"""
from __future__ import annotations

from .runner import main

if __name__ == "__main__":
    raise SystemExit(main())
