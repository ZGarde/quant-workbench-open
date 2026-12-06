"""Local state shared by the desktop service and the development workspace."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULES = {
    "backtests": "策略与回测", "watch": "实时盯盘", "commodities": "商品期货产业链",
    "index-options": "期权行情", "radar": "资金流雷达", "paper": "连续模拟账户",
    "account-comparison": "账户走势对比", "data": "数据与接口", "codex": "Codex 协作",
    "reports": "报告中心", "learning": "代码学习", "settings": "设置",
}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_json(path, default=None):
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        json.dump(value, f, ensure_ascii=False, indent=2, allow_nan=False)
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

