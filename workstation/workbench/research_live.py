"""A paper order can only use an observation captured while its trading window is open."""
from contextlib import closing
from datetime import date, datetime, time, timedelta

import pandas as pd

from .engine import main_board
from .provider_db import connect
from .research_rules import COLUMNS


def in_window(clock):
    return clock.weekday() < 5 and time(9,30) <= clock.time().replace(tzinfo=None) < time(9,35)


def read_window(state, clock, rule, created_at):
    today = str(clock.date())
    floor = max(clock-timedelta(seconds=90), clock.replace(hour=9,minute=30,second=0,microsecond=0))
    floor=max(floor,datetime.fromisoformat(created_at))
    with closing(connect(state)) as db:
        q = db.execute("SELECT * FROM quotes WHERE asof>=? AND asof<=? ORDER BY asof,symbol",
                       (floor.isoformat(timespec="seconds"),clock.isoformat(timespec="seconds")))
        pool = set(rule["symbols"]) if "symbols" in rule else None
        latest = {}
        for r in q:
            if main_board(r["symbol"]) and (pool is None or r["symbol"] in pool):
                latest[r["symbol"]] = dict(r)
    if not latest:
        return None
    return dict(captured_at=clock.isoformat(),quotes=list(latest.values()))


def append_marks(bars, day, packet):
    entries=[]
    for q in packet["quotes"]:
        entries.append(dict(date=day,symbol=q["symbol"],open=q["price"],close=q["price"],
                            pre_close=q.get("pre_close"),suspended=q.get("suspended"),
                            limit_up=q.get("limit_up"),limit_down=q.get("limit_down")))
    return pd.concat([bars, pd.DataFrame(entries,columns=COLUMNS.split(","))],ignore_index=True)


def previous_session(state, clock):
    with closing(connect(state)) as db:
        entry = db.execute("SELECT is_open,pretrade_date FROM trade_calendar WHERE exchange='SSE' AND date=?", (str(clock.date()),)).fetchone()
        if entry is not None:
            if not entry["is_open"]:
                return None
            if entry["pretrade_date"]:
                return entry["pretrade_date"]
            # Only infer the preceding session if the intervening civil days are fully covered.
            prior = db.execute("SELECT max(date) FROM trade_calendar WHERE exchange='SSE' AND is_open=1 AND date<?",(str(clock.date()),)).fetchone()[0]
            if prior:
                total = db.execute("SELECT count(*) FROM trade_calendar WHERE exchange='SSE' AND date>=? AND date<?",(prior,str(clock.date()))).fetchone()[0]
                if total == (clock.date()-date.fromisoformat(prior)).days:
                    return prior
    day = clock.date()-timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return str(day)
