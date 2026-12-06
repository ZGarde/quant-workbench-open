"""Desktop backtests, append-verified forward daily ledgers and local reports."""
from __future__ import annotations

import asyncio
import hashlib
import json
import threading
import uuid
from contextlib import closing, suppress
from datetime import date, datetime, timedelta, timezone

import numpy as np
from fastapi import HTTPException
from fastapi.responses import FileResponse

from .common import load_json, save_json, now
from .engine_minute import minute_replay
from . import research_minute_paper, research_reports
from .provider_db import connect
from .research_live import append_marks, in_window, previous_session, read_window
from .research_rules import (OHLC, STRICT_DESCRIPTION, SAMPLE, config, evidence, fingerprint, identifier, numeric, read_bars, replay,
                             settings, strategy_code, validate_rule)

GUARD = threading.RLock()
CN = timezone(timedelta(hours=8))


def clean(obj):
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    if isinstance(obj, np.generic):
        return clean(obj.item())
    if isinstance(obj, float) and not np.isfinite(obj):
        return None
    return obj


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def code_digest(code):
    return hashlib.sha256(code.encode()).hexdigest() if code is not None else None


def session_cutoff(clock=None):
    clock = clock or datetime.now(CN)
    return str(clock.date() - timedelta(days=1 if clock.hour < 15 else 0))


def iso(value):
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        raise ValueError("日期格式需要 YYYY-MM-DD") from None


def ensure(state):
    for directory in ["reports", "strategies", "paper"]:
        (state / directory).mkdir(parents=True, exist_ok=True)
    sample = state / "strategies" / (SAMPLE["id"]+".json")
    if not sample.is_file():
        save_json(sample, SAMPLE)


def get_strategy(state, key):
    path = state / "strategies" / (identifier(key) + ".json")
    data = load_json(path)
    if data is None:
        raise ValueError("找不到策略文件")
    rule = validate_rule(data)
    if rule["id"] != key:
        raise ValueError("策略标识与文件名不符")
    return rule


def list_strategies(state):
    ensure(state)
    rows = []
    for path in sorted((state / "strategies").glob("*.json")):
        if path.name == "connection.json":
            continue
        try:
            rows.append(get_strategy(state, path.stem))
        except (ValueError, OSError) as exc:
            rows.append(dict(id=path.stem, name=path.stem, error=str(exc)))
    return rows


def snapshot(rule, cfg, bars, code, market):
    return dict(strategy=rule, config=cfg, strategy_sha256=digest(rule), code_sha256=code_digest(code),
                data_sha256=fingerprint(bars), actions_sha256=digest(market["actions"]), benchmarks_sha256=digest(market["benchmarks"]))


def brief(row):
    keys = ("id", "name", "kind", "created_at", "start", "end", "summary", "strategy_sha256", "code_sha256",
            "data_sha256", "actions_sha256", "benchmarks_sha256", "paper_mode","status", "error", "updated_at", "start_after", "last_session")
    return {k: row[k] for k in keys if k in row}


def get_report(state, key):
    obj = load_json(state / "reports" / (identifier(key)+".json"))
    if obj is None:
        raise ValueError("找不到报告")
    return obj


def list_reports(state):
    # A small sidecar keeps the report selector independent of ledger size.
    return sorted([load_json(p) for p in (state / "reports" / "index").glob("*.json")],
                  key=lambda row:row["created_at"], reverse=True)


def backtest(state, data):
    rule = get_strategy(state, data.get("strategy_id"))
    cfg = config(data)
    start, end = iso(data.get("start")), iso(data.get("end"))
    if end < start:
        raise ValueError("结束日期早于开始日期")
    cutoff = min(session_cutoff(), end)
    bars = read_bars(state, cutoff, rule.get("symbols"))
    code = strategy_code(state, rule)
    market = evidence(state, cutoff, bars.symbol.unique())
    if rule.get("timeframe")=="minute":
        market=evidence(state,cutoff,rule.get("symbols"))
        result=minute_replay(state,rule,cfg,start,cutoff,code,bars,market)
    else:
        result = replay(state, rule, cfg, bars, start, cutoff, code, market)
    row = clean(dict(**result, **snapshot(rule, cfg, bars, code, market), id=uuid.uuid4().hex, name=rule["name"],
                     kind="backtest", created_at=now(), start=start, end=end))
    if "minute_sha256" in row:
        row["daily_sha256"]=row["data_sha256"]
        row["data_sha256"]=digest([row["minute_sha256"],row["daily_sha256"],row["actions_sha256"],row["benchmarks_sha256"]])
    save_json(state / "reports" / (row["id"]+".json"), row)
    save_json(state / "reports" / "index" / (row["id"]+".json"), brief(row))
    return row


def paper_path(state, key):
    return state / "paper" / (identifier(key) + ".json")


def get_paper(state, key):
    obj = load_json(paper_path(state, key))
    if obj is None:
        raise ValueError("找不到模拟账户")
    return obj


def save_paper(state, row):
    # The account file is the authoritative checkpoint. Write before publishing the selector.
    save_json(paper_path(state, row["id"]), row)
    save_json(state / "paper" / "index" / (row["id"] + ".json"), brief(row))


def list_papers(state, include_deleted=False):
    items = [load_json(p) for p in (state / "paper" / "index").glob("*.json")]
    return sorted([r for r in items if include_deleted or r["status"]!="deleted"],key=lambda item:item["created_at"],reverse=True)


def new_paper(state, data, clock=None):
    clock = clock or datetime.now(CN)
    rule = get_strategy(state, data.get("strategy_id"))
    cfg = config(data)
    code = strategy_code(state, rule)
    minute=rule.get("timeframe")=="minute"
    mode=data.get("paper_mode","observed_minute" if minute else "observed_open")
    if mode not in ({"observed_minute","minute_replay"} if minute else {"daily_replay","observed_open"}):
        raise ValueError("未知纸面模拟模式")
    start = str(clock.date())
    bars = read_bars(state, session_cutoff(clock), rule.get("symbols"))
    if bars.empty and not minute:
        raise ValueError("请先导入该策略可使用的沪深主板历史日线")
    if not minute and cfg["execution_mode"] == "strict" and not {"limit_up","limit_down","suspended"}.issubset(bars.dropna(axis=1, how="all").columns):
        raise ValueError("严格模拟账户需要官方涨跌停价与停牌状态")
    # Never back-date paper fills when users import old data after account creation.
    through=str(bars.date.max()) if not bars.empty else session_cutoff(clock)
    market=evidence(state,through,rule.get("symbols") if minute else bars.symbol.unique())
    first_preopen = mode == "observed_open" and (clock.hour, clock.minute)<(9,35)
    start_after = str(clock.date()-timedelta(days=1)) if first_preopen else start
    day = dict(date=start, opening_balance=True,nav=cfg["initial_cash"], cash=cfg["initial_cash"], positions=0, cost=0,
               return_net=0, drawdown=0, stock_exposure=0, gross_turnover=0, unknown_symbols=[])
    row = dict(id=uuid.uuid4().hex, name=str(data.get("name") or rule["name"])[:100], kind="paper", created_at=clock.isoformat(),
               updated_at=clock.isoformat(), start_after=start_after, opening_balance=day,last_session=None, end=None, status="active", error=None,
               daily=[day], holdings=[], trades=[], events=[], targets=[], annual=[], start=start, corporate_cashflows=[],
               summary=dict(initial_cash=cfg["initial_cash"], end_nav=cfg["initial_cash"], return_net=0, max_drawdown=0, cost_cny=0, trade_count=0),
               paper_mode=mode, observations={}, paused_periods=[], attribution=[], frozen_code=code, input_through=through, assumptions=(OHLC if cfg["execution_mode"]=="ohlc" else STRICT_DESCRIPTION), **snapshot(rule, cfg, bars, code, market))
    if minute:
        research_minute_paper.initialize(state,row,clock)
    save_paper(state, row)
    return row


def capture_open(state,row,clock):
    day = str(clock.date())
    if row.get("paper_mode") != "observed_open" or not in_window(clock) or day in row["observations"] or day <= row["start_after"]:
        return
    packet = read_window(state,clock,row["strategy"],row["created_at"])
    if not packet:
        return
    start = (date.fromisoformat(row["start_after"])+timedelta(days=1)).isoformat()
    prior = (clock.date()-timedelta(days=1)).isoformat()
    bars = read_bars(state,prior,row["strategy"].get("symbols"))
    if bars.empty or str(bars.date.max()) != previous_session(state,clock):
        row["monitor_note"] = "未取得前一工作日决策数据，保留现金或现有持仓。节假日后若缺少官方交易日历，此检查会保守跳过。"
        save_paper(state,row)
        return
    if row["data_sha256"] != fingerprint(bars[bars.date<=row["input_through"]]):
        raise ValueError("决策输入已更正，保留原账本")
    market = evidence(state,day,bars.symbol.unique())
    prior_symbols=set(bars.loc[bars.date<=row["input_through"],"symbol"])
    if row.get("actions_sha256") != digest([x for x in market["actions"] if x["available_date"] <= row["input_through"] and x["symbol"] in prior_symbols]):
        raise ValueError("分红送转输入已更正，保留原账本")
    market["dates"] = [dt for dt in market["dates"] if dt<day]
    observations = dict(row["observations"])
    observations[day] = packet
    draft = clean(replay(state,row["strategy"],row["config"],append_marks(bars,day,packet),start,day,row["frozen_code"],market,observations,row["paused_periods"]))
    packet["fills"] = [r for r in draft["trades"] if r["date"] == day]
    packet["events"] = [r for r in draft["events"] if r["date"] == day]
    packet["mark"] = draft["daily"][-1]
    row["observations"] = observations
    row["monitor_note"] = "已冻结开盘时段报价与当时的模拟成交；收盘日线到达后结算。"
    row["updated_at"] = now()
    save_paper(state,row)


def change_status(row, target, clock=None):
    clock = clock or datetime.now(CN)
    old = row["status"]
    if old == target:
        return
    if target in {"paused","deleted"} and old not in {"paused","deleted"}:
        effective = clock.date() + timedelta(days=1 if (clock.hour,clock.minute)>=(9,35) else 0)
        row.setdefault("paused_periods",[]).append([str(effective),None])
        row.setdefault("minute_pauses",[]).append([clock.isoformat(),None])
    if target == "active" and old in {"paused","deleted"}:
        if row.get("minute_pauses") and row["minute_pauses"][-1][1] is None:
            row["minute_pauses"][-1][1]=clock.isoformat()
        # Never fill a window missed while paused.
        if row.get("paused_periods") and row["paused_periods"][-1][1] is None:
            resume = clock.date() + timedelta(days=1 if (clock.hour,clock.minute)>=(9,35) else 0)
            row["paused_periods"][-1][1]=str(resume)
    row.update(status=target, updated_at=now(), error=None)


def advance(state, key, clock=None):
    with GUARD:
        row = get_paper(state, key)
        if row["status"] in {"paused","deleted"}:
            return row
        start = (date.fromisoformat(row["start_after"]) + timedelta(days=1)).isoformat()
        clock = clock or datetime.now(CN)
        try:
            if row.get("paper_mode") in {"observed_minute","minute_replay"}:
                from copy import deepcopy
                next_row=deepcopy(row)
                if research_minute_paper.tick(state,next_row,clock,session_cutoff(clock),clean,digest):
                    next_row.update(status="active",error=None,updated_at=now())
                    save_paper(state,next_row)
                    return next_row
                return row
            capture_open(state,row,clock)
        except Exception as exc:
            row.update(status="attention",error=str(exc),updated_at=now())
            save_paper(state,row)
            return row
        cutoff = session_cutoff(clock)
        with closing(connect(state)) as db:
            latest = db.execute("SELECT MAX(date) FROM daily WHERE date<=?", (cutoff,)).fetchone()[0]
        if not latest or latest < start or latest <= (row["last_session"] or ""):
            return row
        cfg, rule = row["config"], row["strategy"]
        bars = read_bars(state, latest, rule.get("symbols"))
        if bars.empty or bars.date.max() < start or bars.date.max() <= (row["last_session"] or ""):
            return row
        try:
            prefix = bars[bars.date <= row["input_through"]]
            if fingerprint(prefix) != row["data_sha256"]:
                raise ValueError("已使用的历史输入发生更正，已保留原账本。请恢复对应行情版本或新建账户。")
            market=evidence(state, latest, bars.symbol.unique())
            previous_symbols = set(prefix.symbol)
            prior_actions=[x for x in market["actions"] if x["available_date"] <= row["input_through"] and x["symbol"] in previous_symbols]
            if row.get("actions_sha256") != digest(prior_actions):
                raise ValueError("分红送转历史输入已更正，已保留原账本")
            live = row.get("paper_mode")=="observed_open"
            observations = row.get("observations",{}) if live else None
            result = clean(replay(state, rule, cfg, bars, start, latest, row["frozen_code"],market,observations,row.get("paused_periods",[])))
            if live:
                for day,packet in observations.items():
                    if day <= latest and [t for t in result["trades"] if t["date"]==day] != packet["fills"]:
                        raise ValueError("收盘输入与开盘时点已记录的模拟成交不一致，保留当时的观测和原账本")
            for field in ("daily", "trades", "holdings", "targets", "events", "corporate_cashflows", "attribution"):
                old = [p for p in row[field] if not p.get("opening_balance")] if field == "daily" else row[field]
                new = result[field][:len(old)]
                # Index history can be subsequently added. Only execution/ledger fields are immutable.
                if field == "daily":
                    keys = ("date","cash","nav","cost","positions")
                    same = [[p.get(k) for k in keys] for p in old] == [[p.get(k) for k in keys] for p in new]
                    result["daily"][:len(old)] = old
                else:
                    same = new == old
                if not same:
                    raise ValueError("历史重放与已落账记录不一致，已保留原账本")
            first = row["opening_balance"]
            row.update(result)
            if first["date"] < row["daily"][0]["date"]:
                row["daily"] = [first] + row["daily"]
            row.update(input_through=str(bars.date.max()), data_sha256=fingerprint(bars),actions_sha256=digest(market["actions"]),benchmarks_sha256=digest(market["benchmarks"]),
                       last_session=result["daily"][-1]["date"], end=result["daily"][-1]["date"], error=None)
        except Exception as exc:
            row["error"] = str(exc)
            row["status"] = "attention"
        else:
            row["status"] = "active"
        row["updated_at"] = now()
        save_paper(state, row)
        return row


def visible(row):
    out = {k:v for k,v in row.items() if k not in {"frozen_code","observations"}}
    out["open_receipts"] = [{k:v for k,v in packet.items() if k!="quotes"} for _,packet in sorted(row.get("observations",{}).items())]
    return out


def comparison(state, ids):
    lines = []
    for raw in ids.split(",")[:24]:
        kind, _, value = raw.partition("/")
        if kind == "index":
            with closing(connect(state)) as db:
                pts = [dict(r) for r in db.execute("SELECT date,close value FROM indices WHERE symbol=? ORDER BY date", (value,))]
            lines.append(dict(key=raw, name=value, kind="index", points=pts))
        elif kind in ("paper","backtest"):
            item = get_paper(state,value) if kind == "paper" else get_report(state,value)
            lines.append(dict(key=raw,name=item["name"],kind=kind,initial_cash=item["config"]["initial_cash"],
                              points=[dict(date=p["date"], value=p["nav"]) for p in item["daily"]]))
    return lines


def register(app, state):
    ensure(state)
    research_reports.register(app,state,get_report)

    def checked(fn, *args):
        try:
            return fn(*args)
        except (ValueError, ArithmeticError, TypeError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/research/strategies")
    def strategies():
        return list_strategies(state)

    @app.post("/api/research/strategies")
    def store_strategy(data: dict):
        rule = checked(validate_rule, data)
        save_json(state / "strategies" / (rule["id"]+".json"),rule)
        return rule

    @app.get("/api/research/coverage")
    def coverage():
        with closing(connect(state)) as conn:
            daily=dict(conn.execute("SELECT MIN(date) first,MAX(date) last,COUNT(*) rows FROM daily").fetchone())
            minute=dict(conn.execute("SELECT substr(MIN(asof),1,10) first,substr(MAX(asof),1,10) last,COUNT(*) rows FROM minutes").fetchone())
            return dict(**daily,minutes=minute)

    @app.post("/api/research/backtests")
    def run(data: dict):
        return checked(backtest,state,data)

    @app.get("/api/research/reports")
    def reports():
        return list_reports(state)

    @app.get("/api/research/reports/{key}")
    def report(key:str):
        return checked(get_report,state,key)

    @app.get("/api/research/reports/{key}/download")
    def download(key:str):
        checked(identifier, key)
        path = state / "reports" / (key+".json")
        if not path.is_file():
            raise HTTPException(404, "找不到报告")
        return FileResponse(path,media_type="application/json",filename=path.name)

    @app.get("/api/research/paper")
    def papers(include_deleted:bool=False):
        return list_papers(state,include_deleted)

    @app.post("/api/research/paper")
    def create(data:dict):
        return visible(checked(new_paper,state,data))

    @app.get("/api/research/paper/{key}")
    def paper(key:str):
        return visible(checked(get_paper,state,key))

    @app.post("/api/research/paper/{key}/sync")
    def sync(key:str):
        return visible(checked(advance,state,key))

    @app.post("/api/research/paper/{key}/status")
    def status(key:str, data:dict):
        with GUARD:
            row = checked(get_paper,state,key)
            if data.get("status") not in {"paused","active","deleted"}:
                raise HTTPException(422, "无效账户状态")
            change_status(row,data["status"])
            save_paper(state,row)
            return visible(row)

    @app.get("/api/research/comparison")
    def compare(ids:str=""):
        return checked(comparison,state,ids)

    @app.get("/api/research/comparison/day")
    def comparison_day(ids:str, day:str):
        checked(iso,day)
        rows=[]
        for raw in ids.split(",")[:24]:
            kind,_,key=raw.partition("/")
            if kind not in {"paper","backtest"}:
                continue
            item=checked(get_paper if kind=="paper" else get_report,state,key)
            point=next((p for p in item["daily"] if p["date"]==day),None)
            if point is not None:
                rows.append(dict(name=item["name"],key=raw,day=point,
                                 attribution=[r for r in item.get("attribution",[]) if r["date"]==day],
                                 trades=[r for r in item["trades"] if r["date"]==day],
                                 holdings=[r for r in item["holdings"] if r["date"]==day]))
        return rows

    @app.get("/api/research/indices")
    def indices():
        with closing(connect(state)) as conn:
            return [r[0] for r in conn.execute("SELECT DISTINCT symbol FROM indices ORDER BY symbol")]

    async def background():
        while True:
            try:
                for item in list_papers(state):
                    if item["status"] == "active":
                        await asyncio.to_thread(advance,state,item["id"])
            except (ValueError, OSError):
                import logging
                logging.getLogger(__name__).exception("无法更新连续模拟账户")
            await asyncio.sleep(15)

    @app.on_event("startup")
    async def begin():
        auto = settings(state).get("auto_start_paper", True)
        startup = {"status":"COMPLETED" if auto else "DISABLED", "at":now(), "accounts":[]}
        for item in list_papers(state):
            row = get_paper(state,item["id"])
            if row["status"] == "attention":
                startup["accounts"].append(dict(id=row["id"],name=row["name"],status="BLOCKED",message=row["error"]))
                continue
            if auto:
                startup["accounts"].append(dict(id=row["id"],name=row["name"],status="STARTED"))
            change_status(row,"active" if auto else "paused")
            save_paper(state,row)
        app.state.paper_startup = startup
        app.state.research_poller = asyncio.create_task(background())

    @app.on_event("shutdown")
    async def stop():
        task=getattr(app.state,"research_poller",None)
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
