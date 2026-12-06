"""Local commodity directory and optional user-provided company and inventory evidence."""
from contextlib import closing
from functools import lru_cache
import json
from pathlib import Path

from fastapi import HTTPException

from .market_derivatives import rows
from .provider_db import connect


@lru_cache(maxsize=1)
def directory():
    folder=Path(__file__).resolve().parents[1]/'web'/'original-market'
    def load(name):
        return json.loads((folder/name).read_text(encoding='utf8'))
    return load('commodity-catalog.json'),load('commodity-routes.json')


def evidence_store(state):
    db=connect(state)
    db.execute('create table if not exists commodity_evidence (product text primary key,packet text not null)')
    return db


def records(packet,key):
    result=packet.get(key,[])
    if not isinstance(result,list) or any(not isinstance(r,dict) for r in result):
        raise HTTPException(422,key+' 必须是记录数组')
    return result


def normalize_evidence(code,packet):
    if packet.get('symbol')!=code:
        raise HTTPException(422,'资料的 symbol 须与当前品种代码一致')
    clean=dict(packet,symbol=code)
    for key in ('observations','sources','company_evidence'):
        clean[key]=records(packet,key)
    for key in ('checks','findings'):
        values=packet.get(key,[])
        if not isinstance(values,list) or any(not isinstance(r,str) for r in values):
            raise HTTPException(422,key+' 必须是文本数组')
        clean[key]=values
    for c in clean['company_evidence']:
        if not c.get('stock_code') or not c.get('company'):
            raise HTTPException(422,'公司须提供 stock_code 和 company')
        c['groups']=records(c,'groups')
        for g in c['groups']:
            facts=records(g,'records')
            if not facts:
                raise HTTPException(422,'公司关系须附上至少一条 records 记录')
            if not isinstance(g.get('latest'),dict):
                g['latest']=max(facts,key=lambda r:str(r.get('published_at') or r.get('date') or r.get('period_end') or r.get('period') or ''))
            g['records']=facts
            g['count']=len(facts)
            for r in facts:
                records(r,'additional_sources')
    for key in ('voyages','exposure','inventory','validation','port_activity','arrivals'):
        if clean.get(key) is not None and not isinstance(clean[key],dict):
            raise HTTPException(422,key+' 必须是资料对象')
    return clean


def register_commodities(app,state):
    base='/api/workbench/commodities'

    @app.get(base)
    def catalog():
        products,geography=directory()
        with closing(connect(state)) as db:
            contracts=rows(db,"""select f.*,exists(select 1 from minutes m where m.symbol=f.symbol) as has_minutes,(select p.settle from futures p where p.symbol=f.symbol and p.date<f.date
                                order by p.date desc limit 1) as previous_settle
                                from futures f join (select symbol,max(date) date from futures group by symbol) k using(symbol,date)
                                order by f.date desc,f.volume desc,f.symbol""")
        by_code={p['code']:p for p in products}
        for c in contracts:
            if not c['product'] or c['product'] in by_code:
                continue
            by_code[c['product']]=dict(code=c['product'],name=c['name'] or c['product'],group=c['chain'] or '自定义品种',
                regions=[],exchange='',exchange_name='',unit=c['unit'],upstream=[],downstream=[],sources=[],drivers=[],kind='physical')
        return dict(products=list(by_code.values()),geography=geography,contracts=contracts,as_of=contracts[0]['date'] if contracts else None)

    @app.get(base+'/research-index')
    def research_index():
        with closing(evidence_store(state)) as db:
            return {code:{'company_evidence':json.loads(packet)['company_evidence']} for code,packet in db.execute('select * from commodity_evidence')}

    @app.get(base+'/{code}/research')
    def research(code:str):
        with closing(evidence_store(state)) as db:
            r=db.execute('select packet from commodity_evidence where product=?',(code,)).fetchone()
        data=json.loads(r[0]) if r else {}
        available=any(k in data for k in ('inventory','exposure','voyages','validation'))
        defaults={'voyages':dict(rows=[],flows=[],notes=[]),'exposure':dict(pairs=[],plant=[],downstream=[],disclosures=[]),
                  'inventory':dict(series=[],scenes=[],sources=[],errors=[]),'validation':dict(cases=[],sources=[],metrics=[],limits=[],summary_lines=[]),
                  'port_activity':dict(rows=[],errors=[]),'arrivals':dict(series=[],forecasts=[],notes=[])}
        for group,default in defaults.items():
            data[group]={**default,**(data.get(group) or {})}
        return dict(data,available=available,symbol=code)

    @app.get(base+'/{code}/evidence')
    def read(code:str):
        with closing(evidence_store(state)) as db:
            r=db.execute('select packet from commodity_evidence where product=?',(code,)).fetchone()
        saved=json.loads(r[0]) if r else {}
        geography=directory()[1].get(code,{'nodes':[],'routes':[]})
        return dict(symbol=code,**geography,coverage='地理通道为产业链参考；库存与经营披露取自本机导入。',
                    **{k:saved.get(k,[]) for k in ('checks','findings','observations','sources','company_evidence')})

    @app.post(base+'/{code}/evidence')
    def put(code:str,packet:dict):
        if not code.isalnum() or len(code)>24:
            raise HTTPException(422,'品种代码无效')
        normalized=normalize_evidence(code,packet)
        with closing(evidence_store(state)) as db,db:
            db.execute('insert or replace into commodity_evidence values (?,?)',(code,json.dumps(normalized,ensure_ascii=False)))
        return {'observations':len(normalized['observations']),'companies':len(normalized['company_evidence'])}
