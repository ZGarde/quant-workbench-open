"""Restartable full-market daily downloads, committed one validated trading date at a time."""
from contextlib import closing
from datetime import datetime
import json
import threading
import time
from uuid import uuid4

from pydantic import BaseModel
from . import provider_client as client
from .provider_db import connect
from .provider_transform import SHANGHAI, day

class BulkRequest(BaseModel):
    action: str
    start: str = ''
    end: str = ''

def db_open(state):
    db=connect(state)
    db.execute("""create table if not exists source_bulk(id integer primary key check(id=1), job text,
        stage text, kind text, endpoint text, days text, cursor integer, received integer,
        lease real default 0, status text)""")
    if 'reused' not in {r[1] for r in db.execute('pragma table_info(source_bulk)')}:
        db.execute('alter table source_bulk add column reused integer default 0')
    return db

def status(state):
    with closing(db_open(state)) as db:
        row=db.execute('select * from source_bulk where id=1').fetchone()
    if not row:return {'stage':'idle'}
    dates=json.loads(row['days'])
    return dict(stage=row['stage'],reused=row['reused'],done=row['cursor'],total=len(dates),received=row['received'],
                start=dates[0],end=dates[-1],next=dates[row['cursor']] if row['cursor']<len(dates) else None,
                message=row['status'])

def control(state,request):
    action=request.action
    if action=='start':
        begin,end=day(request.start),day(request.end)
        if begin>end or end>datetime.now(SHANGHAI).date().isoformat():
            raise ValueError('请选择截至今天的有效日期范围')
        config=client.credentials(state)
        if status(state)['stage'] not in ('idle','complete','paused','failed'):
            raise ValueError('已有任务在进行，请先暂停')
        # Bound each calendar page even for a multi-decade user request.
        from .provider import range_chunks,fetch_calendar,stored,vendor_tag
        calendar=fetch_calendar(config,list(range_chunks(begin,end)))
        dates={r['date'] for r in calendar if r['is_open']}
        if not dates:raise ValueError('所选范围内没有开市日')
        with closing(db_open(state)) as db,db:
            db.execute('begin immediate')
            old=db.execute('select stage from source_bulk where id=1').fetchone()
            if old and old[0] in ('running','pausing'):raise ValueError('已有下载任务进行中')
            stored(db,'trade_calendar',calendar,vendor_tag(config)+'/trade_cal')
            db.execute("insert or replace into source_bulk(id,job,stage,kind,endpoint,days,cursor,received,lease,status) values(1,?,'running',?,?,?,0,0,0,?)",
                       (uuid4().hex,config[0],config[1],json.dumps(sorted(dates)),'正在等待下一交易日分区'))
    elif action=='pause':
        with closing(db_open(state)) as db,db:
            db.execute("update source_bulk set stage=case when lease>0 then 'pausing' else 'paused' end,status='等待当前请求结束后暂停' where id=1 and stage='running'")
    elif action=='resume':
        cfg=client.credentials(state)
        with closing(db_open(state)) as db,db:
            count=db.execute("""update source_bulk set stage='running',job=?,lease=0,status='继续上次进度'
                                where id=1 and stage in ('paused','failed') and kind=? and endpoint=?""",
                             (uuid4().hex,cfg[0],cfg[1])).rowcount
            if not count:raise ValueError('请配置启动本任务时使用的服务商，或重新选择日期创建新任务')
    else:raise ValueError('未知的下载控制动作')
    return status(state)

def once(state):
    from .provider import transformed,stored,vendor_tag
    now=time.time()
    with closing(db_open(state)) as db,db:
        # An old in-flight call may already have been billed. Never silently repeat it after a crash.
        db.execute("update source_bulk set stage='failed',lease=0,status='上次请求结果未确认，可能已计费；核对后点击继续可重试本交易日' where stage in ('running','pausing') and lease>0 and lease<?",(now,))
        record=db.execute("select * from source_bulk where id=1 and stage='running' and lease=0").fetchone()
        if not record:return False
        claimed=db.execute("update source_bulk set lease=? where id=1 and job=? and stage='running' and lease=0",
                           (now+180,record['job'])).rowcount
        if not claimed:return False
    dates=json.loads(record['days'])
    target=dates[record['cursor']]
    try:
        cfg=client.credentials(state)
        if cfg[:2]!=(record['kind'],record['endpoint']):raise ValueError('服务商已切换，请恢复原配置后继续')
        source=vendor_tag(cfg)+'/daily'
        reuse=False
        with closing(db_open(state)) as db,db:
            db.execute('begin immediate')
            previous=db.execute('select rows from source_daily_partitions where date=? and source=?',(target,source)).fetchone()
            if previous and target<datetime.now(SHANGHAI).date().isoformat():
                reuse=True
                finish_date(db,record,dates,target,previous['rows'],reuse)
        if reuse:return True
        raw=client.call(cfg,'daily',dict(trade_date=target.replace('-','')))
        if not raw:raise ValueError('开市日返回 0 条，未计入完成天数。继续会再次请求本日')
        if len(raw)>=6000:raise ValueError('触及单次 6000 行上限，未计入完成天数')
        rows=[transformed('daily',r,source,{}) for r in raw]
        if any(r['date']!=target for r in rows):raise ValueError('服务返回了其他交易日的数据')
        with closing(db_open(state)) as db,db:
            db.execute('begin immediate')
            current=db.execute("select cursor from source_bulk where id=1 and job=? and stage in ('running','pausing')",(record['job'],)).fetchone()
            if not current or current[0]!=record['cursor']:return False
            result=stored(db,'daily',rows,source)
            db.execute('insert or replace into source_daily_partitions values(?,?,?)',(source,target,result['rows']))
            finish_date(db,record,dates,target,result['rows'],False)
        return True
    except (ValueError,OSError) as exc:
        with closing(db_open(state)) as db,db:
            db.execute("update source_bulk set stage='failed',lease=0,status=? where id=1 and job=? and cursor=?",
                       (target+' '+str(exc),record['job'],record['cursor']))
        return False

def finish_date(db,record,days,target,rows,reused):
    pos=record['cursor']+1
    changed=db.execute("""update source_bulk set cursor=?,received=received+?,reused=reused+?,
            stage=case when ? then 'complete' when stage='pausing' then 'paused' else 'running' end,
            lease=0,status=? where id=1 and job=? and cursor=? and stage in ('running','pausing')""",
            (pos,rows,int(reused),pos==len(days),target+(' 复用本机历史分区' if reused else ' 已保存'),
             record['job'],record['cursor'])).rowcount
    if not changed:raise ValueError('下载任务状态已经改变')

def register_bulk(app,state,safely):
    stopped=threading.Event()
    def worker():
        while not stopped.wait(1):
            try:
                while not stopped.is_set() and once(state):
                    pass
            except Exception:
                # A transient local database lock is retried after the claim expires.
                continue
    def start():
        stopped.clear()
        threading.Thread(target=worker,name='daily-bulk-download',daemon=True).start()
    app.router.add_event_handler('startup',start)
    app.router.add_event_handler('shutdown',stopped.set)

    @app.get('/api/provider/bulk')
    def get_bulk():
        return status(state)

    @app.post('/api/provider/bulk')
    def set_bulk(req:BulkRequest):
        return safely(control,state,req)
