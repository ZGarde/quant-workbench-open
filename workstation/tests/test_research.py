"""Regression coverage uses only fabricated bars in disposable directories."""
import tempfile
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pandas as pd

from workbench.common import save_json
from workbench.provider_db import connect, write_rows
from workbench import research
from workbench.research_rules import scoring, validate_rule


class DesktopResearchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name)
        self.dates = list(pd.bdate_range("2024-05-06", periods=16).strftime("%Y-%m-%d"))
        self.add_bars(self.dates[:9])
        self.app = FastAPI()
        research.register(self.app, self.state)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.cfg = dict(strategy_id="example-momentum", start=self.dates[0], end=self.dates[8],
                        initial_cash=100000,execution_mode="strict")

    def add_bars(self, dates):
        rows=[]
        for day in dates:
            index=self.dates.index(day)
            for symbol,base in [("600001.SH",11),("000001.SZ",19)]:
                price=base+index*.25
                rows.append(dict(date=day,symbol=symbol,open=price,high=price+.5,low=price-.3,close=price+.2,
                                 amount=100000000,volume=100000,limit_up=price+2,limit_down=price-2,suspended=0,adj_factor=1,source="fixture"))
        with closing(connect(self.state)) as db, db:
            write_rows(db,"daily",rows)

    def test_original_integer_share_protocol_and_report(self):
        cfg=dict(self.cfg, commission_bps=0,minimum_commission=10,slippage_bps=0,transfer_bps=0,stamp_bps=0)
        result=self.client.post("/api/research/backtests",json=cfg)
        self.assertEqual(result.status_code,200,result.text)
        report=result.json()
        self.assertEqual(report["summary"]["trade_count"],2)
        self.assertEqual(report["summary"]["cost_cny"],20)
        for t in report["trades"]:
            self.assertLess(t["decision_date"],t["date"])
            self.assertEqual(t["shares"]%100,0)
            self.assertEqual(t["price"],t["raw_reference"])
            self.assertGreaterEqual(t["cash_after"],0)
        self.assertEqual(report,self.client.get("/api/research/reports/"+report["id"]).json())
        self.assertEqual(self.client.get("/api/research/reports").json()[0]["id"],report["id"])
        path="/api/research/comparison?ids=backtest/"+report["id"]
        self.assertEqual(self.client.get(path).json()[0]["points"][-1]["value"],report["summary"]["end_nav"])

    def test_limit_and_missing_price_do_not_create_fill(self):
        with closing(connect(self.state)) as db, db:
            db.execute("UPDATE daily SET limit_up=open WHERE date>=?",(self.dates[6],))
        report=research.backtest(self.state,self.cfg)
        self.assertFalse(report["trades"])
        self.assertIn("OPEN_AT_OFFICIAL_LIMIT",[e.get("reason") for e in report["events"]])
        relaxed=research.backtest(self.state,dict(self.cfg,execution_mode="ohlc"))
        self.assertFalse(relaxed["trades"])
        with closing(connect(self.state)) as db, db:
            db.execute("UPDATE daily SET limit_up=NULL,limit_down=NULL")
        relaxed=research.backtest(self.state,dict(self.cfg,execution_mode="ohlc"))
        self.assertTrue(relaxed["trades"])
        self.assertIn("简化",relaxed["assumptions"])

    def test_python_signal_and_explicit_opt_in(self):
        rule={"id":"mine","name":"测试","signal":{"kind":"python","file":"mine.py"},"top_n":1,"rebalance_sessions":1}
        self.client.post("/api/research/strategies",json=rule).raise_for_status()
        code='def score(history):\n    return {"600001.SH": len(history)}\n'
        (self.state/"strategies"/"mine.py").write_text(code,encoding="utf-8")
        denied=self.client.post("/api/research/backtests",json=dict(self.cfg,strategy_id="mine"))
        self.assertEqual(denied.status_code,422)
        save_json(self.state/"settings.json",{"allow_python_strategies":True})
        report=research.backtest(self.state,dict(self.cfg,strategy_id="mine"))
        self.assertEqual(report["code_sha256"],research.code_digest(code))
        self.assertEqual({t["symbol"] for t in report["trades"]},{"600001.SH"})
        from workbench.research_rules import read_bars
        bars=read_bars(self.state,self.dates[8])
        wide=bars.pivot(index="date",columns="symbol",values="close");wide.index=pd.DatetimeIndex(wide.index)
        signals=scoring(validate_rule(rule),wide,bars,code)
        self.assertEqual(signals.iloc[0]["600001.SH"],2)
        self.assertEqual(signals.iloc[-1]["600001.SH"],18)
        save_json(self.state/"strategies"/"connection.json",{"base_url":"http://localhost"})
        self.assertNotIn("connection",[s["id"] for s in research.list_strategies(self.state)])

    def test_paper_freezes_fills_and_stops_on_history_revision(self):
        def clock(i):
            return datetime.fromisoformat(self.dates[i]+"T16:00:00+08:00")
        row=research.new_paper(self.state,dict(self.cfg,paper_mode="daily_replay"),clock(8));key=row["id"]
        self.assertFalse(row["trades"])
        self.add_bars(self.dates[9:11])
        advanced=research.advance(self.state,key,clock(10))
        self.assertEqual(advanced["status"],"active",advanced.get("error"))
        self.assertEqual(advanced["last_session"],self.dates[10])
        self.assertTrue(advanced["trades"])
        self.assertEqual(advanced["trades"][0]["date"],self.dates[9])
        self.assertEqual(research.advance(self.state,key,clock(10))["daily"],advanced["daily"])
        self.add_bars([self.dates[11]])
        updated=research.advance(self.state,key,clock(11))
        self.assertEqual(updated["daily"][:-1],advanced["daily"])
        with closing(connect(self.state)) as db, db:
            db.execute("UPDATE daily SET open=open+.02 WHERE date=?",(self.dates[7],))
        self.add_bars([self.dates[12]])
        revised=research.advance(self.state,key,clock(12))
        self.assertEqual(revised["status"],"attention")
        self.assertEqual(revised["trades"],updated["trades"])
        self.assertEqual(revised["daily"],updated["daily"])

    def test_dividend_entitlement_attribution_and_tax(self):
        self.add_bars(self.dates[9:12])
        rule=dict(id="div-study",name="事件样例",signal=dict(kind="python",file="div-study.py"),
                  top_n=1,rebalance_sessions=1)
        self.client.post("/api/research/strategies",json=rule).raise_for_status()
        (self.state/"strategies/div-study.py").write_text(
            'def score(history):\n    return {"600001.SH":1} if history.date.iloc[-1] < "'+self.dates[8]+'" else {}',
            encoding="utf-8")
        save_json(self.state/"settings.json",dict(allow_python_strategies=True))
        with closing(connect(self.state)) as db, db:
            write_rows(db,"corporate_actions",[dict(symbol="600001.SH",record_date=self.dates[6],ex_date=self.dates[7],
                available_date=self.dates[3],pay_date=self.dates[8],cash_div_tax=.2,stk_div=0,stk_bo_rate=0,
                stk_co_rate=0,source="fixture")])
        row=research.backtest(self.state,dict(self.cfg,strategy_id="div-study",end=self.dates[11]))
        qty=row["trades"][0]["quantity"]
        amount={f["kind"]:f["amount"] for f in row["corporate_cashflows"]}
        self.assertAlmostEqual(amount["CASH_DIVIDEND_NET_ACCRUED_TAX"],qty*.2)
        self.assertAlmostEqual(amount["DIVIDEND_TAX"],-qty*.2*.2)
        prior=row["config"]["initial_cash"]
        for day in row["daily"]:
            pnl=sum(r["pnl"] for r in row["attribution"] if r["date"]==day["date"])
            self.assertAlmostEqual(day["nav"]-prior,pnl,places=2)
            prior=day["nav"]

    def test_open_observation_is_frozen_and_offline_does_not_backfill(self):
        day=self.dates[9]
        def clock(hour):
            return datetime.fromisoformat(day+"T"+hour+":00+08:00")
        row=research.new_paper(self.state,dict(self.cfg,paper_mode="observed_open"),clock("09:00"))
        key=row["id"]
        with closing(connect(self.state)) as db, db:
            write_rows(db,"quotes",[dict(symbol="600001.SH",asof=clock("09:30").isoformat(),price=13.62,
                       open=12.66,limit_up=15.0,limit_down=11.0,suspended=0,source="fixture")])
        observed=research.advance(self.state,key,clock("09:31"))
        self.assertEqual(observed["status"],"active",observed.get("error"))
        packet=observed["observations"][day]
        self.assertEqual(len(packet["fills"]),1)
        self.assertEqual(packet["fills"][0]["raw_reference"],13.62)
        self.assertFalse(observed["trades"])
        self.add_bars([day,self.dates[10]])
        settled=research.advance(self.state,key,datetime.fromisoformat(self.dates[10]+"T16:00:00+08:00"))
        self.assertEqual(settled["status"],"active",settled["error"])
        self.assertEqual(settled["trades"],packet["fills"])
        self.assertEqual(len(settled["daily"]),2)
        self.assertEqual(settled["daily"][0]["date"],day)

    def test_recycle_and_restore_ledger(self):
        key=research.new_paper(self.state,self.cfg)["id"]
        self.client.post("/api/research/paper/"+key+"/status",json={"status":"deleted"}).raise_for_status()
        self.assertFalse(self.client.get("/api/research/paper").json())
        self.assertEqual(self.client.get("/api/research/paper?include_deleted=true").json()[0]["id"],key)
        self.client.post("/api/research/paper/"+key+"/status",json={"status":"paused"}).raise_for_status()
        self.assertEqual(self.client.get("/api/research/paper").json()[0]["status"],"paused")

    def test_minute_strategy_uses_consecutive_observations_and_t1(self):
        sym="600001.SH"; day,day2=self.dates[5:7]
        rule=dict(id="my-minute",name="分钟样例",timeframe="minute",signal=dict(kind="python",file="my-minute.py",lookback=5),
                  symbols=[sym],top_n=1,rebalance_sessions=1)
        self.client.post("/api/research/strategies",json=rule).raise_for_status()
        save_json(self.state/"settings.json",dict(allow_python_strategies=True))
        # Explicit neutral signals hold positions. The following sell signal arrives on the same day.
        src=('def score(history):\n    t=history["asof"].iloc[-1][11:16]\n'
             '    if t=="14:30": return {"600001.SH":1}\n'
             '    if t=="14:33" or t=="09:31": return {}\n    return None\n')
        (self.state/"strategies/my-minute.py").write_text(src,encoding="utf-8")
        def bars(day,times):
            return [dict(symbol=sym,asof=day+"T"+t+":00+08:00",open=12,high=12.02,low=11.98,close=12.01,
                         volume=500000,amount=6000000,suspended=0,limit_up=15,limit_down=10,source="example") for t in times]
        times=["14:30","14:31","14:32","14:33","14:34","14:35"]
        with closing(connect(self.state)) as db, db:
            write_rows(db,"minutes",bars(day,times)+bars(day2,["09:31","09:32","09:33"]))
        cfg=dict(self.cfg,strategy_id="my-minute",start=day,end=day2,slippage_bps=0)
        r=self.client.post("/api/research/backtests",json=cfg)
        self.assertEqual(r.status_code,200,r.text)
        row=r.json(); self.assertEqual([t["side"] for t in row["trades"]],["BUY","SELL"])
        self.assertEqual(row["trades"][0]["signal_available_at"][11:16],"14:31")
        self.assertEqual(row["trades"][0]["fill_asof"][11:16],"14:32")
        self.assertEqual(row["trades"][0]["price"],12.02)
        self.assertEqual(row["trades"][1]["price"],11.98)
        self.assertEqual(row["trades"][0]["quantity"],2500)
        self.assertIn("T_PLUS_ONE",[e["reason"] for e in row["events"]])
        self.assertTrue(row["minute_sha256"])
        with closing(connect(self.state)) as db, db:
            db.execute("DELETE FROM minutes WHERE asof=?",(day+"T14:31:00+08:00",))
        blocked=research.backtest(self.state,cfg)
        self.assertFalse(blocked["trades"])
        self.assertNotEqual(row["data_sha256"],blocked["data_sha256"])
        self.assertIn("NEXT_MINUTE_MISSING",[e["reason"] for e in blocked["events"]])

    def test_official_calendar_overrides_long_holiday_and_closed_sessions(self):
        from workbench.research_live import previous_session
        with closing(connect(self.state)) as db, db:
            write_rows(db,"trade_calendar",[
                dict(exchange="SSE",date="2024-10-08",is_open=1,pretrade_date="2024-09-30",source="fixture"),
                dict(exchange="SSE",date="2024-10-07",is_open=0,pretrade_date="2024-09-30",source="fixture")])
        self.assertEqual(previous_session(self.state,datetime.fromisoformat("2024-10-08T09:30:00+08:00")),"2024-09-30")
        self.assertIsNone(previous_session(self.state,datetime.fromisoformat("2024-10-07T09:30:00+08:00")))

    def test_forward_minute_late_backfill_restart_and_revision(self):
        day=self.dates[8];sym="600001.SH"
        def clock(time):return datetime.fromisoformat(day+"T"+time+"+08:00")
        def bar(time, price=12):
            return dict(symbol=sym,asof=clock(time+":00").isoformat(),open=price,high=price+.02,low=price-.02,close=price,
                        volume=500000,amount=6000000,suspended=0,limit_up=15,limit_down=10,source="fixture")
        def add(*rows):
            with closing(connect(self.state)) as db,db:write_rows(db,"minutes",rows)
        rule=dict(id="minute-now",timeframe="minute",signal=dict(kind="python",file="minute-now.py",lookback=5),symbols=[sym],top_n=1)
        self.client.post("/api/research/strategies",json=rule).raise_for_status()
        save_json(self.state/"settings.json",dict(allow_python_strategies=True))
        (self.state/"strategies/minute-now.py").write_text('def score(history):\n    t=history["asof"].iloc[-1][11:16]\n    return {"600001.SH":1} if t in {"14:30","14:34"} else None',encoding="utf-8")
        add(bar("14:28"))
        base=dict(self.cfg,strategy_id="minute-now",execution_mode="strict")
        live=research.new_paper(self.state,dict(base,paper_mode="observed_minute"),clock("14:30:15"))["id"]
        replay=research.new_paper(self.state,dict(base,paper_mode="minute_replay"),clock("14:30:15"))["id"]
        # The process misses 14:30 and 14:31. Those bars are later delivered together with 14:32.
        add(*[bar(m) for m in ("14:30","14:31","14:32")])
        late=research.advance(self.state,live,clock("14:33:10"))
        self.assertFalse(late["trades"],late)
        self.assertEqual(late["status"],"active",late["error"])
        catchup=research.advance(self.state,replay,clock("14:33:10"))
        self.assertEqual(len(catchup["trades"]),1,catchup.get("error"))
        for source,poll in [("14:34","14:35:10"),("14:35","14:36:10"),("14:36","14:37:10")]:
            add(bar(source))
            current=research.advance(self.state,live,clock(poll))
            self.assertEqual(current["status"],"active",current["error"])
        self.assertEqual(len(current["trades"]),1)
        tr=current["trades"][0]
        self.assertEqual(tr["signal_observed_at"][11:19],"14:35:10")
        self.assertEqual(tr["fill_observed_at"][11:19],"14:37:10")
        self.assertEqual(research.advance(self.state,live,clock("14:37:20"))["trades"],current["trades"])
        # A subsequent app instance reads the same persisted receipt rather than duplicating it.
        app=FastAPI();research.register(app,self.state)
        with TestClient(app) as second:
            self.assertEqual(second.get("/api/research/paper/"+live).json()["trades"],current["trades"])
        add(bar("14:36",12.2))
        # Explicit resume is needed after a restart when the auto-start setting was disabled.
        held=research.get_paper(self.state,live)
        held["status"]="active";research.save_paper(self.state,held)
        bad=research.advance(self.state,live,clock("14:38:20"))
        self.assertEqual(bad["status"],"attention")
        self.assertEqual(bad["trades"],current["trades"])

    def test_offline_reports_csv_notes_and_delivery_attachments(self):
        from workbench.common import sha
        self.assertEqual(self.client.get("/api/research/library").json(),[])
        note=self.client.post("/api/research/notes",json={"title":"研究笔记","text":"我的记录 <script>doNothing()</script>"}).json()
        view=self.client.get("/api/research/library/note/"+note["id"])
        self.assertIn("&lt;script&gt;",view.text)
        folder=self.state/"strategies/artifacts";folder.mkdir(exist_ok=True)
        f=folder/"review.html";f.write_text("<h1>成交回顾</h1>",encoding="utf-8")
        ident="8"*32
        save_json(self.state/"deliveries"/(ident+".json"),dict(id=ident,title="交付",created_at="2024-05-21",
            artifacts=[dict(kind="report",label="成交",absolute_path=str(f),sha256=sha(f))]))
        self.assertEqual(len(self.client.get("/api/research/library").json()),2)
        render=self.client.get("/api/research/library/delivery/"+ident+"?index=0")
        self.assertEqual(render.text,"<h1>成交回顾</h1>")
        self.assertIn("sandbox",render.headers["content-security-policy"])
        f.write_text("changed",encoding="utf-8")
        self.assertEqual(self.client.get("/api/research/library/delivery/"+ident+"?index=0").status_code,409)
        result=research.backtest(self.state,self.cfg);url="/api/research/reports/"+result["id"]
        web=self.client.get(url+"/html")
        self.assertIn("WorkbenchOperationReport.render",web.text)
        self.assertNotIn("script src=",web.text)
        self.assertIn("attachment",self.client.get(url+"/html?download=true").headers["content-disposition"])
        import csv,io
        trades=list(csv.DictReader(io.StringIO(self.client.get(url+"/trades.csv").content.decode("utf-8-sig"))))
        self.assertEqual(len(trades),len(result["trades"]))
        self.assertEqual(float(trades[0]["commission"]),result["trades"][0]["fees"]["commission"])
