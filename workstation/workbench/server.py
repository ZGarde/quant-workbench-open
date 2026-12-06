"""Desktop application routes. HTML, API and the native window share one loopback origin."""
import os
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
from .common import MODULES, ROOT, load_json, save_json
from . import collab, learning, market, provider, research


def create_app(state: Path, *, instance="local"):
    state = Path(state).resolve()
    state.mkdir(parents=True, exist_ok=True)
    app = FastAPI(title="Alpha 本地量化工作台", version="0.2.0")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
    lock = Lock()
    config_file = state / "settings.json"

    @app.middleware("http")
    async def local_access(request: Request, call_next):
        origin = request.headers.get("origin")
        if (origin and urlsplit(origin).netloc != request.headers.get("host")) or request.headers.get("sec-fetch-site") == "cross-site" and request.url.path.startswith("/api/"):
            return JSONResponse({"detail":"此接口仅供本机工作台访问"}, status_code=403)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        return response

    @app.get("/api/workbench/status")
    def status():
        return {"status":"ready", "version":app.version, "instance":instance, "modules":MODULES, "demo":getattr(app.state,"demo",False)}

    def settings():
        return {"auto_start_paper":True,"allow_python_strategies":False, **load_json(config_file,{})}

    @app.get("/api/workbench/settings")
    def get_settings():
        return {"settings":settings(), "startup":getattr(app.state,"paper_startup",{"status":"NOT_STARTED"})}

    @app.post("/api/workbench/settings")
    def set_settings(data:dict):
        if any(k not in ("allow_python_strategies","auto_start_paper") or type(v) is not bool for k,v in data.items()):
            raise HTTPException(422,"设置项无效")
        with lock:
            save_json(config_file,{**settings(), **data})
        return get_settings()

    @app.get("/api/workbench/tasks")
    def tasks():
        rows = research.list_reports(state)
        return {"tasks":[dict(id=r["id"],kind="backtest",title=r.get("name") or r.get("strategy_id",r["id"]),
                              status="COMPLETED",created_at=r.get("created_at")) for r in rows]}

    provider.register(app, state)
    research.register(app, state)
    market.register(app, state)
    collab.register(app, state)
    learning.register(app, state)

    @app.get("/", response_class=HTMLResponse)
    @app.get("/workbench/", response_class=HTMLResponse)
    def home():
        web = ROOT / "web"
        names = ["styles.css","learning.css","codex_deliveries.css","requests.js","layout.js","settings.js","learning_files.js","codex_deliveries.js"]
        names += [p.name for p in sorted(web.glob("*.css")) if p.name not in names]
        names += [p.name for prefix in ("provider","market","research") for p in sorted(web.glob(prefix+"*.js"))]
        names += ["collab.js","desktop.js"]
        tags = ["<script>window.DesktopModules={}</script>"]
        for name in names:
            if name.endswith(".css"):
                tags.append(f'<link rel="stylesheet" href="/workbench/{name}">')
            else:
                tags.append(f'<script defer src="/workbench/{name}"></script>')
        return (web/"index.html").read_text(encoding="utf-8-sig").replace("<!-- DESKTOP_ASSETS -->","\n".join(tags))
    app.mount("/static",StaticFiles(directory=ROOT/"web"),name="static")
    app.mount("/workbench",StaticFiles(directory=ROOT/"web"),name="workbench")
    return app



