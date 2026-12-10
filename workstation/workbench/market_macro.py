"""Cached global macro observations for the market-watch screen.

Read paths never contact a vendor. Collection uses the existing credential and
account-wide QuantData request gate, in one background worker. Statistical
periods are not publication timestamps and cannot be used as point-in-time
strategy inputs. No account, daily-price store or strategy state is changed.
"""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timedelta
import json
import math
from pathlib import Path
import re
import threading
import time
from datetime import timezone

from fastapi import HTTPException
from .common import save_json as _write
from . import provider_client

HK = timezone(timedelta(hours=8))
REFRESH_SECONDS = 1800


def _spec(key, api, label, region, category, period, fields, *, params=None, doc=0):
    return dict(id=key, api=api, label=label, region=region, category=category,
                period=period, fields=fields, params=params or {},
                documentation=f'https://tushare.pro/document/2?doc_id={doc}',
                ttl_seconds=21600 if period in ('month', 'quarter') else REFRESH_SECONDS)


# (provider field, Chinese display name, unit). Unknown fields are never guessed.
SOURCES = [
    _spec('cn_cpi', 'cn_cpi', '中国消费价格', '中国', '通胀', 'month',
          [('nt_yoy', '中国 CPI 同比', '%'), ('nt_mom', '中国 CPI 环比', '%')], doc=228),
    _spec('cn_ppi', 'cn_ppi', '中国工业价格', '中国', '通胀', 'month',
          [('ppi_yoy', '中国 PPI 同比', '%'), ('ppi_mom', '中国 PPI 环比', '%')], doc=245),
    _spec('cn_pmi', 'cn_pmi', '中国采购经理指数', '中国', '增长', 'month',
          [('pmi010000', '中国制造业 PMI', '点'), ('pmi020100', '中国非制造业商务活动', '点'),
           ('pmi010500', '中国制造业新订单', '点')], doc=325),
    _spec('cn_gdp', 'cn_gdp', '中国经济增长', '中国', '增长', 'quarter',
          [('gdp_yoy', '中国 GDP 同比（来源口径）', '%')], doc=227),
    _spec('cn_m', 'cn_m', '中国货币供应', '中国', '流动性', 'month',
          [('m2_yoy', '中国 M2 同比', '%'), ('m1_yoy', '中国 M1 同比', '%')], doc=242),
    _spec('sf_month', 'sf_month', '中国社会融资', '中国', '流动性', 'month',
          [('inc_month', '中国社融当月增量', '亿元'), ('stk_endval', '中国社融存量', '万亿元')], doc=310),
    _spec('shibor', 'shibor', '上海银行间拆借利率', '中国', '利率', 'date',
          [('on', '隔夜 Shibor', '%'), ('1w', '一周 Shibor', '%'), ('3m', '三个月 Shibor', '%')], doc=149),
    _spec('shibor_lpr', 'shibor_lpr', '贷款市场报价利率', '中国', '利率', 'date',
          [('1y', '一年期 LPR', '%'), ('5y', '五年期以上 LPR', '%')], doc=151),
    _spec('hibor', 'hibor', '香港银行间拆借利率', '中国香港', '利率', 'date',
          [('on', '隔夜 Hibor', '%'), ('1m', '一个月 Hibor', '%'), ('3m', '三个月 Hibor', '%')], doc=153),
    _spec('us_tycr', 'us_tycr', '美国国债收益率', '美国', '利率', 'date',
          [('m3', '美国三个月国债收益率', '%'), ('y2', '美国两年国债收益率', '%'),
           ('y10', '美国十年国债收益率', '%'), ('y30', '美国三十年国债收益率', '%'),
           ('spread_10y_2y', '美国十年减两年国债利差', '百分点')], doc=219),
    _spec('us_trycr', 'us_trycr', '美国实际国债收益率', '美国', '利率', 'date',
          [('y5', '美国五年实际国债收益率', '%'), ('y10', '美国十年实际国债收益率', '%')], doc=220),
]
for _code, _label, _region in [
    ('SPX', '标普 500', '美国'), ('IXIC', '纳斯达克综合', '美国'),
    ('DJI', '道琼斯工业', '美国'), ('HSI', '恒生指数', '中国香港'),
    ('HKTECH', '恒生科技', '中国香港'), ('N225', '日经 225', '日本'),
    ('KS11', '韩国综合', '韩国'), ('GDAXI', '德国 DAX', '德国'),
    ('FTSE', '英国富时 100', '英国'), ('CSX5P', '欧洲 STOXX 50', '欧洲'),
    ('AS51', '澳大利亚标普 200', '澳大利亚'), ('SENSEX', '印度 SENSEX', '印度'),
]:
    SOURCES.append(_spec('index_' + _code.lower(), 'index_global', _label, _region,
                         '全球市场（日终）', 'trade_date', [('close', _label, '点')],
                         params={'ts_code': _code}, doc=211))
for _code, _label, _region in [('USDCNH', '美元兑离岸人民币', '中国'),
                                ('EURUSD', '欧元兑美元', '欧洲'),
                                ('USDJPY', '美元兑日元', '日本'),
                                ('GBPUSD', '英镑兑美元', '英国')]:
    SOURCES.append(_spec('fx_' + _code.lower(), 'fx_daily', _label, _region,
                         '外汇（日终）', 'trade_date', [('bid_close', _label + '买入收盘价', '汇率')],
                         params={'ts_code': _code + '.FXCM'}, doc=179))
SOURCE_MAP = {x['id']: x for x in SOURCES}
SOURCE_MAP['shibor_lpr'].update(frequency='月度', ttl_seconds=21600)


def _number(value):
    if isinstance(value, bool) or value is None:
        return None
    try:
        value = float(value)
        return value if math.isfinite(value) else None
    except (TypeError, ValueError):
        return None


def _period(value):
    value = str(value or '').strip()
    if re.fullmatch(r'\d{8}', value):
        try:
            return datetime.strptime(value, '%Y%m%d').strftime('%Y-%m-%d')
        except ValueError:
            return ''
    if re.fullmatch(r'\d{6}', value):
        try:
            return datetime.strptime(value, '%Y%m').strftime('%Y-%m')
        except ValueError:
            return ''
    return value if re.fullmatch(r'\d{4}Q[1-4]|\d{4}-\d{2}-\d{2}', value) else ''


class MarketMacroService:
    def __init__(self, root, *, now=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.path = self.root / 'macro_cache.json'
        self._now = now or (lambda: datetime.now(HK))
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread = None
        self._busy = False
        self._queued = False
        self._force = False
        self._last_manual = 0.
        self._settings_file = self.root / 'auto_settings.json'
        self._auto = (json.loads(self._settings_file.read_text(encoding='utf8'))
                      if self._settings_file.exists() else {'enabled': False, 'excluded': []})
        self._cache = {'schema_version': 1, 'sources': {}, 'series': {}, 'calendar': {}}
        try:
            loaded = json.loads(self.path.read_text(encoding='utf8'))
            if loaded.get('schema_version') == 1:
                for key in ('sources', 'series', 'calendar'):
                    if isinstance(loaded.get(key), dict):
                        self._cache[key] = loaded[key]
                self._cache['updated_at'] = loaded.get('updated_at')
        except (OSError, ValueError, AttributeError):
            pass
        self._summary = self._build_summary()

    def start(self):
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = threading.Thread(target=self._run, name='market-macro', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        self._wake.set()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout=1)

    def _run(self):
        # UI can read the saved summary immediately during service startup.
        if self._stop.wait(3):
            return
        while not self._stop.is_set():
            with self._lock:
                force = self._force
                self._force = False
                self._queued = False
            try:
                if force or self._auto['enabled']:
                    self.refresh_once(force=force, automatic=not force)
            except Exception as exc:
                with self._lock:
                    self._cache['worker_error'] = type(exc).__name__
                    self._summary = self._build_summary()
            self._wake.wait(REFRESH_SECONDS)
            self._wake.clear()

    def configure_auto(self, enabled, key=None):
        if type(enabled) is not bool or (key is not None and key not in SOURCE_MAP and key != 'calendar'):
            raise ValueError('UNKNOWN_MACRO_AUTOMATIC_SETTING')
        with self._lock:
            updated = dict(self._auto)
            if key is None:
                updated['enabled'] = enabled
            else:
                excluded = set(updated['excluded'])
                if enabled:
                    excluded.discard(key)
                else:
                    excluded.add(key)
                updated['excluded'] = sorted(excluded)
            _write(self._settings_file, updated)
            self._auto = updated
        self._wake.set()

    def _auto_enabled(self, key):
        with self._lock:
            return self._auto['enabled'] and key not in self._auto['excluded']

    def auto_evidence(self):
        with self._lock:
            return dict(settings=deepcopy(self._auto), sources=deepcopy(self._cache['sources']),
                        periods={card['id'].split(':')[0]:card['period'] for card in self._summary['cards'] if card['period']},
                        running=self._busy)

    def request_refresh(self):
        with self._lock:
            if self._busy or self._queued:
                return {'accepted': True, 'status': 'RUNNING', 'message': '宏观采集正在后台运行，当前结果会保留。'}
            # Repeated clicks cannot flood a paid source or bypass its gate.
            if time.monotonic() - self._last_manual < 60:
                return {'accepted': False, 'status': 'COOLDOWN', 'message': '刚提交过采集，请一分钟后再试。'}
            self._last_manual = time.monotonic()
            self._queued = True
            self._force = True
            self._wake.set()
        self.start()
        return {'accepted': True, 'status': 'QUEUED', 'message': '已后台采集，页面继续使用本地结果。'}

    def snapshot(self):
        with self._lock:
            value = deepcopy(self._summary)
            value.update(running=self._busy or self._queued, refreshed_at=self._now().isoformat())
            return value

    def history(self, series_id):
        with self._lock:
            if series_id not in self._cache['series']:
                return {'series_id': series_id, 'rows': [], 'error': '指标尚未收到数据'}
            value = deepcopy(self._cache['series'][series_id])
            value['rows'] = value.pop('observations', [])
            return value

    def _due(self, key, ttl, force):
        if force:
            return True
        previous = self._cache['sources'].get(key, {}).get('checked_at')
        try:
            return (self._now() - datetime.fromisoformat(previous)).total_seconds() >= ttl
        except (ValueError, TypeError):
            return True

    def _params(self, spec):
        today = self._now().date()
        has_history = any(k.startswith(spec['id'] + ':') for k in self._cache['series'])
        if spec['period'] == 'month':
            start = today - timedelta(days=186 if has_history else 3 * 366)
            return {**spec['params'], 'start_m': start.strftime('%Y%m'), 'end_m': today.strftime('%Y%m')}
        if spec['period'] == 'quarter':
            start = today - timedelta(days=366 if has_history else 5 * 366)
            quarter = lambda d: f'{d.year}Q{(d.month-1)//3+1}'
            return {**spec['params'], 'start_q': quarter(start), 'end_q': quarter(today)}
        return {**spec['params'], 'start_date': (today-timedelta(days=31 if has_history else 370)).strftime('%Y%m%d'),
                'end_date': today.strftime('%Y%m%d')}

    def _store(self):
        self._cache['updated_at'] = self._now().isoformat()
        self._summary = self._build_summary()
        _write(self.path, self._cache)

    def _read_source(self, key, api, params, *, spec=None):
        stamp = self._now().isoformat()
        old = self._cache['sources'].get(key, {})
        try:
            config=provider_client.credentials(self.root.parent)
            source=config[0]
            rows=provider_client.call(config,api,params)
            receipt={}
            if any(len({str(k).lower() for k in row})!=len(row) for row in rows):
                raise ValueError('MACRO_AMBIGUOUS_FIELD_CASE')
            rows = [{str(k).lower(): v for k, v in row.items()} for row in rows]
            metadata = dict(id=key, api=api, checked_at=stamp, status='AVAILABLE' if rows else 'EMPTY',
                            row_count=len(rows), error_code=None, error_detail=None,
                            source=source, route=receipt.get('route'),
                            last_success_at=stamp if rows else old.get('last_success_at'), params=params)
            with self._lock:
                if spec:
                    self._merge_series(spec, rows, stamp, source)
                else:
                    metadata['possibly_truncated'] = len(rows) >= 100
                    self._merge_calendar(rows, stamp, source)
                self._cache['sources'][key] = metadata
                self._store()
            return True
        except Exception as exc:
            code = getattr(exc, 'code', type(exc).__name__)
            with self._lock:
                self._cache['sources'][key] = {**old, 'id': key, 'api': api, 'checked_at': stamp,
                                              'status': 'ERROR', 'error_code': code,
                                              'error_detail': str(exc)[:240] if isinstance(exc,ValueError) else type(exc).__name__}
                self._store()
            # An unavailable optional endpoint should not suppress other feeds;
            # network/account/rate-limit refusals stop this run without retries.
            return not (getattr(exc, 'account_wide_stop', False) or
                        any(x in code for x in ('NETWORK', 'GATE_', 'RATE_LIMIT', 'AUTH_', 'ACCOUNT_')))

    def refresh_once(self, *, force=False, source_ids=None, calendar=True, automatic=False):
        """Serial collection; injectable clients make offline verification safe."""
        with self._lock:
            if self._busy:
                return self.snapshot()
            self._busy = True
            self._cache.pop('worker_error', None)
        try:
            for spec in SOURCES:
                if self._stop.is_set():
                    break
                if automatic and not self._auto_enabled(spec['id']):
                    continue
                if source_ids is not None and spec['id'] not in source_ids:
                    continue
                if self._due(spec['id'], spec['ttl_seconds'], force):
                    if not self._read_source(spec['id'], spec['api'], self._params(spec), spec=spec):
                        return self.snapshot()
            # Query each date independently because eco_cal has a 100-row cap.
            # Recent/future dates first; calendar source timezone is not certified.
            if calendar:
                for offset in [0, 1, 2] + list(range(-1, -15, -1)):
                    if self._stop.is_set() or (automatic and not self._auto_enabled('calendar')):
                        break
                    day = self._now().date() + timedelta(days=offset)
                    key = 'eco_cal_' + day.strftime('%Y%m%d')
                    ttl = REFRESH_SECONDS if offset >= -2 else 86400
                    if self._due(key, ttl, force and offset >= -2):
                        if not self._read_source(key, 'eco_cal', {'date': day.strftime('%Y%m%d')}):
                            break
        finally:
            with self._lock:
                self._busy = False
                self._summary = self._build_summary()
        return self.snapshot()

    def _merge_series(self, spec, rows, stamp, source='QuantData'):
        for field, label, unit in spec['fields']:
            key = spec['id'] + ':' + field
            old = self._cache['series'].get(key, {})
            observations = {r['period']: r for r in old.get('observations', [])}
            for row in rows:
                period = _period(row.get(spec['period']))
                if not period:
                    continue
                if field == 'spread_10y_2y':
                    a, b = _number(row.get('y10')), _number(row.get('y2'))
                    value = a - b if a is not None and b is not None else None
                else:
                    value = _number(row.get(field))
                if value is None:
                    continue
                previous = observations.get(period, {})
                point = {'period': period, 'value': value, 'first_seen_at': previous.get('first_seen_at', stamp),
                         'last_seen_at': stamp, 'source': source, 'publication_time': row.get('ann_date') or None}
                pct = _number(row.get('pct_chg'))
                if pct is not None:
                    point['daily_pct_change'] = pct
                if previous and previous.get('value') != value:
                    # Audit each revised observation; never rewrite first-seen evidence.
                    revision = {'series_id': key, 'period': period, 'previous': previous,
                                'replacement': point, 'observed_at': stamp}
                    with (self.root / 'revisions.jsonl').open('a', encoding='utf8') as handle:
                        handle.write(json.dumps(revision, ensure_ascii=False, allow_nan=False) + '\n')
                observations[period] = point
            self._cache['series'][key] = dict(id=key, source_id=spec['id'], api=spec['api'],
                label=label, region=spec['region'], category=spec['category'], unit=unit,
                frequency=spec.get('frequency') or {'month': '月度', 'quarter': '季度'}.get(spec['period'], '日度'),
                source=source + ' · TuShare 兼容接口', documentation=spec['documentation'],
                period_note='外汇交易日期为来源 GMT 日期' if spec['api'] == 'fx_daily' else '来源统计期或交易日；不等于公布时间',
                observations=sorted(observations.values(), key=lambda r: r['period']))

    def _merge_calendar(self, rows, stamp, source='QuantData'):
        for row in rows:
            day = _period(row.get('date'))
            if not day or not row.get('event'):
                continue
            # Multiple forecast snapshots for the same release collapse to one
            # event; prefer a reported value over an empty scheduled revision.
            key = '|'.join(str(row.get(k) or '') for k in ('date', 'time', 'country', 'event'))
            old = self._cache['calendar'].get(key, {})
            value = dict(row, date=day, first_seen_at=old.get('first_seen_at', stamp),
                         fetched_at=stamp, source=source + ' · eco_cal')
            if old.get('value') not in (None, '') and row.get('value') in (None, ''):
                value['value'] = old['value']
            self._cache['calendar'][key] = value

    def _build_summary(self):
        cards = []
        for spec in SOURCES:
            source = self._cache['sources'].get(spec['id'], {})
            for field, label, unit in spec['fields']:
                series = self._cache['series'].get(spec['id'] + ':' + field, {})
                observations = series.get('observations', [])
                latest = observations[-1] if observations else {}
                previous = observations[-2] if len(observations) > 1 else {}
                cards.append(dict(id=spec['id'] + ':' + field, label=label, region=spec['region'],
                    category=spec['category'], unit=unit, api=spec['api'],
                    frequency=spec.get('frequency') or {'month': '月度', 'quarter': '季度'}.get(spec['period'], '日度'),
                    value=latest.get('value'), period=latest.get('period'),
                    previous_value=previous.get('value'), previous_period=previous.get('period'),
                    daily_pct_change=latest.get('daily_pct_change'),
                    history_count=len(observations), checked_at=source.get('checked_at'),
                    last_success_at=source.get('last_success_at'),
                    status=source.get('status', 'NOT_COLLECTED'), error_code=source.get('error_code'),
                    first_seen_at=latest.get('first_seen_at'), publication_time=latest.get('publication_time'),
                    documentation=spec['documentation'], source=latest.get('source', 'QuantData'),
                    sparkline=[{'period': r['period'], 'value': r['value']} for r in observations[-30:]]))
        cutoff = (self._now().date() - timedelta(days=14)).isoformat()
        events = [x for x in self._cache['calendar'].values() if x.get('date', '') >= cutoff]
        events.sort(key=lambda x: (x.get('date', ''), x.get('time', '')), reverse=True)
        sources = list(self._cache['sources'].values())
        return dict(schema_version=1, updated_at=self._cache.get('updated_at'), cards=cards,
                    calendar=events, sources=sources,
                    worker_error=self._cache.get('worker_error'), refresh_seconds=REFRESH_SECONDS,
                    regions=sorted({c['region'] for c in cards} | {e.get('country', '') for e in events if e.get('country')}),
                    categories=sorted({c['category'] for c in cards}),
                    note='每30分钟检查日度与财经日历；月度、季度数据每6小时检查。页面读取本地缓存。',
                    calendar_note='财经日历包含已公布值与预告；日历时刻按来源原样展示，来源时区未认证。单日返回100条时明确提示可能不完整。',
                    strategy_note='宏观数据尚未接入策略信号。统计期不是发布时间，历史修订值不能直接当作当时已知值。')


def register_macro(app,state):
    service=MarketMacroService(state/'macro')
    app.router.add_event_handler('startup',service.start)
    app.router.add_event_handler('shutdown',service.close)
    base='/api/workbench/market-macro'
    app.get(base+'/snapshot')(service.snapshot)

    @app.get(base+'/history')
    def history(series_id:str):
        return service.history(series_id)

    @app.post(base+'/refresh')
    def refresh():
        try:provider_client.credentials(state)
        except ValueError as e:raise HTTPException(422,str(e)) from None
        return service.request_refresh()

    @app.post(base+'/auto')
    def auto(body:dict):
        enabled=body.get('enabled')
        try:
            if enabled:provider_client.credentials(state)
            service.configure_auto(enabled)
        except ValueError as e:raise HTTPException(422,str(e)) from None
        return {'enabled':enabled}

    @app.get(base+'/auto')
    def read_auto():
        return {'enabled':service._auto['enabled']}
