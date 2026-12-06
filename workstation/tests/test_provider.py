"""Functional data integration tests using only an isolated loopback provider and temporary directory."""
from contextlib import closing
from datetime import datetime
import io
import json
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from workbench import provider, provider_client
from workbench.provider_db import connect
from workbench.provider_schedule import poll
from workbench.provider_transform import SHANGHAI

SECRET='test-only-nonportable-private-secret'
DATA={
    'daily':[dict(ts_code='600001.SH',trade_date='20251013',open=10,close=11,high=12,low=10,vol=20,amount=3)],
    'index_daily':[dict(ts_code='000300.SH',trade_date='20251013',open=3000,close=3100)],
    'stk_limit':[dict(ts_code='600001.SH',trade_date='20251013',up_limit=12,down_limit=8)],
    'adj_factor':[dict(ts_code='600001.SH',trade_date='20251013',adj_factor=1.025)],
    'suspend_d':[dict(ts_code='600001.SH',trade_date='20251010',suspend_type='S',suspend_timing=None)],
    'dividend':[dict(ts_code='600001.SH',div_proc='实施',record_date='20251010',ex_date='20251013',pay_date='20251014',div_listdate=None,ann_date='20250920',imp_ann_date='20251007',cash_div_tax=.4,stk_div=0,stk_bo_rate=0,stk_co_rate=0)],
    'stock_basic':[dict(ts_code='600001.SH',name='测试股',industry='测试行业')],
    'moneyflow_dc':[dict(ts_code='600001.SH',trade_date='20251013',net_amount=-123)],
    'stk_auction':[dict(ts_code='600001.SH',trade_date='20251013',price=10,vol=5000,amount=50000,pre_close=10)],
    'cyq_chips':[dict(ts_code='600001.SH',trade_date='20251013',price=10,percent=25)],
    'stk_mins':[dict(ts_code='600001.SH',trade_time='2025-10-13 10:13:00',open=10.5,high=11,low=10.3,close=11,vol=130,amount=1410)],
    'rt_min':[dict(ts_code='600001.SH',time='2025-10-13 10:13:00',close=11,vol=120,amount=1310)],
    'fut_daily':[dict(ts_code='CU2511.SHF',trade_date='20251013',close=73500,vol=11)],
    'opt_daily':[dict(ts_code='IO2511-C-3000.CFX',trade_date='20251013',close=90,settle=92,vol=12,oi=22)],
    'opt_basic':[dict(ts_code='IO2511-C-3000.CFX',call_put='C',exercise_price=3000,maturity_date='20251121',opt_multiplier=100,opt_code='OP000300.SH')],
}

class ProviderHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        api=body['api_name']
        self.server.calls.append((api,body['params']))
        if body['token']!=SECRET or api not in (*DATA,'trade_cal'):
            payload={'code':-1,'msg':'wrong credential '+body['token']}
        else:
            items=DATA.get(api,[{'exchange':'SSE','cal_date':body['params'].get('start_date',''),'is_open':1,'pretrade_date':'20251010'}])
            keys=list(items[0])
            payload={'code':0,'data':{'fields':keys,'items':[[row[k] for k in keys] for row in items]}}
        binary=json.dumps(payload).encode()
        self.send_response(200)
        self.send_header('Content-Length',str(len(binary)))
        self.end_headers()
        self.wfile.write(binary)

    def log_message(self,*args):
        pass

class ProviderIntegration(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state=Path(self.tmp.name)
        server=ThreadingHTTPServer(('127.0.0.1',0),ProviderHandler)
        self.server=server
        server.calls=[]
        server_thread=threading.Thread(target=server.serve_forever,daemon=True)
        server_thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url='http://127.0.0.1:'+str(server.server_port)
        app=FastAPI()
        provider.register(app,self.state)
        self.api=TestClient(app)
        self.addCleanup(self.api.close)
        self.sleep=patch.object(provider_client.time,'sleep',return_value=None)
        self.sleep.start()
        self.addCleanup(self.sleep.stop)
        self.post('config',dict(kind='custom',endpoint=self.url,token=SECRET))

    def post(self,path,payload):
        response=self.api.post('/api/provider/'+path,json=payload)
        self.assertNotIn(SECRET,response.text)
        self.assertEqual(response.status_code,200,response.text)
        return response.json()

    def test_all_market_datasets_and_normalization(self):
        self.assertTrue(self.post('probe',{})['ok'])
        for kind,ref in [('daily','600001.SH'),('indices','000300.SH'),('securities',''),('flow','600001.SH'),
                         ('minutes','600001.SH'),('chips','600001.SH'),('auction','600001.SH'),('trade_calendar','SSE'),('corporate_actions','600001.SH'),('quotes','600001.SH'),('futures','CU2511.SHF'),('options','IO2511-C-3000.CFX')]:
            self.assertEqual(self.post('sync',dict(dataset=kind,symbols=ref,start='2025-10-13',end='2025-10-13',strict_fields=True))['rows'],1)
        with closing(connect(self.state)) as db:
            row=db.execute('select * from daily').fetchone()
            self.assertEqual((row['volume'],row['amount'],row['limit_up'],row['adj_factor'],row['suspended']),(2000,3000,12,1.025,0))
            self.assertEqual(db.execute('select net_flow from flow').fetchone()[0],-1230000)
            self.assertEqual(db.execute('select spot from options').fetchone()[0],3100)
            self.assertEqual(db.execute('select asof from quotes').fetchone()[0],'2025-10-13T10:13:00+08:00')
        self.assertIn(('stk_mins',{'ts_code':'600001.SH','freq':'1min','start_date':'2025-10-13 09:00:00','end_date':'2025-10-13 15:00:00'}),self.server.calls)
        self.assertIn(('rt_min',{'ts_code':'600001.SH','freq':'1MIN'}),self.server.calls)
        result=self.api.get('/api/provider/status')
        self.assertNotIn(SECRET,result.text)
        self.assertTrue(all(v['rows']==1 for v in result.json()['coverage'].values()))
        for p in self.state.rglob('*'):
            if p.is_file():self.assertNotIn(SECRET.encode(),p.read_bytes())

    def test_full_universe_download_pause_and_resume(self):
        from workbench.provider_bulk import once,status
        result=self.post('bulk',dict(action='start',start='2025-10-13',end='2025-10-13'))
        self.assertEqual(result['total'],1)
        self.post('bulk',dict(action='pause'))
        self.assertFalse(once(self.state))
        self.post('bulk',dict(action='resume'))
        self.assertTrue(once(self.state))
        self.assertFalse(once(self.state))
        self.assertEqual(status(self.state)['stage'],'complete')
        with closing(connect(self.state)) as db:
            self.assertEqual(db.execute('select count(*) from daily').fetchone()[0],1)
            cal=db.execute('select * from trade_calendar').fetchone()
            self.assertEqual((cal['date'],cal['pretrade_date']),('2025-10-13','2025-10-10'))

    def test_csv_unique_rows_and_atomic_validation(self):
        raw='symbol,date,open,high,low,close,suspended,adj_factor\n600001.SH,20251013,10,12,10,11,0,1.25\n'
        def send(text):return self.api.post('/api/provider/import',json=dict(dataset='daily',text=text))
        self.assertEqual(send(raw).json()['inserted'],1)
        self.assertEqual(send(raw).json()['unchanged'],1)
        bad=raw.replace('20251013','20251014')+'600001.SH,20251015,10,12,10,19,1,1.25'
        self.assertEqual(send(bad).status_code,400)
        with closing(connect(self.state)) as db:self.assertEqual(db.execute('select count(*) from daily').fetchone()[0],1)
        self.assertEqual(send(raw.replace('11,0,','nan,0,')).status_code,400)
        self.assertEqual(send(raw.replace('11,0,','11,9,')).status_code,400)

    def test_minute_csv_accepts_native_and_checks_frequency(self):
        raw='ts_code,trade_time,open,high,low,close,vol,amount,freq\n600001.SH,2025-10-13 10:13:00,10.2,11,10,10.7,50,531,1min'
        self.assertEqual(self.post('import',dict(dataset='minutes',text=raw))['inserted'],1)
        with closing(connect(self.state)) as db:
            row=db.execute('select * from minutes').fetchone()
            self.assertEqual((row['asof'],row['volume'],row['amount']),('2025-10-13T10:13:00+08:00',50,531))
        self.assertEqual(self.api.post('/api/provider/import',json=dict(dataset='minutes',text=raw.replace('1min','5min'))).status_code,400)
        night='symbol,asof,trade_date,open,high,low,close,volume,amount\nCU2511.SHF,2025-10-10 21:01:00,20251013,100,101,99,100,2,1000'
        self.assertEqual(self.post('import',dict(dataset='minutes',text=night))['inserted'],1)
        with closing(connect(self.state)) as db:
            self.assertEqual(db.execute("select trade_date from minutes where symbol='CU2511.SHF'").fetchone()[0],'2025-10-13')

    def test_native_csv_raw_replaces_complete_evidence(self):
        self.post('sync',dict(dataset='daily',symbols='600001.SH',start='20251013',end='20251013',strict_fields=True))
        raw='ts_code,trade_date,open,high,low,close,vol,amount,price_basis\n600001.SH,20251013,12,14,10,13,21,4,raw\n'
        self.assertEqual(self.post('import',dict(dataset='daily',text=raw))['updated'],1)
        with closing(connect(self.state)) as db:
            row=db.execute('select * from daily').fetchone()
            self.assertEqual((row['close'],row['volume'],row['amount']),(13,2100,4000))
            self.assertIsNone(row['limit_up'])
            self.assertIsNone(row['adj_factor'])
            self.assertIsNone(row['suspended'])
        failed=self.api.post('/api/provider/import',json=dict(dataset='daily',text=raw.replace(',raw',',qfq')))
        self.assertEqual(failed.status_code,400)

    def test_credentials_bound_to_address_and_worker(self):
        self.post('subscription',dict(enabled=True,symbols='600001.SH',seconds=120))
        now=datetime(2025,10,13,10,15,tzinfo=SHANGHAI)
        poll(self.state,now);poll(self.state,now)
        self.assertEqual(sum(api=='rt_min' for api,params in self.server.calls),1)
        changed=self.post('config',dict(kind='custom',endpoint=self.url+'/new'))
        self.assertFalse(changed['configured'])
        self.assertEqual(self.api.post('/api/provider/probe').status_code,400)
        self.assertFalse(self.post('subscription',dict(enabled=False))['enabled'])
        self.assertEqual(self.api.post('/api/provider/config',json=dict(kind='custom',endpoint='http://example.org/',token=SECRET)).status_code,400)

    def test_mcp_wire_format(self):
        class Response(io.BytesIO):
            headers={'Content-Encoding':''}
        payload={'result':{'content':[{'type':'text','text':json.dumps(DATA['daily'])}]}}
        with patch.object(provider_client,'build_opener') as opener:
            opener.return_value.open.return_value=Response(json.dumps(payload).encode())
            result=provider_client.call(('000666','https://example.invalid/mcp',SECRET),'daily',{'ts_code':'600001.SH'})
            req=opener.return_value.open.call_args.args[0]
        self.assertEqual(result,DATA['daily'])
        body=json.loads(req.data)
        self.assertEqual(body['method'],'tools/call')
        self.assertNotIn(SECRET,req.data.decode())
        self.assertEqual(req.get_header('Authorization'),'Bearer '+SECRET)

if __name__=='__main__':
    unittest.main()
