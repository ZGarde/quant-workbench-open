"""User-visible account lookup and locally reserved data requests. No private credentials in logs."""
from contextlib import closing
from datetime import datetime
import hashlib
import json
import math
import threading
import time

from .provider_db import connect
from .provider_transform import SHANGHAI

ACCOUNT_URL='https://www.000666.site/apis/api.dataapi.halo.run/v1/token-lookups'
account_lock=threading.Lock()

class Config(tuple):
    def __new__(cls,kind,url,key,state):
        obj=super().__new__(cls,(kind,url,key))
        obj.state=state
        # Both 000666 routes draw from the same account.
        vendor='000666' if kind.startswith('000666') else kind+'/'+url
        obj.scope=hashlib.sha256((vendor+'\0'+key).encode()).hexdigest()
        return obj

def store(state):
    db=connect(state)
    db.execute("""create table if not exists provider_calls(id integer primary key, scope text, day text, api text,
        route text, at real, state text, rows integer, weight real default 1)""")
    db.execute('create index if not exists provider_calls_idx on provider_calls(scope,day,api,at)')
    db.execute("""create table if not exists provider_accounts(scope text primary key,at real,day text,account text,ceiling real)""")
    db.execute('create table if not exists provider_rejections(scope text,day text,api text,until real,message text,primary key(scope,day,api))')
    return db

def local_day(now):
    return datetime.fromtimestamp(now,SHANGHAI).date().isoformat()

def scalar(val):
    return val if type(val) in (int,float) and math.isfinite(val) and val>=0 else None

def read_account(config):
    from .provider_client import post_table
    raw=post_table(ACCOUNT_URL,{'token':config[2]},{})
    if not isinstance(raw,dict) or raw.get('version')!=1 or raw.get('error') or raw.get('status') not in (
        'active','limited','invalid','stopped','unknown'):
        raise ValueError('000666 未返回有效的账户摘要，请核对 Token')
    quota=raw.get('quota') or {};abroad=raw.get('abroad') or {}
    if not isinstance(quota,dict) or not isinstance(abroad,dict):raise ValueError('000666 账户限额字段格式无效')
    expiry=raw.get('expiresAt')
    if expiry:
        try:
            dt=datetime.fromisoformat(str(expiry).replace('Z','+00:00'))
            if not dt.tzinfo:raise ValueError
            expiry=dt.isoformat()
        except ValueError:raise ValueError('000666 账户到期日期无法核对') from None
    return dict(status=raw['status'],expiresAt=expiry,usedToday=scalar(raw.get('usedToday')),
                remainingToday=scalar(raw.get('remainingToday')),quota={k:scalar(quota.get(k)) for k in ('daily','perMinute','perInterfaceDaily')},
                unlimited=quota.get('unlimited') is True,abroad={k:scalar(abroad.get(k)) for k in ('charge','perMinute','usedToday')})

def ensure_account(config,force=False):
    now=time.time();today=local_day(now)
    with account_lock,closing(store(config.state)) as db:
        old=db.execute('select * from provider_accounts where scope=?',(config.scope,)).fetchone()
        if not force and old and old['day']==today and 0<=now-old['at']<600:return
        weight=db.execute('select coalesce(sum(weight),0) from provider_calls where scope=? and day=?',(config.scope,today)).fetchone()[0]
        account=read_account(config)
        now=time.time()
        if local_day(now)!=today:raise ValueError('北京时间日期已切换，请刷新账户额度')
        remaining=account['remainingToday']
        ceiling=weight+remaining if remaining is not None else None
        if old and old['day']==today and ceiling is not None and old['ceiling'] is not None:
            previous=json.loads(old['account'])
            if previous['quota']==account['quota'] and previous['expiresAt']==account['expiresAt']:
                ceiling=min(ceiling,old['ceiling'])
        with db:db.execute('insert or replace into provider_accounts values(?,?,?,?,?)',(config.scope,now,today,json.dumps(account),ceiling))

def status(config):
    now=time.time();today=local_day(now)
    with closing(store(config.state)) as db:
        row=db.execute('select * from provider_accounts where scope=?',(config.scope,)).fetchone()
        usage=[dict(x) for x in db.execute("""select api,route,count(*) attempts,
            sum(case when state='ok' then 1 else 0 end) successes,
            sum(case when state='empty' then 1 else 0 end) empty,
            sum(case when state='uncertain' then 1 else 0 end) uncertain,
            sum(case when state='error' then 1 else 0 end) errors,sum(weight) weight
            from provider_calls where scope=? and day=? group by api,route order by attempts desc,api""",(config.scope,today))]
    account=json.loads(row['account']) if row else None
    local_remaining=max(0,row['ceiling']-sum(item['weight'] for item in usage)) if row and row['day']==today and row['ceiling'] is not None else None
    return dict(supported=config[0].startswith('000666'),account=account,usage=usage,day=today,local_remaining=local_remaining,
                at=datetime.fromtimestamp(row['at'],SHANGHAI).isoformat(timespec='seconds') if row else None)

class Rejection(ValueError):
    def __init__(self,kind,message):
        self.kind=kind
        super().__init__(message)

def rejection(detail,http_status=None):
    text=str(detail).lower()[:12000]
    daily=any(k in text for k in ('今日','单日','每日','每天','daily','per day','零点恢复'))
    limit=any(k in text for k in ('上限','限额','用完','耗尽','用尽','limit','quota exceeded','exhaust','次数限制'))
    if daily and limit:
        if any(k in text for k in ('接口','interface','per api')):
            return Rejection('interface','服务商报告这个接口的当日额度已用尽')
        return Rejection('daily','服务商报告当日总额度已用尽')
    if http_status==429 or any(k in text for k in ('每分钟','per minute','too many requests')):
        return Rejection('minute','服务商限频，请在一分钟后继续')
    return None

def remember_rejection(config,api,exc):
    if not config[0].startswith('000666'):return
    now=time.time()
    with closing(store(config.state)) as db,db:
        db.execute('insert or replace into provider_rejections values(?,?,?,?,?)',
                   (config.scope,local_day(now),'*' if exc.kind=='daily' else api,now+60 if exc.kind=='minute' else now+86400,str(exc)))

def reserve(config,api,route):
    official=config[0].startswith('000666')
    if official:ensure_account(config)
    with closing(store(config.state)) as db,db:
        db.execute('begin immediate')
        now=time.time();today=local_day(now);weight=1
        if official:
            denied=db.execute("select message from provider_rejections where scope=? and day=? and api in ('*',?) and until>? limit 1",
                              (config.scope,today,api,now)).fetchone()
            if denied:raise ValueError(denied[0]+'；本机已停止重复发送')
            row=db.execute('select * from provider_accounts where scope=? and day=?',(config.scope,today)).fetchone()
            if not row:raise ValueError('北京时间日期已更换，请刷新账户余额')
            a=json.loads(row['account']);q=a['quota'];exp=a['expiresAt']
            if a['status']!='active' or exp and datetime.fromisoformat(exp).timestamp()<=now:raise ValueError('000666 账户已用尽额度、到期或未启用')
            if route=='abroad' and a['abroad']['charge'] is not None:weight=a['abroad']['charge']
            if not a['unlimited'] and row['ceiling'] is None and q['daily'] is None:
                raise ValueError('无法核验 000666 今日限额，请先刷新账户摘要')
            used,count=db.execute('select coalesce(sum(weight),0),count(case when api=? then 1 end) from provider_calls where scope=? and day=?',(api,config.scope,today)).fetchone()
            if row['ceiling'] is not None and used+weight>row['ceiling'] or q['daily'] is not None and used+weight>q['daily']:
                raise ValueError('今日总余额不足，已在本机停止发送')
            if q['perInterfaceDaily'] is not None and count>=q['perInterfaceDaily']:
                raise ValueError(f'{api} 今日接口次数已到上限，已在本机停止发送')
            cap=a['abroad']['perMinute'] if route=='abroad' and a['abroad']['perMinute'] is not None else q['perMinute']
            if cap is not None:
                recent=db.execute('select count(*) from provider_calls where scope=? and route=? and at>?',(config.scope,route,now-60)).fetchone()[0]
                if recent>=cap:raise ValueError('数据商当前线路分钟请求上限已到，请稍后继续')
        return db.execute("insert into provider_calls(scope,day,api,route,at,state,weight) values(?,?,?,?,?,'uncertain',?)",
                          (config.scope,today,api,route,now,weight)).lastrowid

def finish(config,receipt,state,rows=None):
    with closing(store(config.state)) as db,db:
        db.execute('update provider_calls set state=?,rows=? where id=? and scope=?',(state,rows,receipt,config.scope))
