"""Original point-in-time news corpus connected to the user's own feeds."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from threading import Event, Lock, Thread
from urllib.parse import urlsplit

from fastapi import HTTPException, Query

from . import provider_client
from .market_news_corpus import KINDS, NewsCorpus
from .market_paper import cards, detail
from .provider_db import connect

CN=timezone(timedelta(hours=8))
SOURCE_NAMES={'news':'财经快讯','major_news':'新闻报道','anns_d':'公司公告','research_report':'研究报告',
              'cctv_news':'新闻联播','irm_qa_sh':'上证问答','irm_qa_sz':'深证问答','npr':'政策文件'}


def safe_url(value):
    try:
        parts=urlsplit(str(value or ''))
        return value if parts.scheme in ('http','https') and parts.hostname and not parts.username and not parts.password else None
    except ValueError:
        return None


def register_news(app,state):
    base='/api/workbench/news'
    corpus=NewsCorpus(state)
    mutex=Lock()
    done=Event()

    def settings():
        with corpus.connect() as db:
            value=db.execute("select value from collection where key='desk_settings'").fetchone()
        return json.loads(value[0]) if value else dict(enabled=False,apis=['news','anns_d'])

    def write(key,value):
        with corpus.connect() as db:
            db.execute('insert or replace into collection values (?,?)',(key,json.dumps(value,ensure_ascii=False)))

    def status():
        now=datetime.now(CN).isoformat()
        cfg=settings()
        with corpus.connect() as db:
            checks={k[7:]:json.loads(v) for k,v in db.execute("select key,value from collection where key like 'result/%'")}
        events=corpus.query(now,limit=100)
        return dict(events=events,subscription_enabled=cfg['enabled'],selected_sources=cfg['apis'],
                    available_sources=[{'id':k,'name':v} for k,v in SOURCE_NAMES.items()],
                    sources=checks,status='COLLECTED_METADATA' if events else 'NOT_COLLECTED',refreshing=mutex.locked())

    def sync():
        if not mutex.acquire(blocking=False):
            return
        try:
            config=provider_client.credentials(state)
            now=datetime.now(CN)
            date=now.strftime('%Y%m%d')
            for api in settings()['apis']:
                stamp=datetime.now(CN).isoformat()
                if api in ('news','major_news','npr'):
                    params={'start_date':(now-timedelta(hours=12)).strftime('%Y-%m-%d %H:%M:%S'),'end_date':now.strftime('%Y-%m-%d %H:%M:%S')}
                    if api=='news':params['src']='sina'
                else:
                    params={('ann_date' if api=='anns_d' else 'date' if api=='cctv_news' else 'trade_date'):date}
                try:
                    raw=provider_client.call(config,api,params)
                    count=corpus.ingest(api,raw,stamp,{},safe_url)
                    result=dict(status='COLLECTED_METADATA' if raw else 'NO_PARSEABLE_NEWS_METADATA',count=count)
                except ValueError as exc:
                    result={'status':'UNAVAILABLE','reason':str(exc)}
                write('result/'+api,dict(result,last_retrieved_at=stamp))
        finally:
            mutex.release()

    def worker():
        while not done.wait(600):
            try:
                if settings()['enabled']:sync()
            except Exception:
                continue

    def start():
        done.clear()
        Thread(target=worker,name='local-news-subscription',daemon=True).start()

    app.router.add_event_handler('startup',start)
    app.router.add_event_handler('shutdown',done.set)
    app.get(base)(status)

    @app.post(base+'/refresh')
    def refresh():
        try:
            sync()
        except ValueError as exc:
            raise HTTPException(422,str(exc)) from None
        return status()

    @app.post(base+'/subscription')
    def subscription(body:dict):
        current=settings()
        selected=body.get('sources',current['apis'])
        if not isinstance(selected,list) or not selected or any(s not in SOURCE_NAMES for s in selected):
            raise HTTPException(422,'请选择至少一个可用来源接口')
        enabled=body.get('enabled',current['enabled'])
        if enabled:
            try:provider_client.credentials(state)
            except ValueError as exc:raise HTTPException(422,str(exc)) from None
        write('desk_settings',dict(enabled=bool(enabled),apis=list(dict.fromkeys(selected))))
        return status()

    @app.post(base+'/import')
    def ingest(body:dict):
        api=body.get('api_name');records=body.get('records')
        if api not in KINDS or not isinstance(records,list) or any(not isinstance(r,dict) for r in records):
            raise HTTPException(422,'请选择有效的 api_name 并提供 records 记录数组')
        n=corpus.ingest(api,records,datetime.now(CN).isoformat(),{},safe_url)
        return dict(saved=n)

    @app.get(base+'/desk')
    def desk(view:str='alerts',scope:str='all',kind:str='',industry:str='',date:str='',offset:int=Query(0,ge=0),limit:int=Query(50,ge=1,le=100)):
        groups={};choices=[]
        if view not in ('alerts','review'):raise HTTPException(422,'新闻视图无效')
        if view=='alerts':
            from .market import watch_db
            with closing(watch_db(state)) as db:
                for table,name,scopes in [('watchlist','自选',('all','watchlist')),('watch_positions','手工持仓',('all','manual','holdings'))]:
                    if scope in scopes:
                        for r in db.execute('select symbol from '+table):groups.setdefault(r[0],[]).append(name)
            for a in cards(state):
                identity='paper:'+a['id'];choices.append({'scope':identity,'name':a['name']})
                if scope in ('all','holdings',identity):
                    for p in detail(state,a['id'])['positions']:groups.setdefault(p['symbol'],[]).append(a['name'])
        kinds=['announcement','qa'] if view=='alerts' else ['policy','report','transcript','qa']
        data=corpus.query(datetime.now(CN).isoformat(),kinds=[kind] if kind else kinds,
                          symbols=list(groups) if view=='alerts' else None,industry=industry or None,date=date or None,
                          offset=offset,limit=limit+1) if view!='alerts' or groups else []
        for r in data:
            r['matches']=[{'symbol':s,'groups':groups[s]} for s in r['symbols'] if s in groups]
        return dict(events=data[:limit],accounts=choices,symbol_count=len(groups),industry_quote=None,
                    has_more=len(data)>limit,offset=offset,limit=limit)

    @app.post(base+'/industry-quote')
    def sector(industry:str,date:str=''):
        with closing(connect(state)) as db:
            day=date or db.execute('select max(date) from daily').fetchone()[0]
            rows=db.execute('select d.close,d.pre_close,d.amount from daily d left join securities s using(symbol) where d.date=? and coalesce(d.sector,s.sector)=?',(day,industry)).fetchall()
        rets=[(r[0]/r[1]-1)*100 for r in rows if r[0] and r[1]]
        return dict(status='AVAILABLE' if rets else 'UNAVAILABLE',name=industry,date=day,change_pct=sum(rets)/len(rets) if rets else None,
                    amount_wan_yuan=sum(r[2] for r in rows if r[2] is not None)/10000,source='用户行情库 · 行业内有有效昨收证券等权涨跌')
