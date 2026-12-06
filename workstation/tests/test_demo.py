from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from workbench.demo import seed_demo, SOURCE
from workbench.provider_db import COLUMNS, connect
from workbench import research, market


class DemoWorkspaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root=tempfile.TemporaryDirectory()
        cls.state=Path(cls.root.name)/'independent-demo'
        cls.mark=seed_demo(cls.state)

    @classmethod
    def tearDownClass(cls):
        cls.root.cleanup()

    def test_synthetic_range_sources_and_reentry(self):
        self.assertEqual((self.mark['first'],self.mark['last']),('2024-01-02','2025-12-31'))
        self.assertEqual(seed_demo(self.state),self.mark)
        with closing(connect(self.state)) as db:
            for table in COLUMNS:
                self.assertFalse(db.execute(f'select 1 from {table} where source<>? limit 1',(SOURCE,)).fetchone())
            count=lambda table: db.execute(f'select count(*) from {table}').fetchone()[0]
            self.assertEqual(count('source_profile'),0)
            self.assertEqual(count('daily'),12*self.mark['sessions'])
            self.assertGreaterEqual(self.mark['sessions'],500)
            self.assertGreater(count('flow'),6000)
            self.assertEqual(count('minutes'),12*5*240)
            for where in ('close>pre_close','close<pre_close','suspended=1'):
                self.assertTrue(db.execute('select 1 from daily where '+where+' limit 1').fetchone())
            for k in ('daily','options','futures','quotes'):
                self.assertGreater(count(k),0)
            m=db.execute("""select sum(volume),sum(amount),min(low),max(high) from minutes
                where trade_date=? and symbol='600001.SH'""",(self.mark['last'],)).fetchone()
            d=db.execute("select volume,amount,low,high from daily where date=? and symbol='600001.SH'",(self.mark['last'],)).fetchone()
            for x,y in zip(m,d):self.assertAlmostEqual(x,y,places=5)

    def test_normal_strict_backtest_and_option_chain(self):
        app=FastAPI()
        research.register(app,self.state);market.register(app,self.state)
        with TestClient(app) as http:
            cfg=dict(strategy_id='example-momentum',start=self.mark['first'],end=self.mark['last'],
                     initial_cash=100000,execution_mode='strict')
            reply=http.post('/api/research/backtests',json=cfg)
            self.assertEqual(reply.status_code,200,reply.text[:250])
            report=reply.json()
            self.assertGreater(report['summary']['trade_count'],0)
            self.assertEqual(len(report['daily']),self.mark['sessions'])
            for product in ('IO','HO','MO'):
                result=http.get('/api/workbench/index-options/'+product+'/chain').json()
                self.assertEqual(result['trade_date'],self.mark['last'])
                self.assertGreaterEqual(len(result['rows']),10)
                self.assertTrue(any(r['call']['analytics']['iv'] for r in result['rows']))
            self.assertEqual(http.get('/api/workbench/radar?window=5').status_code,200)

    def test_existing_records_or_files_are_untouched(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp)/'actual'
            state.mkdir()
            personal=state/'personal.txt'
            personal.write_text('keep',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'用户文件'):seed_demo(state)
            self.assertEqual(personal.read_text(encoding='utf-8'),'keep')
            self.assertFalse((state/'market.sqlite3').exists())
            personal.unlink()
            with closing(sqlite3.connect(state/'market.sqlite3')) as db,db:
                db.execute('create table positions(value text)');db.execute("insert into positions values('mine')")
            with self.assertRaisesRegex(ValueError,'已有用户数据'):seed_demo(state)
            with closing(sqlite3.connect(state/'market.sqlite3')) as db:
                self.assertEqual(db.execute("select name from sqlite_master where type='table'").fetchall(),[('positions',)])
                self.assertEqual(db.execute('select value from positions').fetchone()[0],'mine')


if __name__=='__main__':
    unittest.main()
