"""Persist the evidence actually observed by each forward minute paper account."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from contextlib import closing
from datetime import timedelta

import pandas as pd

from .engine import main_board
from .engine_minute import minute_replay
from .provider_db import COLUMNS, connect
from .research_rules import evidence, fingerprint, read_bars

COLS=COLUMNS["minutes"]
NAMES=",".join(COLS)
KEYS=("asof","symbol")


def archive(state, key):
    directory=state/"paper"/"streams"
    directory.mkdir(exist_ok=True,parents=True)
    db=sqlite3.connect(directory/(key+".sqlite3"),timeout=15)
    decl=", ".join(f'{k} '+('TEXT' if k in {"asof","symbol","source"} else 'REAL') for k in COLS)
    db.execute(f"CREATE TABLE IF NOT EXISTS sample ({decl},seen_at TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(asof,symbol))")
    return db


def filters(rule):
    if "symbols" not in rule:
        return "", []
    return " AND symbol IN (SELECT value FROM json_each(?))", [json.dumps(rule["symbols"])]


def store(db, records, seen, kind):
    placeholders=",".join("?" for _ in range(len(COLS)+2))
    db.executemany(f"INSERT OR IGNORE INTO sample ({NAMES},seen_at,kind) VALUES ({placeholders})",
                   ([r[k] for k in COLS]+[seen,kind] for r in records if main_board(r["symbol"])))


def initialize(state, row, clock):
    rule=row["strategy"]
    pool,args=filters(rule)
    # Only completed bars that were available when the user opened the account are warmup.
    ceiling=(clock-timedelta(minutes=1)).replace(second=0,microsecond=0).isoformat()
    with closing(connect(state)) as src, closing(archive(state,row["id"])) as dst, dst:
        stamps=src.execute("SELECT DISTINCT asof FROM minutes WHERE asof<=?"+pool+" ORDER BY asof DESC LIMIT ?",
                           [ceiling,*args,rule["signal"].get("lookback",60)]).fetchall()
        if not stamps:
            raise ValueError("创建分钟账户需要至少一根已经完成的分钟线作为策略预热。")
        history=src.execute(f"SELECT {NAMES} FROM minutes WHERE asof>=? AND asof<=?"+pool+
                            " ORDER BY asof,symbol",[stamps[-1][0],ceiling,*args])
        store(dst,history,clock.isoformat(),"warmup")
        row["minute_cursor"]=ceiling
        row["minute_activation"]=clock.isoformat()
        row["minute_pauses"]=[]
        row["frozen_minute_count"]=dst.execute("SELECT count(*) FROM sample").fetchone()[0]
        row["settled_through"]=None


def tick(state,row,clock,cutoff,clean,digest):
    rule=row["strategy"]; pool,args=filters(rule)
    live=row["paper_mode"]=="observed_minute"
    latest=(clock-timedelta(minutes=1)).replace(second=0,microsecond=0).isoformat()
    seen=clock.isoformat()
    # Live mode only consumes a just-completed bar during its first minute of availability.
    # All other newly imported bars remain available to research or the explicit replay mode.
    with closing(connect(state)) as src, closing(archive(state,row["id"])) as cache:
        recent=src.execute(f"SELECT {NAMES} FROM minutes WHERE "+
              ("asof=?" if live else "asof>? AND asof<=?")+pool+" ORDER BY asof,symbol",
              ([latest,*args] if live else [row["minute_cursor"],latest,*args])).fetchall()
        with cache:
            captured=cache.execute("SELECT 1 FROM sample WHERE asof=? AND kind='observed' LIMIT 1",(latest,)).fetchone() if live else False
            if not captured:
                store(cache,recent,seen,"observed" if live else "replay")
        # The copied rows are receipts. A corrected quote never changes an old fill.
        cache.execute("ATTACH DATABASE ? AS current_feed",(str(state/"market.sqlite3"),))
        cmp=" OR ".join(f"NOT(m.{k} IS a.{k})" for k in COLS if k not in {"symbol","asof","source"})
        revised=cache.execute("SELECT a.symbol,a.asof FROM sample a JOIN current_feed.minutes m ON m.asof=a.asof AND m.symbol=a.symbol WHERE "+cmp+" LIMIT 1").fetchone()
        if revised:
            raise ValueError(f"{revised[0]} {revised[1]} 的分钟输入已更正，保留原观测与账本")
        count=cache.execute("SELECT count(*) FROM sample").fetchone()[0]
        last_close=src.execute("SELECT MAX(date) FROM daily WHERE date<=?",(cutoff,)).fetchone()[0]
        if count==row["frozen_minute_count"] and last_close==row.get("settled_through"):
            return False
        frame=pd.read_sql_query(f"SELECT {NAMES},seen_at,kind FROM sample ORDER BY asof,symbol",cache)
    stock_bars=read_bars(state,cutoff,rule.get("symbols"))
    market=evidence(state,cutoff,rule.get("symbols"))
    previous=row.get("settled_through")
    if previous and row.get("settled_data_sha256") != fingerprint(stock_bars[stock_bars.date<=previous]):
        raise ValueError("用于分钟账户收盘估值的历史日线发生更正，已保留原账本")
    if previous and row.get("settled_actions_sha256")!=digest([a for a in market["actions"] if a["available_date"]<=previous]):
        raise ValueError("用于分钟账户的历史公司行为发生更正，已保留原账本")
    actual=frame[frame.kind!="warmup"]
    row.update(minute_cursor=latest,frozen_minute_count=count,settled_through=last_close,
               settled_data_sha256=fingerprint(stock_bars),settled_actions_sha256=digest(market["actions"]))
    if actual.empty:
        return True
    # Paper may use only information the feed had already provided, including per-symbol receipt times.
    observed={(r["asof"],r["symbol"]):r["seen_at"] for r in frame[["asof","symbol","seen_at"]].to_dict("records")} if live else None
    excluded=set(frame.loc[frame.kind=="warmup","asof"])
    frame=frame.drop(columns=["seen_at","kind"])
    frame["date"]=frame["asof"].str[:10]
    start=row["created_at"][:10];end=str(clock.date())
    last_available=actual["asof"].max()
    activation=max([row["minute_activation"], (pd.Timestamp(max(excluded))+timedelta(minutes=1,seconds=1)).isoformat()] if excluded else [row["minute_activation"]])
    provisional=latest if latest[:10]>cutoff else None
    result=clean(minute_replay(state,rule,row["config"],start,end,row["frozen_code"],stock_bars,market,
                    frame=frame,activated=activation,pauses=row.get("minute_pauses",[]),intraday=provisional,
                    observation_times=observed))
    # A sell/buy observed in an earlier poll or process is immutable even on the current day.
    for idx, prior in enumerate(row["trades"]):
        if idx>=len(result["trades"]) or prior!=result["trades"][idx]:
            raise ValueError("新的分钟输入与已记录模拟成交不一致，保留原账本")
    locked=[d for d in row["daily"] if not d.get("opening_balance") and previous and d["date"]<=previous]
    if locked != result["daily"][:len(locked)]:
        raise ValueError("新的分钟输入与已结算日账本不一致，保留原账本")
    mode="实时观测" if live else "新增分钟历史回放"
    row.update(result,latest_minute=last_available,last_session=result["daily"][-1]["date"],end=result["daily"][-1]["date"],
               monitor_note=f"{mode}。最新分钟来源时间 {last_available}，本次检查 {seen}。",
               actions_sha256=digest(market["actions"]), benchmarks_sha256=digest(market["benchmarks"]),
               data_sha256=digest([result["minute_sha256"],row["settled_data_sha256"],row["settled_actions_sha256"]]))
    first=row["opening_balance"]
    if first["date"]<row["daily"][0]["date"]:
        row["daily"]=[first]+row["daily"]
    return True
