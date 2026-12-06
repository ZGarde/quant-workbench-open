"""Provider synchronization and user-owned CSV imports for the portable workbench."""
import csv
import io
import hashlib
from contextlib import closing
from datetime import date, datetime, timedelta
import re

from fastapi import HTTPException
from pydantic import BaseModel, SecretStr
from . import provider_client as client
from .provider_db import COLUMNS, KEYS, connect, summary, write_rows
from .provider_transform import REQUIRED, SHANGHAI, clean, day, number, symbol

APIS = dict(daily='daily',indices='index_daily',minutes='stk_mins',auction='stk_auction',chips='cyq_chips',trade_calendar='trade_cal',flow='moneyflow_dc',quotes='rt_min',
            securities='stock_basic',futures='fut_daily',options='opt_daily',corporate_actions='dividend')

class ProfileInput(BaseModel):
    kind: str
    endpoint: str = ''
    token: SecretStr = SecretStr('')
    clear: bool = False

class SyncInput(BaseModel):
    dataset: str
    symbols: list[str] | str = ''
    start: str = ''
    end: str = ''
    strict_fields: bool = False

class CsvInput(BaseModel):
    dataset: str
    text: str

def codes(value):
    parts = re.split(r'[\s,，;；]+',value.strip()) if isinstance(value,str) else value
    return list(dict.fromkeys(symbol(x) for x in parts if x))

def stored(db, table, rows, source):
    unique={}
    for row in rows:
        key=tuple(row[k] for k in KEYS[table])
        if key in unique and unique[key]!=row:
            raise ValueError('同批次有相同证券、时间但数值不同的记录，请核对来源')
        unique[key]=row
    if not db.in_transaction:
        db.execute('begin immediate')
    before=db.execute(f'select count(*) from {table}').fetchone()[0]
    changes=db.total_changes
    write_rows(db,table,unique.values())
    modified=db.total_changes-changes
    if modified and table=='daily':
        db.executemany('delete from source_daily_partitions where date=?',[(d,) for d in {row['date'] for row in rows}])
    inserted=db.execute(f'select count(*) from {table}').fetchone()[0]-before
    finished = datetime.now(SHANGHAI).isoformat(timespec='seconds')
    db.execute('insert into source_runs(kind,source,rows,finished) values(?,?,?,?)',(table,source,len(unique),finished))
    return dict(dataset=table,source=source,rows=len(unique),received=len(rows),inserted=inserted,
                updated=modified-inserted,unchanged=len(unique)-modified,finished=finished)

def import_csv(state, table, text):
    if table not in COLUMNS: raise ValueError('未知数据类别')
    if len(text.encode('utf-8'))>64*1024*1024: raise ValueError('每次可导入 64 MiB，请按年份拆分大文件')
    reader=csv.DictReader(io.StringIO(text.lstrip('\ufeff')),strict=True)
    rows=[]
    try:
        fields=reader.fieldnames or []
        native = table in ('daily','indices') and 'ts_code' in fields and 'trade_date' in fields
        native_minutes=table=='minutes' and 'ts_code' in fields and 'trade_time' in fields
        known = set(COLUMNS[table]) | {'price_basis'}
        if native_minutes:known.update(('ts_code','trade_time','vol','freq','vwap','exchange'))
        if native: known.update(('ts_code','trade_date','vol','change','pct_chg','ah_vol','ah_amount'))
        if len(fields)!=len(set(fields)) or set(fields)-known:
            raise ValueError('表头重复或有未知列，请使用页面上的 CSV 格式')
        required=('ts_code','trade_date','open','close') if native else REQUIRED[table]
        if native_minutes:required=('ts_code','trade_time','open','high','low','close','vol','amount')
        missing=set(required)-set(fields)
        if missing:raise ValueError('缺少表头 '+', '.join(sorted(missing)))
        for raw in reader:
            if None in raw:raise ValueError('CSV 列数不符')
            if (raw.get('price_basis') or 'raw').strip().lower() not in ('','raw','unadjusted','未复权','不复权'):
                raise ValueError('请提供未复权原始日线，复权因子放在 adj_factor 列')
            source='CSV/Tushare' if native or native_minutes else 'CSV'
            rows.append(transformed(table,raw,source,{}) if native or native_minutes else clean(table,raw,source))
    except (ValueError,csv.Error) as e:
        raise ValueError(f'CSV 第 {reader.line_num} 行：{e}') from None
    if not rows: raise ValueError('CSV 只有表头，请选择含行情的数据文件')
    with closing(connect(state)) as db,db:
        return stored(db,table,rows,source)

def adjusted(v,scale):
    return None if v is None or v=='' else number(v,'成交量额')*scale

def range_chunks(start,end,days=366):
    cur=date.fromisoformat(day(start))
    finish=date.fromisoformat(day(end))
    if cur>finish: raise ValueError('开始日期晚于结束日期')
    while cur<=finish:
        last=min(finish,cur+timedelta(days=days-1))
        yield cur.strftime('%Y%m%d'),last.strftime('%Y%m%d')
        cur=last+timedelta(days=1)

def vendor_tag(config):
    if config[0].startswith('000666'):return '000666'
    return config[0] if config[0]!='custom' else 'custom-'+hashlib.sha256(config[1].encode()).hexdigest()[:10]

def fetch_calendar(config,windows,exchange='SSE'):
    output=[]
    for first,last in windows:
        raw=client.call(config,'trade_cal',dict(exchange=exchange,start_date=first,end_date=last))
        seen={}
        for item in raw:
            dt=day(item.get('cal_date'))
            if not first<=dt.replace('-','')<=last:continue
            if item.get('exchange',exchange)!=exchange:raise ValueError('服务商返回了错误市场的日历')
            row=clean('trade_calendar',dict(exchange=exchange,date=dt,is_open=item.get('is_open'),
                      pretrade_date=item.get('pretrade_date')),vendor_tag(config)+'/trade_cal')
            if dt in seen and row!=seen[dt]:raise ValueError('交易日历回包存在冲突')
            seen[dt]=row
        expected=(date.fromisoformat(day(last))-date.fromisoformat(day(first))).days+1
        if len(seen)!=expected:raise ValueError('日历缺少自然日，请核对服务商日历权限')
        output.extend(seen.values())
    return output

def matching(items,code):
    found=[v for v in items if symbol(v.get('ts_code') or v.get('code'))==code]
    if items and not found:
        raise ValueError('数据商没有返回指定证券，请核对代码及接口参数')
    return found

def option_terms(cfg,code):
    found=matching(client.call(cfg,'opt_basic',{'ts_code':code}),code)
    if len(found)!=1:raise ValueError('无法获得唯一的期权合约资料，请核对含交易所的合约代码')
    meta=found[0]
    prefix=re.match(r'^(IO|MO|HO)\d',code)
    underlying=({'IO':'000300.SH','MO':'000852.SH','HO':'000016.SH'}[prefix[1]] if prefix
                else str(meta.get('opt_code') or '').upper().removeprefix('OP'))
    return dict(underlying=underlying,expiry=meta.get('maturity_date'),type=meta.get('call_put'),
                strike=meta.get('exercise_price'),multiplier=meta.get('opt_multiplier'))

def transformed(table,item,source,meta):
    code=symbol(item.get('ts_code') or item.get('code'))
    row=dict(item,symbol=code,date=item.get('trade_date'))
    if table in ('indices','daily'):
        row.update(volume=adjusted(item.get('vol'),100),amount=adjusted(item.get('amount'),1000))
    elif table=='corporate_actions':
        dates=[day(item[k]) for k in ('ann_date','imp_ann_date') if item.get(k)]
        row.update(available_date=max(dates,default=None))
    elif table=='flow':
        row['net_flow']=adjusted(item.get('net_amount'),10000)
    elif table=='quotes':
        row.update(open=None,asof=item.get('time') or item.get('trade_time'),price=item.get('close'),volume=item.get('vol'))
    elif table=='minutes':
        if str(item.get('freq') or '1min').lower()!='1min':
            raise ValueError('历史分钟表只接受 1 分钟频率')
        row.update(asof=item.get('trade_time'),volume=item.get('vol'))
    elif table=='auction':
        row.update(volume=item.get('vol'))
    elif table=='futures':
        m=re.match(r'[A-Z]+',code)
        row.update(product=item.get('fut_code') or (m[0] if m else None),volume=item.get('vol'))
    elif table=='options':
        row.update(meta, premium=item.get('close') if item.get('close') is not None else item.get('settle'),volume=item.get('vol'))
    elif table=='securities':
        row.update(sector=item.get('industry'))
    return clean(table,row,source)

def evidence(cfg,code,params,bars):
    by_date={day(bar['trade_date']):{'suspended':0} for bar in bars if number(bar.get('vol') or 0,'vol')>0}
    suspensions=matching(client.call(cfg,'suspend_d',params),code)
    if len(suspensions)>=1000:raise ValueError('停复牌响应可能截断，请缩小范围')
    for row in suspensions:
        kind=row.get('suspend_type')
        if kind not in ('S','R'):raise ValueError('停复牌数据缺少 S/R 类型')
        if kind=='S':
            key=day(row.get('trade_date'))
            # A partial-day halt cannot be represented by a single all-day flag.
            by_date.setdefault(key,{})['suspended']=None if row.get('suspend_timing') else 1
    for api,fields in (('stk_limit',('up_limit','down_limit')),('adj_factor',('adj_factor',))):
        for raw in matching(client.call(cfg,api,params),code):
            target=by_date.setdefault(day(raw.get('trade_date')),{})
            for k in fields:
                dest={'up_limit':'limit_up','down_limit':'limit_down'}.get(k,k)
                if raw.get(k) is not None:
                    val=number(raw[k],dest)
                    if dest in target and val!=target[dest]:raise ValueError('同日涨跌停价格或复权因子存在冲突')
                    target[dest]=val
    return by_date

def sync(state,table,selection,start='',end='',strict_fields=False,config=None):
    if table not in APIS:raise ValueError('未知接口类型')
    selected=codes(selection)
    if not selected and table not in ('securities','trade_calendar'):
        raise ValueError('请输入至少一个含交易所后缀的证券或合约代码')
    windows=list(range_chunks(start,end,{'chips':7,'minutes':21}.get(table,366))) if table not in ('quotes','securities') else [(None,None)]
    cfg=config or client.credentials(state)
    vendor=vendor_tag(cfg)
    source=vendor+'/'+APIS[table]
    if table=='trade_calendar':
        records=[]
        for exchange in selected or ['SSE']:records.extend(fetch_calendar(cfg,windows,exchange))
        with closing(connect(state)) as db,db:return stored(db,table,records,source)
    fetched=[]
    calendar=[]
    notice=''
    if table=='daily':
        try:calendar=fetch_calendar(cfg,windows)
        except ValueError as error:notice=' 日历未同步：'+str(error)
    if table=='corporate_actions':
        windows=[(windows[0][0],windows[-1][1])]
    for code in selected or [None]:
        terms=option_terms(cfg,code) if table=='options' else {}
        for first,last in windows:
            params={'ts_code':code} if code else {}
            if first and table!='corporate_actions':params.update(start_date=first,end_date=last)
            if table=='minutes':
                params.update(freq='1min',start_date=day(first)+' 09:00:00',end_date=day(last)+' 15:00:00')
            if table=='quotes':params['freq']='1MIN'
            if table=='securities' and not code:params['list_status']='L'
            data=client.call(cfg,APIS[table],params)
            if table=='securities' and not code and len(data)>=6000:
                raise ValueError('股票目录达到服务商上限，请按证券代码分批同步')
            if table=='minutes' and len(data)>=8000:raise ValueError('分钟回包达到 8000 行截断上限，请缩短日期范围')
            if table=='chips' and len(data)>=2000:raise ValueError('筹码回包可能截断，请按单个交易日查询')
            if table=='corporate_actions' and len(data)>=1000:
                raise ValueError('分红回包可能截断，请通过 CSV 导入完整的实施记录')
            if code:data=matching(data,code)
            extra=evidence(cfg,code,params,data) if strict_fields and table=='daily' and data else {}
            for item in data:
                if table=='corporate_actions' and item.get('div_proc')!='实施':continue
                if first:
                    field='ex_date' if table=='corporate_actions' else 'trade_date'
                    value=str(item.get('trade_time',''))[:10] if table=='minutes' else item.get(field)
                    when=day(value).replace('-','')
                    if not first<=when<=last:continue
                item=dict(item,**extra.get(day(item.get('trade_date')),{}) ) if extra else item
                fetched.append(transformed(table,item,source,terms))
    with closing(connect(state)) as db,db:
        # Use exact-date spots only. Recompute later with a JOIN if the underlying arrives afterwards.
        if table=='options':
            for row in fetched:
                found=db.execute('select close from indices where symbol=? and date=? union all select close from futures where symbol=? and date=? union all select close from daily where symbol=? and date=? limit 1',
                                 (row['underlying'],row['date'])*3).fetchone()
                if found:row['spot']=found[0]
        if table=='quotes':
            for row in fetched:
                # Most recent local close may predate a suspension or gap. Only exact provider previous close qualifies.
                if not row.get('pre_close'):
                    same=db.execute('select pre_close,open,limit_up,limit_down from daily where symbol=? and date=?',(row['symbol'],row['asof'][:10])).fetchone()
                    if same:
                        for k in same.keys():
                            if same[k] is not None and not row.get(k):row[k]=same[k]
        if calendar:stored(db,'trade_calendar',calendar,vendor+'/trade_cal')
        return {**stored(db,table,fetched,source),'notice':notice}

def register(app,state):
    from .provider_schedule import register_schedule,subscription
    def safely(fn,*args):
        try:return fn(*args)
        except ValueError as exc: raise HTTPException(400,str(exc)) from None

    @app.get('/api/provider/status')
    def status():
        with closing(connect(state)) as db:
            history=[dict(r) for r in db.execute('select * from source_runs order by id desc limit 12')]
        return dict(profile=client.profile(state),presets=client.PRESETS,coverage=summary(state),history=history,
                    columns={k:[x for x in v if x!='source'] for k,v in COLUMNS.items()},required=REQUIRED,
                    subscription=subscription(state))

    from . import provider_quota as quota
    @app.get('/api/provider/quota')
    def quota_status():
        if not client.profile(state)['configured']:return {'configured':False,'usage':[]}
        return {'configured':True,**quota.status(safely(client.credentials,state))}

    @app.post('/api/provider/quota')
    def refresh_quota():
        cfg=safely(client.credentials,state)
        if cfg[0].startswith('000666'):safely(quota.ensure_account,cfg,True)
        return {'configured':True,**quota.status(cfg)}

    @app.post('/api/provider/config')
    def configure(req:ProfileInput):
        return safely(client.save_profile,state,req.kind,req.endpoint,req.token.get_secret_value(),req.clear)

    @app.post('/api/provider/probe')
    def probe():
        cfg=safely(client.credentials,state)
        stamp=(datetime.now(SHANGHAI).date()-timedelta(days=2)).strftime('%Y%m%d')
        records=safely(client.call,cfg,'trade_cal',dict(exchange='SSE',start_date=stamp,end_date=stamp))
        try:
            matched=any(day(r.get('cal_date')).replace('-','')==stamp and r.get('exchange','SSE')=='SSE' and
                        str(r.get('is_open')) in ('0','1') for r in records)
        except ValueError:matched=False
        if not matched:
            raise HTTPException(400,'服务已响应，但指定日期的交易日历为空或字段不匹配。')
        return {'ok':True,'api':'trade_cal','rows':len(records)}

    @app.post('/api/provider/sync')
    def sync_route(req:SyncInput):
        return safely(sync,state,req.dataset,req.symbols,req.start,req.end,req.strict_fields)

    @app.post('/api/provider/import')
    def import_route(req:CsvInput):
        return safely(import_csv,state,req.dataset,req.text)

    register_schedule(app,state,safely)
    from .provider_bulk import register_bulk
    register_bulk(app,state,safely)
