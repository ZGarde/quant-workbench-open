"""Create an editable public source checkout when a user requests an application fix."""
from pathlib import Path
from threading import Lock
import shutil
from .common import ROOT

checkout_lock = Lock()


def development_checkout(state):
    dest = state / "development" / "workstation"
    with checkout_lock:
        dest.mkdir(parents=True, exist_ok=True)
        for name in ("workbench","web","web-src","desktop","guides","tests","scripts","agent_tools.py","run_desktop.py","requirements.txt","LICENSE","README.md"):
            origin = ROOT / name
            files = origin.rglob("*") if origin.is_dir() else (origin,)
            for source in files:
                if not source.is_file():
                    continue
                rel=source.relative_to(ROOT)
                if any(part in {"__pycache__",".pytest_cache","node_modules"} for part in rel.parts) or source.suffix in {".pyc",".log"}:
                    continue
                target=dest / rel
                if not target.exists():
                    target.parent.mkdir(parents=True,exist_ok=True)
                    shutil.copyfile(source,target)
    return dest


