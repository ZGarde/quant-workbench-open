"""Provider-backed derivative views used by the original desktop renderers."""
from collections import defaultdict
from contextlib import closing
from datetime import date, timedelta
from math import exp, log, sqrt
from statistics import median, stdev

from fastapi import HTTPException, Query

from .market_analytics import option_metrics
from .provider_db import connect

INDICES = {'IO': ('沪深300股指期权', '000300.SH', 'IF'), 'HO': ('上证50股指期权', '000016.SH', 'IH'),
           'MO': ('中证1000股指期权', '000852.SH', 'IM')}
EXCHANGES = {'SSE': '上海证券交易所', 'SZSE': '深圳证券交易所', 'DCE': '大连商品交易所',
             'CZCE': '郑州商品交易所', 'SHFE': '上海期货交易所', 'INE': '上海国际能源交易中心', 'GFEX': '广州期货交易所'}
SUFFIXES = {'SSE': ('SH','SSE'), 'SZSE': ('SZ','SZSE'), 'DCE': ('DCE',), 'CZCE': ('ZCE','CZCE'),
            'SHFE': ('SHF','SHFE'), 'INE': ('INE',), 'GFEX': ('GFE','GFEX')}
RATE = 0.02


def rows(db, query, params=()):
    return [dict(row) for row in db.execute(query, params)]


def scalar(db, query, params=()):
    row = db.execute(query, params).fetchone()
    return row[0] if row else None


def iso(day):
    try:
        return date.fromisoformat(day).isoformat()
    except (TypeError, ValueError):
        raise HTTPException(422, '日期须为 YYYY-MM-DD')


def register_derivatives(app, state):
    base = '/api/workbench/index-options'

    @app.get(base)
    def option_catalog():
        return {'products':[{'code':k,'name':v[0],'underlying':v[1],'multiplier':100} for k,v in INDICES.items()],
                'rate':RATE,'dividend_yield':0.,'history_version':3}

    @app.get(base + '/{product}/chain')
    def option_chain(product:str, trade_date:str='', month:str=''):
        product=product.upper()
        if product not in INDICES:
            raise HTTPException(404,'未知股指期权')
        pattern=product+'[0-9]*'
        name,index,future=INDICES[product]
        with closing(connect(state)) as db:
            dates=[r[0] for r in db.execute('select distinct date from options where symbol glob ? order by date desc',(pattern,))]
            day=iso(trade_date) if trade_date else next(iter(dates),None)
            contracts=rows(db,'select * from options where date=? and symbol glob ? order by strike,symbol',(day,pattern))
            months=sorted({c['expiry'][2:7].replace('-','') for c in contracts if c['expiry']})
            selected=month or next(iter(months),None)
            chosen=[r for r in contracts if r['expiry'] and r['expiry'][2:7].replace('-','')==selected]
            expiry_dates={c['expiry'] for c in chosen}
            expiry=next(iter(expiry_dates)) if len(expiry_dates)==1 else None
            days=(date.fromisoformat(expiry)-date.fromisoformat(day)).days if expiry and day else None
            spots={r['spot'] for r in chosen if r['spot'] is not None}
            index_close=scalar(db,'select close from indices where symbol=? and date=?',(index,day))
            spot=index_close if index_close is not None else next(iter(spots)) if len(spots)==1 else None
            quote= db.execute('select * from futures where date=? and product=? and symbol like ? limit 1',
                              (day,future,future+(selected or '')+'%')).fetchone()
        paired={}
        for r in chosen:
            pair=paired.setdefault(r['strike'],{'strike':r['strike'],'call':None,'put':None})
            pair['call' if r['type']=='C' else 'put']={**r,'symbol':r['symbol'].split('.')[0],
                'settlement':r['settle'],'open_interest':r['oi'],
                'analytics':option_metrics(r['type'],r['strike'],r['settle'],spot,days,RATE,0)}
        same_expiry=bool(quote and 'expiry' in quote.keys() and quote['expiry'] and quote['expiry']==expiry)
        settle=quote['settle'] if quote else None
        basis={'status':'matched' if same_expiry else 'expiry_unconfirmed' if quote else 'absent',
               'symbol':future+(selected or ''),'settlement':settle,'basis':None,'forward':None,'spread':None,'strikes':[]}
        if same_expiry and settle and spot:
            basis['basis']=settle-spot
        if days and days>0 and spot:
            candidates=[]
            for k,pair in paired.items():
                call,put=pair['call'],pair['put']
                if all(r and r.get('volume') and r.get('settlement') and r['volume']>0 and r['settlement']>0 for r in (call,put)):
                    forward=k+exp(RATE*days/365)*(call['settlement']-put['settlement'])
                    if forward>0:
                        candidates.append((abs(k-spot),k,forward))
            nearest=sorted(candidates)[:5]
            if nearest:
                basis.update(forward=median(v for _,_,v in nearest),strikes=sorted(k for _,k,_ in nearest))
                if same_expiry and settle:
                    basis['spread']=basis['forward']-settle
        return {'product':product,'name':name,'trade_date':day,'months':months,'month':selected,'archive_dates':dates,
                'expiry_date':expiry,'days_to_expiry':days,'rows':list(paired.values()),'spot':spot,'futures_basis':basis,
                'status':'ok' if paired else 'unavailable','message':'用户行情库' if paired else '请在数据与接口同步该日期的股指期权行情。',
                'spot_source':'用户指数日线' if index_close is not None else '同日合约附带标的收盘',
                'rate':RATE,'dividend_yield':0.,'cache_status':'archived'}

    @app.get(base + '/{product}/history')
    def option_history(product:str,symbol:str,end_date:str,period:str='1m',ma_context:bool=False):
        day=iso(end_date)
        symbol=symbol.upper().split('.')[0]
        if product.upper() not in INDICES or not symbol.startswith(product.upper()) or period not in ('2w','1m','3m','all'):
            raise HTTPException(422,'合约或范围无效')
        with closing(connect(state)) as db:
            data=rows(db,"select * from options where date<=? and (symbol=? or symbol=?) order by date",(day,symbol,symbol+'.CFX'))
        for row in data:
            row.update(status='ok',settlement=row['settle'],open_interest=row['oi'],
                       has_ohlc=all(row[k] is not None for k in ('open','high','low','close')))
        start=(data[0]['date'] if data else day) if period=='all' else (date.fromisoformat(day)-timedelta(days={'2w':13,'1m':30,'3m':91}[period])).isoformat()
        visible=[r for r in data if r['date']>=start]
        return {'status':'ok' if visible else 'unavailable','product':product.upper(),'symbol':symbol,'end_date':day,'period':period,
                'effective_end_date':visible[-1]['date'] if visible else day,'start_date':start,'rows':visible,
                'ma_context_rows':[r for r in data if r['date']<start][-400:] if ma_context else [],
                'complete':False,'message':'仅显示用户行情库实收日期。'}

    @app.get(base + '/{product}/realized')
    def realized(product:str,trade_date:str):
        if product not in INDICES:
            raise HTTPException(404,'未知品种')
        day=iso(trade_date)
        with closing(connect(state)) as db:
            candles=rows(db,'select date,close,pre_close from indices where symbol=? and date<=? order by date desc limit 61',
                         (INDICES[product][1],day))[::-1]
        windows=[]
        for count in (5,10,20,60):
            chunk=candles[-count-1:]
            ret=[log(b['close']/a['close']) for a,b in zip(chunk,chunk[1:]) if a['close'] and b['close']
                 and a['close']>0 and b['close']>0 and (not b['pre_close'] or abs(b['pre_close']-a['close'])<0.011)]
            windows.append({'period':count,'returns':len(ret),'volatility':stdev(ret)*sqrt(252) if len(ret)==count else None,
                            'start_date':chunk[0]['date'] if chunk else None,'end_date':chunk[-1]['date'] if chunk else None})
        return {'close':candles[-1]['close'] if candles and candles[-1]['date']==day else None,'windows':windows,
                'message':'按用户同步的指数日线计算。','calendar_verified':False}

    listed='/api/workbench/listed-options'

    @app.get(listed)
    def exchanges():
        return {'exchanges':EXCHANGES}

    @app.get(listed+'/chain')
    def listed_chain(exchange:str='SSE',trade_date:str='',underlying:str='',month:str=''):
        if exchange not in SUFFIXES:
            raise HTTPException(422,'交易所无效')
        suffixes=SUFFIXES[exchange]
        condition=' or '.join('symbol like ?' for _ in suffixes)
        params=tuple('%.'+s for s in suffixes)
        with closing(connect(state)) as db:
            session=iso(trade_date) if trade_date else scalar(db,'select max(date) from options where '+condition,params)
            data=rows(db,'select * from options where ('+condition+') and date=? order by strike,symbol',(*params,session))
            prior=scalar(db,'select max(date) from options where ('+condition+') and date<?',(*params,session))
            previous={r['symbol']:r for r in rows(db,'select symbol,volume,oi from options where ('+condition+') and date=?',(*params,prior))}
        underlyings=sorted({r['underlying'] for r in data if r['underlying']})
        key=underlying or next(iter(underlyings),'')
        candidates=[r for r in data if r['underlying']==key and r['expiry']]
        months=sorted({r['expiry'][:7] for r in candidates})
        expiry=month or next(iter(months),'')
        result=[]
        for r in candidates:
            if r['expiry'][:7]!=expiry:
                continue
            prev=previous.get(r['symbol'],{})
            def diff(field):
                return r[field]-prev[field] if r[field] is not None and prev.get(field) is not None else None
            result.append(dict(r,ts_code=r['symbol'],vol=r['volume'],side=r['type'],vol_change=diff('volume'),oi_change=diff('oi')))
        return dict(exchange=exchange,trade_date=session or '暂无',underlyings=underlyings,underlying=key,months=months,
                    month=expiry,total_contracts=len(data),rows=result,status='ok' if result else 'not_archived',
                    source_label='用户行情库',comparison_date=prior)

    @app.get(listed+'/index-minutes')
    def option_minutes(symbol:str,trade_date:str):
        day=iso(trade_date)
        with closing(connect(state)) as db:
            variants=(symbol,symbol+'.CFX')
            data=rows(db,'select asof as time,open,high,low,close,volume as vol from minutes where symbol in (?,?) and asof>=? and asof<? order by asof',(*variants,day,day+'T24'))
            if data:
                return dict(symbol=symbol,trade_date=day,status='ok',source_label='用户一分钟线',rows=data,message='实收一分钟线 '+str(len(data))+' 根。')
            data=rows(db,'select asof as time,price as close,volume as vol from quotes where symbol in (?,?) and asof>=? and asof<? order by asof',(*variants,day,day+'T24'))
        return dict(symbol=symbol,trade_date=day,status='ok' if data else 'not_archived',source_label='用户本机逐笔快照',rows=data,
                    message='实收报价快照 '+str(len(data))+' 条，成交量为原始快照口径。')
