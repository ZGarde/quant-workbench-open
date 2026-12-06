"""Build source, static and optional Windows x64 archives from explicit public files."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
WEB = """index.html preview.css modules.css market.css paper.css
strategy-kit.js parser.js engine.js market.js market-ui.js paper.js paper-ui.js modules.js preview.js
examples/stocks.csv examples/stock-append/stocks.csv examples/commodities.csv examples/options.csv examples/ticks.csv
examples/low-volatility.json README.md AGENTS.md LICENSE""".split()
SRC = WEB + """agent.cjs server.cjs start.cmd start.ps1 stop.cmd stop.ps1 paper-service.cjs feeds/README.md
engine.test.cjs market.test.cjs paper.test.cjs paper-service.test.cjs parser.test.cjs strategy-kit.test.cjs package_release.py .gitignore .gitattributes""".split()
NODE_SHA = "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237"
DEMO = {"cash":100000,"lookback":20,"topN":5,"intervalWeeks":2}

def bundle(name, files, runtime=None, license_file=None):
    out = ROOT / "dist" / name
    out.parent.mkdir(exist_ok=True)
    with ZipFile(out.with_suffix(".tmp"), "w", ZIP_DEFLATED, compresslevel=6) as archive:
        for file in files:
            archive.write(ROOT / file, file)
        archive.writestr("strategy-proposal.json", json.dumps(DEMO, indent=2) + "\n")
        if runtime:
            if hashlib.file_digest(runtime.open("rb"), "sha256").hexdigest() != NODE_SHA:
                raise ValueError("Expected the official Windows x64 Node.js v24.19.0 binary")
            if not license_file or "Node.js contributors" not in license_file.read_text(encoding="utf-8"):
                raise ValueError("Provide the matching upstream Node.js LICENSE")
            archive.write(runtime, "runtime/node.exe")
            archive.write(license_file, "runtime/LICENSE.txt")
    out.with_suffix(".tmp").replace(out)
    return out

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--node", type=Path)
    parser.add_argument("--node-license", type=Path)
    args = parser.parse_args()
    outputs = [bundle("quant-workbench-open-source.zip", SRC), bundle("quant-workbench-open-site.zip", WEB)]
    if args.node:
        outputs.append(bundle("quant-workbench-open-windows-x64.zip", SRC, args.node, args.node_license))
    rows=[]
    for out in outputs:
        with out.open("rb") as stream:
            rows.append(f"{hashlib.file_digest(stream,'sha256').hexdigest()}  {out.name}")
    (ROOT / "dist/SHA256SUMS.txt").write_text("\n".join(rows)+"\n", encoding="utf-8")
    print("\n".join(rows))
