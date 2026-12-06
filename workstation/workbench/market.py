"""Local market-watch and industry-flow routes. All quotes belong to the current user."""
import json
import math
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import Body, HTTPException, Query

from . import market_paper
from .market_news import register_news
from .market_macro import register_macro
from .market_commodities import register_commodities
from .market_derivatives import register_derivatives, rows, scalar, iso
from .provider_db import connect
from .provider_schedule import SubscriptionInput, set_subscription, subscription

CST = timezone(timedelta(hours=8))
PREFIX = '/api/workbench/market-watch'


def watch_db(state):
    db=connect(state)
    db.execute('create table if not exists watch_settings (key text primary key,value text not null)')
    db.execute('create table if not exists watchlist (symbol text primary key,name text not null,group_name text not null)')
    db.execute('create table if not exists watch_positions (symbol text primary key,name text not null,quantity real not null,cost_price real not null)')
    return db


def watch_settings(db):
    result={'enabled':False,'cash':0,'features':[],'max_daily_requests':None,'selected_symbol':''}
    result.update({k:json.loads(v) for k,v in db.execute('select key,value from watch_settings')})
    return result


def clean_symbol(raw):
    symbol=str(raw or '').upper().strip()
    if not symbol or len(symbol)>48 or not all(c.isalnum() or c in '._-' for c in symbol):
        raise HTTPException(422,'请输入有效证券代码')
    return symbol


def change(row,field):
    return (row[field]/row['pre_close']-1)*100 if row.get('pre_close') and row.get(field) is not None else None


def timestamp(value):
    moment=datetime.fromisoformat(value.replace('Z','+00:00'))
    return (moment if moment.tzinfo else moment.replace(tzinfo=CST)).astimezone(CST)


def quote_row(raw, now):
    q=dict(raw)
    moment=timestamp(q['asof'])
    age=(now-moment).total_seconds()
    return dict(q,close=q['price'],source_time=moment.isoformat(),age_seconds=age,change_pct=change(q,'price'),
                status='SOURCE_TIME_IN_FUTURE' if age < -5 else 'FRESH' if age<=120 else 'DELAYED',
                source_kind='quote_snapshot')


def minute_history(db,symbol,day,days=1,limit=10000):
    records=[]
    for table in ('quotes','minutes'):
        dates=[r[0] for r in db.execute('select distinct substr(asof,1,10) d from '+table+' where symbol=? and asof<=? order by d desc limit ?',(symbol,day+'T23:59:59.999+08:00',days))]
        if days==1:
            dates=[day]
        if not dates:continue
        raw=rows(db,'select * from '+table+' where symbol=? and asof>=? and asof<? order by asof desc limit ?',
                 (symbol,dates[-1],day+'T24',limit))
        if table=='minutes':
            records.extend(dict(r,source_time=timestamp(r['asof']).isoformat(),price=r['close'],source_kind='minute_bar',
                                volume_basis='interval',amount_basis='interval',source_date=r['asof'][:10]) for r in raw)
        else:
            records.extend(quote_row(r,datetime.now(CST)) for r in raw)
    valid_days=sorted({r['source_time'][:10] for r in records})[-days:]
    bars={r['source_time']:r for r in records if r['source_time'][:10] in valid_days}
    return [bars[t] for t in sorted(bars)[-limit:]]


def latest_market(db, table):
    day=scalar(db,'select max(date) from '+table)
    data=rows(db,'select b.*,s.name from '+table+' b left join securities s using(symbol) where b.date=? order by b.symbol',(day,))
    for r in data:
        r.update(price=r['close'],pct_change=change(r,'close'),industry=r.get('sector'),source_date=day)
    return day,data


def heat_sectors(data):
    groups=defaultdict(list)
    for r in data:
        if r.get('industry'):
            groups[r['industry']].append(r.get('change_pct',r.get('pct_change')))
    out=[]
    for k,vs in groups.items():
        good=[v for v in vs if v is not None]
        out.append(dict(industry=k,change_pct=sum(good)/len(good) if good else None,covered=len(good),universe=len(vs)))
    return out


def watch_snapshot(state):
    now=datetime.now(CST)
    with closing(watch_db(state)) as db:
        settings=watch_settings(db)
        service=subscription(state)
        settings.update(enabled=service['enabled'],seconds=service['seconds'] if service['enabled'] else settings.get('seconds',service['seconds']),last_status=service['last_status'])
        watched=rows(db,'select symbol,name,group_name as "group" from watchlist order by rowid')
        positions=rows(db,'select * from watch_positions order by rowid')
        daily_date,market=latest_market(db,'daily')
        idx_date,indices=latest_market(db,'indices')
        selected=settings['selected_symbol'] or next((r['symbol'] for r in watched+positions),'')
        lookup={r['symbol']:r for r in market+indices}
        latest=rows(db,'select q.* from quotes q join (select symbol,max(asof) as asof from quotes group by symbol) k using(symbol,asof)')
        quotes={r['symbol']:quote_row(r,now) for r in latest}
        index_codes={r['symbol'] for r in indices}
        bar_codes={r[0] for r in db.execute('select distinct symbol from minutes')}
        for entry in watched+positions:
            code=entry['symbol']
            entry.update(asset_type='index' if code in index_codes else 'stock',quote=quotes.get(code,{}),
                         instrument_capabilities={'minute_history':code in quotes or code in bar_codes,'minute_candles':code in bar_codes})
        daily_table='indices' if selected in index_codes else 'daily'
        daily=rows(db,'select * from '+daily_table+' where symbol=? order by date desc limit 1200',(selected,))[::-1]
        current=quotes.get(selected,{})
        # Display the most recent actual quote session, preserving source time even when the feed stops.
        last_bar=scalar(db,'select max(asof) from minutes where symbol=?',(selected,))
        sources=[x[:10] for x in (current.get('source_time'),last_bar) if x]
        day=max(sources) if sources else now.date().isoformat()
        minutes=minute_history(db,selected,day)
        chip_date=scalar(db,'select max(date) from chips where symbol=?',(selected,))
        chips=rows(db,'select symbol,date as source_date,price,percent as distribution_pct from chips where symbol=? and date=? order by price',(selected,chip_date))
        auction=rows(db,'select *,date as source_date from auction where symbol=? order by date desc limit 1',(selected,))
        calendar=rows(db,"select date,is_open from trade_calendar where exchange in ('SSE','SZSE') and date>=? order by date limit 90",((now.date()-timedelta(days=7)).isoformat(),))
        chip_sum=sum(c['distribution_pct'] or 0 for c in chips)
        weighted=sum(c['price']*(c['distribution_pct'] or 0) for c in chips)/chip_sum if chip_sum else None
        close=scalar(db,'select close from daily where symbol=? and date=?',(selected,chip_date))
        win=sum(c['distribution_pct'] or 0 for c in chips if close is not None and c['price']<close)
        metrics=[dict(symbol=selected,weight_avg=weighted,winner_rate=win*100/chip_sum if close and chip_sum else None)] if chips else []
        flow_date=scalar(db,'select max(date) from flow')
        flow=rows(db,'select coalesce(f.sector,s.sector) as name,sum(f.net_flow)/100000000.0 as net_amount from flow f left join securities s using(symbol) where f.date=? group by coalesce(f.sector,s.sector) order by net_amount desc',(flow_date,))
    for r in positions:
        q=quotes.get(r['symbol'])
        reference=lookup.get(r['symbol'],{})
        price=q['price'] if q else reference.get('close')
        r.update(price=price,market_value=price*r['quantity'] if price is not None else None,
                 valuation_source='本地报价' if q else '最近收盘',cost_value=r['quantity']*r['cost_price'],
                 unrealized_pnl=(price-r['cost_price'])*r['quantity'] if price is not None else None)
    missing=[r['symbol'] for r in positions if r['price'] is None]
    cost=sum(r['cost_value'] for r in positions)
    value=sum(r['market_value'] for r in positions if r['market_value'] is not None)
    heat=[dict(q,industry=lookup.get(c,{}).get('industry')) for c,q in quotes.items() if c not in index_codes and q['source_time'][:10]==now.date().isoformat()]
    watch_modules={'daily':{'symbol':selected,'rows':daily,'units':{'volume':'股'}},'indices':{'rows':indices,'source_date':idx_date},
                   'chips':{'rows':chips,'source_date':chip_date},'chip_metrics':{'rows':metrics},
                   'auction':{'rows':auction},'calendar':{'rows':calendar},
                   'market':{'rows':market,'source_date':daily_date},'minute_history':{'rows':minutes,'symbol':selected},
                   'quotes':{'rows':list(quotes.values())},'industry_flow':{'rows':flow,'source_date':flow_date}}
    global_instrument=next((r for r in watched+positions if r['symbol']==selected),{'symbol':selected})
    return dict(sampled_at=now.isoformat(),settings=dict(settings,selected_symbol=selected),clock={'date':day,'phase':'','label':'本机行情'},
                watchlist=watched,positions=positions,paper_portfolios={"accounts":market_paper.cards(state)},portfolio=dict(cash=settings['cash'],market_value=None if missing else value,
                    cost_value=cost,total_assets=None if missing else value+settings['cash'],unknown_symbols=missing,
                    unrealized_pnl=None if missing else value-cost),modules=watch_modules,selected_symbol=selected,
                selected_instrument=global_instrument,selected_quote=current,
                index_quotes={c:q for c,q in quotes.items() if c in index_codes},capabilities={},
                heatmap={'daily':{'source_date':daily_date,'industries':heat_sectors(market)},
                         'realtime':{'stocks':heat,'industries':heat_sectors(heat),'coverage':{'universe':len(market),'observed':len(heat)}}})


def register(app, state:Path):
    register_derivatives(app,state)
    register_commodities(app,state)
    register_news(app,state)
    register_macro(app,state)

    @app.get(PREFIX+'/snapshot')
    def snapshot():
        return watch_snapshot(state)

    @app.get(PREFIX+'/portfolios/{account}')
    def portfolio_detail(account:str):
        try:
            return market_paper.detail(state,account)
        except ValueError as exc:
            raise HTTPException(404,str(exc)) from None

    @app.get(PREFIX+'/history')
    def history(symbol:str,day:str,days:int=Query(1,ge=1,le=5),limit:int=Query(2000,ge=1,le=10000)):
        code=clean_symbol(symbol)
        with closing(connect(state)) as db:
            records=minute_history(db,code,iso(day),days,limit)
        return dict(symbol=code,rows=records,days=sorted({r['source_time'][:10] for r in records}))

    @app.get(PREFIX+'/search')
    def search(q:str=Query(min_length=1,max_length=80)):
        with closing(connect(state)) as db:
            values=rows(db,"""with catalog as (select symbol,nullif(name,'') name from securities union all select symbol,name from quotes
                         union all select distinct symbol,null from minutes union all select symbol,null from daily union all select symbol,null from indices)
                         select symbol,coalesce(max(name),symbol) name from catalog where instr(symbol,upper(?)) or instr(name,?)
                         group by symbol order by (symbol=upper(?)) desc,symbol limit 50""",(q,q,q))
        if not values:
            try:
                code=clean_symbol(q)
                if any(c.isdigit() for c in code):
                    values=[{'symbol':code,'name':code}]
            except HTTPException:
                pass
        return {'results':values}

    @app.post(PREFIX+'/watchlist')
    def add_watch(body:dict=Body(...)):
        code=clean_symbol(body.get('symbol'))
        with closing(watch_db(state)) as db,db:
            db.execute('insert into watchlist values (?,?,?) on conflict(symbol) do update set name=excluded.name,group_name=excluded.group_name',
                       (code,str(body.get('name') or code)[:120],str(body.get('group') or '我的自选')[:100]))
        return {'symbol':code}

    @app.delete(PREFIX+'/watchlist/{symbol}')
    def remove_watch(symbol:str):
        with closing(watch_db(state)) as db,db:
            db.execute('delete from watchlist where symbol=?',(symbol,))
            if not db.execute('select 1 from watch_positions where symbol=?',(symbol,)).fetchone() and watch_settings(db)['selected_symbol']==symbol:
                db.execute("delete from watch_settings where key='selected_symbol'")
        return {'removed':symbol}

    def change_subscription(body, db):
        service=subscription(state)
        seconds=body.get('seconds',service['seconds'] if service['enabled'] else watch_settings(db).get('seconds',service['seconds']))
        if not isinstance(seconds,int) or not 60<=seconds<=86400:
            raise HTTPException(422,'刷新间隔须为 60 至 86400 秒')
        enabled=body.get('enabled',service['enabled'])
        symbols=[r[0] for r in db.execute('select symbol from watchlist union select symbol from watch_positions')]
        if enabled or 'enabled' in body:
            try:
                set_subscription(state,SubscriptionInput(enabled=enabled,symbols=symbols,seconds=seconds))
            except ValueError as exc:
                raise HTTPException(422,str(exc)) from None

    @app.post(PREFIX+'/settings')
    def set_watch(body:dict=Body(...)):
        with closing(watch_db(state)) as db,db:
            if 'enabled' in body or 'seconds' in body:
                change_subscription(body,db)
            for key,value in body.items():
                if key=='selected_symbol':
                    value=clean_symbol(value)
                elif key in ('cash','max_daily_requests','seconds'):
                    if not isinstance(value,(int,float)) or not math.isfinite(value) or value<0:
                        raise HTTPException(422,'数值无效')
                elif key in ('enabled','include_auctions'):
                    value=bool(value)
                elif key!='features' or not isinstance(value,list):
                    continue
                db.execute('insert or replace into watch_settings values (?,?)',(key,json.dumps(value)))
        return {'saved':True}

    @app.post(PREFIX+'/positions')
    def add_position(body:dict=Body(...)):
        code=clean_symbol(body.get('symbol'))
        qty=body.get('quantity');cost=body.get('cost_price')
        if not all(isinstance(x,(int,float)) and math.isfinite(x) and x>0 for x in (qty,cost)):
            raise HTTPException(422,'数量与成本须为正数')
        with closing(watch_db(state)) as db,db:
            db.execute('insert or replace into watch_positions values (?,?,?,?)',(code,str(body.get('name') or code),qty,cost))
        return {'symbol':code}

    @app.delete(PREFIX+'/positions/{symbol}')
    def delete_position(symbol:str):
        with closing(watch_db(state)) as db,db:
            db.execute('delete from watch_positions where symbol=?',(symbol,))
        return {'removed':symbol}

    @app.get('/api/workbench/commodities/contracts')
    def contracts():
        with closing(connect(state)) as db:
            return rows(db,'select f.* from futures f join (select symbol,max(date) as date from futures group by symbol) k using(symbol,date) order by f.product,f.symbol')

    @app.get('/api/workbench/commodities/history')
    def futures_history(symbol:str,contract:str,mode:str='daily',period:str='1'):
        if mode not in ('daily','minute','minute_k','five_day'):
            raise HTTPException(422,'未知图表周期')
        with closing(connect(state)) as db:
            data=rows(db,'select * from futures where product=? and symbol=? order by date',(symbol,contract))
            has_minutes=bool(scalar(db,'select 1 from minutes where symbol=? limit 1',(contract,)))
            candles=rows(db,'select * from minutes where symbol=? order by asof desc limit 12000',(contract,))[::-1] if mode!='daily' and data else []
        available=[1,3,5,15,30,60] if has_minutes else []
        if mode=='daily':
            bars=[dict(r,time=r['date'],trade_date=r['date'],contract=contract) for r in data]
            interval='daily'
        else:
            if period not in ('1','3','5','15','30','60'):
                raise HTTPException(422,'不支持的分钟周期')
            interval=int(period)
            groups=defaultdict(list)
            for r in candles:
                dt=timestamp(r['asof'])
                day=r.get('trade_date')
                if not day:
                    if not '08:30'<=dt.strftime('%H:%M')<='16:00':
                        continue
                    day=dt.date().isoformat()
                bucket=(int(dt.timestamp())//60-1)//interval
                groups[(day,bucket)].append(r)
            bars=[]
            for (day,_),group in groups.items():
                if any(r[k] is None for r in group for k in ('open','high','low','close')):
                    continue
                bars.append(dict(time=group[-1]['asof'],trade_date=day,contract=contract,
                                 open=group[0]['open'],high=max(r['high'] for r in group),low=min(r['low'] for r in group),
                                 close=group[-1]['close'],volume=sum(r['volume'] for r in group) if all(r['volume'] is not None for r in group) else None,
                                 partial=len(group)!=interval))
        source=(candles[-1]['source'] if candles else None) if mode!='daily' else (data[-1]['source'] if data else None)
        return dict(symbol=symbol,contract=contract,mode=mode,period=interval,bars=bars,
                    available_periods=available,asof=bars[-1]['time'] if bars else None,price_unit=data[-1]['unit'] if data else '',
                    source_name=source,note='仅显示用户同步的同合约实收记录。夜盘需要源记录提供所属交易日。')

    @app.get('/api/workbench/radar')
    def radar(window:int=Query(20,ge=1,le=250),end:str=''):
        with closing(connect(state)) as db:
            dates=[r[0] for r in db.execute('select distinct date from flow where date<=? order by date desc limit ?',(iso(end) if end else '9999-12-31',window))][::-1]
            data=rows(db,"""select f.date,coalesce(nullif(f.sector,''),nullif(s.sector,'')) sector,sum(f.net_flow) flow,count(f.net_flow) n
                        from flow f left join securities s using(symbol) where f.date between ? and ? and f.net_flow is not null
                        group by f.date,coalesce(nullif(f.sector,''),nullif(s.sector,'')) order by f.date""",
                      (dates[0],dates[-1])) if dates else []
        by_sector=defaultdict(dict)
        for r in data:
            if r['sector']:
                by_sector[r['sector']][r['date']]=r
        series=[]
        for name,values in by_sector.items():
            total=0.
            daily=[]; cumulative=[]
            for d in dates:
                v=values[d]['flow'] if d in values else None
                daily.append(v)
                if v is not None:
                    total+=v
                cumulative.append(total if v is not None else None)
            series.append(dict(code=name,name=name,daily=daily,cumulative=cumulative,total=total,days=len(values),
                               count=sum(r['n'] for r in values.values())))
        series.sort(key=lambda r:(-r['total'],r['name']))
        return dict(unit='CNY',classification='数据源行业分类',as_of=dates[-1] if dates else None,
                    chart=dict(dates=dates,series=series),unclassified=sum(r['n'] for r in data if not r['sector']))
