"""Regression cases with invented data stored only in a temporary user profile."""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient

from workbench.market import register
from workbench.provider_db import connect, write_rows


def populate(state):
    with closing(connect(state)) as db, db:
        write_rows(db,'daily',[dict(symbol='000001.SZ',date='2025-04-01',open=10,high=12,low=9,close=11,pre_close=10,volume=240,amount=2640,sector='测试甲',source='fixture')])
        write_rows(db,'securities',[dict(symbol='000001.SZ',name='测试证券',sector='测试甲',source='fixture')])
        write_rows(db,'quotes',[dict(symbol='000001.SZ',asof='2025-04-01T09:32:00+08:00',price=11,pre_close=10,volume=240,amount=2640,name='测试证券',source='fixture')])
        write_rows(db,'minutes',[dict(symbol='000001.SZ',asof='2025-04-01T09:31:00+08:00',open=10,high=12,low=9,close=11,volume=100,source='fixture')])
        write_rows(db,'chips',[dict(symbol='000001.SZ',date='2025-04-01',price=10,percent=70,source='fixture'),dict(symbol='000001.SZ',date='2025-04-01',price=12,percent=30,source='fixture')])
        write_rows(db,'flow',[dict(symbol='000001.SZ',date='2025-04-01',net_flow=54,sector=None,source='fixture'),
                              dict(symbol='000002.SZ',date='2025-04-02',net_flow=-10,sector='测试乙',source='fixture')])
        write_rows(db,'futures',[dict(symbol='CU2505.SHF',date='2025-04-01',product='CU',name='测试铜',open=100,high=106,low=99,close=103,settle=101,volume=9,unit='元/吨',source='fixture')])
        write_rows(db,'options',[dict(symbol='IO2505-'+side+'-4000.CFX',date='2025-04-01',underlying='000300.SH',
                                      expiry='2025-05-16',type=side,strike=4000,premium=123,spot=4000,multiplier=100,
                                      open=99,high=150,low=90,close=123,settle=120,volume=10,oi=12,source='fixture') for side in 'CP'])


class MarketTests(unittest.TestCase):
    def setUp(self):
        self.temp=TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.state=Path(self.temp.name)
        populate(self.state)
        app=FastAPI();register(app,self.state)
        self.http=TestClient(app)

    def test_original_chain_and_history(self):
        packet=self.http.get('/api/workbench/index-options/IO/chain').json()
        self.assertEqual(packet['month'],'2505')
        call=packet['rows'][0]['call']
        self.assertEqual(call['analytics']['status'],'ok')
        self.assertGreater(call['analytics']['delta'],0)
        self.assertEqual(call['settlement'],120)
        day=self.http.get('/api/workbench/index-options/IO/chain?trade_date=2025-04-02').json()
        self.assertEqual(day['rows'],[])
        history=self.http.get('/api/workbench/index-options/IO/history?symbol=IO2505-C-4000&end_date=2025-04-01&period=1m').json()
        self.assertEqual(history['rows'][0]['close'],123)
        self.assertTrue(history['rows'][0]['has_ohlc'])

    def test_watch_persistence_and_value(self):
        p='/api/workbench/market-watch'
        self.assertEqual(len(self.http.get(p+'/search?q=000001').json()['results']),1)
        self.assertEqual(self.http.post(p+'/watchlist',json={'symbol':'000001.SZ'}).status_code,200)
        self.http.post(p+'/positions',json={'symbol':'000001.SZ','quantity':100,'cost_price':10}).raise_for_status()
        data=self.http.get(p+'/snapshot').json()
        self.assertEqual(data['portfolio']['unrealized_pnl'],100)
        self.assertEqual(data['modules']['daily']['rows'][0]['close'],11)
        self.assertEqual(data['watchlist'][0]['quote']['status'],'DELAYED')
        self.assertEqual(data['modules']['chip_metrics']['rows'][0]['winner_rate'],70)
        self.assertEqual(data['settings']['enabled'],False)
        self.assertEqual(self.http.post(p+'/settings',json={'enabled':True}).status_code,422)
        self.assertEqual(self.http.get(p+'/history?symbol=000001.SZ&day=2025-04-01').json()['rows'][0]['high'],12)
        self.assertTrue(data['watchlist'][0]['instrument_capabilities']['minute_candles'])
        self.http.delete(p+'/watchlist/000001.SZ').raise_for_status()
        self.assertEqual(self.http.get(p+'/snapshot').json()['watchlist'],[])

    def test_radar_keeps_gap_and_futures_contract(self):
        packet=self.http.get('/api/workbench/radar?window=2').json()
        self.assertEqual(packet['chart']['series'][0]['daily'],[54,None])
        self.assertEqual(packet['chart']['series'][1]['cumulative'],[None,-10])
        self.assertEqual(packet['unit'],'CNY')
        data=self.http.get('/api/workbench/commodities/history?symbol=CU&contract=CU2505.SHF').json()
        self.assertEqual(data['bars'][0]['close'],103)
        self.assertEqual(data['available_periods'],[])

    def test_native_commodity_evidence_and_map(self):
        base='/api/workbench/commodities'
        packet=self.http.get(base).json()
        self.assertGreaterEqual(len(packet['products']),85)
        self.assertIn('routes',packet['geography']['I'])
        data={'symbol':'CU','observations':[{'label':'invented','value':321,'unit':'t'}],
              'company_evidence':[{'stock_code':'A','company':'example','groups':[{'kind':'disclosure','role':'sale','records':[{'id':'r','period':'2025'}]}]}]}
        self.http.post(base+'/CU/evidence',json=data).raise_for_status()
        self.assertEqual(self.http.get(base+'/CU/evidence').json()['observations'][0]['value'],321)
        self.assertEqual(self.http.get(base+'/research-index').json()['CU']['company_evidence'][0]['groups'][0]['latest']['id'],'r')
        self.assertEqual(self.http.post(base+'/I/evidence',json=data).status_code,422)

    def test_news_revisions_and_watch_matches(self):
        news='/api/workbench/news'
        self.http.post('/api/workbench/market-watch/watchlist',json={'symbol':'000001.SZ'}).raise_for_status()
        record={'ts_code':'000001.SZ','ann_date':'20250401','title':'Local announcement','url':'https://example.org/announcement','content':'revision 1'}
        def ingest():
            r=self.http.post(news+'/import',json={'api_name':'anns_d','records':[record]})
            r.raise_for_status()
            return r.json()['saved']
        self.assertEqual(ingest(),1)
        self.assertEqual(ingest(),0)
        record['content']='revision 2'
        self.assertEqual(ingest(),1)
        events=self.http.get(news+'/desk?view=alerts').json()['events']
        self.assertEqual(len(events),1)
        self.assertEqual(events[0]['revision'],2)
        self.assertEqual(events[0]['matches'][0]['symbol'],'000001.SZ')
        self.assertEqual(events[0]['url'],record['url'])
        self.assertFalse(self.http.get(news).json()['subscription_enabled'])

    def test_overnight_contract_keeps_explicit_session_and_macro_is_opt_in(self):
        with closing(connect(self.state)) as db,db:
            write_rows(db,'minutes',[dict(symbol='CU2505.SHF',asof='2025-03-28T21:02:00+08:00',trade_date='2025-03-31',
                                          open=102,high=103,low=101,close=102,volume=5,source='fixture')])
        data=self.http.get('/api/workbench/commodities/history?symbol=CU&contract=CU2505.SHF&mode=minute_k&period=1').json()
        self.assertEqual(data['bars'][0]['trade_date'],'2025-03-31')
        self.assertEqual(data['bars'][0]['low'],101)
        self.assertFalse(self.http.get('/api/workbench/market-macro/auto').json()['enabled'])
        self.assertEqual(self.http.post('/api/workbench/market-macro/refresh',json={}).status_code,422)
        self.assertGreater(len(self.http.get('/api/workbench/market-macro/snapshot').json()['cards']),0)
