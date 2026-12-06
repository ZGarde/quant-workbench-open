"""Causal next-minute conservative-observation replay for user-written signals."""
import math
from collections import defaultdict
from contextlib import closing
from datetime import timedelta
from types import SimpleNamespace
import hashlib

import numpy as np
import pandas as pd

from .engine import affordable_quantity, main_board, money, summarize, trade_fees
from .provider_db import connect


def execution(row, side, cfg, prefix=''):
    def get(name):
        return row[prefix + name]
    required = ('open', 'high', 'low', 'close', 'volume', 'amount')
    if not all(pd.notna(get(x)) and np.isfinite(float(get(x))) and float(get(x)) > 0 for x in required):
        return None, 'MISSING_OR_ZERO_EXECUTION_OBSERVATION'
    if get('qualified') is not True and get('qualified') != True:
        return None, 'UNQUALIFIED_EXECUTION_OBSERVATION'
    high, low, upper, lower = float(get('high')), float(get('low')), float(row['upper']), float(row['lower'])
    # Positive volume at the upper limit does not establish a place in the buy queue.
    if side == 'BUY' and high >= upper - .005:
        return None, 'UPPER_LIMIT_OR_QUEUE_UNKNOWN'
    if side == 'SELL' and low <= lower + .005:
        return None, 'LOWER_LIMIT_OR_QUEUE_UNKNOWN'
    price = high * (1 + cfg.slippage) if side == 'BUY' else low * (1 - cfg.slippage)
    price = math.ceil((price - 1e-9) * 100) / 100 if side == 'BUY' else math.floor((price + 1e-9) * 100) / 100
    if price >= upper - .005 and side == 'BUY' or price <= lower + .005 and side == 'SELL':
        return None, 'SLIPPAGE_EXCEEDS_EXECUTABLE_LIMIT'
    # Minute OHLC gives a conservative adverse-price observation, not a queue guarantee.
    return price, None

def read_minutes(state, rule, start, end):
    """Read enough complete bars to warm the first decision without future rows."""
    import json
    args = []
    pool = ""
    if "symbols" in rule:
        pool = " AND symbol IN (SELECT value FROM json_each(?))"
        args.append(json.dumps(rule["symbols"]))
    with closing(connect(state)) as db:
        prior = db.execute("SELECT DISTINCT asof FROM minutes WHERE asof < ?"+pool+
            " ORDER BY asof DESC LIMIT ?", [start, *args, rule["signal"].get("lookback",60)]).fetchall()
        low = prior[-1][0] if prior else start
        frame = pd.read_sql_query("SELECT * FROM minutes WHERE asof>=? AND asof<=?"+pool+
            " ORDER BY asof,symbol",db,params=[low,end+"T23:59:59+08:00",*args])
    if frame.empty:
        raise ValueError("所选区间没有分钟历史行情，请在数据与接口导入分钟数据")
    frame=frame[frame.symbol.isin([s for s in frame.symbol.unique() if main_board(s)])].reset_index(drop=True)
    frame["date"]=frame["asof"].str[:10]
    return frame


def minute_replay(state, rule, cfg, start, end, code, daily_bars, market, *, frame=None, activated=None, pauses=(), intraday=None, observation_times=None):
    from .research_rules import settings
    if settings(state).get("allow_python_strategies") is not True:
        raise ValueError("请在设置中启用受信任的本地 Python 策略")
    if frame is None:
        frame=read_minutes(state,rule,start,end)
    if frame.empty or not (frame.date>=start).any():
        raise ValueError("所选期间没有沪深主板分钟行情")
    if not code:
        raise ValueError("分钟策略需要 Python 策略文件")
    scope={"__name__":"user_strategy","__file__":rule["signal"]["file"]}
    exec(compile(code,scope["__file__"],"exec"),scope)
    score=scope.get("score")
    if not callable(score):
        raise ValueError("分钟策略需要定义 score(history)")
    hasher=hashlib.sha256()
    for i in range(0,len(frame),10000):
        hasher.update(frame.iloc[i:i+10000].to_csv(index=False,lineterminator="\n",float_format="%.15g").encode())
    hist_size=rule["signal"].get("lookback",60)
    config=SimpleNamespace(slippage=cfg["slippage_bps"]/10000)
    fee_policy=dict(commission_rate=cfg["commission_bps"]/10000,minimum_commission=cfg["minimum_commission"])
    for key, dest in [("stamp_bps","stamp_rate"),("transfer_bps","transfer_rate")]:
        if cfg.get(key) is not None:
            fee_policy[dest]=cfg[key]/10000
    sessions=sorted(set(frame.loc[frame.date>=start,"date"]).union(d for d in market["dates"] if start<=d<=end))
    market_daily={(r["date"],r["symbol"]):r for r in daily_bars.to_dict("records")}
    action_dates={(r["ex_date"],r["symbol"]) for r in market["actions"]}
    ordered=list(frame.groupby("asof",sort=False).indices.items())
    spans={stamp:(int(loc[0]),int(loc[-1])+1) for stamp,loc in ordered}
    stamps=list(spans)
    by_day=defaultdict(list)
    for i,stamp in enumerate(stamps):
        by_day[stamp[:10]].append((i,stamp))
    cash=prior_nav=highwater=cfg["initial_cash"]
    holdings={}; prior_values={}; unresolved=set(); prior_unknown=set()
    daily=[]; fills=[]; positions=[]; events=[]; targets=[]; attribution=[]
    fraction=cfg["daily_participation_pct"]/100
    max_positions=rule["top_n"]

    def permitted(stamp):
        available=(pd.Timestamp(stamp)+timedelta(minutes=1)).isoformat()
        if activated and available < activated:
            return False
        return not any(lo <= available and (hi is None or available < hi) for lo,hi in pauses)
    for day in sessions:
        day_fees=turnover=0.
        movement=defaultdict(float);pending={}; last={};seen_symbols={}
        for sym,pos in holdings.items():
            official=market_daily.get((day,sym),{})
            factor=official.get("adj_factor")
            changed=pd.notna(factor) and pd.notna(pos["factor"]) and not math.isclose(factor,pos["factor"],rel_tol=1e-6)
            if changed or (day,sym) in action_dates:
                unresolved.add(sym)
                events.append(dict(date=day,symbol=sym,event="UNKNOWN_MINUTE_CORPORATE_ACTION",reason="分钟策略的除权日持仓需要独立逐笔核算"))
        for idx,stamp in by_day.get(day,[]):
            tick=pd.Timestamp(stamp)
            clock=tick.strftime("%H:%M")
            if not ("09:30"<=clock<="11:30" or "13:00"<=clock<="15:00"):
                continue
            lo,hi=spans[stamp];observed={r["symbol"]:r for r in frame.iloc[lo:hi].to_dict("records")}
            last.update(observed)
            if stamp in pending and permitted(stamp):
                source, target, prior_seen = pending.pop(stamp)
                for side, symbols in [("SELL",[s for s in holdings if s not in target]),("BUY",[s for s in target if s not in holdings])]:
                    for sym in symbols:
                        reason=None
                        if sym in unresolved:
                            reason="UNRESOLVED_CORPORATE_ACTION"
                        elif side=="SELL" and holdings[sym]["entry"]>=day:
                            reason="T_PLUS_ONE"
                        elif side=="BUY" and len(holdings)>=max_positions:
                            reason="POSITION_CAPACITY"
                        elif sym not in observed or sym not in prior_seen or seen_symbols.get(sym) != (tick-timedelta(minutes=1)).isoformat():
                            reason="NEXT_MINUTE_MISSING"
                        if not reason:
                            obs=observed[sym];official={} if observation_times is not None else market_daily.get((day,sym),{})
                            upper=obs.get("limit_up") if pd.notna(obs.get("limit_up")) else official.get("limit_up")
                            lower=obs.get("limit_down") if pd.notna(obs.get("limit_down")) else official.get("limit_down")
                            halt=obs.get("suspended") if pd.notna(obs.get("suspended")) else official.get("suspended")
                            if halt==1 or (cfg["execution_mode"]=="strict" and not (pd.notna(upper) and pd.notna(lower) and halt==0)):
                                reason="MISSING_LIMIT_OR_SUSPENSION_EVIDENCE"
                            else:
                                bar=dict(obs,upper=upper if pd.notna(upper) else math.inf,
                                         lower=lower if pd.notna(lower) else 0.,qualified=True)
                                price,reason=execution(bar,side,config)
                        if reason:
                            events.append(dict(date=day,asof=stamp,symbol=sym,event=side+"_BLOCKED",reason=reason))
                            continue
                        capacity=int(obs["volume"]*fraction//100)*100
                        if side=="BUY":
                            if prior_nav is None or unresolved:
                                qty=0
                            else:
                                qty=min(capacity,affordable_quantity(min(cash,prior_nav/max_positions),price,day,fee_policy))
                        else:
                            qty=min(capacity,holdings[sym]["qty"])
                        if qty<=0:
                            events.append(dict(date=day,asof=stamp,symbol=sym,event=side+"_BLOCKED",reason="CASH_OR_MINUTE_VOLUME_BELOW_LOT"))
                            continue
                        value=money(price*qty);fees=trade_fees(value,side,day,fee_policy)
                        delta=(value if side=="SELL" else -value)-fees["total"]
                        cash=money(cash+delta);movement[sym]+=delta;turnover+=value;day_fees+=fees["total"]
                        if side=="BUY":
                            holdings[sym]=dict(qty=qty,entry=day,factor=market_daily.get((day,sym),{}).get("adj_factor"))
                        else:
                            holdings[sym]["qty"]-=qty
                            if holdings[sym]["qty"]==0:del holdings[sym]
                        fills.append(dict(id=len(fills),date=day,decision_date=day,signal_asof=source,
                            signal_available_at=(pd.Timestamp(source)+timedelta(minutes=1)).isoformat(),fill_asof=stamp,
                            fill_available_at=(tick+timedelta(minutes=1)).isoformat(),symbol=sym,side=side,quantity=qty,shares=qty,
                            raw_reference=obs["high" if side=="BUY" else "low"],price=price,value=value,cost=fees["total"],
                            fees=fees,cash_after=cash,actual_fill=False))
                        if observation_times is not None:
                            fills[-1]["signal_observed_at"]=observation_times.get((source,sym))
                            fills[-1]["fill_observed_at"]=observation_times.get((stamp,sym))
            for sym in observed:
                seen_symbols[sym]=stamp
            # No implicit carry across the lunch break or into the following session.
            dest=(tick+timedelta(minutes=2)).isoformat()
            if not permitted(stamp) or not (("09:30"<=clock<="11:28") or ("13:00"<=clock<="14:58")):
                continue
            begin=spans[stamps[max(0,idx-hist_size+1)]][0]
            history=frame.iloc[begin:hi].copy()
            try:
                reading=score(history)
                if reading is None:
                    continue
                if not isinstance(reading,(dict,pd.Series)):
                    raise ValueError("需要返回证券分数字典、Series 或 None")
                scores=pd.Series(reading,dtype=float)
                if not scores.index.is_unique or not scores.index.isin(history.symbol.unique()).all():
                    raise ValueError("返回重复或尚无历史观测的证券")
            except Exception as exc:
                raise ValueError(f"分钟策略在 {stamp} 运行失败：{exc}") from exc
            shortlist=sorted(((float(v),s) for s,v in scores.items() if np.isfinite(v) and v>=rule.get("min_score",-math.inf)
                and s in observed and observed[s]["close"]<=rule.get("max_price",math.inf)),key=lambda pair:(-pair[0],pair[1]))
            chosen=[sym for _,sym in shortlist[:max_positions]]
            targets.append(dict(date=day,asof=stamp,symbols=chosen))
            pending[dest]=(stamp,chosen,set(observed))
        for dest,(source,target,_) in pending.items():
            if intraday is not None and dest > intraday:
                continue
            events.append(dict(date=day,asof=dest,event="NO_SIMULATED_ORDER",reason="NEXT_MINUTE_MISSING",signal_asof=source))
        values={}; unknown=set(unresolved)
        for sym,pos in holdings.items():
            official=market_daily.get((day,sym),{});close=official.get("close")
            if pd.isna(close) and sym in last and (last[sym]["asof"][11:16] in ("14:59","15:00") or intraday and day==intraday[:10]):
                close=last[sym]["close"]
            if pd.isna(close) or close<=0:
                unknown.add(sym);value=None
            else:
                value=pos["qty"]*close;values[sym]=value
            positions.append(dict(date=day,symbol=sym,shares=pos["qty"],quantity=pos["qty"],
                                  raw_close=close,investment_value=value,unknown_mark=sym in unknown))
        nav=None if unknown else cash+sum(values.values())
        if nav is not None:highwater=max(highwater,nav)
        daily.append(dict(date=day,nav=nav,cash=cash,positions=len(holdings),cost=money(day_fees),gross_turnover=turnover/nav if nav else None,
            return_net=nav/prior_nav-1 if nav is not None and prior_nav else None,drawdown=nav/highwater-1 if nav is not None else None,
            stock_exposure=sum(values.values())/nav if nav else None,unknown_symbols=sorted(unknown)))
        for sym in sorted(set(values)|set(prior_values)|set(movement)|unknown|prior_unknown):
            pnl=None if sym in unknown or sym in prior_unknown else money(values.get(sym,0)-prior_values.get(sym,0)+movement.get(sym,0))
            attribution.append(dict(date=day,symbol=sym,pnl=pnl))
        prior_values=values;prior_unknown=unknown;prior_nav=nav
    result=dict(daily=daily,trades=fills,holdings=positions,events=events,targets=targets,attribution=attribution,corporate_cashflows=[],
                parameters=dict(cfg),minute_sha256=hasher.hexdigest(),assumptions="沪深主板分钟观测模拟。每根分钟线至少延后一分钟才可见，信号后的第二个连续分钟按买入高价或卖出低价加滑点模拟。隔夜持仓遇到除权或未知估值会标记净值缺口。")
    bm=pd.DataFrame(market["benchmarks"])
    if bm.empty:
        bench=pd.DataFrame(index=pd.DatetimeIndex(sessions))
    else:
        bench=bm.pivot(index="date",columns="symbol",values="close").rename(columns={"000905.SH":"CSI500","000300.SH":"CSI300"})
        bench.index=pd.DatetimeIndex(bench.index)
    anchor=max([d for d in market["dates"] if d<start],default=sessions[0])
    result["summary"],result["annual"]=summarize(result,bench,cfg["initial_cash"],pd.Timestamp(anchor))
    result["summary"]["execution_protocol"]="conservative_next_consecutive_minute_integer_shares"
    result["summary"]["integer_share_simulation"]=True
    if not result["summary"]["path_qualified"]:result["summary"]["return_net"]=result["summary"]["net_return"]=None
    nav_by_date={r["date"]:r["nav"] for r in daily}
    for pos in positions:
        nav=nav_by_date[pos["date"]]
        pos["weight"]=pos["investment_value"]/nav if nav and pos["investment_value"] is not None else None
    return result
