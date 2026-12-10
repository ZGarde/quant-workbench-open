"""Opt-in polling of the user's quote symbols while their local app is running."""
from contextlib import closing
from datetime import datetime
import json
import threading
import time
from pydantic import BaseModel

from . import provider_client as client
from .provider_db import connect
from .provider_transform import SHANGHAI

class SubscriptionInput(BaseModel):
    enabled: bool = False
    symbols: list[str] | str = ''
    seconds: int = 60

def subscription(state):
    with closing(connect(state)) as db:
        db.execute("""create table if not exists source_subscription
            (id integer primary key, enabled integer, symbols text, seconds integer, kind text, endpoint text,
             last_try real default 0, last_status text default '')""")
        record=db.execute('select * from source_subscription where id=1').fetchone()
        if not record:return {'enabled':False,'symbols':[],'seconds':60,'last_status':''}
        return dict(enabled=bool(record['enabled']),symbols=json.loads(record['symbols']),seconds=record['seconds'],
                    kind=record['kind'],endpoint=record['endpoint'],last_try=record['last_try'],last_status=record['last_status'])

def set_subscription(state,request):
    from .provider import codes
    previous=subscription(state)
    if not request.enabled:
        with closing(connect(state)) as db,db:db.execute('update source_subscription set enabled=0 where id=1')
        return subscription(state)
    cfg=client.credentials(state)
    selected=codes(request.symbols)
    if not selected:raise ValueError('订阅至少需要一个证券代码')
    if not 60<=request.seconds<=86400:raise ValueError('刷新间隔为 60 至 86400 秒')
    with closing(connect(state)) as db,db:
        db.execute('insert or replace into source_subscription values(1,1,?,?,?,?,0,?)',
                   (json.dumps(selected),request.seconds,cfg[0],cfg[1],'等待交易时段'))
    return subscription(state)

def poll(state,now):
    from .provider import sync
    cfg=subscription(state)
    if not cfg['enabled'] or now.weekday()>=5 or not ('09:30'<=now.strftime('%H:%M')<='11:30' or '13:00'<=now.strftime('%H:%M')<='15:02'):
        return
    epoch=now.timestamp()
    # Claim the interval before any network request, including after a service restart.
    with closing(connect(state)) as db,db:
        claimed=db.execute('update source_subscription set last_try=? where id=1 and enabled=1 and last_try<=? and symbols=? and kind=? and endpoint=?',
                           (epoch,epoch-cfg['seconds'],json.dumps(cfg['symbols']),cfg['kind'],cfg['endpoint'])).rowcount
    if not claimed:return
    try:
        active=client.credentials(state)
        if active[:2]!=(cfg['kind'],cfg['endpoint']):
            raise ValueError('所选服务商已更换，请在数据页重新开启订阅')
        result=sync(state,'quotes',cfg['symbols'],config=active)
        status=f"收到 {result['rows']} 条报价"
    except ValueError as e:status=str(e)
    with closing(connect(state)) as db,db:
        db.execute('update source_subscription set last_status=? where id=1 and last_try=?',(now.strftime('%m-%d %H:%M')+' '+status,epoch))

def register_schedule(app,state,safely):
    stop=threading.Event()
    def worker():
        while not stop.wait(10):
            try:poll(state,datetime.now(SHANGHAI))
            except Exception:
                # Unexpected database failures are retried with the next tick.
                continue
    def start():
        stop.clear()
        threading.Thread(target=worker,name='licensed-quote-subscription',daemon=True).start()
    app.router.add_event_handler('startup',start)
    app.router.add_event_handler('shutdown',stop.set)

    @app.post('/api/provider/subscription')
    def configure_subscription(req:SubscriptionInput):
        return safely(set_subscription,state,req)
