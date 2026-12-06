"""Source reader for the files shipped in this edition."""
import ast
import hashlib
from fastapi import HTTPException
from .common import ROOT

COURSE = [
    ("workbench", "启动本地工作台", "追踪桌面如何找到自己的本机服务。", "用户目录与启动参数", "本机服务地址", ["run_desktop.py", "desktop/main.cjs"]),
    ("cleaning", "接入行情与检查覆盖", "查看字段、单位、日期和原始行情如何进入本地库。", "服务商或 CSV", "按日期和品种索引的行情", ["workbench/provider_transform.py", "workbench/provider_db.py", "workbench/provider.py"]),
    ("provider", "按交易日补齐历史", "理解下载中断后的恢复和额度检查。", "交易日历、请求预算", "新数据和同步记录", ["workbench/provider_bulk.py","workbench/provider_quota.py"]),
    ("collaboration", "用语言开发策略", "追踪开发要求、股票池、原始报告和验收回执。", "中文需求", "策略项目与交付", ["guides/strategy_examples.md","guides/AGENTS.md","workbench/collab.py","agent_tools.py"]),
    ("strategy", "从想法到可执行信号", "检查策略定义、历史切片和可用的行情字段。", "策略文件、截至信号时点的行情", "选股和持仓目标", ["workbench/research_rules.py"]),
    ("backtest", "回测与成交", "比较收盘信号、开盘模拟和分钟观测之间的时序。", "信号、报价与费用", "成交、持仓和净值", ["workbench/engine.py","workbench/engine_minute.py","workbench/research.py"]),
    ("paper", "维护连续模拟账户", "查看软件怎样记录实际到达的信息，以及如何处理停机和修订。", "启动时间与后续行情", "持久模拟账本", ["workbench/research_live.py","workbench/research_minute_paper.py"]),
    ("comparison", "阅读账户曲线", "从同一日期基线对齐回测、账户和指数。", "已有净值或指数历史", "区间收益与日历年对比", ["web-src/research/comparison.tsx","web/research-chart.js"]),
    ("watch", "自选、实时行情与资讯", "分清行情时间、新闻发布时间和本机采集时间。", "自选标的、分钟记录与资讯", "盯盘卡片和公告匹配", ["workbench/market.py","workbench/market_news.py"]),
    ("commodity", "商品产业链", "沿着品种和港口查看上下游研究资料。", "期货与产业资料", "合约、公司和产业明细", ["workbench/market_commodities.py"]),
    ("options", "期权链与组合", "跟踪行权价、到期日、标的价格和隐含波动率。", "条款与报价", "期权链与估值", ["workbench/market_derivatives.py","workbench/market_analytics.py"]),
    ("radar", "行业资金流", "看行业聚合如何保留没有收到数据的日期。", "资金净流入、行业分类", "逐日与累计曲线", ["web/original-market/radar_chart.js","web/market.js"]),
    ("reports", "研究报告与验证", "从一次研究的真实落盘结果生成离线报告。", "运行账本或研究笔记", "可阅读、可导出的报告", ["workbench/research_reports.py","web/report-assets/operation_report.js"]),
    ("settings", "本机设置", "核对 Windows 启动选项和工作台设置分别如何保存。", "用户选择", "桌面和模拟账户启动状态", ["desktop/preferences.cjs","web/settings.js"]),
]


def files():
    return {path.replace("/", "."): path for *_, paths in COURSE for path in paths if (ROOT / path).is_file()}


def register(app, state):
    @app.get("/api/workbench/learning")
    def catalog():
        modules = []
        available = set(files().values())
        for i, (key, title, summary, inputs, outputs, paths) in enumerate(COURSE):
            modules.append(dict(id=key, title=title, summary=summary, inputs=inputs, outputs=outputs,
                next=[COURSE[i+1][0]] if i + 1 < len(COURSE) else [],
                files=[dict(id=p.replace("/", "."), path=p, focus=summary) for p in paths if p in available],
                kinds=["backtest"] if key == "backtest" else []))
        return {"modules": modules, "learning_order": [m["id"] for m in modules]}

    @app.get("/api/workbench/learning/source/{key}")
    def source(key: str):
        if key not in files():
            raise HTTPException(404, "源文件不存在")
        content = (ROOT / files()[key]).read_text(encoding="utf-8-sig")
        return {"content": content, "sha256": hashlib.sha256(content.encode()).hexdigest(), "focus_line": 1}

    @app.get("/api/workbench/learning/statements/{key}")
    def statements(key: str):
        payload = source(key)
        content = payload["content"]
        lines = content.splitlines()
        if files()[key].endswith(".py"):
            nodes = sorted((n for n in ast.walk(ast.parse(content)) if isinstance(n, ast.stmt)), key=lambda n:(n.lineno,n.col_offset))
            rows = []
            for n in nodes:
                # AST offsets count UTF-8 bytes; browser selections count characters.
                line = lines[n.lineno-1]
                start = len(line.encode()[:n.col_offset].decode())
                label = ast.get_docstring(n, clean=True) if isinstance(n,(ast.FunctionDef, ast.ClassDef, ast.AsyncFunctionDef)) else None
                rows.append([n.lineno, start, n.lineno, len(line), label or getattr(n, "name", type(n).__name__)])
        else:
            rows = [[i,0,i,len(line),line.strip()[:110]] for i,line in enumerate(lines,1) if line.strip()]
        return {"display_hash": payload["sha256"], "rows": rows}


    @app.get("/api/workbench/learning/strategy/{key}")
    def strategy_source(key: str):
        from .research import get_strategy
        try:
            rule = get_strategy(state, key)
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        folder = (state / "strategies").resolve()
        path = folder / (rule["id"] + ".json")
        content = path.read_text(encoding="utf-8-sig")
        if rule["signal"]["kind"] == "python":
            source = (folder / rule["signal"]["file"]).resolve()
            if source.parent == folder and source.is_file():
                content += "\n\n# " + source.name + "\n" + source.read_text(encoding="utf-8-sig")
        return {"content":content}



