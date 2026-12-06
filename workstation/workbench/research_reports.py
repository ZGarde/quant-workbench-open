"""Portable report rendering and read-only views of registered local research evidence."""
import csv
import html
import io
import json
import re
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException
from fastapi.responses import HTMLResponse, Response

from .common import ROOT, load_json, now, save_json, sha

ASSETS=ROOT/"web"/"report-assets"
CSP="sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"
LABELS={"nav":"净值","cash":"可用现金","date":"日期","symbol":"证券","side":"方向","quantity":"股数","shares":"持股数量",
        "price":"模拟价格","fees":"费用明细","cost":"交易费用","value":"成交额","return_net":"净收益率","net_return":"净收益率",
        "end_nav":"期末净值","initial_cash":"起始本金","drawdown":"回撤","max_drawdown":"最大回撤","trade_count":"成交笔数",
        "positions":"持仓数量","weight":"权重","holdings":"持仓","trades":"逐笔成交","daily":"每日账本","attribution":"每日盈亏贡献",
        "events":"拦截与运行事件","targets":"目标持仓","annual":"年度表现","corporate_cashflows":"公司行为现金流",
        "summary":"结果摘要","pnl":"当日净贡献","decision_date":"决策日","first_session":"起始交易日","last_session":"最后交易日",
        "benchmark_nav":"中证 500 净值","benchmark_csi300_nav":"沪深 300 净值","cost_cny":"累计交易费",
        "strategy_sha256":"策略定义摘要","code_sha256":"策略代码摘要","data_sha256":"行情输入摘要"}
TRADE_COLUMNS=["id","date","decision_date","signal_asof","signal_available_at","signal_observed_at","fill_asof",
               "fill_available_at","fill_observed_at","symbol","side","quantity","raw_reference","price","value","cost",
               "commission","stamp_tax","transfer_fee","dividend_tax","cash_after"]


def checked_id(value):
    if not re.fullmatch("[a-f0-9]{32}",str(value)):
        raise HTTPException(404,"找不到这条记录")
    return value


def offline(row):
    tables=[]
    for key in ("daily","trades","holdings","attribution","annual","targets","events","corporate_cashflows"):
        rows=row.get(key,[])
        if rows:
            columns=list(dict.fromkeys(c for item in rows for c in item))
            tables.append(dict(name=key,columns=columns,rows=rows,total_rows=len(rows),truncated=False))
    s=row["summary"]
    summary={k:s.get(k) for k in ("initial_cash","end_nav","return_net","max_drawdown","trade_count","cost_cny","first_session","last_session")}
    data=dict(identity=dict(kind="strategy_backtest",id=row["id"],title=row["name"]),summary=summary,tables=tables,
              strategy=row["strategy"],config=row["config"],assumptions=row["assumptions"],
              evidence={k:row[k] for k in row if k.endswith("_sha256")})
    # Values remain data even if strategy names or labels contain closing HTML tags.
    safe=json.dumps(data,ensure_ascii=False,allow_nan=False).replace("&","\\u0026").replace("<","\\u003c").replace(">","\\u003e")
    labels="window.WorkbenchLabels={kind:()=> '策略回测',label:k=>("+json.dumps(LABELS,ensure_ascii=False)+")[k]||k,value:(v,k)=>v==null?'未知':typeof v==='object'?JSON.stringify(v):['drawdown','max_drawdown','return_net','weight','stock_exposure'].includes(k)&&typeof v==='number'?(v*100).toFixed(2)+'%':String(v)};"
    content={"title":html.escape(row["name"]), "evidence_note":html.escape(row["assumptions"]),
             "serialized":safe,"script":labels+"\n"+(ASSETS/"operation_report.js").read_text(encoding="utf-8-sig")}
    return re.sub(r"@@(title|evidence_note|serialized|script)@@",lambda m:content[m[1]],(ASSETS/"offline.html").read_text(encoding="utf-8"))


def fills_csv(row):
    out=io.StringIO(newline="")
    writer=csv.DictWriter(out,fieldnames=TRADE_COLUMNS,extrasaction="ignore")
    writer.writeheader()
    for trade in row["trades"]:
        writer.writerow({**trade,**trade["fees"]})
    return out.getvalue().encode("utf-8-sig")


def source_rows(state):
    notes=state/"research_notes"
    items=[dict(kind="note",id=p.stem,title=(v:=load_json(p))["title"],created_at=v["created_at"]) for p in notes.glob("*.json")]
    for receipt in (state/"deliveries").glob("*.json"):
        data=load_json(receipt)
        for i,a in enumerate(data.get("artifacts",[])):
            if a.get("kind")=="report":
                path=Path(a["absolute_path"])
                if path.parent==state/"reports":
                    continue
                items.append(dict(kind="delivery",id=receipt.stem,index=i,title=data["title"]+" · "+a["label"],created_at=data["created_at"]))
    return sorted(items,key=lambda x:x["created_at"],reverse=True)


def readable(title, text):
    return ("<!DOCTYPE html><html lang='zh-CN'><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
            "<title>"+html.escape(title)+"</title><style>body{max-width:84ch;margin:4rem auto;padding:0 1.2rem;"
            "font:17px/1.7 system-ui,sans-serif;color:#243632;background:#fafbf9}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>"
            "<h1>"+html.escape(title)+"</h1><pre>"+html.escape(text)+"</pre></html>")


def register(app,state,report):
    def fetch(key):
        checked_id(key)
        try:return report(state,key)
        except ValueError as exc:raise HTTPException(404,str(exc)) from exc

    @app.get("/api/research/reports/{key}/html")
    def view(key:str,download:bool=False):
        headers={"Content-Security-Policy":CSP}
        if download:headers["Content-Disposition"]=f'attachment; filename="report-{checked_id(key)}.html"'
        return HTMLResponse(offline(fetch(key)),headers=headers)

    @app.get("/api/research/reports/{key}/trades.csv")
    def trade_export(key:str):
        return Response(fills_csv(fetch(key)),media_type="text/csv",
                        headers={"Content-Disposition":f'attachment; filename="trades-{checked_id(key)}.csv"'})

    @app.get("/api/research/library")
    def library():
        return source_rows(state)

    @app.post("/api/research/notes")
    def add_note(data:dict):
        title=data.get("title");body=data.get("text")
        if not isinstance(title,str) or not title.strip() or len(title)>160 or not isinstance(body,str) or not body.strip() or len(body)>250000:
            raise HTTPException(422,"请填写研究标题和正文，标题最多 160 字，正文最多 25 万字")
        row=dict(id=uuid4().hex,kind="note",title=title.strip(),text=body,created_at=now())
        save_json(state/"research_notes"/(row["id"]+".json"),row)
        return row

    @app.get("/api/research/library/{kind}/{key}")
    def read(kind:str,key:str,index:int=0):
        checked_id(key)
        if kind=="note":
            note=load_json(state/"research_notes"/(key+".json"))
            if not note:raise HTTPException(404,"未找到研究笔记")
            return HTMLResponse(readable(note["title"],note["text"]),headers={"Content-Security-Policy":CSP})
        receipt=load_json(state/"deliveries"/(key+".json"))
        if kind!="delivery" or not receipt or not 0<=index<len(receipt["artifacts"]):
            raise HTTPException(404,"未找到交付报告")
        item=receipt["artifacts"][index];p=Path(item["absolute_path"]).resolve()
        roots=[(state/"strategies"/"artifacts").resolve(),(state/"development"/"workstation").resolve()]
        if item["kind"]!="report" or not any(p.is_relative_to(r) for r in roots) or not p.is_file() or sha(p)!=item["sha256"]:
            raise HTTPException(409,"附件已移动或内容变更，请重新登记交付")
        try:
            value=p.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError:
            try:value=p.read_text(encoding="gb18030")
            except UnicodeDecodeError as exc:raise HTTPException(422,"无法解码这个文本附件") from exc
        return HTMLResponse(value if p.suffix.lower()==".html" else readable(item["label"],value),headers={"Content-Security-Policy":CSP})
