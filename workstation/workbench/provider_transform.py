"""Market data validation shared by licensed API feeds and user-supplied UTF-8 CSVs."""
from datetime import date, datetime, timedelta, timezone
import math
import re

from .provider_db import COLUMNS, TEXT

SHANGHAI = timezone(timedelta(hours=8))
REQUIRED = {
    'corporate_actions': ('symbol','record_date','ex_date','available_date'),
    'minutes': ('symbol','asof','open','high','low','close','volume','amount'),
    'auction': ('symbol','date','price'),
    'chips': ('symbol','date','price','percent'),
    'trade_calendar': ('exchange','date','is_open'),
    'daily': ('symbol', 'date', 'open', 'close'),
    'indices': ('symbol', 'date', 'open', 'close'),
    'quotes': ('symbol', 'asof', 'price'),
    'flow': ('symbol', 'date', 'net_flow'),
    'securities': ('symbol', 'name'),
    'futures': ('symbol', 'date', 'product', 'close'),
    'options': ('symbol', 'date', 'underlying', 'expiry', 'type', 'strike', 'premium'),
}

def day(value):
    value = str(value or '').strip()
    try:
        if re.fullmatch(r'\d{8}',value):
            value = f'{value[:4]}-{value[4:6]}-{value[6:]}'
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise ValueError('日期须为 YYYY-MM-DD 或 YYYYMMDD') from None

def stamp(value):
    try:
        if not value or len(str(value)) < 16:
            raise ValueError
        dt = datetime.fromisoformat(str(value).strip())
        return (dt if dt.tzinfo else dt.replace(tzinfo=SHANGHAI)).astimezone(SHANGHAI).isoformat(timespec='seconds')
    except ValueError:
        raise ValueError('报价时间须带交易日和时分，例如 2025-05-08 10:30:00') from None

def symbol(value):
    value = str(value or '').strip().upper()
    if not re.fullmatch(r'[A-Z0-9][A-Z0-9._-]{0,63}',value):
        raise ValueError('证券或合约代码格式有误')
    return value

def number(value, field):
    try:
        n = float(value)
        if not math.isfinite(n):
            raise ValueError
        return n
    except (ValueError, TypeError):
        raise ValueError(f'{field} 须为有限数值') from None

def clean(table, raw, source):
    row = {}
    for key in COLUMNS[table]:
        v = raw.get(key)
        if key == 'source' or v is None or isinstance(v,str) and not v.strip():
            continue
        if key in ('date','expiry','trade_date','pretrade_date','record_date','ex_date','pay_date','div_listdate','available_date'):
            v = day(v)
        elif key == 'asof':
            v = stamp(v)
        elif key == 'symbol':
            v = symbol(v)
        elif key in TEXT:
            v = str(v).strip()
            if len(v)>200: raise ValueError(f'{key} 字段过长')
        else:
            v = number(v,key)
            if key!='net_flow' and v<0: raise ValueError(f'{key} 须为非负数')
            if key in ('open','high','low','close','pre_close','price','strike','spot','multiplier','adj_factor','limit_up','limit_down') and v==0 and table!='options':
                raise ValueError(f'{key} 须大于 0')
        row[key]=v
    missing=[k for k in REQUIRED[table] if k not in row]
    if missing: raise ValueError('缺少必填字段 '+', '.join(missing))
    for k in ('open','close'):
        if k in row and ('high' in row and row['high']<row[k] or 'low' in row and row['low']>row[k]):
            raise ValueError('开盘、收盘须在最高、最低价之间')
    if row.get('suspended',0) not in (0,1):
        raise ValueError('suspended 须为 0 或 1')
    if 'limit_up' in row and 'limit_down' in row and row['limit_up']<row['limit_down']:
        raise ValueError('涨停价低于跌停价')
    if table=='options':
        row['type']=row['type'].upper()
        if row['type'] not in ('C','P') or row['strike']<=0 or row.get('multiplier',1)<=0 or row['expiry']<row['date']:
            raise ValueError('请核对期权类型 C/P、行权价、合约乘数和到期日')
    if table=='trade_calendar' and (row['exchange'] not in ('SSE','SZSE','CFFEX','SHFE','CZCE','DCE','INE','GFEX') or
        row['is_open'] not in (0,1) or row.get('pretrade_date','')>=row['date']):
        raise ValueError('交易所、开市标记 0/1 或上个交易日无效')
    if table=='minutes' and datetime.fromisoformat(row['asof']).second!=0:
        raise ValueError('分钟线须提供精确到整分钟的交易时间')
    if table=='chips' and row['percent']>100:raise ValueError('筹码占比不能超出百分之百')
    if table=='corporate_actions' and (row['record_date']>=row['ex_date'] or
        not any(k in row for k in ('cash_div_tax','stk_div','stk_bo_rate','stk_co_rate'))):
        raise ValueError('请核对股权登记日、除权日及分红送转数值')
    row['source']=source
    return row
