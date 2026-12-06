"""Persist development briefs and verifiable receipts in the user's own workspace."""
from pathlib import Path
import json
import sys
import re
import shutil
from urllib.parse import quote, urlencode
from uuid import uuid4
from threading import RLock

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from .common import ROOT, MODULES, load_json, now, save_json, sha


def register(app, state):
    from .research import list_strategies, get_report, get_strategy, digest, code_digest
    from .provider_db import connect

    project = state / "strategies"
    briefs = project / "requests"
    receipts = state / "deliveries"
    for folder in (briefs, receipts):
        folder.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "guides" / "AGENTS.md", project / "AGENTS.md")
    lock = RLock()

    def record(folder, ident):
        if not re.fullmatch("[a-f0-9]{32}", ident):
            raise HTTPException(404, "记录编号无效")
        path = folder / (ident + ".json")
        if not path.is_file():
            raise HTTPException(404, "没有这条记录")
        return path

    def required_text(data, key, limit):
        value = data.get(key)
        if not isinstance(value, str) or not value.strip() or len(value) > limit:
            raise HTTPException(422, f"{key} 内容为空或过长")
        return value.strip()

    @app.get("/api/workbench/codex/mcp-config")
    def agent_config():
        return {"mcpServers":{"alpha_workbench":{"command":sys.executable,"args":["-X","utf8", str(ROOT/"agent_tools.py"),"--project",str(project)]}}}

    @app.get("/api/workbench/codex/options")
    def options():
        from collections import Counter
        from .universe import local_directory
        pool = local_directory(state)
        counts = Counter(sector for symbol,sector in pool if sector)
        sectors = [{"name":item,"count":n} for item,n in sorted(counts.items())]
        count = len(pool)
        return dict(industries=sectors, all_shsz_count=count, strategies=list_strategies(state),
                    bug_modules=[dict(id=k, name=v) for k,v in MODULES.items()])

    @app.get("/api/workbench/codex/desktop-handoff")
    def latest():
        latest_path = max(briefs.glob("*.json"), key=lambda p:p.stat().st_mtime_ns, default=None)
        return load_json(latest_path) if latest_path else None

    @app.get("/api/workbench/codex/desktop-handoff/{ident}")
    def get_brief(ident: str):
        return load_json(record(briefs, ident))

    @app.post("/api/workbench/codex/desktop-handoff")
    def handoff(data: dict, request: Request):
        title = required_text(data, "title", 150)
        instructions = required_text(data, "instructions", 12000)
        mode = data.get("mode","new_strategy")
        if mode not in {"new_strategy","existing_strategy","bugfix"}:
            raise HTTPException(422, "未知的协作模式")
        ident = uuid4().hex
        request_path = briefs / (ident + ".md")
        config = {k:data[k] for k in ("mode","industry","symbols","title","bug_module","universe_mode","instructions","source_strategy_id") if k in data}
        from .universe import resolve_scope
        try:
            scope = resolve_scope(state,config,get_strategy)
        except ValueError as exc:
            raise HTTPException(422,str(exc)) from exc
        if scope is not None:
            pool_path = briefs / (ident + ".universe")
            save_json(pool_path,scope)
            config["universe_file"] = pool_path.name
        filters = json.dumps({k:v for k,v in config.items() if k not in ("instructions","title")}, ensure_ascii=False, indent=2)
        request_path.write_text(f"# {title}\n\n{instructions}\n\n## 任务设置\n\n{filters}\n\n交付编号 request_id 为 {ident}。开发与验证流程见上一级 AGENTS.md。\n", encoding="utf-8")
        workspace = project
        if mode == "bugfix":
            from .checkout import development_checkout
            editable = development_checkout(state)
            with request_path.open("a",encoding="utf-8") as brief:
                brief.write(f"\n## 软件源码\n\n独立可编辑源码在 {editable}。在这个目录内修复和测试，用 run_desktop.py --state 新目录 启动验证。保留用户平时运行的软件和数据。\n")
            workspace = editable
            (workspace / "requests").mkdir(exist_ok=True)
            shutil.copyfile(request_path, workspace / "requests" / request_path.name)
            if not (workspace / "AGENTS.md").is_file():
                (workspace / "AGENTS.md").write_text("请先阅读 requests 中指定的修复任务，测试请使用新的用户目录。交付时在原策略工作区 connection.json 所指向的服务登记。\n策略工作区："+str(project),encoding="utf-8")
        prompt = f"请在此项目内开发「{title}」。先阅读 AGENTS.md 与 requests/{ident}.md，按其中要求写策略或修复、验证、登记交付。\n\n{instructions}"
        def link(p):
            return "codex://new?" + urlencode({"path":str(workspace), "prompt":p}, quote_via=quote)
        if len(link(prompt)) > 7000:
            prompt = prompt.split("\n\n",1)[0]
        result = dict(id=ident,title=title,project_path=str(workspace),created_at=now(),request_path=str(request_path),
                      config=config,prompt=prompt,url=link(prompt))
        save_json(briefs / (ident+".json"), result)
        return result

    def check_artifacts(receipt):
        for index, artifact in enumerate(receipt["artifacts"]):
            path = Path(artifact["absolute_path"])
            artifact["valid"] = path.is_file() and sha(path) == artifact["sha256"]
            artifact["url"] = f"/api/workbench/codex/deliveries/{receipt['id']}/artifacts/{index}"
        receipt["artifacts_valid"] = all(a["valid"] for a in receipt["artifacts"])
        if not receipt["artifacts_valid"]:
            receipt["validation"]["code_status"] = "partial"
            receipt["validation"]["backtest_status"] = "partial"
            receipt["warnings"] = ["本地文件已变化，请重新运行并登记交付。"]
            if receipt.get("strategy_id"):
                receipt["integration"] = {"status":"registered_unavailable"}
        return receipt

    @app.get("/api/workbench/codex/deliveries/summary")
    def summary():
        rows = [load_json(p) for p in receipts.glob("*.json")]
        return {"total_count":len(rows), "unread_count":sum(not r["read"] for r in rows)}

    @app.get("/api/workbench/codex/deliveries")
    def inbox():
        rows = sorted((check_artifacts(load_json(p)) for p in receipts.glob("*.json")),key=lambda r:r["created_at"], reverse=True)
        return dict(total_count=len(rows), unread_count=sum(not r["read"] for r in rows), deliveries=rows)

    @app.get("/api/workbench/codex/deliveries/{ident}")
    def receipt(ident: str):
        return check_artifacts(load_json(record(receipts, ident)))

    @app.post("/api/workbench/codex/deliveries")
    def deliver(data: dict):
        title = required_text(data,"title",150)
        brief_id = data.get("request_id")
        if brief_id:
            record(briefs, str(brief_id))
        sid = str(data.get("strategy_id") or "")
        rid = str(data.get("report_id") or "")
        artifacts = []
        def attach(path, kind, label):
            artifacts.append(dict(kind=kind,label=label,absolute_path=str(path),sha256=sha(path)))
        if sid:
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",sid):
                raise HTTPException(422,"策略编号无效")
            manifest = project / (sid + ".json")
            if not manifest.is_file() or manifest.resolve().parent != project:
                raise HTTPException(422,"本机未找到交付的策略")
            specification = load_json(manifest)
            attach(manifest, "source", "策略定义")
            signal = specification.get("signal",{})
            if signal.get("kind") == "python":
                source = (project / signal["file"]).resolve()
                if source.parent != project or not source.is_file() or source.suffix != ".py":
                    raise HTTPException(422,"未找到本机 Python 策略")
                attach(source,"code","Python 策略源码")
        files = data.get("files", [])
        if not isinstance(files,list) or len(files)>30:
            raise HTTPException(422,"交付附件须为文件列表")
        for file in files:
            if not isinstance(file,dict) or not isinstance(file.get("path"),str):
                raise HTTPException(422,"请提供相对文件路径")
            folder = (project / "artifacts" if file.get("root","artifacts") == "artifacts" else state / "development" / "workstation").resolve()
            path = (folder / file["path"]).resolve()
            if not path.is_relative_to(folder) or not path.is_file() or path.suffix.lower() not in {".py",".js",".cjs",".md",".txt",".csv",".json",".css",".html",".toml"}:
                raise HTTPException(422,"附件须来自项目内已保存的源文件或验证记录")
            attach(path, "source" if path.suffix in {".py",".js",".cjs"} else "report", str(file.get("label") or path.name)[:150])
        verified_path = False
        if rid:
            if not sid or not re.fullmatch("[a-f0-9]{32}",rid):
                raise HTTPException(422,"报告编号与策略编号必须同时有效")
            try:
                result = get_report(state, rid)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            if (result.get("strategy") or {}).get("id") != sid or not result.get("daily"):
                raise HTTPException(422,"报告与交付策略不匹配或没有回测记录")
            if signal.get("kind") == "python" and result.get("code_sha256") != code_digest(source.read_text(encoding="utf-8-sig")):
                raise HTTPException(422,"代码与回测记录中的版本不一致")
            if digest(get_strategy(state, sid)) != result.get("strategy_sha256"):
                raise HTTPException(422,"策略参数与回测记录中的版本不一致")
            verified_path = result.get("summary",{}).get("path_qualified") is True
            attach(state / "reports" / (rid+".json"),"report","实际回测账本与报告")
        ident = uuid4().hex
        blockers = data.get("blockers", [])
        if not isinstance(blockers,list) or not all(isinstance(b,str) for b in blockers):
            raise HTTPException(422,"blockers 应为文字列表")
        result = dict(id=ident,request_id=brief_id,title=title,summary=str(data.get("summary",""))[:12000],read=False,
            created_at=now(),strategy_id=sid, report_id=rid,artifacts=artifacts,blockers=blockers,
            validation=dict(code_status="ready" if any(a["kind"] in ("code","source") for a in artifacts) else "not_run",backtest_status="passed" if verified_path else "partial" if rid else "not_run"),
            integration=dict(status="available" if rid else "registered_unavailable" if sid else "not_registered"))
        if rid and not verified_path:
            result["warnings"]=["此报告含未能核实的净值或公司行动，回测仅部分验证。"]
        thread_id = data.get("thread_id")
        if thread_id:
            if not isinstance(thread_id,str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",thread_id):
                raise HTTPException(422,"Codex 会话编号无效")
            result["thread_id"]=thread_id
        save_json(receipts / (ident+".json"), result)
        return check_artifacts(result)

    @app.post("/api/workbench/codex/deliveries/{ident}/read")
    def mark_read(ident: str):
        with lock:
            path = record(receipts, ident)
            data = load_json(path)
            data["read"] = True
            save_json(path, data)
        return {"read":True}

    @app.get("/api/workbench/codex/deliveries/{ident}/artifacts/{index}")
    def download(ident: str,index: int):
        rows = receipt(ident)["artifacts"]
        if index < 0 or index >= len(rows) or not rows[index]["valid"]:
            raise HTTPException(404,"文件已变更或不存在")
        return FileResponse(rows[index]["absolute_path"], media_type="text/plain; charset=utf-8", headers={"X-Content-Type-Options":"nosniff"})








