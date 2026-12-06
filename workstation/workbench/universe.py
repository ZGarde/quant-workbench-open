"""Record the securities actually selected in a development brief."""
import re
from contextlib import closing
from .provider_db import connect


def local_directory(state):
    with closing(connect(state)) as db:
        records = db.execute("""WITH bars AS (SELECT symbol, max(NULLIF(sector,'')) sector FROM daily GROUP BY symbol),
            names AS (SELECT symbol FROM bars UNION SELECT symbol FROM securities)
            SELECT n.symbol,COALESCE(NULLIF(s.sector,''),b.sector,'') AS sector FROM names n
            LEFT JOIN bars b USING(symbol) LEFT JOIN securities s USING(symbol) ORDER BY n.symbol""").fetchall()
    return [(r["symbol"],r["sector"]) for r in records if re.fullmatch(r"(?:6\d{5}\.SH|[03]\d{5}\.SZ)",r["symbol"])]


def resolve_scope(state, config, get_strategy):
    mode=config.get("mode","new_strategy")
    if mode=="bugfix":
        return None
    if mode=="existing_strategy":
        rule=get_strategy(state,config.get("source_strategy_id"))
        return {"source_strategy":rule, "symbols":rule.get("symbols"),"classification":"参考策略配置"}
    kind=config.get("universe_mode","custom_symbols")
    if kind=="from_prompt":
        return {"symbols":None, "classification":"由开发工具从用户描述确认范围，完成前需记录实际股票池与行情覆盖"}
    if kind=="custom_symbols":
        symbols=config.get("symbols",[])
        if isinstance(symbols,str):
            symbols=re.split(r"[\s,，]+",symbols.strip())
        if not isinstance(symbols,list) or not symbols:
            raise ValueError("请输入股票代码或选择已接入的股票池")
        cleaned=[]
        for symbol in symbols:
            text=str(symbol).strip().upper()
            if re.fullmatch(r"\d{6}",text):text+=".SH" if text.startswith("6") else ".SZ"
            if not re.fullmatch(r"(?:6\d{5}\.SH|[03]\d{5}\.SZ)",text):
                raise ValueError("请输入有效的沪深股票代码")
            if text not in cleaned:cleaned.append(text)
        return {"symbols":cleaned,"classification":"用户自选"}
    if kind not in {"all_shsz","industry"}:
        raise ValueError("请选择有效的股票池")
    pool=[symbol for symbol,sector in local_directory(state) if kind=="all_shsz" or sector==config.get("industry")]
    if not pool:raise ValueError("本机股票池为空，请先接入证券目录或使用自选代码")
    return {"symbols":pool,"classification":"本机当前已接入的证券与行业分类","historical_membership":False}


