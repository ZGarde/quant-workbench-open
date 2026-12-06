"""Assemble an offline Windows x64 distribution from stock Electron and CPython runtimes."""
import argparse
import hashlib
import importlib.metadata as md
import json
import os
from pathlib import Path
import shutil
import sys
import zipfile

from packaging.requirements import Requirement

ROOT = Path(__file__).resolve().parents[1]
SOURCES = ["workbench", "web", "web-src", "guides", "tests", "scripts", "run_desktop.py", "agent_tools.py", "README.md", "LICENSE", "requirements.txt"]
EXCLUDED = {"__pycache__", ".pytest_cache", "node_modules", ".git", "test", "tests", "idlelib", "ensurepip", "site-packages", "tkinter", "turtledemo"}


def copytree(src, dest, skip):
    shutil.copytree(src, dest, dirs_exist_ok=True, ignore=lambda folder,names:[n for n in names if n in skip or n.endswith((".pyc",".pyo"))])


def distributions():
    required = [Requirement(line) for line in (ROOT/"requirements.txt").read_text().splitlines() if line and not line.startswith("#")]
    versions = {}
    while required:
        req = required.pop()
        if req.marker and not req.marker.evaluate():
            continue
        dist = md.distribution(req.name)
        if dist.version not in req.specifier:
            raise RuntimeError(f"{req} requires a matching installed distribution, found {dist.version}")
        key = dist.metadata["Name"].lower()
        if key in versions:
            continue
        versions[key] = dist
        required.extend(Requirement(item) for item in dist.requires or ())
    return versions


def python_runtime(dest):
    import urllib.request
    import tempfile
    endpoint = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
    expected = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"
    cached = ROOT / "build" / "python-embed.zip"
    cached.parent.mkdir(exist_ok=True)
    if not cached.is_file():
        with tempfile.NamedTemporaryFile(dir=cached.parent,delete=False) as f:
            with urllib.request.urlopen(endpoint,timeout=120) as response:
                shutil.copyfileobj(response,f)
        Path(f.name).replace(cached)
    if hashlib.sha256(cached.read_bytes()).hexdigest() != expected:
        raise RuntimeError("Python runtime checksum mismatch")
    with zipfile.ZipFile(cached) as archive:
        archive.extractall(dest)
    (dest/"python312._pth").write_text("python312.zip\n.\nLib/site-packages\n../workstation\nimport site\n",encoding="ascii")

    versions = distributions()
    target = dest/"Lib"/"site-packages"
    for key,dist in versions.items():
        for entry in dist.files or []:
            if entry.is_absolute() or ".." in entry.parts or any(n in ("__pycache__","test","tests") for n in entry.parts) or entry.name in ("direct_url.json","RECORD") or entry.suffix in (".pyc",".pyo"):
                continue
            source = Path(dist.locate_file(entry))
            if not source.is_file():
                raise FileNotFoundError(source)
            out=target / entry
            out.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(source,out)
    return {k:d.version for k,d in versions.items()}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--electron",required=True,type=Path,help="Unpacked official Windows x64 Electron distribution")
    parser.add_argument("--stage",type=Path,required=True,help="New empty build directory")
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    stage=args.stage.resolve()
    if stage.exists() and any(stage.iterdir()):
        parser.error("Use a new or empty staging folder")
    if sys.platform!="win32" or sys.maxsize<2**32 or sys.version_info[:2] != (3,12):
        parser.error("Build with x64 Windows Python")
    stage.mkdir(parents=True,exist_ok=True)
    if not (args.electron/"electron.exe").is_file():
        parser.error("electron.exe missing")
    copytree(args.electron,stage,{"resources"})
    (stage/"electron.exe").rename(stage/"AlphaWorkbench.exe")
    resources=stage/"resources"
    copytree(ROOT/"desktop",resources/"app",{"node_modules"})
    workstation=resources/"workstation"
    workstation.mkdir()
    for name in SOURCES:
        src=ROOT/name
        if src.is_dir():
            copytree(src,workstation/name,{"__pycache__", ".pytest_cache", "node_modules"})
        else:
            shutil.copy2(src,workstation/name)
    copytree(ROOT/"desktop",workstation/"desktop",{"node_modules"})
    deps=python_runtime(resources/"python")
    (stage/"runtime-versions.json").write_text(json.dumps(dict(electron=(stage/"version").read_text().strip(),python="3.12.10 (embedded)",packages=deps),indent=2),encoding="utf-8")
    shutil.copy2(ROOT/"README.md",stage/"README.md")
    (stage/"TryDemo.cmd").write_bytes(b'@echo off\r\nstart "" "%~dp0AlphaWorkbench.exe" --demo\r\n')
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(args.output,"w",zipfile.ZIP_DEFLATED,compresslevel=4) as archive:
        for path in sorted(stage.rglob("*")):
            if path.is_file():
                archive.write(path,Path("AlphaWorkbench")/path.relative_to(stage))
    print(f"{args.output}  {args.output.stat().st_size} bytes  SHA256 {hashlib.file_digest(args.output.open('rb'),'sha256').hexdigest()}")


if __name__=="__main__":
    main()






