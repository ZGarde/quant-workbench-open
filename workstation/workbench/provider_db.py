"""Local market storage. Prices in RMB/index points; stock volume in shares, amount in yuan."""
from contextlib import closing
import sqlite3
from pathlib import Path

COLUMNS = {
    'minutes': 'symbol asof trade_date open high low close volume amount limit_up limit_down suspended source'.split(),
    'trade_calendar': 'exchange date is_open pretrade_date source'.split(),
    'auction': 'symbol date price volume amount pre_close source'.split(),
    'chips': 'symbol date price percent source'.split(),
    'daily': 'symbol date open high low close pre_close volume amount sector limit_up limit_down suspended adj_factor source'.split(),
    'quotes': 'symbol asof price open limit_up limit_down suspended pre_close volume amount name source'.split(),
    'flow': 'symbol date net_flow sector source'.split(),
    'futures': 'symbol date product name chain stage expiry open high low close settle volume unit source'.split(),
    'options': 'symbol date underlying expiry type strike premium spot multiplier open high low close settle volume oi source'.split(),
    'securities': 'symbol name sector source'.split(),
    'corporate_actions': 'symbol record_date ex_date pay_date div_listdate available_date cash_div_tax stk_div stk_bo_rate stk_co_rate share_face_value source'.split(),
    'indices': 'symbol date open high low close pre_close volume amount source'.split(),
}
TEXT = set('symbol date asof sector source name product chain stage unit underlying expiry type exchange trade_date pretrade_date record_date ex_date pay_date div_listdate available_date'.split())
KEYS = {k:('symbol','date') for k in COLUMNS}
KEYS.update(minutes=('symbol','asof'),chips=('symbol','date','price'),trade_calendar=('exchange','date'),quotes=('symbol','asof'), securities=('symbol',), corporate_actions=('symbol','record_date','ex_date','available_date'))

def connect(state):
    root=Path(state)
    root.mkdir(parents=True,exist_ok=True)
    db=sqlite3.connect(root/'market.sqlite3',timeout=20)
    db.row_factory=sqlite3.Row
    db.execute('pragma journal_mode=WAL')
    for table,fields in COLUMNS.items():
        decl=[f+' '+('text' if f in TEXT else 'real')+(' not null' if f in KEYS[table] or f=='source' else '') for f in fields]
        db.execute(f'create table if not exists {table} ('+', '.join(decl)+', primary key('+','.join(KEYS[table])+'))')
        if table!='securities':
            col='ex_date' if table=='corporate_actions' else KEYS[table][1]
            db.execute(f'create index if not exists idx_{table}_date on {table}({col},{KEYS[table][0]})')
    if 'trade_date' not in {r[1] for r in db.execute("pragma table_info(minutes)")}:
        db.execute("alter table minutes add column trade_date text")
    if 'expiry' not in {r[1] for r in db.execute("pragma table_info(futures)")}:
        db.execute("alter table futures add column expiry text")
    existing={r[1] for r in db.execute("pragma table_info(daily)")}
    for field in ("limit_up","limit_down","suspended","adj_factor"):
        if field not in existing:
            db.execute(f"alter table daily add column {field} real")
    quote_fields={r[1] for r in db.execute("pragma table_info(quotes)")}
    for field in ("open","limit_up","limit_down","suspended"):
        if field not in quote_fields:
            db.execute(f"alter table quotes add column {field} real")
    db.execute('create table if not exists source_daily_partitions(source text,date text,rows integer,primary key(source,date))')
    db.execute('create table if not exists source_profile (id integer primary key check(id=1),kind text not null,endpoint text not null,secret blob)')
    db.execute('create table if not exists source_runs (id integer primary key,kind text not null,source text not null,rows integer not null,finished text not null)')
    return db

def write_rows(db,table,rows):
    if table not in COLUMNS: raise ValueError('不支持该数据表')
    cols=COLUMNS[table]
    sql=(f"insert into {table}("+','.join(cols)+') values ('+','.join('?' for _ in cols)+') on conflict('+','.join(KEYS[table])+') do update set '+
         ','.join(f'{k}=excluded.{k}' for k in cols if k not in KEYS[table]) +
         ' where '+' or '.join(f'{table}.{k} is not excluded.{k}' for k in cols if k not in KEYS[table]))
    db.executemany(sql,([r.get(k) for k in cols] for r in rows))

def summary(state):
    with closing(connect(state)) as db:
        result={}
        for table in COLUMNS:
            field='ex_date' if table=='corporate_actions' else KEYS[table][min(1,len(KEYS[table])-1)]
            result[table]=dict(db.execute(f'select count(*) rows,min({field}) first,max({field}) last from {table}').fetchone())
        return result
