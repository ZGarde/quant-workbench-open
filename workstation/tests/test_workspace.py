import json
from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient
from workbench.server import create_app


def test_language_request_code_fills_and_verified_receipt(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        settings=client.get("/api/workbench/settings").json()["settings"]
        assert settings["allow_python_strategies"] is False
        symbols=["600000.SH","000001.SZ"]
        header="symbol,date,open,high,low,close,pre_close,volume,amount,limit_up,limit_down,suspended,adj_factor"
        rows=[header]
        dates=[]
        for i in range(30):
            day=date(2024,1,2)+timedelta(days=i)
            if day.weekday()>4:continue
            dates.append(str(day))
            for j,symbol in enumerate(symbols):
                price=10+j+i*.025
                rows.append(f"{symbol},{day},{price:.2f},{price+.05:.2f},{price-.05:.2f},{price:.2f},{price-.01:.2f},1000000,12000000,20,5,0,1")
        imported=client.post("/api/provider/import",json={"dataset":"daily","text":"\n".join(rows)})
        assert imported.status_code==200, imported.text
        brief=client.post("/api/workbench/codex/desktop-handoff",json={"title":"本地策略试验","instructions":"按收盘价给股票排序，下一交易日开盘调仓。","mode":"new_strategy","universe_mode":"custom_symbols","symbols":symbols}).json()
        assert Path(brief["request_path"]).is_file()
        project=Path(brief["project_path"])
        assert project.parent==tmp_path and (project/"AGENTS.md").is_file()
        spec={"id":"test-sort","name":"收盘排序","signal":{"kind":"python","file":"test-sort.py"},"top_n":1,"rebalance_sessions":3}
        assert client.post("/api/research/strategies",json=spec).status_code==200
        code=project/"test-sort.py"
        code.write_bytes(b'def score(history):\r\n    return history.groupby("symbol").close.last().to_dict()\r\n')
        params={"strategy_id":"test-sort","start":dates[0],"end":dates[-1],"execution_mode":"strict","commission_bps":3,"slippage_bps":5}
        assert client.post("/api/research/backtests",json=params).status_code==422
        assert client.post("/api/workbench/settings",json={"allow_python_strategies":True}).status_code==200
        res=client.post("/api/research/backtests",json=params)
        assert res.status_code==200,res.text
        report=res.json()
        assert report["trades"] and report["daily"]
        payload={"title":"排序策略交付","request_id":brief["id"],"strategy_id":spec["id"],"report_id":report["id"],"summary":"已验证日线整手与费用"}
        receipt=client.post("/api/workbench/codex/deliveries",json=payload)
        assert receipt.status_code==200,receipt.text
        rec=receipt.json()
        assert rec["validation"]["backtest_status"]=="passed"
        assert all(client.get(a["url"]).status_code==200 for a in rec["artifacts"])
        assert client.post("/api/workbench/codex/deliveries/"+rec["id"]+"/read",json={}).json()["read"]
        assert client.get("/api/workbench/codex/deliveries/summary").json()["unread_count"]==0
        code.write_text("def score(history):\n    return {}\n",encoding="utf-8")
        assert not client.get("/api/workbench/codex/deliveries/"+rec["id"]).json()["artifacts_valid"]
        assert client.post("/api/workbench/codex/deliveries",json=payload).status_code==422
        spec["top_n"]=2
        client.post("/api/research/strategies",json=spec)
        assert client.post("/api/workbench/codex/deliveries",json=payload).status_code==422


def test_learning_points_to_shipped_sources_and_user_data_is_separate(tmp_path):
    with TestClient(create_app(tmp_path)) as client:
        modules=client.get("/api/workbench/status").json()["modules"]
        assert len(modules)==12
        lessons=client.get("/api/workbench/learning").json()["modules"]
        for lesson in lessons:
            assert lesson["files"]
            for f in lesson["files"]:
                assert client.get("/api/workbench/learning/source/"+f["id"]).json()["sha256"]
        coverage=client.get("/api/provider/status").json()["coverage"]
        assert all(v["rows"]==0 for v in coverage.values())
        assert client.get("/api/workbench/codex/mcp-config").json()["mcpServers"]["alpha_workbench"]["args"][-1]==str(tmp_path/"strategies")

