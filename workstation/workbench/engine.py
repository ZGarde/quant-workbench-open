"""Small-capital, integer-share next-open research ledger.

All selection inputs are from D close. E open, official limits and suspension
status decide execution; E close/volume never decide an opening order. Prices
are raw CNY. Corporate distributions use dated source events, never inferred
shares from adjustment factors. This is a simulated reference book, not fills.
"""
from __future__ import annotations

from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP, ROUND_CEILING, ROUND_FLOOR
import math
import re

import numpy as np
import pandas as pd

def summarize(result,benchmarks,initial,anchor):
    f=pd.DataFrame(result["daily"]); dates=pd.DatetimeIndex(f.date)
    nav=pd.Series(f.nav.to_numpy(dtype=float),index=dates)
    known=bool(np.isfinite(nav).all()); net=float(nav.iloc[-1]/initial-1) if np.isfinite(nav.iloc[-1]) else None
    bm={}
    full_dates=pd.DatetimeIndex([anchor]).append(dates)
    for name in benchmarks:
        s=benchmarks[name].reindex(full_dates)
        bm[name]=float(s.iloc[-1]/s.iloc[0]-1) if np.isfinite(s).all() else None
    curve=np.r_[initial,nav.to_numpy()]; returns=pd.Series(curve).pct_change(fill_method=None).iloc[1:]
    dd=float(np.min(curve/np.maximum.accumulate(curve)-1)) if known else None
    vol=float(returns.std(ddof=1)*np.sqrt(252)) if known and len(f)>1 else None
    summary=dict(return_net=net,net_return=net,path_qualified=known,max_drawdown=dd,
        initial_cash=initial,end_nav=float(nav.iloc[-1]) if np.isfinite(nav.iloc[-1]) else None,
        annualized_return=(1+net)**(252/len(f))-1 if known and net is not None else None,
        annualized_volatility=vol,sharpe=float(returns.mean()*252/vol) if vol and vol>0 else None,
        benchmark_return=bm.get("CSI500"),benchmark_returns=bm,
        excess_returns={k:net-v if net is not None and v is not None else None for k,v in bm.items()},
        sessions=len(f),first_session=f.date.iloc[0],last_session=f.date.iloc[-1],
        cost_cny=float(f.cost.sum()),trade_count=len(result["trades"]),
        annualized_half_turnover=float(f.gross_turnover.sum()/2*252/len(f)),
        unknown_nav_days=int(nav.isna().sum()),mean_exposure=float(f.stock_exposure.mean()),
        execution_protocol="D_close_signal_E_close_fractional_reference",actual_share_execution=False,
        target_count=len(result["targets"]))
    annual=[]; prev=initial; prev_date=anchor
    for year,sub in nav.groupby(nav.index.year):
        rec=dict(year=int(year),return_net=float(sub.iloc[-1]/prev-1) if np.isfinite(sub.iloc[-1]) and np.isfinite(prev) else None,
                 path_qualified=bool(np.isfinite(sub).all()),sessions=len(sub),benchmarks={})
        for name in benchmarks:
            a,b=benchmarks[name].reindex([prev_date,sub.index[-1]])
            rec["benchmarks"][name]=float(b/a-1) if np.isfinite(a) and np.isfinite(b) else None
        annual.append(rec);prev=sub.iloc[-1];prev_date=sub.index[-1]
    return summary,annual

def tax_rate(buy_date, sell_date):
    buy, sell = pd.Timestamp(buy_date), pd.Timestamp(sell_date)
    if sell < buy:
        raise ValueError('DIVIDEND_HOLDING_DATES_INVALID')
    # Holding period ends on the day before sale; natural month/year boundaries.
    return .2 if sell <= buy + pd.DateOffset(months=1) else .1 if sell <= buy + pd.DateOffset(years=1) else 0.


def money(value):
    return float(Decimal(str(value)).quantize(Decimal('.01'), rounding=ROUND_HALF_UP))


def main_board(symbol):
    return bool(re.fullmatch(r'(?:00[0123]\d{3}\.SZ|60[0135]\d{3}\.SH)', str(symbol)))


def trade_fees(value: float, side: str, day: str, policy=None) -> dict:
    """Same fee schedule for research and paper; minimum applies per order."""
    if not math.isfinite(value) or value < 0 or side not in ('BUY', 'SELL'):
        raise ValueError('SMALL_CAPITAL_INVALID_FEE_INPUT')
    day = str(pd.Timestamp(day).date())
    if value == 0:
        return dict(commission=0., stamp_tax=0., transfer_fee=0., total=0.)
    policy = policy or {}
    commission = money(max(policy.get('minimum_commission', 5.), value*policy.get('commission_rate', .0003)))
    stamp_tax = money(value*policy.get('stamp_rate', .0005 if day >= '2023-08-28' else .001)) if side == 'SELL' else 0.
    transfer_fee = money(value*policy.get('transfer_rate', .00001 if day >= '2022-04-29' else .00002))
    return dict(commission=commission, stamp_tax=stamp_tax, transfer_fee=transfer_fee,
                total=money(commission+stamp_tax+transfer_fee))


def affordable_quantity(budget, price, day, policy=None):
    if not np.isfinite(price) or price <= 0 or budget <= 0:
        return 0
    qty = max(0, int(budget//(100*price))*100)
    while qty and money(qty*price)+trade_fees(money(qty*price), 'BUY', day, policy)['total'] > budget+1e-8:
        qty -= 100
    return qty


def slipped_price(raw, side, slippage=.0005):
    """Adverse slippage rounded away from the raw quote to the CNY .01 tick."""
    multiplier = Decimal('1') + Decimal(str(slippage))*(1 if side == 'BUY' else -1)
    return float((Decimal(str(raw))*multiplier).quantize(Decimal('.01'),
                  rounding=ROUND_CEILING if side == 'BUY' else ROUND_FLOOR))


def _date(value):
    if value is None or pd.isna(value) or str(value) in ('', 'NaT', 'nan'):
        return None
    return str(pd.to_datetime(str(value), format='%Y%m%d' if re.fullmatch(r'\d{8}', str(value)) else None).date())


class Engine:
    def __init__(self, panels, benchmarks, corporate_actions=None):
        self.p, self.b = panels, benchmarks
        self.calendar = pd.DatetimeIndex(panels['raw_close'].index)
        self.days = [str(d.date()) for d in self.calendar]
        self.symbols = list(panels['raw_close'].columns)
        self.numbers = {s:j for j,s in enumerate(self.symbols)}
        self.a = {name:panels[name].reindex(index=self.calendar, columns=self.symbols).to_numpy()
                  for name in ('raw_open', 'raw_close', 'adj_factor', 'eligible', 'adv',
                               'limit_up', 'limit_down', 'suspended', 'suspension_evidence_available')}
        self.board = np.array([main_board(s) for s in self.symbols])
        self.proxy = panels.get('valuation_is_proxy', pd.DataFrame(False, index=self.calendar, columns=self.symbols)).to_numpy()
        self.records, self.exdates, self.conflicts = defaultdict(list), defaultdict(list), defaultdict(list)
        self.actions = []
        if isinstance(corporate_actions, pd.DataFrame):
            corporate_actions = corporate_actions.to_dict('records')
        seen = set()
        for raw in corporate_actions or []:
            symbol = raw.get('symbol', raw.get('ts_code'))
            if symbol not in self.numbers or raw.get('div_proc', '实施') != '实施':
                continue
            event = dict(raw, symbol=symbol, j=self.numbers[symbol])
            for name in ('record_date', 'ex_date', 'pay_date', 'div_listdate', 'available_date'):
                event[name] = _date(raw.get(name))
            if not event['available_date']:
                event['available_date'] = max(filter(None, (_date(raw.get('ann_date')), _date(raw.get('imp_ann_date')))), default=None)
            if not event['record_date'] or not event['ex_date']:
                continue
            for name in ('cash_div_tax', 'stk_div', 'stk_bo_rate', 'stk_co_rate'):
                try:
                    event[name] = float(raw.get(name))
                except (ValueError, TypeError):
                    event[name] = float('nan')
            identity = tuple(event.get(k) for k in ('symbol','record_date','ex_date','pay_date','div_listdate',
                                'available_date','cash_div_tax','stk_div','stk_bo_rate','stk_co_rate','conflict'))
            if identity in seen:
                continue
            seen.add(identity)
            event['id'] = len(self.actions)
            self.actions.append(event)
            self.records[event['record_date']].append(event)
            self.exdates[event['ex_date']].append(event)
            if event.get('conflict_from'):
                conflict_day = _date(event['conflict_from'])
                location = self.calendar.searchsorted(pd.Timestamp(conflict_day))
                if location < len(self.days):
                    self.conflicts[self.days[location]].append(event)

    def replay(self, score, parameters, start, end, initial_cash=5000., details=True):
        if not np.isfinite(initial_cash) or initial_cash <= 0:
            raise ValueError('SMALL_CAPITAL_INVALID_INITIAL_CASH')
        freq, top_n = int(parameters['rebalance_sessions']), int(parameters['top_n'])
        buffer = float(parameters.get('rank_buffer', 1))
        max_price = float(parameters.get('max_price', float('inf')))
        slip = float(parameters.get('slippage', .0005))
        participation = float(parameters.get('daily_participation', .005))
        if freq < 1 or top_n < 1 or buffer < 1 or max_price <= 0 or not 0 <= slip < .05 or not 0 < participation <= 1:
            raise ValueError('SMALL_CAPITAL_INVALID_PARAMETERS')
        scores = score.reindex(index=self.calendar, columns=self.symbols).to_numpy(dtype=float)
        rows = np.flatnonzero((self.calendar >= pd.Timestamp(start)) & (self.calendar <= pd.Timestamp(end)))
        if not len(rows):
            raise ValueError('NO_REPLAY_DATES')
        a, days = self.a, self.days
        cash = float(initial_cash)
        lots, entitlements, pending_shares = {}, [], []
        unresolved = set()
        daily, trades, holdings, events, targets, cashflows = [], [], [], [], [], []
        previous_nav = highwater = float(initial_cash)
        last_rebalance = None
        bm_anchor = self.b.iloc[max(0, rows[0]-1)]
        last_raw = {}
        last_raw_day = {}
        last_factor = {}
        prior_assets = {}
        prior_unknown = set()
        attribution = []

        def quantity(j):
            return sum(l['quantity'] for l in lots.get(j, []))

        def emit(day, event, **kw):
            events.append(dict(date=day, event=event, **kw))

        def mark(t, opening=False):
            prices = a['raw_open' if opening else 'raw_close'][t]
            values, unknown = {}, set(unresolved)
            for j in lots:
                price = prices[j]
                if not np.isfinite(price) or price <= 0:
                    # Only official full-day suspension with a raw historical
                    # anchor is a permitted stale mark, never an executable price.
                    crossed_action = any(e['j'] == j and e['active'] and e['ex_date'] > last_raw_day.get(j, '')
                                         for e in entitlements)
                    if a['suspended'][t,j] == True and a['suspension_evidence_available'][t,j] == True and not crossed_action:
                        price = last_raw.get(j, float('nan'))
                if not np.isfinite(price) or price <= 0:
                    unknown.add(j)
                else:
                    values[j] = quantity(j)*float(price)
            receivable = sum(e['gross']-e['tax_due'] for e in entitlements if e['active'] and not e['paid'])
            for item in pending_shares:
                if not item['credited']:
                    price = prices[item['j']]
                    if not np.isfinite(price) or price <= 0:
                        unknown.add(item['j'])
                    else:
                        receivable += item['quantity']*price
            return (cash+sum(values.values())+receivable if not unknown else None), values, unknown, receivable

        def execution_price(j, t, side):
            raw = a['raw_open'][t,j]
            up, down = a['limit_up'][t,j], a['limit_down'][t,j]
            if not np.isfinite(raw) or raw <= 0 or a['suspended'][t,j] == True:
                return None, 'OPEN_UNAVAILABLE_OR_SUSPENDED'
            relaxed = parameters.get('execution_mode') == 'ohlc'
            if not relaxed and a['suspension_evidence_available'][t,j] != True:
                return None, 'SUSPENSION_STATUS_UNKNOWN'
            if not relaxed and (not np.isfinite(up) or not np.isfinite(down)):
                return None, 'UNKNOWN_OFFICIAL_LIMIT'
            up = up if np.isfinite(up) else math.inf
            down = down if np.isfinite(down) else 0.
            if raw >= up-.005 or raw <= down+.005:
                return None, 'OPEN_AT_OFFICIAL_LIMIT'
            price = slipped_price(raw,side,slip)
            if price >= up-.005 or price <= down+.005 or price <= 0:
                return None, 'SLIPPAGE_AT_OFFICIAL_LIMIT'
            return price, None

        def dispose(j, qty, t):
            nonlocal cash
            day = days[t]
            tax = 0.
            for lot in lots[j]:
                take = min(qty, lot['quantity']) if lot['available_date'] < day else 0
                if not take:
                    continue
                for e in entitlements:
                    if e['j'] != j or e['record_date'] >= day:
                        continue
                    entitled = e['remaining'].get(lot['id'], 0)
                    used = min(take, entitled)
                    if used:
                        charge = money(used*e['taxable_per_share']*tax_rate(lot['buy_date'], day))
                        e['remaining'][lot['id']] -= used
                        if e['paid']:
                            cash = money(cash-charge)
                            tax += charge
                            cashflows.append(dict(date=day, symbol=self.symbols[j], kind='DIVIDEND_TAX', amount=-charge))
                        else:
                            e['tax_due'] = money(e['tax_due']+charge)
                lot['quantity'] -= take
                qty -= take
            if qty:
                raise AssertionError('SMALL_CAPITAL_T1_OR_FIFO_VIOLATION')
            lots[j] = [l for l in lots[j] if l['quantity']]
            if not lots[j]:
                del lots[j]
            return tax

        for t in rows:
            day, d = days[t], t-1
            daily_fee = gross = 0.
            trade_start, flow_start = len(trades), len(cashflows)
            # Register entitlements on record-date close; activate on ex-date,
            # pay only when the actual declared pay date has arrived.
            for e in entitlements:
                if not e['active'] and e['ex_date'] <= day:
                    e['active'] = True
                    if e['share_quantity']:
                        for lot in e['record_lots']:
                            amount = lot['quantity']*e['stk_div']
                            if not np.isclose(amount, round(amount), atol=1e-8) or not e['div_listdate']:
                                unresolved.add(e['j'])
                                emit(day, 'UNKNOWN_CORPORATE_ACTION', symbol=self.symbols[e['j']], reason='FRACTIONAL_OR_UNDATED_SHARE_ENTITLEMENT')
                                continue
                            pending_shares.append(dict(j=e['j'], quantity=int(round(amount)), buy_date=lot['buy_date'],
                                available_date=e['div_listdate'], id=f"bonus_{e['id']}_{lot['id']}", credited=False))
                    emit(day, 'DIVIDEND_ENTITLEMENT', symbol=self.symbols[e['j']], gross=e['gross'], shares=e['share_quantity'])
                if e['active'] and not e['paid'] and e['pay_date'] <= day:
                    net = money(e['gross']-e['tax_due'])
                    cash = money(cash+net)
                    daily_fee += e['tax_due']
                    e['paid'] = True
                    cashflows.append(dict(date=day, symbol=self.symbols[e['j']], kind='CASH_DIVIDEND_NET_ACCRUED_TAX', amount=net))
            for item in pending_shares:
                if not item['credited'] and item['available_date'] <= day:
                    lots.setdefault(item['j'], []).append(dict(item, available_date=days[max(0,t-1)]))
                    item['credited'] = True
            for j in list(lots):
                factor = a['adj_factor'][t,j]
                prior = last_factor.get(j)
                if prior is not None and np.isfinite(factor) and not np.isclose(factor, prior, rtol=1e-6, atol=1e-8):
                    matched = [e for e in entitlements if e['j'] == j and e['ex_date'] == day and e['active']]
                    if not matched:
                        unresolved.add(j)
                        emit(day, 'UNKNOWN_CORPORATE_ACTION', symbol=self.symbols[j], reason='UNEXPLAINED_ADJUSTMENT_FACTOR_CHANGE')
                if np.isfinite(factor):
                    last_factor[j] = float(factor)
            nav, _, unknown, _ = mark(t, opening=True)
            due = last_rebalance is None or t-last_rebalance >= freq
            # A known empty score is an explicit cash signal. Missing readiness
            # must be handled by the signal producer before calling this engine.
            if d >= 0 and lots and not np.isfinite(scores[d]).any():
                due = True
            paused = any(lo <= day and (hi is None or day < hi) for lo,hi in parameters.get("paused_periods", ()))
            missed_open = "observed_sessions" in parameters and day not in parameters["observed_sessions"]
            if due and d >= 0 and (paused or missed_open):
                emit(day, "NO_SIMULATED_ORDER", reason="ACCOUNT_PAUSED" if paused else "NO_OPEN_WINDOW_OBSERVATION")
            if d >= 0 and due and not paused and not missed_open:
                if nav is None:
                    emit(day, 'BLOCKED_KEEP_HOLDINGS', reason='UNKNOWN_OPEN_VALUATION', unknown_symbols=[self.symbols[j] for j in unknown])
                else:
                    valid = self.board & (a['eligible'][d] == True) & np.isfinite(scores[d]) & np.isfinite(a['raw_close'][d]) & (a['raw_close'][d] <= max_price)
                    valid &= a['raw_close'][d] > 0
                    ids = np.flatnonzero(valid)
                    order = ids[np.lexsort((ids, -scores[d,ids]))]
                    retain = [int(j) for j in order[:int(math.ceil(top_n*buffer))] if j in lots][:top_n]
                    chosen = list(retain)
                    budget = nav/top_n
                    for j in order:
                        j = int(j)
                        if len(chosen) >= top_n:
                            break
                        if j in chosen:
                            continue
                        price, reason = execution_price(j,t,'BUY')
                        if reason:
                            emit(day, 'BUY_BLOCKED', symbol=self.symbols[j], reason=reason)
                            continue
                        if affordable_quantity(budget, price, day, parameters) >= 100:
                            chosen.append(j)
                    targets.append(dict(date=day, decision_date=days[d], symbols=[self.symbols[j] for j in chosen],
                                        weights={self.symbols[j]:1/top_n for j in chosen}, target_exposure=len(chosen)/top_n))
                    for j in list(lots):
                        if j in chosen:
                            continue
                        if not np.isfinite(a['raw_close'][d,j]):
                            emit(day, 'SELL_BLOCKED', symbol=self.symbols[j], reason='MISSING_DECISION_DAY_MARK')
                            continue
                        qty = sum(l['quantity'] for l in lots[j] if l['available_date'] < day)
                        price, reason = execution_price(j,t,'SELL')
                        capacity = a['adv'][d,j]*participation
                        if not reason and ((not np.isfinite(capacity) and parameters.get('execution_mode') != 'ohlc') or qty*price > capacity):
                            reason = 'PAST_ADV_CAPACITY'
                        if reason or not qty:
                            emit(day, 'SELL_BLOCKED', symbol=self.symbols[j], reason=reason or 'T_PLUS_ONE')
                            continue
                        value = money(qty*price)
                        fees = trade_fees(value, 'SELL', day, parameters)
                        cash = money(cash+value-fees['total'])
                        tax = dispose(j,qty,t)
                        daily_fee += fees['total']+tax
                        gross += value
                        trades.append(dict(id=len(trades), date=day, decision_date=days[d], symbol=self.symbols[j], side='SELL',
                            quantity=qty, shares=qty, price=price, value=value, cost=fees['total'], dividend_tax=tax, fees=fees,
                            raw_reference=float(a['raw_open'][t,j]), actual_fill=False, cash_after=cash))
                    for j in chosen:
                        if j in lots or len(lots) >= top_n:
                            continue
                        price, reason = execution_price(j,t,'BUY')
                        if reason:
                            continue
                        capacity = a['adv'][d,j]*participation
                        available = min(cash, budget, capacity) if np.isfinite(capacity) else 0.
                        if parameters.get('execution_mode') == 'ohlc' and not np.isfinite(capacity):
                            available = min(cash, budget)
                        qty = affordable_quantity(available,price,day,parameters)
                        if not qty:
                            emit(day, 'BUY_BLOCKED', symbol=self.symbols[j], reason='INSUFFICIENT_CASH_OR_CAPACITY')
                            continue
                        value = money(qty*price)
                        fees = trade_fees(value, 'BUY', day, parameters)
                        cash = money(cash-value-fees['total'])
                        if cash < -1e-7:
                            raise AssertionError('SMALL_CAPITAL_NEGATIVE_CASH')
                        trade_id = len(trades)
                        lots[j] = [dict(id=trade_id, quantity=qty, buy_date=day, available_date=day)]
                        last_factor[j] = float(a['adj_factor'][t,j])
                        daily_fee += fees['total']
                        gross += value
                        trades.append(dict(id=trade_id, date=day, decision_date=days[d], symbol=self.symbols[j], side='BUY',
                            quantity=qty, shares=qty, price=price, value=value, cost=fees['total'], fees=fees,
                            raw_reference=float(a['raw_open'][t,j]), actual_fill=False, cash_after=cash))
                    last_rebalance = t
            # Record close ownership after today's trades. Invalid dated terms
            # cannot be replaced by an adjustment-factor total-return proxy.
            for revision in self.conflicts.get(day, []):
                if any(e['j']==revision['j'] and e['ex_date']==revision['ex_date'] for e in entitlements):
                    unresolved.add(revision['j'])
                    emit(day, 'UNKNOWN_CORPORATE_ACTION', symbol=self.symbols[revision['j']], reason='NEWLY_KNOWN_CONFLICTING_TERMS')
            known_records = [e for e in self.records.get(day, []) if e['available_date'] and e['available_date'] <= day]
            def economic_terms(e):
                return tuple(e.get(k) for k in ('record_date','ex_date','pay_date','div_listdate',
                    'cash_div_tax','stk_div','stk_bo_rate','stk_co_rate'))
            for event in known_records:
                j = event['j']
                if j not in lots:
                    continue
                peers = [e for e in known_records if e['j']==j and e['ex_date']==event['ex_date']]
                # A flag produced over the whole source archive is not itself
                # historical knowledge. Compare only versions known this close.
                conflict = len({economic_terms(e) for e in peers}) > 1
                if any(e['j']==j and e['ex_date']==event['ex_date'] for e in entitlements):
                    continue
                terms = [event[k] for k in ('cash_div_tax','stk_div','stk_bo_rate','stk_co_rate')]
                # Share dividends are taxable at actual face value, which is
                # not uniformly CNY 1 across A shares. Missing face-value
                # evidence cannot silently become a guessed tax amount.
                face = event.get('share_face_value')
                face_known = isinstance(face,(int,float)) and np.isfinite(face) and face > 0
                okay = (not conflict
                        and all(np.isfinite(v) and v >= 0 for v in terms)
                        and event['record_date'] < event['ex_date']
                        and (event['pay_date'] or event['cash_div_tax'] == 0)
                        and (event['stk_bo_rate'] == 0 or face_known))
                if not okay:
                    unresolved.add(j)
                    emit(day, 'UNKNOWN_CORPORATE_ACTION', symbol=self.symbols[j], reason='INCOMPLETE_OR_CONFLICTING_TERMS')
                    continue
                record_lots = [dict(l) for l in lots[j]]
                qty = quantity(j)
                entitlements.append(dict(event, active=False, paid=False,
                    pay_date=event['pay_date'] or event['ex_date'],
                    gross=money(qty*event['cash_div_tax']), tax_due=0.,
                    taxable_per_share=event['cash_div_tax']+event['stk_bo_rate']*(face if face_known else 0.),
                    record_lots=record_lots, remaining={l['id']:l['quantity'] for l in record_lots},
                    share_quantity=qty*event['stk_div']))
            nav, values, unknown, receivable = mark(t)
            for j in lots:
                if np.isfinite(a['raw_close'][t,j]) and a['raw_close'][t,j] > 0:
                    last_raw[j] = float(a['raw_close'][t,j])
                    last_raw_day[j] = day
            if nav is not None:
                highwater = max(highwater,nav)
            bm = self.b.iloc[t]/bm_anchor*initial_cash
            daily.append(dict(date=day, nav=nav, cash=cash, positions=len(lots), cost=money(daily_fee),
                return_net=nav/previous_nav-1 if nav is not None and previous_nav is not None else None,
                benchmark_nav=float(bm.get('CSI500',np.nan)), benchmark_csi300_nav=float(bm.get('CSI300',np.nan)),
                gross_turnover=gross/(nav+daily_fee) if nav else None, drawdown=nav/highwater-1 if nav else None,
                stock_exposure=sum(values.values())/nav if nav else None, receivable=receivable,
                unknown_symbols=[self.symbols[j] for j in sorted(unknown)]))
            end_assets = defaultdict(float, values)
            for e in entitlements:
                if e['active'] and not e['paid']:
                    end_assets[e['j']] += e['gross'] - e['tax_due']
            for item in pending_shares:
                if not item['credited'] and item['j'] not in unknown:
                    end_assets[item['j']] += item['quantity'] * a['raw_close'][t,item['j']]
            movement = defaultdict(float)
            for tr in trades[trade_start:]:
                movement[self.numbers[tr['symbol']]] += tr['value'] * (1 if tr['side']=='SELL' else -1) - tr['cost']
            for flow in cashflows[flow_start:]:
                movement[self.numbers[flow['symbol']]] += flow['amount']
            for j in sorted(set(end_assets)|set(prior_assets)|set(movement)|unknown|prior_unknown):
                pnl = None if j in unknown or j in prior_unknown else money(end_assets.get(j,0)-prior_assets.get(j,0)+movement.get(j,0))
                attribution.append(dict(date=day,symbol=self.symbols[j],pnl=pnl))
            prior_assets,prior_unknown = dict(end_assets),set(unknown)
            previous_nav = nav
            if details:
                holdings.extend(dict(date=day, symbol=self.symbols[j], shares=quantity(j), quantity=quantity(j),
                    investment_value=values.get(j), raw_close=last_raw.get(j), unknown_mark=j in unknown,
                    weight=values.get(j,0)/nav if nav else None) for j in sorted(lots))
        result = dict(daily=daily, trades=trades, holdings=holdings, events=events, targets=targets,
                      parameters=dict(parameters), attribution=attribution,corporate_cashflows=cashflows)
        result['summary'], result['annual'] = summarize(result,self.b,initial_cash,self.calendar[max(0,rows[0]-1)])
        result['summary'].update(execution_protocol='D_close_signal_E_open_integer_100share', actual_share_execution=False,
            integer_share_simulation=True, slippage=slip, commission_rate=parameters.get('commission_rate', .0003), minimum_commission=parameters.get('minimum_commission', 5.),
            corporate_action_policy='dated_source_events_cash_receivable_FIFO_tax_and_integer_share_entitlement',
            selection_rebalance_clock='successful_known_scheduled_target',
            unresolved_corporate_actions=[self.symbols[j] for j in sorted(unresolved)])
        # An unknown interval cannot be reported as a certified whole-period return.
        if not result['summary']['path_qualified']:
            result['summary']['return_net'] = result['summary']['net_return'] = None
        return result
