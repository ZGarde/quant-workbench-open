"""Official quota contract, routing, and interruption accounting with no outside requests."""
from contextlib import closing
from datetime import datetime
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient

from workbench import provider,provider_client as client,provider_bulk as bulk,provider_quota as quota
from workbench.provider_transform import SHANGHAI
from workbench.provider_db import connect

class FakeProvider(BaseHTTPRequestHandler):
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.paths.append(self.path)
        if self.path=='/account':
            assert body['token']==self.server.token
            packet={'version':1,'status':'active','usedToday':200,'remainingToday':self.server.remaining,
                    'quota':{'daily':1000,'perInterfaceDaily':self.server.api_limit,'perMinute':120},
                    'abroad':{'charge':.5},'email':'hidden@example.invalid','token':body['token']}
        else:
            assert self.headers['Authorization']=='Bearer '+self.server.token
            arg=body['params']['arguments'];args=arg['params']
            dates={'20251013':'20251010','20251014':'20251013'}
            if arg['api_name']=='trade_cal':
                rows=[dict(exchange='SSE',cal_date=d,is_open=1,pretrade_date=prev) for d,prev in dates.items() if args['start_date']<=d<=args['end_date']]
            elif arg['api_name']=='daily':
                dt=args.get('trade_date','20251013')
                rows=[] if dt in self.server.empty else [dict(ts_code='600001.SH',trade_date=dt,open=12,close=13,vol=12,amount=30)]
            else:rows=[]
            packet={'result':{'content':[{'type':'text','text':json.dumps(rows)}]}}
            if self.server.deny==arg['api_name']:
                packet={'result':{'isError':True,'content':[{'type':'text','text':'已超出该接口的每日上限 '+self.server.token}]}}
        data=json.dumps(packet).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)

    def log_message(self,*args):pass

class QuotaAndDownload(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state=Path(self.tmp.name);self.server=server=ThreadingHTTPServer(('127.0.0.1',0),FakeProvider)
        server.token='only-fake-provider-secret';server.remaining=100.;server.api_limit=10;server.paths=[];server.empty=set();server.deny=None
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        uri='http://127.0.0.1:'+str(server.server_port)
        for change in (patch.dict(client.PRESETS,{'000666':uri+'/domestic','000666-history':uri+'/abroad','000666-domestic':uri+'/domestic'}),
                       patch.object(quota,'ACCOUNT_URL',uri+'/account'),patch.object(client.time,'sleep',return_value=None)):
            change.start();self.addCleanup(change.stop)
        app=FastAPI();provider.register(app,self.state);self.api=TestClient(app);self.addCleanup(self.api.close)
        client.save_profile(self.state,'000666','',server.token)
        self.cfg=client.credentials(self.state)

    def test_official_weighted_reservations_and_lagging_balance(self):
        self.server.remaining=1
        first=self.api.post('/api/provider/quota').json()
        self.assertEqual(first['account']['remainingToday'],1)
        self.assertNotIn(self.server.token,json.dumps(first))
        self.assertNotIn('hidden@example',json.dumps(first))
        for i in range(2):client.call(self.cfg,'daily',{'trade_date':'20251013'})
        self.assertEqual(self.server.paths,['/account','/abroad','/abroad'])
        self.assertEqual(self.api.get('/api/provider/quota').json()['local_remaining'],0)
        # A lagging account response must not refund a locally reserved call.
        self.api.post('/api/provider/quota').raise_for_status()
        with self.assertRaisesRegex(ValueError,'余额不足'):client.call(self.cfg,'daily',{'trade_date':'20251013'})
        self.assertEqual(self.server.paths.count('/abroad'),2)
        for f in self.state.rglob('*'):
            if f.is_file():self.assertNotIn(self.server.token.encode(),f.read_bytes())

    def test_remote_per_interface_rejection_blocks_more_calls(self):
        self.server.deny='rt_min'
        with self.assertRaisesRegex(ValueError,'接口的当日额度'):
            client.call(self.cfg,'rt_min',{})
        attempts=len(self.server.paths)
        with self.assertRaisesRegex(ValueError,'停止重复发送'):
            client.call(self.cfg,'rt_min',{})
        self.assertEqual(len(self.server.paths),attempts)
        self.assertNotIn(self.server.token,self.api.get('/api/provider/quota').text)
        client.call(self.cfg,'daily',{'trade_date':'20251013'})

    def test_endpoint_budget_routes_and_credential_isolation(self):
        self.server.api_limit=1
        client.call(self.cfg,'rt_min',{'ts_code':'600001.SH','freq':'1MIN'})
        with self.assertRaisesRegex(ValueError,'接口次数'):client.call(self.cfg,'rt_min',{})
        client.call(self.cfg,'daily',{'trade_date':'20251013'})
        self.assertEqual(self.server.paths,['/account','/domestic','/abroad'])
        morning=datetime(2025,10,13,10,0,tzinfo=SHANGHAI)
        self.assertEqual(client.route_for('000666','stk_mins',{'start_date':'2025-10-13 09:00:00','end_date':'2025-10-13 10:00:00'},morning),'domestic')
        self.assertEqual(client.route_for('000666-history','rt_min',{},morning),'domestic')
        self.assertEqual(client.route_for('tushare','daily',{},morning),'native')
        self.server.token='second-isolated-credential'
        client.save_profile(self.state,'000666','',self.server.token)
        self.assertIsNone(self.api.get('/api/provider/quota').json()['account'])
        self.assertFalse(self.api.get('/api/provider/quota').json()['usage'])

    def test_empty_open_day_retries_only_missing_partition(self):
        self.server.empty.add('20251014')
        r=bulk.control(self.state,bulk.BulkRequest(action='start',start='20251013',end='20251014'))
        self.assertEqual(r['total'],2)
        self.assertTrue(bulk.once(self.state));self.assertFalse(bulk.once(self.state))
        checkpoint=bulk.status(self.state)
        self.assertEqual((checkpoint['stage'],checkpoint['done'],checkpoint['received']),('failed',1,1))
        daily_api=next(x for x in quota.status(self.cfg)['usage'] if x['api']=='daily')
        self.assertEqual((daily_api['attempts'],daily_api['empty']),(2,1))
        self.server.empty.clear();bulk.control(self.state,bulk.BulkRequest(action='resume'))
        self.assertTrue(bulk.once(self.state));self.assertEqual(bulk.status(self.state)['done'],2)
        self.assertEqual(next(x for x in quota.status(self.cfg)['usage'] if x['api']=='daily')['attempts'],3)
        bulk.control(self.state,bulk.BulkRequest(action='start',start='20251013',end='20251014'))
        self.assertTrue(bulk.once(self.state));self.assertTrue(bulk.once(self.state))
        self.assertEqual(bulk.status(self.state)['reused'],2)
        self.assertEqual(next(x for x in quota.status(self.cfg)['usage'] if x['api']=='daily')['attempts'],3)

    def test_crash_and_pause_do_not_reissue_paid_request(self):
        bulk.control(self.state,bulk.BulkRequest(action='start',start='20251013',end='20251014'))
        with closing(bulk.db_open(self.state)) as db,db:db.execute('update source_bulk set lease=?',(time.time()-10,))
        calls_before=len(self.server.paths)
        self.assertFalse(bulk.once(self.state));self.assertEqual(len(self.server.paths),calls_before)
        self.assertIn('可能已计费',bulk.status(self.state)['message'])
        bulk.control(self.state,bulk.BulkRequest(action='resume'))
        original=client.call
        def pause_after_reply(*args):
            data=original(*args)
            self.assertEqual(bulk.control(self.state,bulk.BulkRequest(action='pause'))['stage'],'pausing')
            return data
        with patch.object(client,'call',side_effect=pause_after_reply):
            self.assertTrue(bulk.once(self.state))
        self.assertEqual((bulk.status(self.state)['stage'],bulk.status(self.state)['done']),('paused',1))
        bulk.control(self.state,bulk.BulkRequest(action='resume'));self.assertTrue(bulk.once(self.state))
        self.assertEqual(bulk.status(self.state)['done'],2)

if __name__=='__main__':unittest.main()
