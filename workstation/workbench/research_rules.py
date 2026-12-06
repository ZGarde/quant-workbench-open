"""Strategy rules and point-in-time input adapter for the original execution engine."""
from __future__ import annotations

import hashlib
import json
import math
import re
from contextlib import closing
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from .engine import Engine, main_board
from .provider_db import connect

ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}")
KINDS = ("momentum", "reversal", "low_volatility", "trend", "python")
COLUMNS = "date,symbol,open,high,low,close,pre_close,volume,amount,sector,limit_up,limit_down,suspended,adj_factor"
STRICT = "当前输入缺少官方涨跌停价与停牌状态。请在日线 CSV 补充 limit_up、limit_down、suspended 或选择日线简化模式。"
STRICT_DESCRIPTION = "仅限沪深主板，官方涨跌停价和停牌状态逐日核验；无法核验的开盘价不参与成交。按已导入的分红送转条款入账，未解释的复权因子跳变会中断可核验净值。"
OHLC = ("仅限沪深主板。按原始日线开盘价模拟，前一交易日收盘生成信号。"
        "日线简化模式按现有行情模拟，缺少涨跌停、停牌、分红送转或退市资料会影响结果。成交额缺失时不限制参与率。")

SAMPLE = dict(id="example-momentum", name="示例 · 收盘动量", signal=dict(kind="momentum", lookback=5),
              top_n=3, rebalance_sessions=5)


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError("标识只能包含英文字母、数字、下划线和短横线。")
    return value


def numeric(value, name, lower, upper, integer=False):
    if isinstance(value, bool):
        raise ValueError(f"{name} 必须为数值")
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} 必须为数值") from None
    if not math.isfinite(result) or not lower <= result <= upper or (integer and not result.is_integer()):
        raise ValueError(f"{name} 的范围为 {lower} 至 {upper}" + ("，必须为整数" if integer else ""))
    return int(result) if integer else result


def validate_rule(data):
    if not isinstance(data, dict):
        raise ValueError("策略需要 JSON 对象")
    key = identifier(data.get("id"))
    if key == "connection":
        raise ValueError("此标识用于工作台连接设置，请选择其他策略标识")
    name = str(data.get("name") or key).strip()[:100]
    signal = data.get("signal")
    if not isinstance(signal, dict) or signal.get("kind") not in KINDS:
        raise ValueError("策略 signal.kind 需要指定支持的信号类型")
    kind = signal["kind"]
    timeframe=data.get("timeframe","daily")
    if timeframe not in {"daily","minute"} or (timeframe=="minute" and kind!="python"):
        raise ValueError("分钟周期需要自定义 Python 策略")
    if kind == "python":
        if signal.get("file") != f"{key}.py":
            raise ValueError("策略文件名须与策略标识一致")
        definition = dict(kind=kind, file=f"{key}.py")
    else:
        definition = dict(kind=kind, lookback=numeric(signal.get("lookback", 5), "观察日数", 1, 1250, True))
    rule = dict(id=key, name=name, signal=definition,
                top_n=numeric(data.get("top_n", 3), "持股数", 1, 500, True),
                rebalance_sessions=numeric(data.get("rebalance_sessions", 5), "调仓间隔", 1, 1250, True))
    if timeframe=="minute":
        rule["timeframe"]="minute"
        definition["lookback"]=numeric(signal.get("lookback",60),"分钟窗口",1,10000,True)
    if data.get("symbols") is not None:
        if not isinstance(data["symbols"], list) or not all(isinstance(s, str) and main_board(s) for s in data["symbols"]):
            raise ValueError("自选股票池需要沪深主板代码，例如 600000.SH")
        rule["symbols"] = sorted(set(data["symbols"]))
    if "min_score" in data:
        rule["min_score"] = numeric(data["min_score"], "分数阈值", -1e20, 1e20)
    if "max_price" in data:
        rule["max_price"] = numeric(data["max_price"], "最高选股价", .01, 1e7)
    return rule


def config(data):
    cfg = dict(initial_cash=numeric(data.get("initial_cash", 100000), "本金", 1, 1e12),
               execution_mode=data.get("execution_mode", "strict"))
    if cfg["execution_mode"] not in {"strict", "ohlc"}:
        raise ValueError("未知成交模式")
    for key, default, upper in [("commission_bps", 3, 500), ("minimum_commission", 5, 10000),
                                ("slippage_bps", 5, 499), ("daily_participation_pct", .5, 100)]:
        cfg[key] = numeric(data.get(key, default), key, .000001 if key == "daily_participation_pct" else 0, upper)
    for key in ["stamp_bps", "transfer_bps"]:
        value = data.get(key)
        cfg[key] = None if value is None or value == "" else numeric(value, key, 0, 500)
    return cfg


def read_bars(state, end, symbols=None):
    args = [end]
    where = "date <= ?"
    if symbols is not None:
        where += " AND symbol IN (SELECT value FROM json_each(?))"
        args.append(json.dumps(symbols))
    with closing(connect(state)) as conn:
        frame = pd.read_sql_query(f"SELECT {COLUMNS} FROM daily WHERE {where} ORDER BY date,symbol", conn, params=args)
    if frame.empty:
        return frame
    return frame.loc[frame.symbol.isin([s for s in frame.symbol.unique() if main_board(s)])].reset_index(drop=True)


def fingerprint(frame):
    digest = hashlib.sha256()
    digest.update(COLUMNS.encode())
    # Streaming-sized chunks avoid a second in-memory copy of the whole CSV.
    for pos in range(0, len(frame), 20000):
        chunk = frame.iloc[pos:pos+20000].copy()
        for key in ("open", "high", "low", "close", "pre_close", "volume", "amount", "limit_up", "limit_down", "suspended", "adj_factor"):
            chunk[key] = pd.to_numeric(chunk[key], errors="coerce").astype(float)
        digest.update(chunk.to_csv(index=False, header=False, lineterminator="\n", float_format="%.15g").encode())
    return digest.hexdigest()


def settings(state):
    path = state / "settings.json"
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.exists() else {}


def strategy_code(state, rule):
    if rule["signal"]["kind"] != "python":
        return None
    if settings(state).get("allow_python_strategies") is not True:
        raise ValueError("请先在设置中允许执行本机信任的 Python 策略")
    path = state / "strategies" / rule["signal"]["file"]
    if not path.is_file():
        raise ValueError(f"请将 {path.name} 保存至策略目录")
    return path.read_text(encoding="utf-8-sig")


def scoring(rule, prices, bars, code, decisions=None):
    kind = rule["signal"]["kind"]
    if kind == "python":
        namespace = {"__name__": "user_strategy", "__file__": rule["signal"]["file"]}
        exec(compile(code, rule["signal"]["file"], "exec"), namespace)
        user_score = namespace.get("score")
        if not callable(user_score):
            raise ValueError("Python 策略需要定义 score(history)")
        rows = []
        last = bars.groupby("date", sort=False).size().cumsum()
        if decisions is not None:
            last=last[last.index.isin(decisions)]
        for day, end in last.items():
            try:
                reading = user_score(bars.iloc[:int(end)].copy())
                if not isinstance(reading, (dict, pd.Series)):
                    raise TypeError("score(history) 须返回字典或 Series")
                out = pd.Series(reading, dtype=float)
                if not out.index.is_unique or not out.index.isin(prices.columns).all():
                    raise ValueError("返回的股票代码有重复或不在股票池中")
                rows.append(out)
            except Exception as error:
                raise ValueError(f"策略在 {day} 计算失败：{error}") from error
        score = pd.DataFrame(rows, index=pd.DatetimeIndex(last.index)).reindex(index=prices.index,columns=prices.columns)
    else:
        lookback = rule["signal"]["lookback"]
        if kind in ("momentum", "reversal"):
            score = prices.pct_change(lookback, fill_method=None)
            if kind == "reversal":
                score = -score
        elif kind == "low_volatility":
            score = -prices.pct_change(fill_method=None).rolling(lookback).std(ddof=0)
        else:
            score = prices.div(prices.rolling(lookback).mean()).sub(1)
    score = score.replace([np.inf, -np.inf], np.nan)
    if "min_score" in rule:
        score = score.where(score >= rule["min_score"])
    return score


def evidence(state, end, symbols=None):
    with closing(connect(state)) as db:
        where = "available_date <= ?"
        args = [end]
        if symbols is not None:
            where += " AND symbol IN (SELECT value FROM json_each(?))"
            args.append(json.dumps(list(symbols)))
        actions = [dict(r) for r in db.execute(f"SELECT * FROM corporate_actions WHERE {where} ORDER BY available_date,symbol,record_date,ex_date",args)]
        bm = [dict(r) for r in db.execute("SELECT date,symbol,close FROM indices WHERE symbol IN ('000905.SH','000300.SH') AND date<=? ORDER BY date,symbol",(end,))]
        dates = [r[0] for r in db.execute("SELECT DISTINCT date FROM daily WHERE date<=? ORDER BY date",(end,))]
    return {"actions": actions,"benchmarks": bm, "dates": dates}


def replay(state, rule, cfg, bars, start, end, code=None, market=None, observations=None, pauses=()):
    if bars.empty or not (bars.date >= start).any():
        raise ValueError("所选期间没有沪深主板交易日线，请先接入或导入数据")
    if cfg["execution_mode"] == "strict" and not all(bars[k].notna().any() for k in ("limit_up","limit_down","suspended")):
        raise ValueError(STRICT)
    if code is not None and settings(state).get("allow_python_strategies") is not True:
        raise ValueError("本机 Python 策略执行权限已关闭")
    wide = bars.pivot(index="date", columns="symbol", values=["open", "close", "amount", "limit_up", "limit_down", "suspended", "adj_factor"]).astype(float)
    wide.index = pd.DatetimeIndex(wide.index)
    market = market if market is not None else evidence(state,end,rule.get("symbols"))
    dates = sorted(set(market["dates"]).union(bars.date))
    wide = wide.reindex(pd.DatetimeIndex(dates))
    close = wide["close"]
    adv = wide["amount"].rolling(20, min_periods=1).mean()
    panels = dict(raw_open=wide["open"], raw_close=close, adv=adv, eligible=(close > 0),
                  adj_factor=wide["adj_factor"], limit_up=wide["limit_up"], limit_down=wide["limit_down"],
                  suspended=wide["suspended"], suspension_evidence_available=wide["suspended"].notna())
    bm = pd.DataFrame(market["benchmarks"])
    benchmark = pd.DataFrame(index=close.index)
    if not bm.empty:
        bm = bm.pivot(index="date", columns="symbol", values="close").rename(columns={"000905.SH":"CSI500","000300.SH":"CSI300"})
        bm.index = pd.DatetimeIndex(bm.index)
        benchmark = bm.reindex(close.index)
    params = dict(top_n=rule["top_n"], rebalance_sessions=rule["rebalance_sessions"], slippage=cfg["slippage_bps"]/10000,
                  daily_participation=cfg["daily_participation_pct"]/100, commission_rate=cfg["commission_bps"]/10000,
                  minimum_commission=cfg["minimum_commission"], execution_mode=cfg["execution_mode"])
    for key, target in [("stamp_bps","stamp_rate"),("transfer_bps","transfer_rate")]:
        if cfg[key] is not None:
            params[target] = cfg[key]/10000
    if "max_price" in rule:
        params["max_price"] = rule["max_price"]
    sessions=close.index[(close.index>=pd.Timestamp(start)) & (close.index<=pd.Timestamp(end))]
    needed={str(close.index[i-1].date()) for i in close.index.get_indexer(sessions) if i>0}
    score = scoring(rule, close, bars, code, needed)
    if observations is not None:
        # Missing opening-window observations must never become retroactive paper orders.
        params["observed_sessions"] = sorted(observations)
        for day, packet in observations.items():
            stamp = pd.Timestamp(day)
            if stamp not in close.index:
                continue
            for col, key in [("raw_open","price"),("limit_up","limit_up"),("limit_down","limit_down"),("suspended","suspended")]:
                panels[col] = panels[col].copy()
                panels[col].loc[stamp] = pd.Series({q["symbol"]:q.get(key) for q in packet["quotes"]}).reindex(close.columns)
            panels["suspension_evidence_available"].loc[stamp] = panels["suspended"].loc[stamp].notna()
    params["paused_periods"] = list(pauses)
    result = Engine(panels, benchmark, market["actions"]).replay(score, params, start, end, cfg["initial_cash"])
    result["summary"]["corporate_action_records"] = len(market["actions"])
    result["assumptions"] = OHLC if cfg["execution_mode"] == "ohlc" else STRICT_DESCRIPTION
    return result
