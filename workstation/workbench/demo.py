"""Deterministic fixtures for the separately launched, offline demo workspace."""
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from math import cos, erf, exp, log, sin, sqrt
from pathlib import Path
from random import Random
import sqlite3

from .provider_db import connect, write_rows

SOURCE = 'SYNTHETIC_DEMO'
FIRST = date(2024, 1, 2)
LAST = date(2025, 12, 31)
CST = timezone(timedelta(hours=8))
MARKER = 'demo_dataset'
VERSION = 1
SECTORS = ('电子元件', '机械设备', '基础化工', '交通运输', '食品制造', '有色金属')
INDICES = (('000300.SH', 3960, 'IO', 'IF'), ('000016.SH', 2620, 'HO', 'IH'),
           ('000852.SH', 5740, 'MO', 'IM'), ('000905.SH', 5100, '', ''))


def _calendar():
    # This is a synthetic weekday schedule, not an exchange-issued holiday calendar.
    days = [FIRST + timedelta(days=n) for n in range((LAST - FIRST).days + 1)]
    sessions = [d for d in days if d.weekday() < 5]
    previous = None
    records = []
    for d in days:
        opened = d.weekday() < 5
        records.append(dict(exchange='SSE', date=d.isoformat(), is_open=int(opened),
                            pretrade_date=previous, source=SOURCE))
        if opened:
            previous = d.isoformat()
    return sessions, records


def _minute_bars(d, daily, phase):
    first = datetime.combine(d, datetime.min.time(), CST)
    stamps = [first + timedelta(hours=9, minutes=31+i) for i in range(120)]
    stamps += [first + timedelta(hours=13, minutes=1+i) for i in range(120)]
    prev = daily['open']
    bars = []
    for i, stamp in enumerate(stamps):
        t = (i+1)/240
        wave = .14 * (daily['high'] - daily['low']) * sin(3.2*phase + 5*t) * sin(t*3.14159)
        close = round(max(daily['low'], min(daily['high'], daily['open']*(1-t)+daily['close']*t+wave)), 2)
        volume = daily['volume'] // 240 + int(i < daily['volume'] % 240)
        bars.append(dict(symbol=daily['symbol'], asof=stamp.isoformat(), trade_date=d.isoformat(),
                         open=prev, close=close, high=daily['high'] if i==47 else max(prev,close),
                         low=daily['low'] if i==163 else min(prev,close), volume=volume,
                         amount=round(volume*(prev+close)/2,2), limit_up=daily['limit_up'],
                         limit_down=daily['limit_down'], suspended=daily['suspended'], source=SOURCE))
        prev = close
    return bars


def _stocks(db, sessions):
    rng = Random(20240719)
    master = []
    for j in range(12):
        sym = f'600{j//2+1:03}.SH' if j%2==0 else f'000{j//2+1:03}.SZ'
        sector = SECTORS[j%len(SECTORS)]
        name = f'合成样本{j+1:02}'
        master.append(dict(symbol=sym, name=name, sector=sector, source=SOURCE))
        prev = 12 + 2.7*j
        daily, flow, quotes, auction, chips = [], [], [], [], []
        for i, d in enumerate(sessions):
            # Small common shocks plus instrument cycles give both winners and losers.
            opened = round(prev*(1+rng.uniform(-.006,.006)),2)
            ret = .00015 + .0017*sin(i/22) + .0023*cos(i/(8+j/2)+j) + rng.gauss(0,.01)
            close = round(opened*(1+max(-.06,min(.06,ret))),2)
            high = round(max(opened,close)*(1+rng.uniform(.001,.009)),2)
            low = round(min(opened,close)*(1-rng.uniform(.001,.009)),2)
            volume = 100*rng.randint(4800,52000)
            suspended = i>28 and (i+j*13)%191==0
            if suspended:
                opened = high = low = close = prev
                volume = 0
            row = dict(symbol=sym, date=d.isoformat(), open=opened, high=high, low=low, close=close,
                       pre_close=prev, volume=volume, amount=round(volume*(opened+close)/2,2),
                       sector=sector, limit_up=round(prev*1.1,2), limit_down=round(prev*.9,2),
                       suspended=int(suspended), adj_factor=1., source=SOURCE)
            flow.append(dict(symbol=sym,date=d.isoformat(),sector=sector,
                             net_flow=round(row['amount']*.08*sin(i/4.5+j*.7),2),source=SOURCE))
            if d>=sessions[-5]:
                mins=_minute_bars(d,row,j)
                write_rows(db,'minutes',mins)
                row['amount']=round(sum(r['amount'] for r in mins),2)
                if not suspended:
                    auction_vol=volume//90
                    auction.append(dict(symbol=sym,date=d.isoformat(),price=opened,volume=auction_vol,
                                        amount=round(auction_vol*opened,2),pre_close=prev,source=SOURCE))
                if d==sessions[-1] and not suspended:
                    quotes.extend(dict(symbol=sym,name=name,asof=r['asof'],price=r['close'],open=opened,
                                       pre_close=prev,volume=r['volume'],amount=r['amount'],limit_up=row['limit_up'],
                                       limit_down=row['limit_down'],suspended=0,source=SOURCE) for r in mins)
                    chips.extend(dict(symbol=sym,date=d.isoformat(),price=round(close*(1+(k-3)*.016),2),
                                      percent=pct,source=SOURCE) for k,pct in enumerate((4,10,20,32,20,10,4)))
            daily.append(row)
            prev=close
        for table,rows in (('daily',daily),('flow',flow),('quotes',quotes),('auction',auction),('chips',chips)):
            write_rows(db,table,rows)
    write_rows(db,'securities',master)


def _premium(side,spot,strike,tenor,vol=.21):
    discount=exp(-.02*tenor)
    v=vol*sqrt(tenor)
    d1=(log(spot/strike)+(.02+vol**2/2)*tenor)/v
    d2=d1-v
    def normal(x):return (1+erf(x/sqrt(2)))/2
    if side=='C':return max(.01,round(spot*normal(d1)-strike*discount*normal(d2),2))
    return max(.01,round(strike*discount*normal(-d2)-spot*normal(-d1),2))


def _derivatives(db,sessions):
    expiry = date(2026,1,16)
    for j,(sym,base,opt,future) in enumerate(INDICES):
        prices, options, futures = [], [], []
        previous=base
        for i,d in enumerate(sessions):
            close=round(base*(1+.000075*i+.038*sin(i/28+j)+.012*cos(i/6.5+j)),2)
            opened=round(previous*(1+.0015*sin(i/3+j)),2)
            prices.append(dict(symbol=sym,date=d.isoformat(),open=opened,high=round(max(opened,close)*1.003,2),
                               low=round(min(opened,close)*.997,2),close=close,pre_close=previous,
                               volume=130000000+i*40000,amount=3800000000+i*70000,source=SOURCE))
            previous=close
            if not opt or d<sessions[-30]:continue
            tenor=(expiry-d).days/365
            step=50 if j<2 else 100
            center=round(base*1.045/step)*step
            for strike in range(center-6*step,center+7*step,step):
                for side in 'CP':
                    price=_premium(side,close,strike,tenor,.20+.015*sin(i/8)+.04*abs(log(strike/close)))
                    options.append(dict(symbol=f'{opt}2601-{side}-{strike}.CFX',date=d.isoformat(),underlying=sym,
                                        expiry=expiry.isoformat(),type=side,strike=strike,premium=price,spot=close,multiplier=100,
                                        open=price,high=round(price*1.02,2),low=round(price*.98,2),close=price,settle=price,
                                        volume=160+int(1200*exp(-4*abs(log(strike/close)))),oi=5200+i,source=SOURCE))
            price=round(close*exp(.016*tenor),2)
            futures.append(dict(symbol=f'{future}2601.CFX',date=d.isoformat(),product=future,name='合成股指期货',
                                expiry=expiry.isoformat(),open=price,high=round(price*1.004,2),low=round(price*.996,2),
                                close=price,settle=price,volume=1100+i,unit='点',source=SOURCE))
        for table,rows in (('indices',prices),('options',options),('futures',futures)):write_rows(db,table,rows)
    commodities=(('CU','SHF','合成沪铜','有色金属','中游',78000),('RB','SHF','合成螺纹钢','黑色金属','下游',3530),
                 ('I','DCE','合成铁矿石','黑色金属','上游',780),('M','DCE','合成豆粕','农产品','中游',3180))
    for j,(product,exchange,name,chain,stage,base) in enumerate(commodities):
        rows=[]
        for i,d in enumerate(sessions[-100:]):
            price=round(base*(1+.075*sin(i/17+j)+.03*cos(i/7.5)),2)
            rows.append(dict(symbol=f'{product}2603.{exchange}',date=d.isoformat(),product=product,name=name,
                             chain=chain,stage=stage,open=price,high=round(price*1.009,2),low=round(price*.992,2),
                             close=price,settle=round(price*(1+.0011*sin(i/4)),2),volume=1800+i*19,
                             unit='元/吨',source=SOURCE))
        write_rows(db,'futures',rows)


def _inspect(db):
    tables=[r[0] for r in db.execute("select name from sqlite_master where type='table' and name not glob 'sqlite_*'")]
    if MARKER in tables:
        mark=db.execute('select id,version,source,first,last,sessions from demo_dataset where id=1').fetchone()
        if mark and mark['version']==VERSION and mark['source']==SOURCE:return dict(mark)
        raise ValueError('演示数据库标记不匹配，请选择新的独立演示目录')
    for table in tables:
        quoted='"'+table.replace('"','""')+'"'
        if db.execute('select 1 from '+quoted+' limit 1').fetchone():
            raise ValueError('目录已有用户数据，无法写入演示行情')
    return None


def seed_demo(state:Path) -> dict:
    """Initialize a new explicit demo workspace. A verified existing demo is returned untouched."""
    state=Path(state)
    path=state/'market.sqlite3'
    if state.is_symlink() or path.is_symlink():
        raise ValueError('演示目录与数据库须为独立本机文件')
    if path.exists():
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True,timeout=30)) as prior:
            prior.row_factory=sqlite3.Row
            mark=_inspect(prior)
            if mark:return mark
    state.mkdir(parents=True,exist_ok=True)
    possible={path.name,path.name+'-wal',path.name+'-shm',path.name+'-journal'}
    if any(p.name not in possible for p in state.iterdir()):
        raise ValueError('目录中已有用户文件，请选择新的独立演示目录')
    with closing(connect(state)) as db,db:
        db.execute('begin immediate')
        mark=_inspect(db)
        if mark:return mark
        sessions,calendar=_calendar()
        write_rows(db,'trade_calendar',calendar)
        _stocks(db,sessions)
        _derivatives(db,sessions)
        db.execute('create table demo_dataset(id integer primary key,version integer,source text,first text,last text,sessions integer)')
        db.execute('insert into demo_dataset values(1,?,?,?,?,?)',(VERSION,SOURCE,FIRST.isoformat(),LAST.isoformat(),len(sessions)))
        return dict(db.execute('select * from demo_dataset where id=1').fetchone())
