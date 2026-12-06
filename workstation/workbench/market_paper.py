"""Read the open edition's own paper ledger for the desktop watch cards."""
from .research import get_paper, list_papers


def percent(value):
    return 100*value if isinstance(value,(int,float)) else None


def card(item):
    summary=item.get('summary') or {}
    nav=summary.get('end_nav')
    initial=summary.get('initial_cash')
    status=item.get('status')
    return dict(id=item['id'],name=item.get('name'),nav=nav,total_return_pct=percent(summary.get('return_net')),
                total_pnl=nav-initial if nav is not None and initial is not None else None,
                status={'active':'RUNNING','paused':'STOPPED','error':'ERROR'}.get(status,'BLOCKED'),
                quote_date=item.get('last_session'),strategy_name=(item.get('strategy') or {}).get('name'),
                valuation_status='DAILY_CLOSE_REFERENCE',sampled_at=item.get('updated_at'),
                status_note='本机模拟账本 · 以最后已入账交易日收盘计值')


def cards(state):
    return [card(row) for row in list_papers(state)]


def detail(state,key):
    row=get_paper(state,key)
    result=card(row)
    history=row.get('daily') or []
    last=history[-1] if history else {}
    positions=[dict(symbol=x['symbol'],quantity=x['quantity'],weight_pct=percent(x.get('weight')),
                    market_value=x.get('investment_value'),price=x.get('raw_close'),quote_date=x['date'])
               for x in row.get('holdings',[]) if x['date']==last.get('date')]
    target=(row.get('targets') or [{}])[-1]
    trades=[dict(t,filled_quantity=t.get('quantity'),filled=t.get('quantity'),side_label='模拟买入' if t['side']=='BUY' else '模拟卖出',
                 recorded_at=t['date'],amount=t.get('value')) for t in reversed(row.get('trades',[]))]
    return dict(result,cash=last.get('cash'),position_count=len(positions),positions=positions,
                day_return_pct=percent(last.get('return_net')),quote_date=last.get('date'),signal_date=target.get('decision_date'),
                target_count=len(target.get('symbols',[])),targets=[dict(symbol=s,effective_date=target.get('date')) for s in target.get('symbols',[])],
                recent_trades=trades,events=row.get('events',[]),history=history,unknown_symbols=last.get('unknown_symbols',[]))
