"""BYOK transport derived from the desktop QuantData native client and 000666 MCP client."""
import ctypes
from ctypes import wintypes
from contextlib import closing
import gzip
import json
import os
from datetime import datetime
from pathlib import Path
import re
import threading
import time
from urllib.parse import urlsplit
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, HTTPRedirectHandler

from .provider_db import connect
from . import provider_quota as quota
from .provider_transform import SHANGHAI

PRESETS={
    '000666': 'https://api.000666.site/mcp',
    '000666-domestic':'https://api.000666.site/mcp',
    '000666-history': 'https://api.000666.download/mcp',
    'tushare':'https://api.tushare.pro',
    'quantdata':'https://quantdata888.duckdns.org',
    'custom':'',
}
memory_tokens={}
lock=threading.RLock()
send_lock=threading.Lock()
last_request={}

class StopRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args): return None

class Blob(ctypes.Structure):
    _fields_=[('cbData',wintypes.DWORD),('pbData',ctypes.POINTER(ctypes.c_byte))]

def crypt(data,protect):
    buf=ctypes.create_string_buffer(data)
    source=Blob(len(data),ctypes.cast(buf,ctypes.POINTER(ctypes.c_byte)));out=Blob()
    if protect:
        ok=ctypes.windll.crypt32.CryptProtectData(ctypes.byref(source),'Quant Workbench Desktop',None,None,None,1,ctypes.byref(out))
    else:
        ok=ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(source),None,None,None,None,1,ctypes.byref(out))
    if not ok: raise ValueError('Windows 用户凭据保护失败，请重新保存 Token。')
    try:return ctypes.string_at(out.pbData,out.cbData)
    finally:ctypes.windll.kernel32.LocalFree(out.pbData)

def endpoint(kind,value):
    if kind not in PRESETS: raise ValueError('未选择数据服务商')
    value=(value or PRESETS[kind]).strip()
    u=urlsplit(value)
    if u.username or u.password or u.query or u.fragment or not u.hostname or not (u.scheme=='https' or
        (u.scheme=='http' and u.hostname in {'localhost','127.0.0.1','::1'})):
        raise ValueError('需要无密码、无查询参数的 HTTPS API 地址，本机调试可使用 HTTP。')
    if kind!='custom' and value!=PRESETS[kind]:raise ValueError('修改服务地址请选择自定义服务商。')
    return value

def profile(state):
    with lock, closing(connect(state)) as db:
        row=db.execute('select * from source_profile where id=1').fetchone()
        kind,url=(row['kind'],row['endpoint']) if row else ('000666',PRESETS['000666'])
        return {'kind':kind,'endpoint':url,'configured':bool(row and (row['secret'] or memory_tokens.get((str(Path(state).resolve()),kind,url)))),
                'storage':'Windows 用户加密' if os.name=='nt' else '仅本次服务进程'}

def save_profile(state,kind,url,token,clear=False):
    url=endpoint(kind,url)
    token=(token or '').strip()
    if token and (len(token)>4096 or not token.isascii() or any(ch.isspace() for ch in token)):raise ValueError('Token 格式无效')
    if token and token in url: raise ValueError('API 地址不得包含 Token')
    directory=str(Path(state).resolve())
    with lock,closing(connect(state)) as db,db:
        prev=db.execute('select * from source_profile where id=1').fetchone()
        same=prev and prev['kind']==kind and prev['endpoint']==url
        secret=prev['secret'] if same and not clear else None
        if token and not clear and os.name=='nt': secret=crypt(token.encode(),True)
        if not same or clear:
            for k in list(memory_tokens):
                if k[0]==directory:memory_tokens.pop(k)
        if os.name!='nt' and token and not clear:memory_tokens[(directory,kind,url)]=token
        db.execute('insert into source_profile values(1,?,?,?) on conflict(id) do update set kind=excluded.kind,endpoint=excluded.endpoint,secret=excluded.secret',(kind,url,secret))
    return profile(state)

def credentials(state):
    with lock,closing(connect(state)) as db:
        row=db.execute('select * from source_profile where id=1').fetchone()
        if row:
            kind,url=row['kind'],row['endpoint']
            key=crypt(row['secret'],False).decode() if row['secret'] and os.name=='nt' else memory_tokens.get((str(Path(state).resolve()),kind,url))
            if key:return quota.Config(kind,endpoint(kind,url),key,state)
    raise ValueError('请先在数据与接口保存当前服务商和 Token。')

class Uncertain(ValueError):
    pass

def post_table(url,payload,headers):
    headers.update({'Content-Type':'application/json','Accept':'application/json, text/event-stream','Accept-Encoding':'gzip','User-Agent':'QuantWorkbenchDesktop/1'})
    req=Request(url,json.dumps(payload).encode(),headers,method='POST')
    with send_lock:
        remaining=.65-(time.monotonic()-last_request.get(url,0))
        if remaining>0:time.sleep(remaining)
        last_request[url]=time.monotonic()
    try:
        with build_opener(StopRedirect()).open(req,timeout=30) as response:
            compressed=response.headers.get('Content-Encoding','').lower()=='gzip'
            raw=(gzip.GzipFile(fileobj=response) if compressed else response).read(20_000_001)
            if len(raw)>20_000_000:raise ValueError('单次响应过大，请缩小范围。')
            result=json.loads(raw)
    except HTTPError as exc:
        with exc:
            detail=exc.read(4096).decode('utf-8',errors='ignore')
        issue=quota.rejection(detail,exc.code)
        if issue:raise issue from None
        raise ValueError(f'数据服务 HTTP {exc.code}，请检查权限、额度和地址。') from None
    except (URLError,OSError,ValueError,EOFError):raise Uncertain('连接中断或响应无法解析，上游可能已计费；已保留本机请求记录。') from None
    if not isinstance(result,dict):raise ValueError('数据接口未返回 JSON 对象。')
    return result

def route_for(kind,api,params,at=None):
    if not kind.startswith('000666'):return 'native'
    if api.startswith('rt_') or kind=='000666-domestic':return 'domestic'
    if kind=='000666-history':return 'abroad'
    now=at or datetime.now(SHANGHAI)
    today=now.strftime('%Y%m%d')
    if now.weekday()<5 and now.hour<15 and api in ('stk_limit','suspend_d','stk_auction','stk_mins'):
        first=str(params.get('trade_date') or params.get('start_date') or '').replace('-','')[:8]
        last=str(params.get('end_date') or '').replace('-','')[:8]
        if first==today and last in ('',today):return 'domestic'
    return 'abroad'

def call(config,api,params):
    route=route_for(config[0],api,params)
    receipt=quota.reserve(config,api,route) if isinstance(config,quota.Config) else None
    try:
        rows=read_rows(config,api,params,route)
    except ValueError as exc:
        if receipt and isinstance(exc,quota.Rejection):quota.remember_rejection(config,api,exc)
        if receipt:quota.finish(config,receipt,'uncertain' if isinstance(exc,Uncertain) else 'error')
        raise
    if receipt:quota.finish(config,receipt,'ok' if rows else 'empty',len(rows))
    return rows

def read_rows(config,api,params,route):
    kind,url,key=config
    mcp=kind.startswith('000666')
    if mcp:url=PRESETS['000666-history' if route=='abroad' else '000666']
    args=dict(params)
    if mcp:
        payload={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'call_api','arguments':{'api_name':api,'params':args}}}
        headers={'Authorization':'Bearer '+key}
    else:
        payload={'api_name':api,'params':args,'token':key,'fields':''}
        headers={}
    result=post_table(url,payload,headers)
    if mcp:
        part=result.get('result') or {}
        content=part.get('content') if isinstance(part,dict) else None
        if result.get('error') or not isinstance(content,list) or len(content)!=1 or part.get('isError'):
            issue=quota.rejection(result.get('error') or content)
            if issue:raise issue
            raise ValueError('服务商未成功返回数据，请检查接口权限、参数或额度。')
        try: rows=json.loads(content[0]['text'])
        except (ValueError,TypeError,KeyError):raise ValueError('服务商返回的数据表格式无效。') from None
        more=False
    else:
        if result.get('code') not in (0,'0'):
            issue=quota.rejection(result.get('msg'))
            if issue:raise issue
            raise ValueError('服务商拒绝请求，请检查 Token、接口权限、参数和剩余额度。')
        part=result.get('data')
        if not isinstance(part,dict) or not isinstance(part.get('fields'),list) or not isinstance(part.get('items'),list):
            raise ValueError('服务未返回 fields/items 数据表。')
        cols=part['fields']; values=part['items']
        if any(not isinstance(c,str) or not re.fullmatch('[A-Za-z0-9_]{1,100}',c) for c in cols) or len(set(cols))!=len(cols) or any(not isinstance(x,list) or len(x)!=len(cols) for x in values):raise ValueError('服务字段与数据不匹配。')
        rows=[dict(zip(cols,x)) for x in values];more=part.get('has_more') is True
    if not isinstance(rows,list) or any(not isinstance(r,dict) for r in rows):raise ValueError('服务没有返回有效的记录清单。')
    for row in rows:
        if any(not isinstance(k,str) or key in k or not re.fullmatch('[A-Za-z0-9_]{1,100}',k) for k in row) or any(isinstance(v,(dict,list)) for v in row.values()):raise ValueError('行情数据包含不支持的字段结构')
        if any(isinstance(val,str) and key in val for val in row.values()):raise ValueError('数据包含凭据信息，已拒绝导入。')
    if more:raise ValueError('服务提示数据已截断，请缩小日期范围或选择具体证券。')
    return [{str(k).lower():v for k,v in row.items()} for row in rows]
