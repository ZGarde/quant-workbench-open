/* Same-session comparison of settlement IV and trailing close-to-close RV. */
(() => {
  'use strict';
  const pct = new Intl.NumberFormat('zh-CN', {style:'percent', maximumFractionDigits:2});
  const number = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2});
  const fmt = (n, f) => Number.isFinite(n) ? f.format(n) : '—';

  function compare(chain, report, summarize) {
    if (report.product !== chain.product || report.trade_date !== chain.trade_date) {
      throw Error('历史波动率与当前合约的品种或交易日不一致。');
    }
    const aligned = Number.isFinite(chain.spot) && chain.spot === report.close;
    const atm = aligned ? summarize(chain) : null;
    const rows = (report.windows || []).map(w => {
      const rv = w.end_date === chain.trade_date && w.returns === w.period ? w.volatility : null;
      const spread = v => Number.isFinite(rv) && Number.isFinite(v) ? (v - rv) * 100 : null;
      return {...w, rv, callSpread: spread(atm?.callIv), putSpread: spread(atm?.putIv)};
    });
    return {aligned, atm, rows};
  }

  function mount(host, chain, request) {
    if (!host) return;
    host.replaceChildren();
    if (chain?.status !== 'ok') return;
    const box = document.createElement('details');
    box.className = 'io-card';
    box.innerHTML = '<summary class="io-book-head">隐含与已实现波动率</summary>'
      + '<div class="io-book-body"><p class="io-help" role="status"></p>'
      + '<div class="io-legs-scroll" role="region" aria-label="隐含与已实现波动率对照" tabindex="0"></div>'
      + '<p class="io-help" data-io-rv-method></p><a rel="noopener noreferrer" target="_blank" hidden>指数收盘来源 ↗</a> '
      + '<button class="button compact" type="button" hidden>重试历史波动率</button></div>';
    host.append(box);
    const status = box.querySelector('[role=status]'), content = box.querySelector('[role=region]');
    const method = box.querySelector('[data-io-rv-method]'), link = box.querySelector('a'), retry = box.querySelector('button');
    let loaded = false, loading = false;
    async function load(force = false) {
      if (!box.open || loaded || loading || host.firstChild !== box) return;
      loading = true;
      retry.hidden = true;
      status.textContent = '正在读取截至 ' + chain.trade_date + ' 的指数日收盘…';
      try {
        const params = new URLSearchParams({trade_date:chain.trade_date});
        if (force) params.set('refresh', 'true');
        const r = await request('/api/workbench/index-options/' + encodeURIComponent(chain.product)
          + '/realized?' + params, {force, timeout:30000});
        if (host.firstChild !== box) return;
        const {aligned, atm, rows} = compare(chain, r, window.WorkbenchIndexOptionTerms.summarize);
        if (!rows.length) throw Error(r.message || '未取得所选日期的指数日线。');
        const table = document.createElement('table');
        const head = table.createTHead().insertRow();
        for (const label of ['历史窗口','有效收益数','首个收盘','最后收盘','已实现波动率','看涨 IV − RV（百分点）','看跌 IV − RV（百分点）']) {
          const th = document.createElement('th');
          th.scope = 'col'; th.textContent = label; head.append(th);
        }
        const body = table.createTBody();
        for (const w of rows) {
          const tr = body.insertRow();
          for (const label of [w.period + ' 日', w.returns + ' / ' + w.period, w.start_date || '—', w.end_date || '—',
            fmt(w.rv,pct), fmt(w.callSpread,number), fmt(w.putSpread,number)]) tr.insertCell().textContent = label;
        }
        content.replaceChildren(table);
        status.textContent = [chain.product + chain.month, chain.trade_date,
          aligned ? '近平值行权价 ' + fmt(atm?.strike,number) + ' · 看涨 IV ' + fmt(atm?.callIv,pct)
            + ' · 看跌 IV ' + fmt(atm?.putIv,pct) : '同日标的收盘未能对齐，差值暂缺', r.message].filter(Boolean).join(' · ');
        method.textContent = '已实现波动率取相邻日收盘的对数收益样本标准差，按 252 个交易日年化。'
          + (r.calendar_verified ? '已对照本机交易日历。' : '按用户行情库提供的日期计算，有涨跌额时核对前收盘；未独立核实全部交易日。')
          + '窗口内有效收益不足时留空。差值为该月结算价隐含波动率减历史波动率。';
        if (/^https:\/\/www\.csindex\.com\.cn\//.test(r.source_url)) {
          link.href = r.source_url; link.hidden = false;
        }
        loaded = !r.retryable;
        retry.hidden = !r.retryable;
      } catch (error) {
        if (host.firstChild === box) {
          status.textContent = error.message;
          retry.hidden = false;
        }
      } finally {loading = false;}
    }
    box.addEventListener('toggle', () => load());
    retry.addEventListener('click', () => load(true));
  }

  if (typeof window !== 'undefined') window.WorkbenchIndexOptionRealized = {mount};
  if (typeof module !== 'undefined' && module.exports) module.exports = {compare};
})();
