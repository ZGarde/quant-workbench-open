/* Dated term structure comparison across listed expiries of one CFFEX product. */
(() => {
  'use strict';

  const monthPattern = /^\d{2}(0[1-9]|1[0-2])$/;
  const number = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
  const iv = new Intl.NumberFormat('zh-CN', {style: 'percent', maximumFractionDigits: 2});
  const format = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : '—';

  function total(legs, field) {
    if (!legs.length || legs.some(leg => !Number.isFinite(leg[field]) || leg[field] < 0)) return null;
    return legs.reduce((sum, leg) => sum + leg[field], 0);
  }

  function summarize(chain) {
    const sides = [];
    let nearest = null, distance = Infinity;
    for (const row of chain.rows) {
      if (row.call) sides.push(row.call);
      if (row.put) sides.push(row.put);
      if (!Number.isFinite(chain.spot) || chain.spot <= 0 || !Number.isFinite(row.strike) || row.strike <= 0) continue;
      const gap = Math.abs(row.strike - chain.spot);
      if (gap < distance || (gap === distance && row.strike < nearest.strike)) {
        nearest = row;
        distance = gap;
      }
    }
    const call = nearest?.call, put = nearest?.put;
    return {
      month: chain.month, expiry: chain.expiry_date, days: chain.days_to_expiry,
      strike: nearest?.strike ?? null,
      callIv: call?.analytics?.status === 'ok' ? call.analytics.iv : null,
      putIv: put?.analytics?.status === 'ok' ? put.analytics.iv : null,
      straddle: Number.isFinite(call?.settlement) && Number.isFinite(put?.settlement)
        && call.settlement >= 0 && put.settlement >= 0 ? call.settlement + put.settlement : null,
      volume: total(sides, 'volume'), openInterest: total(sides, 'open_interest'),
    };
  }

  async function loadMonth(base, month, request) {
    const path = '/api/workbench/index-options/' + encodeURIComponent(base.product) + '/chain?'
      + new URLSearchParams({trade_date: base.trade_date, month});
    try {
      const chain = month === base.month ? base : await request(path, {timeout: 60000});
      if (chain.status !== 'ok') throw Error(chain.message || '未取得该月行情');
      if (chain.trade_date !== base.trade_date || chain.product !== base.product || chain.month !== month) {
        throw Error('返回的品种、月份或交易日不符');
      }
      if (Number.isFinite(base.spot) && Number.isFinite(chain.spot) && base.spot !== chain.spot) {
        throw Error('同日指数收盘口径不一致');
      }
      if (!Array.isArray(chain.rows) || !chain.rows.length) throw Error('该月合约链为空');
      return summarize(chain);
    } catch (error) {
      return {month, error: error.message || '该月读取失败'};
    }
  }

  function table(contents, rows) {
    const columns = ['月份', '到期日', '剩余天数', '近平值行权价', '看涨 IV', '看跌 IV',
      '跨式成本（点）', '月成交量（手）', '月持仓量（手）'];
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const label of columns) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = row.month;
      tr.append(name);
      if (row.error) {
        const td = tr.insertCell();
        td.colSpan = columns.length - 1;
        td.textContent = row.error;
        continue;
      }
      for (const value of [row.expiry || '—', format(row.days), format(row.strike), format(row.callIv, iv),
        format(row.putIv, iv), format(row.straddle), format(row.volume), format(row.openInterest)]) {
        tr.insertCell().textContent = value;
      }
    }
    contents.replaceChildren(table);
  }

  function mount(host, chain, request) {
    if (!host) return;
    host.replaceChildren();
    if (chain?.status !== 'ok' || !chain.months?.length) return;
    const months = [...new Set(chain.months.filter(m => monthPattern.test(m)))].sort();
    if (!months.length) return;
    const box = document.createElement('details');
    box.className = 'io-card';
    box.innerHTML = '<summary class="io-book-head">期限结构 · 跨月比较</summary>'
      + '<div class="io-book-body"><p class="io-help" role="status"></p>'
      + '<div class="io-legs-scroll" role="region" aria-label="期权跨月比较" tabindex="0"></div>'
      + '<p class="io-help">看涨与看跌取距指数收盘最近的同一行权价，等距时取低档。跨式成本为两腿结算价之和。成交量和持仓量汇总该月全部合约。</p>'
      + '<button class="button compact" type="button" hidden>重试缺失月份</button></div>';
    host.append(box);
    const status = box.querySelector('[role=status]');
    const content = box.querySelector('[role=region]');
    const retry = box.querySelector('button');
    const results = new Map();
    let loading = false;
    async function load() {
      if (!box.open || loading || host.firstChild !== box) return;
      const pending = months.filter(m => !results.has(m) || results.get(m).error);
      if (!pending.length) return;
      loading = true;
      retry.hidden = true;
      status.textContent = '正在读取 ' + chain.trade_date + ' 各月份合约链…';
      // Two concurrent reads limit load on the desktop server and preserve table order.
      async function worker() {
        while (pending.length && host.firstChild === box) {
          const month = pending.shift();
          results.set(month, await loadMonth(chain, month, request));
        }
      }
      await Promise.all([worker(), worker()]);
      loading = false;
      if (host.firstChild !== box) return;
      const rows = months.map(m => results.get(m));
      const failed = rows.filter(r => r.error).length;
      table(content, rows);
      status.textContent = chain.product + ' · ' + chain.trade_date + ' · 已读取 '
        + (rows.length - failed) + ' / ' + rows.length + ' 个月份';
      retry.hidden = !failed;
    }
    box.addEventListener('toggle', load);
    retry.addEventListener('click', load);
  }

  const api = {mount, summarize, loadMonth};
  if (typeof window !== 'undefined') window.WorkbenchIndexOptionTerms = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
