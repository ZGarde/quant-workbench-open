"""Local stdio MCP tools for an existing Alpha strategy workspace (one JSON-RPC message per line)."""
import argparse
import json
from pathlib import Path
import sys
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from urllib.error import HTTPError

TOOLS = {
    "list_strategies": ("查看本机可用策略", {}, ()),
    "data_coverage": ("查看股票日线覆盖范围", {}, ()),
    "run_backtest": ("用用户指定的日期、费用和已保存策略运行回测", {
        "strategy_id":"string","start":"string","end":"string","execution_mode":"string","initial_cash":"number",
        "commission_bps":"number","minimum_commission":"number","slippage_bps":"number","stamp_bps":"number","transfer_bps":"number"
    }, ("strategy_id","start","end")),
    "get_report": ("查看已保存回测的配置、交易数、收益和哈希", {"report_id":"string"}, ("report_id",)),
    "register_delivery": ("登记开发交付并核对本机报告", {"title":"string","summary":"string","request_id":"string","strategy_id":"string","report_id":"string","blockers":"array"}, ("title",)),
}


def tool_list():
    return [dict(name=name,description=description,inputSchema=dict(type="object",additionalProperties=False,
            properties={k:({"type":"array","items":{"type":"string"}} if v=="array" else {"type":v}) for k,v in fields.items()},
            required=list(required))) for name,(description,fields,required) in TOOLS.items()]


def service(project):
    info=json.loads((project/"connection.json").read_text(encoding="utf-8-sig"))
    address=urlsplit(info["base_url"])
    if address.scheme!="http" or address.hostname!="127.0.0.1" or not address.port or address.path or address.username or address.password:
        raise ValueError("项目的本机服务地址无效")
    def call(route,body=None):
        req=Request(info["base_url"]+route,data=json.dumps(body).encode() if body is not None else None,
                    headers={"Content-Type":"application/json"})
        try:
            with urlopen(req,timeout=600) as reply:
                return json.load(reply)
        except HTTPError as error:
            raise ValueError(json.load(error).get("detail",str(error))) from error
    if call("/api/workbench/status")["instance"]!=info["instance"]:
        raise ValueError("本地服务已重启，请重新打开对应工作台")
    return call


def invoke(project, name, args):
    if name not in TOOLS: raise ValueError("未知工具")
    _, fields, required=TOOLS[name]
    if set(args)-set(fields) or set(required)-set(args): raise ValueError("工具参数不完整或含未知字段")
    call=service(project)
    if name=="list_strategies": return call("/api/research/strategies")
    if name=="data_coverage": return call("/api/research/coverage")
    if name=="register_delivery": return call("/api/workbench/codex/deliveries",args)
    result=call("/api/research/backtests",args) if name=="run_backtest" else call("/api/research/reports/"+quote(args["report_id"],safe=""))
    return {k:result[k] for k in ("id","name","start","end","summary","config","strategy_sha256","data_sha256","code_sha256") if k in result}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--project",required=True,type=Path)
    project=parser.parse_args().project.resolve()
    for line in sys.stdin:
        identity=None
        try:
            message=json.loads(line)
            if "id" not in message: continue
            identity=message["id"]
            method=message["method"]
            params=message.get("params",{})
            if method=="initialize":
                version=params.get("protocolVersion")
                result=dict(protocolVersion=version if version in ("2024-11-05","2025-03-26","2025-06-18","2025-11-25") else "2025-06-18",
                            capabilities={"tools":{}},serverInfo={"name":"alpha-workbench","version":"0.2.0"})
            elif method=="ping": result={}
            elif method=="tools/list": result={"tools":tool_list()}
            elif method=="tools/call":
                try:
                    data=invoke(project,params["name"],params.get("arguments",{}))
                    result={"content":[{"type":"text","text":json.dumps(data,ensure_ascii=False)}]}
                except Exception as exc:
                    result={"isError":True,"content":[{"type":"text","text":str(exc)}]}
            else: raise KeyError(method)
            reply={"jsonrpc":"2.0","id":identity,"result":result}
        except (ValueError,KeyError,TypeError) as exc:
            reply={"jsonrpc":"2.0","id":identity,"error":{"code":-32601 if isinstance(exc,KeyError) else -32600,"message":str(exc)}}
        print(json.dumps(reply,ensure_ascii=True),flush=True)


if __name__=="__main__":
    main()

