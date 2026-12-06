/* Index options research workspace, shared by desktop and browser. */
(() => {
  'use strict';
  const api = '/api/workbench/index-options';
  const request = (path, options = {}) => window.WorkbenchIndexOptionRequest
    ? window.WorkbenchIndexOptionRequest(path, options)
    : window.WorkbenchRequests.request(path, options);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[character]));
  const formats = new Map([0,2,3,4,6].map(digits =>
    [digits, new Intl.NumberFormat('zh-CN',{maximumFractionDigits:digits})]));
  const number = (value, digits = 2) => Number.isFinite(value) ? formats.get(digits).format(value) : '—';
  const percent = value => Number.isFinite(value) ? number(value * 100) + '%' : '—';
  const valueOrNull = input => input.value.trim() && Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null;
  const sideName = kind => kind === 'C' ? '看涨' : '看跌';
  const monthLabel = month => /^\d{4}$/.test(month) ? '20' + month.slice(0, 2) + ' 年 ' + month.slice(2) + ' 月' : '';
  function sources(s, c) {
    const rules = s.products.find(p => p.code === s.product)?.rules_url;
    const urls = [[c.source_url,'期权日行情'], [c.expiry_source_url,'合约参数'], [c.spot_source_url,'标的指数日行情'], [rules,'合约规则']];
    const rows = urls.filter(([url]) => /^https?:\/\//i.test(url || '')).map(([url,label]) =>
      `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a><code>${escape(url)}</code></li>`);
    if (!rows.length && !c.spot_source) return '';
    return `<details class="io-source-details"><summary>数据来源详情</summary>${c.spot_source ? '<p>标的指数来源 · ' + escape(c.spot_source) + '</p>' : ''}<ul>${rows.join('')}</ul></details>`;
  }
  const analyticsReasons = {
    missing_input:'缺少估值输入', invalid_input:'估值输入无效', expired:'合约已到期',
    nonpositive_premium:'权利金为零或负值', outside_price_bounds:'价格超出理论边界',
    at_price_bound:'价格位于理论边界'
  };
  let active;
  const books = new Map();

  const panel = () => `<section id="index-options-workspace" class="io-shell" aria-label="指数期权">
    <div data-lo-tabs class="io-products lo-tabs" hidden aria-label="期权市场">
      <button type="button" data-lo-view="index" aria-pressed="true">股指期权</button>
      <button type="button" data-lo-view="listed" aria-pressed="false">ETF 与商品期权</button></div>
    <section data-lo-panel hidden><header class="io-head"><h1>ETF 与商品期权盘后链</h1></header>
      <form class="io-controls"><label>交易所 <select name="exchange"></select></label>
      <label>行情日期 <input type="date" name="trade_date" title="留空读取最近归档日期"></label>
      <label>标的 <select name="underlying"></select></label><label>合约月份 <select name="month"></select></label>
      <button type="submit" class="button compact">刷新</button></form><p class="io-status" role="status"></p><div data-lo-market></div>
    </section><div data-io-index-area><header class="io-head"><h1>指数期权</h1><div class="io-search-tools">
      <form data-io-find><input type="search" name="symbol" placeholder="合约代码，如 IO2612-C-4050" aria-label="完整期权合约代码" maxlength="48" autocomplete="off" required><button type="submit" value="locate">定位</button><button type="submit" value="history" title="查询现有或已到期合约的历史K线">历史K线</button></form>
      <details class="io-favorites"><summary>收藏合约</summary><div data-io-favorites></div></details>
      <button type="button" class="button" data-io-refresh>刷新行情</button></div></header>
    <p data-io-find-status class="io-status" role="status"></p><div data-io-history-lookup></div><div data-lo-history-lookup></div>
    <div class="io-controls"><div class="io-products" data-io-products aria-label="选择指数期权"></div>
      <label>行情日期 <input type="date" data-io-date></label><button type="button" class="button compact" data-io-latest hidden>最近行情</button>
      <label data-io-archives hidden>已归档行情 <select data-io-archive-date></select></label>
      <label>合约月份 <select data-io-month disabled><option>待读取</option></select></label></div>
    <p data-io-status role="status" class="io-status">正在读取期权品种…</p>
    <div data-io-update class="io-update" aria-label="日终行情自动更新状态"></div>
    <div data-io-market></div><div data-io-terms></div><div data-io-realized></div><section class="io-book" data-io-book aria-label="到期盈亏"></section>
    </div></section>`;

  const draftPrefix = 'workbench.index-options.draft.v1/';
  const selectionKey = 'workbench.index-options.selection.v1';
  function contextKey(s) {
    const month = s.chain?.month || s.manualMonth;
    if (!s.product || !month) return '';
    const date = s.chain?.trade_date || s.date || s.manualDate;
    return [s.product,date,month].join('/');
  }
  function parseDraft(key) {
    try {
      const draft = JSON.parse(localStorage.getItem(draftPrefix + key));
      if (!Array.isArray(draft?.legs) || draft.legs.length > 20) return null;
      if (!draft.legs.every(l => l && ['P','C'].includes(l.kind) && [1,-1].includes(l.direction) && l.strike > 0 && Number.isFinite(l.strike))) return null;
      return {legs:draft.legs,point:typeof draft.point === 'string' ? draft.point : '',result:null,error:'',version:0};
    } catch { return null; }
  }
  function currentBook(s) {
    const key = contextKey(s);
    if (!key) return null;
    if (!books.has(key)) books.set(key,parseDraft(key) || {legs:[],point:'',result:null,error:'',version:0});
    return books.get(key);
  }
  function remember(s,date,month) {
    try {localStorage.setItem(selectionKey,JSON.stringify({product:s.product,date,month}));}
    catch {s.storageAvailable=false;}
  }
  function saveDraft(s,b) {
    const key=contextKey(s);
    if (!key) return;
    try {
      if (b.legs.length) {
        localStorage.setItem(draftPrefix+key,JSON.stringify({legs:b.legs,point:b.point}));
        remember(s,key.split('/')[1],key.split('/')[2]);
      } else localStorage.removeItem(draftPrefix+key);
    } catch {s.storageAvailable=false;}
  }
  function draftChoices() {
    try {
      return Object.keys(localStorage).filter(k=>k.startsWith(draftPrefix)).map(k=>k.slice(draftPrefix.length))
        .filter(k=>/^(IO|HO|MO)\/\d{4}-\d{2}-\d{2}\/\d{4}$/.test(k)).sort((a,b)=>b.split('/')[1].localeCompare(a.split('/')[1])||a.localeCompare(b));
    } catch { return []; }
  }
  function announce(s, message, warning = false) {
    const node = s.root.querySelector('[data-io-status]');
    node.textContent = message;
    node.classList.toggle('io-warning', warning);
  }
  function showProducts(s) {
    s.root.querySelector('[data-io-products]').innerHTML = s.products.map(p =>
      `<button type="button" data-io-product="${escape(p.code)}" aria-pressed="${p.code === s.product}"><b>${escape(p.code)}</b> ${escape(p.name)}</button>`).join('');
  }
  function showMonth(s, chain) {
    const select = s.root.querySelector('[data-io-month]');
    select.disabled = !chain?.months?.length;
    const missing = !select.disabled && !chain.months.includes(chain.month);
    select.innerHTML = select.disabled ? '<option>暂无月份</option>' :
      (missing ? '<option value="" selected disabled>请选择挂牌月份</option>' : '') + chain.months.map(m =>
      `<option value="${escape(m)}"${m === chain.month ? ' selected' : ''}>${escape(monthLabel(m))}</option>`).join('');
  }

  async function loadCatalog(s) {
    const sequence = ++s.sequence;
    announce(s, '正在读取期权品种…');
    try {
      const catalog = await request(api);
      if (active !== s || s.sequence !== sequence) return;
      s.products = catalog.products || [];
      s.rate = catalog.rate;
      s.yield = catalog.dividend_yield;
      s.product = s.products[0]?.code;
      let selected = null;
      try {selected = JSON.parse(localStorage.getItem(selectionKey));} catch {s.storageAvailable=false;}
      if (s.products.some(p => p.code === selected?.product)) {
        s.product=selected.product;
        s.date=/^\d{4}-\d{2}-\d{2}$/.test(selected.date) ? selected.date : '';
        s.manualMonth=/^\d{4}$/.test(selected.month) ? selected.month : '';
        s.root.querySelector('[data-io-date]').value=s.date;
        s.root.querySelector('[data-io-latest]').hidden=!s.date;
      }
      showProducts(s);
      if (s.product) await loadChain(s,s.manualMonth);
      else announce(s, '期权品种目录为空。', true);
    } catch (error) {
      if (active === s && s.sequence === sequence) announce(s, '品种目录读取失败。' + error.message, true);
    }
  }
  async function loadChain(s, month = '', force = false, prefetched = null) {
    const sequence = ++s.sequence;
    const previousMonth = s.chain?.month;
    s.root.querySelector('[data-io-find-status]').textContent = '';
    s.manualDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
    s.chain = null;
    window.WorkbenchIndexOptionTerms?.mount(s.root.querySelector('[data-io-terms]'), null, request);
    window.WorkbenchIndexOptionRealized?.mount(s.root.querySelector('[data-io-realized]'), null, request);
    s.selected = null;
    s.loading = true;
    showMonth(s, null);
    s.root.querySelector('[data-io-archives]').hidden = true;
    s.root.querySelector('[data-io-market]').replaceChildren();
    s.root.querySelector('[data-io-book]').replaceChildren();
    announce(s, '正在读取 ' + s.product + ' 合约链…');
    const params = new URLSearchParams();
    if (s.date) params.set('trade_date', s.date);
    if (month) params.set('month', month);
    if (force) params.set('refresh', 'true');
    const path = api + '/' + encodeURIComponent(s.product) + '/chain' + (params.size ? '?' + params : '');
    try {
      const packet = prefetched || await request(path, {force, timeout:60000});
      if (s !== active || s.sequence !== sequence) return;
      s.chain = packet;
      const draft = currentBook(s);
      if (draft?.legs.length) remember(s,contextKey(s).split('/')[1],packet.month || s.manualMonth);
      else remember(s,s.date,s.manualMonth);
      const cacheText = {archived:window.WorkbenchPublicIndexOptions ? '' : '本机存档', cached:'本机缓存', downloaded:'已获取行情', fallback:'回退行情', none:''}[packet.cache_status];
      const status = [packet.trade_date && ('行情交易日 ' + packet.trade_date), cacheText, packet.message].filter(Boolean);
      announce(s, status.join(' · ') || '未取得合约行情。', packet.status !== 'ok' || packet.cache_status === 'fallback');
      showMonth(s, packet);
      if (packet.archive_dates?.length) {
        const dates = s.root.querySelector('[data-io-archive-date]');
        dates.innerHTML = '<option value="">选择日期</option>' + packet.archive_dates.map(date =>
          `<option value="${escape(date)}">${escape(date)}</option>`).join('');
        dates.value = s.date;
        s.root.querySelector('[data-io-archives]').hidden = false;
      }
    } catch (error) {
      if (s !== active || s.sequence !== sequence) return;
      announce(s, '合约链读取失败。' + error.message, true);
      s.manualMonth = month || previousMonth || s.manualMonth;
    } finally {
      if (s === active && s.sequence === sequence) {
        s.loading = false;
        renderMarket(s);
        window.WorkbenchIndexOptionTerms?.mount(s.root.querySelector('[data-io-terms]'), s.chain, request);
        window.WorkbenchIndexOptionRealized?.mount(s.root.querySelector('[data-io-realized]'), s.chain, request);
        renderBook(s);
      }
    }
  }
  function legAt(row, kind) { return kind === 'C' ? row?.call : row?.put; }
  function closest(rows, spot) {
    if (!Number.isFinite(spot) || !rows.length) return null;
    return rows.reduce((best, row) => Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best);
  }
  function metric(label, value, extra = '') {
    return `<div><span>${label}</span><strong>${value}</strong>${extra ? `<small>${extra}</small>` : ''}</div>`;
  }
  function renderMarket(s) {
    const host = s.root.querySelector('[data-io-market]'), c = s.chain;
    if (c?.status !== 'ok' || !c.rows?.length) {
      host.innerHTML = '<div class="io-empty"><h2>暂无合约链</h2><p>可更换交易日或品种，也可在下方手动输入合约腿测算到期盈亏。</p></div>';
      return;
    }
    const atm = closest(c.rows, c.spot);
    const atmIndex = c.rows.indexOf(atm);
    const start = Math.max(0,Math.min(c.rows.length-11,atmIndex-5));
    const rows = s.near && atm ? c.rows.slice(start,start+11) : c.rows;
    const columns = s.view === 'risk' ? ['IV','Delta','Gamma','Vega','Theta'] : ['收盘','结算','成交量','持仓量','IV'];
    function cells(row, kind) {
      const leg = legAt(row, kind), a = leg?.analytics;
      if (!leg) return `<td colspan="6" data-half="${kind}" class="io-missing">未挂牌</td>`;
      const values = s.view === 'risk' ?
        [percent(a?.iv), number(a?.delta, 4), number(a?.gamma, 6), number(a?.vega, 3), number(a?.theta, 3)] :
        [number(leg.close), number(leg.settlement), number(leg.volume), number(leg.open_interest), percent(a?.iv)];
      const select = `<td data-half="${kind}"><button type="button" data-io-contract="${kind}" data-strike="${row.strike}" aria-label="查看 ${escape(leg.symbol)}" aria-pressed="${s.selected?.kind === kind && s.selected.strike === row.strike}">查看</button></td>`;
      const numbers = (kind === 'C' ? values : values.reverse()).map(v => `<td data-half="${kind}">${v}</td>`).join('');
      return kind === 'C' ? select + numbers : numbers + select;
    }
    const colHeads = (arr, kind) => arr.map(label => `<th scope="col" data-half="${kind}">${label}</th>`).join('');
    host.innerHTML = `<article class="io-card">
      <header class="io-summary"><div><h2>${escape(c.name)} <small>${escape(c.product + c.month)}</small></h2><p>到期日 ${escape(c.expiry_date || '待核实')}${Number.isInteger(c.days_to_expiry) ? '（余 ' + number(c.days_to_expiry) + ' 天）' : ''} · ${escape(c.trade_date)} 日行情</p></div>
      <div>${metric('标的指数收盘（点）', number(c.spot))}${metric('行权价档数', number(c.rows.length))}</div></header>
      <div class="io-chain-head"><h3>合约链</h3><div class="io-views"><button type="button" data-io-view="quote" aria-pressed="${s.view === 'quote'}">行情</button>
      <button type="button" data-io-view="risk" aria-pressed="${s.view === 'risk'}">波动率与希腊值</button></div>
      <label class="io-near"><input type="checkbox" data-io-near ${s.near && atm ? 'checked' : ''} ${atm ? '' : 'disabled'}>平值附近 11 档</label></div>
      <div class="io-compact-sides" aria-label="窄屏合约链显示">${[['C','看涨'],['P','看跌'],['both','双边对照']].map(([value,label]) =>
        `<button type="button" data-io-side="${value}" aria-pressed="${s.side === value}">${label}</button>`).join('')}</div>
      <div class="io-table-scroll" tabindex="0" role="region" aria-label="可滚动的合约链">
      <table class="io-chain" data-side="${s.side}"><thead><tr><th colspan="6" class="io-call" data-half="C">看涨 Call</th><th class="io-strike" rowspan="2">行权价</th><th colspan="6" class="io-put" data-half="P">看跌 Put</th></tr>
      <tr>${colHeads(['合约', ...columns], 'C')}${colHeads([...columns].reverse().concat('合约'), 'P')}</tr></thead>
      <tbody>${rows.map(row => `<tr class="${row === atm ? 'io-atm' : ''}">${cells(row, 'C')}<th scope="row" class="io-strike">${number(row.strike)}${row === atm ? '<small>近平值</small>' : ''}</th>${cells(row, 'P')}</tr>`).join('')}</tbody></table></div>
      <div class="io-footnote">价格单位为指数点，成交量和持仓量单位为手。 ${sources(s,c)}</div>
      <div data-io-detail></div></article>${window.WorkbenchOptionProfile?.render(c) || ''}`;
    renderDetail(s);
  }
  function renderDetail(s) {
    const host = s.root.querySelector('[data-io-detail]');
    if (!host) return;
    const {kind, strike} = s.selected || {};
    const row = s.chain.rows.find(item => item.strike === strike), leg = legAt(row, kind);
    if (!leg) {host.innerHTML = '<div class="io-detail-hint">点击合约旁的「查看」可检查估值或加入组合。</div>'; return;}
    const a = leg.analytics || {};
    const modelMessage = a.status === 'ok' ? '' : ' · ' + (analyticsReasons[a.status] || '估值暂缺');
    host.innerHTML = `<div class="io-detail"><header><div><h3 tabindex="-1">${escape(leg.symbol)}</h3><small>${sideName(kind)} · 行权价 ${number(strike)} 点</small></div>
      <div><button type="button" class="button compact" data-io-star="${escape(leg.symbol)}" aria-pressed="${s.favorites.has(leg.symbol)}">${s.favorites.has(leg.symbol) ? '已收藏' : '收藏此合约'}</button>
      <button class="button compact" data-io-add="1">加入买方腿</button> <button class="button compact" data-io-add="-1">加入卖方腿</button></div></header>
      <div class="io-leg-metrics">${metric('结算价',number(leg.settlement))}${metric('前结算',number(leg.previous_settlement))}${metric('隐含波动率',percent(a.iv))}
      ${metric('模型 Delta',number(a.delta,4),'结算价估算')}${metric('交易所 Delta',number(leg.delta,4),'中金所日行情')}${metric('Gamma',number(a.gamma,6))}${metric('Vega',number(a.vega,3))}${metric('Theta',number(a.theta,3))}</div>
      <p class="io-footnote">使用期权结算价与同日指数收盘价估算。欧式模型，年化无风险利率 ${percent(s.rate)}，连续股息率 ${percent(s.yield)}。Vega 为波动率上升 1 个百分点的点值变化，Theta 为每自然日的点值变化${escape(modelMessage)}。</p><div data-io-history></div><div data-lo-history></div></div>`;
    window.WorkbenchListedOptions?.minutePanel(host.querySelector('[data-lo-history]'),leg.symbol,s.chain.trade_date);
    window.WorkbenchOptionHistory?.mount(host.querySelector('[data-io-history]'), {chain:s.chain,contract:leg,strike,kind});
  }
  function quoteLeg(chain, row, kind, direction) {
    const quote = legAt(row, kind);
    if (!quote) return null;
    return {
      kind, direction, strike:row.strike, symbol:quote.symbol, lots:1, premium:quote.settlement,
      origin:Number.isFinite(quote.settlement) ? chain.trade_date + ' 结算价' : '请填写权利金'
    };
  }
  function strategies(s) {
    const c = s.chain;
    if (!c?.rows?.length || c.status !== 'ok') return [];
    const rows = c.rows;
    const center = rows.find(r => r.strike === s.selected?.strike) || closest(rows, c.spot);
    if (!center) return [];
    const eligible = (row, kind) => {
      const quote = legAt(row,kind);
      return Number.isFinite(quote?.settlement) && quote.settlement >= 0;
    };
    const next = rows.find(r => r.strike > center.strike && eligible(r, 'C'));
    const previous = rows.filter(r => r.strike < center.strike && eligible(r, 'P')).at(-1);
    const trades = [];
    if (eligible(center,'C') && next) trades.push({name:'牛市看涨价差', legs:[quoteLeg(c,center,'C',1),quoteLeg(c,next,'C',-1)]});
    if (eligible(center,'P') && previous) trades.push({name:'熊市看跌价差', legs:[quoteLeg(c,center,'P',1),quoteLeg(c,previous,'P',-1)]});
    if (eligible(center,'C') && eligible(center,'P')) trades.push({name:'买入跨式', legs:[quoteLeg(c,center,'C',1),quoteLeg(c,center,'P',1)]});
    return trades;
  }
  function updateStrategies(s) {
    const host = s.root.querySelector('[data-io-strategies]');
    if (!host) return;
    const trades = strategies(s);
    host.innerHTML = trades.length ? `<details><summary>添加常用策略</summary>
      <div>${trades.map((t,i) => `<button type="button" data-io-strategy="${i}"><strong>${t.name}</strong>
      <small>${t.legs.map(l => (l.direction === 1 ? '买' : '卖') + ' ' + number(l.strike) + ' ' + sideName(l.kind)).join(' ＋ ')}</small></button>`).join('')}</div>
      <p>以选中行权价（未选择时取最近平值）为基准。每条腿按当日结算价加入 1 手。</p></details>` : '';
  }
  function renderBook(s) {
    const host = s.root.querySelector('[data-io-book]');
    const month = s.chain?.month || s.manualMonth;
    const b = currentBook(s);
    const legs = b?.legs || [];
    const drafts = draftChoices();
    const saved = drafts.length ? `<label class="io-saved">已保存组合 <select data-io-saved>
      <option value="">打开组合…</option>${drafts.map(key => {
        const [product,date,month] = key.split('/');
        return `<option value="${escape(key)}">${escape(product + month + ' · ' + date)}</option>`;
      }).join('')}</select></label>` : '';
    const legsHtml = legs.map((leg, i) => `<tr data-io-leg="${i}">
      <th scope="row">${escape(leg.symbol || (s.product + month + '-' + leg.kind + '-' + leg.strike))}<small>${escape(leg.origin)}</small></th>
      <td>${sideName(leg.kind)}</td><td>${number(leg.strike)}</td><td><select aria-label="第 ${i + 1} 腿方向" data-field="direction"><option value="1">买入</option><option value="-1" ${leg.direction < 0 ? 'selected' : ''}>卖出</option></select></td>
      <td><input type="number" min="1" step="1" data-field="lots" aria-label="第 ${i + 1} 腿手数" value="${escape(leg.lots)}" required></td>
      <td><input type="number" min="0" step="any" data-field="premium" aria-label="第 ${i + 1} 腿权利金点数" value="${escape(leg.premium ?? '')}" required></td>
      <td><button type="button" class="button compact" data-io-remove="${i}" aria-label="移除第 ${i + 1} 腿">移除</button></td></tr>`).join('');
    host.innerHTML = `<div class="io-book-head"><div><h2>组合到期盈亏</h2><p>${escape(s.product)} ${escape(monthLabel(month))} · 每点 ${number(s.products.find(p => p.code === s.product)?.multiplier)} 元 · 未计手续费和滑点</p></div>${saved}</div>
    ${!s.chain?.month ? `<label class="io-manual-month">研究月份 <input type="month" data-io-manual-month min="2000-01" max="2099-12" value="${month ? '20'+escape(month.slice(0,2))+'-'+escape(month.slice(2)) : ''}"></label>` : ''}
    ${b ? `<div class="io-book-body"><div class="io-strategies" data-io-strategies></div>${legs.length ? `<div class="io-legs-scroll"><table class="io-legs"><thead><tr><th>合约</th><th>类型</th><th>行权价</th><th>方向</th><th>手数</th><th>权利金（点）</th><th></th></tr></thead><tbody>${legsHtml}</tbody></table></div>` : '<p class="io-help">从合约链加入买方或卖方腿，也可以手动添加。</p>'}
    <div data-io-exposure></div><details class="io-manual"${!s.chain?.rows?.length ? ' open' : ''}><summary>手动添加合约腿</summary>
    <form data-io-manual class="io-controls"><label>期权类型<select name="kind"><option value="C">看涨</option><option value="P">看跌</option></select></label>
    <label>行权价（点）<input name="strike" type="number" min="0" step="any" required></label>
    <label>权利金（点）<input name="premium" type="number" min="0" step="any" required></label>
    <label>方向<select name="direction"><option value="1">买入</option><option value="-1">卖出</option></select></label>
    <button class="button compact" type="submit">添加合约腿</button></form></details>
    ${legs.length ? `<form class="io-run io-controls" data-io-run><label>自定义到期结算点位 <input type="number" step="any" min="0" name="point" placeholder="可选" value="${escape(b.point)}"></label><button type="submit" class="button primary">测算到期盈亏</button>
    <button type="button" class="button compact" data-io-clear>清空组合</button></form>
    <p class="io-help" data-io-save-feedback>${s.storageAvailable ? '已按品种、日期和月份保存在本机。' : '本机存储不可用，组合仅在当前页面保留。'}</p>` : ''}
    <p class="io-warning" data-io-book-note role="status"${b.error ? '' : ' hidden'}>${escape(b.error)}</p><div data-io-result aria-live="polite"></div></div>` :
    '<p class="io-help">选择研究月份以添加手动合约腿。</p>'}`;
    updateStrategies(s);
    updateExposure(s,b);
    if (b?.result) renderResult(s,b);
  }
  function updateExposure(s, b) {
    const el=s.root.querySelector('[data-io-exposure]');
    if (!el || !window.WorkbenchIndexOptionExposure) return;
    const wasOpen=el.querySelector('details')?.open;
    el.innerHTML=window.WorkbenchIndexOptionExposure.render(s.chain,{
      product:s.product,trade_date:s.chain?.trade_date || s.date,month:s.chain?.month || s.manualMonth
    },b?.legs || []);
    if (wasOpen && el.querySelector('details')) el.querySelector('details').open=true;
  }
  function setNote(s, b, note) {
    b.error = note;
    const node = s.root.querySelector('[data-io-book-note]');
    if (node) {node.textContent = note; node.hidden = !note;}
  }
  function invalidate(s, book) {
    book.version++; book.result = null;
    const node = s.root.querySelector('[data-io-result]');
    if (node) node.replaceChildren();
    setNote(s, book, '');
    const run = s.root.querySelector('[data-io-run] button');
    if (run) run.disabled = false;
  }
  function add(s, legs) {
    const b = currentBook(s);
    if (!b) return;
    if (b.legs.length + legs.length > 20) {setNote(s,b,'每个组合最多 20 条合约腿。');return;}
    invalidate(s,b);
    b.legs.push(...legs);
    saveDraft(s,b);
    renderBook(s);
    const input = s.root.querySelector(`[data-io-leg="${b.legs.length - 1}"] [data-field="premium"]`);
    input?.focus();
  }
  function grid(legs, spot, custom) {
    const anchor = Number.isFinite(spot) && spot > 0 ? spot : legs.reduce((sum, x) => sum + x.strike, 0) / legs.length;
    const strikes = legs.map(x => x.strike);
    const low = Math.max(0, Math.min(...strikes,anchor) * .9), high = Math.max(...strikes,anchor) * 1.1;
    const points = new Set([anchor, ...strikes]);
    for (let i=0; i<=20; i++) points.add(Number((low + (high - low)*i/20).toFixed(4)));
    if (custom !== null) points.add(custom);
    return Array.from(points).sort((a,b) => a-b);
  }
  async function calculate(s, form) {
    const b = currentBook(s);
    if (!b) return;
    invalidate(s,b);
    for (const [index,leg] of b.legs.entries()) {
      const label = '第 ' + (index+1) + ' 腿';
      if (!Number.isSafeInteger(leg.lots) || leg.lots <= 0) {
        setNote(s,b,label + '手数须为正整数，最大为 ' + number(Number.MAX_SAFE_INTEGER,0) + '。');return;
      }
      if (![1,-1].includes(leg.direction)) {
        setNote(s,b,label + '方向须为买入或卖出。');return;
      }
      if (!Number.isFinite(leg.premium) || leg.premium < 0) {
        setNote(s,b,label + '权利金须为非负数。');return;
      }
    }
    const legs = b.legs.map(l => ({kind:l.kind,strike:l.strike,premium:l.premium,quantity:l.direction*l.lots}));
    const version = b.version;
    const point = valueOrNull(form.elements.point);
    b.point = form.elements.point.value;
    const payload = {product:s.product,month:s.chain?.month || s.manualMonth,legs,expand_breakevens:true,
      settlement_prices:grid(legs,s.chain?.spot,point)};
    form.querySelector('button').disabled = true;
    setNote(s,b,'正在计算到期盈亏…');
    try {
      const result = window.WorkbenchIndexOptionScenario(payload);
      if (b.version !== version) return;
      b.result = result; b.error = '';
      if (active === s && currentBook(s) === b) {setNote(s,b,'');renderResult(s,b);}
    } catch (error) {
      if (b.version === version) {
        b.error = '测算失败。' + error.message;
        if (active === s && currentBook(s) === b) setNote(s,b,b.error);
      }
    } finally {
      if (b.version === version) form.querySelector('button').disabled = false;
    }
  }

  function renderResult(s,b) {
    const r = b.result, at = b.point !== '' ? r.rows.find(row => row.settlement_price === Number(b.point)) : null;
    const breaks = [...(r.breakevens || []).map(x => number(x, 4)), ...(r.breakeven_ranges || []).map(x => number(x.low,4) + ' 至 ' + (x.high === null ? '∞' : number(x.high,4)))];
    const host = s.root.querySelector('[data-io-result]');
    if (!host) return;
    host.innerHTML = `<div class="io-results"><h3>到期盈亏测算</h3><div class="io-result-metrics">
    ${metric(r.net_premium_cny < 0 ? '净收权利金（元）' : '净付权利金（元）',number(Math.abs(r.net_premium_cny)))}
    ${metric('最大盈利（元）',r.max_profit_cny === null ? '无上限' : number(r.max_profit_cny))}
    ${metric('最大亏损（元）',r.max_loss_cny === null ? '无上限' : number(r.max_loss_cny))}
    ${metric('盈亏平衡点',breaks.length ? breaks.join(' / ') : '无')}
    ${at ? metric('指定点位盈亏（元）',number(at.pnl_cny),'结算点位 ' + number(at.settlement_price,4)) : ''}</div>
    <figure><canvas role="img" aria-label="到期结算点位与组合盈亏折线图，具体数值见下方情景明细"></canvas><figcaption>横轴为到期结算点位，纵轴为组合盈亏（元）。股指期权按交割结算价现金结算，输入点位用于到期情景测算。</figcaption></figure>
    <details><summary>查看 ${r.rows.length} 个情景明细</summary><div class="io-scenario-table"><table><thead><tr><th>到期结算点位</th><th>组合盈亏（元）</th></tr></thead><tbody>${r.rows.map(row => `<tr><td>${number(row.settlement_price,4)}</td><td>${number(row.pnl_cny)}</td></tr>`).join('')}</tbody></table></div></details></div>`;
    draw(host.querySelector('canvas'), r.rows);
  }
  function draw(canvas, rows) {
    if (rows.length < 2) return;
    const box = canvas.getBoundingClientRect();
    const width = Math.max(230,Math.floor(box.width)), height = 188;
    const scale = window.devicePixelRatio || 1;
    canvas.width = width * scale; canvas.height = height * scale;
    const ctx = canvas.getContext('2d'); ctx.scale(scale,scale);
    const x0 = rows[0].settlement_price, x1 = rows[rows.length-1].settlement_price;
    const lo = Math.min(0,...rows.map(r => r.pnl_cny)), hi = Math.max(0,...rows.map(r => r.pnl_cny));
    ctx.font = '11px "Segoe UI", sans-serif';
    const left = Math.max(42,ctx.measureText(number(lo,0)).width+8,ctx.measureText(number(hi,0)).width+8);
    const right = width-22, top = 16, bottom = height-28;
    const x = p => left + (right-left)*(p-x0)/(x1-x0 || 1);
    const y = p => hi === lo ? (bottom+top)/2 : bottom - (bottom-top)*(p-lo)/(hi-lo);
    ctx.textAlign = 'right';ctx.textBaseline = 'middle';
    const ticks = hi === lo ? [0] : [lo,(hi+lo)/2,hi];
    for (const tick of ticks) {
      ctx.strokeStyle = '#dce7e5';ctx.lineWidth = 1;ctx.beginPath();ctx.moveTo(left,y(tick));ctx.lineTo(right,y(tick));ctx.stroke();
      ctx.fillStyle = '#536b6b';ctx.fillText(number(tick,0),left-5,y(tick));
    }
    ctx.setLineDash([4,3]);ctx.beginPath();ctx.moveTo(left,y(0));ctx.lineTo(right,y(0));ctx.strokeStyle='#697e7a';ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();rows.forEach((r,i) => i ? ctx.lineTo(x(r.settlement_price), y(r.pnl_cny)) : ctx.moveTo(x(r.settlement_price), y(r.pnl_cny)));
    ctx.lineWidth=2.3;ctx.strokeStyle='#13796b';ctx.stroke();
    [x0,(x1+x0)/2,x1].forEach((p,i) => {ctx.textAlign=['left','center','right'][i];ctx.fillText(number(p),x(p),bottom+15);});
  }

  const favoritePrefix = 'workbench.index-options.favorite.v1/';
  const seriesPattern = /^(IO|HO|MO)(\d{2}(?:0[1-9]|1[0-2]))-([CP])-([1-9]\d*(?:\.\d+)?)$/;
  function readFavorites() {
    try {
      return new Set(Object.keys(localStorage).filter(key => key.startsWith(favoritePrefix))
        .map(key => key.slice(favoritePrefix.length)).filter(symbol => seriesPattern.test(symbol)));
    } catch {return new Set();}
  }
  function showFavorites(s) {
    const list = s.root.querySelector('[data-io-favorites]');
    list.innerHTML = s.favorites.size ? Array.from(s.favorites).sort().map(symbol =>
      `<div><button type="button" data-io-open-favorite="${symbol}">${symbol}</button>
      <button type="button" data-io-drop-favorite="${symbol}" aria-label="移除收藏 ${symbol}">移除</button></div>`).join('') :
      '<p>在合约详情点击「收藏此合约」即可添加。</p>';
  }
  function updateFavorite(s, symbol, add) {
    if (!seriesPattern.test(symbol)) return;
    if (add) s.favorites.add(symbol); else s.favorites.delete(symbol);
    try {
      if (add) localStorage.setItem(favoritePrefix+symbol,'1'); else localStorage.removeItem(favoritePrefix+symbol);
    } catch {s.root.querySelector('[data-io-find-status]').textContent='本机存储不可用，收藏变更仅在当前页面生效。';}
    showFavorites(s);
    const star=s.root.querySelector('[data-io-star]');
    if (star?.dataset.ioStar === symbol) {
      star.setAttribute('aria-pressed',String(add));
      star.textContent=add ? '已收藏' : '收藏此合约';
    }
  }
  async function locate(s, input) {
    const version=++s.lookupVersion, initial=s.sequence;
    const symbol=input.normalize('NFKC').replace(/\s+/g,'').toUpperCase();
    const match=seriesPattern.exec(symbol), notice=s.root.querySelector('[data-io-find-status]');
    if (!match) {notice.textContent='请输入完整合约代码，例如 IO2612-C-4050。';return;}
    const [,product,month,kind]=match;
    const date=s.chain?.trade_date || s.date;
    if (s.loading || !date) {notice.textContent='请等待当前行情载入，或选择要查询的交易日。';return;}
    const field=s.root.querySelector('[data-io-find] input');
    field.value=symbol;
    s.root.querySelector('.io-favorites').open=false;
    notice.textContent='正在核对 '+date+' 的 '+symbol+'…';
    try {
      const same=s.chain?.product===product && s.chain.month===month && s.chain.trade_date===date;
      const query=new URLSearchParams({trade_date:date,month});
      const packet=same ? s.chain : await request(api+'/'+product+'/chain?'+query,{timeout:60000});
      if (active!==s || s.lookupVersion!==version || s.sequence!==initial) return;
      const verified = packet.product===product && packet.trade_date===date;
      const row = verified && packet.month===month && packet.status==='ok' ?
        packet.rows.find(r=>legAt(r,kind)?.symbol===symbol) : null;
      if (!row) {
        const knownMissing=verified && ((packet.status==='ok' && packet.month===month) ||
          (packet.months?.length && !packet.months.includes(month)));
        notice.textContent=knownMissing ? date+' 的合约链未挂牌 '+symbol+'。可用「历史K线」查询其他交易日。' :
          date+' 的 '+symbol+' 缺少可核对行情。'+(packet.message || '');
        return;
      }
      if (!same) {
        s.product=product;s.date=date;s.manualMonth=month;
        s.root.querySelector('[data-io-date]').value=date;
        s.root.querySelector('[data-io-latest]').hidden=false;
        showProducts(s);await loadChain(s,month,false,packet);
        if (active!==s || s.lookupVersion!==version || s.chain!==packet) return;
      }
      const selector='[data-io-contract="'+kind+'"][data-strike="'+row.strike+'"]';
      if (!s.root.querySelector(selector)) s.near=false;
      if (s.side!=='both') s.side=kind;
      s.selected={kind,strike:row.strike};
      renderMarket(s);updateStrategies(s);
      const button=s.root.querySelector(selector);
      button?.scrollIntoView({block:'nearest',inline:'nearest'});
      s.root.querySelector('[data-io-detail] h3')?.focus({preventScroll:true});
      s.root.querySelector('[data-io-detail]')?.scrollIntoView({block:'nearest'});
      notice.textContent='已定位 '+date+' 的 '+symbol+'。';
    } catch (error) {
      if (active===s && s.lookupVersion===version && s.sequence===initial) notice.textContent='合约定位失败。'+error.message;
    }
  }

  function openHistory(s, value) {
    const symbol=value.normalize('NFKC').replace(/\s+/g,'').toUpperCase();
    const notice=s.root.querySelector('[data-io-find-status]');
    if (!seriesPattern.test(symbol)) {notice.textContent='请输入完整合约代码，例如 IO2612-C-4050。';return;}
    if (!window.WorkbenchOptionHistory) {notice.textContent='历史K线组件尚未就绪。';return;}
    const host=s.root.querySelector('[data-io-history-lookup]');
    s.root.querySelector('[data-io-find] input').value=symbol;
    notice.textContent='';
    window.WorkbenchListedOptions?.minutePanel(s.root.querySelector('[data-lo-history-lookup]'),symbol,s.date);
    window.WorkbenchOptionHistory.mount(host,{symbol,endDate:s.date || undefined,open:true});
    host.querySelector('summary')?.focus();
  }
  async function updateStatus(s){
    s.root.querySelector('[data-io-update]').innerHTML='<a href="#data">管理自己的期权与标的指数数据</a>';
  }
  function bind(s) {
    const root = s.root;
    const on = (event,handler) => root.addEventListener(event,handler,{signal:s.lifecycle.signal});
    on('click', e => {
      const el = e.target.closest('button'); if (!el) return;
      const d = el.dataset;
      if ('ioRefresh' in d) return refresh();
      if ('ioOpenFavorite' in d) return locate(s,d.ioOpenFavorite);
      if ('ioDropFavorite' in d) {updateFavorite(s,d.ioDropFavorite,false);root.querySelector('.io-favorites summary').focus();return;}
      if ('ioStar' in d) return updateFavorite(s,d.ioStar,!s.favorites.has(d.ioStar));
      if ('ioLatest' in d) {
        s.date='';root.querySelector('[data-io-date]').value='';el.hidden=true;s.manualMonth='';return loadChain(s);
      }
      if ('ioProduct' in d && d.ioProduct !== s.product) {
        s.product=d.ioProduct; s.manualMonth=''; showProducts(s); return loadChain(s);
      }
      if ('ioSide' in d) {
        s.side=d.ioSide;
        root.querySelectorAll('[data-io-side]').forEach(b=>b.setAttribute('aria-pressed',String(b===el)));
        root.querySelector('.io-chain').dataset.side=s.side;
        root.querySelector('.io-table-scroll').scrollLeft=0;
        return;
      }
      if ('ioView' in d) {s.view=d.ioView;renderMarket(s);return;}
      if ('ioContract' in d) {
        s.selected={kind:d.ioContract,strike:Number(d.strike)};
        root.querySelectorAll('[data-io-contract]').forEach(btn => btn.setAttribute('aria-pressed',String(btn===el)));
        renderDetail(s); updateStrategies(s); root.querySelector('[data-io-add]')?.focus();return;
      }
      if ('ioAdd' in d && s.selected && s.chain) {
        const {kind,strike} = s.selected;
        const row = s.chain.rows.find(r=>r.strike===strike);
        add(s,[quoteLeg(s.chain,row,kind,Number(d.ioAdd))]);return;
      }
      if ('ioStrategy' in d) {
        const combination = strategies(s)[Number(d.ioStrategy)];
        if (combination) add(s,combination.legs);
        return;
      }
      if ('ioRemove' in d || 'ioClear' in d) {
        const b=currentBook(s);
        if ('ioClear' in d && !window.confirm('清空当前品种、日期和月份的全部合约腿？')) return;
        invalidate(s,b);
        if ('ioClear' in d) b.legs.length=0; else b.legs.splice(Number(d.ioRemove),1);
        saveDraft(s,b);renderBook(s);
      }
    });
    on('change', e => {
      const el=e.target,d=el.dataset;
      if ('ioSaved' in d && el.value) {
        const [product,date,month]=el.value.split('/');
        s.product=product;s.date=date;s.manualMonth=month;
        root.querySelector('[data-io-date]').value=date;
        root.querySelector('[data-io-latest]').hidden=false;
        showProducts(s);loadChain(s,month);return;
      }
      if ('ioArchiveDate' in d && !el.value) return;
      if ('ioDate' in d || 'ioArchiveDate' in d) {
        s.date=el.value;root.querySelector('[data-io-date]').value=s.date;s.manualMonth='';root.querySelector('[data-io-latest]').hidden=!s.date;if(s.product)loadChain(s);return;
      }
      if ('ioMonth' in d) {s.manualMonth=el.value;loadChain(s,el.value);return;}
      if ('ioNear' in d) {s.near=el.checked;renderMarket(s);return;}
      if ('ioManualMonth' in d) {s.manualMonth=el.validity.valid ? el.value.slice(2).replace('-','') : '';renderBook(s);return;}
    });
    on('input', e => {
      const el=e.target,b=currentBook(s);
      if (!b) return;
      if (el.name==='point' && el.closest('[data-io-run]')) {b.point=el.value;invalidate(s,b);saveDraft(s,b);return;}
      const row=el.closest('[data-io-leg]');
      if (!row || !el.dataset.field) return;
      const leg=b.legs[Number(row.dataset.ioLeg)],field=el.dataset.field;
      leg[field]=field==='direction' ? Number(el.value) : valueOrNull(el);
      if (field==='premium') {leg.origin='手动权利金';row.querySelector('small').textContent=leg.origin;}
      invalidate(s,b);
      saveDraft(s,b);
      if (field!=='premium') updateExposure(s,b);
    });
    on('submit', e => {
      e.preventDefault();
      const form=e.target;
      if ('ioFind' in form.dataset) return e.submitter?.value==='history' ?
        openHistory(s,form.elements.symbol.value) : locate(s,form.elements.symbol.value);
      if ('ioRun' in form.dataset) return calculate(s,form);
      if ('ioManual' in form.dataset) {
        const f=form.elements,strike=valueOrNull(f.strike),premium=valueOrNull(f.premium);
        if (!(strike>0) || premium===null || premium<0) {setNote(s,currentBook(s),'请输入大于零的行权价和非负权利金。');return;}
        add(s,[{kind:f.kind.value,strike,premium,direction:Number(f.direction.value),lots:1,origin:'手动输入'}]);
      }
    });
  }
  function refresh() {
    if (!active) return;
    if (!active.product) return loadCatalog(active);
    return loadChain(active,active.manualMonth,true);
  }
  function mount() {
    const root=document.getElementById('index-options-workspace');
    if (!root || active?.root===root) return;
    unmount();
    const s=active={root,lifecycle:new AbortController(),sequence:0,storageAvailable:true,favorites:readFavorites(),lookupVersion:0,product:'',products:[],date:'',manualMonth:'',view:'quote',near:true,side:'C'};
    showFavorites(s);bind(s);
    window.WorkbenchListedOptions?.attach(root,s.lifecycle.signal);
    updateStatus(s);
    s.statusTimer=setInterval(()=>updateStatus(s),60000);
    document.addEventListener('visibilitychange',()=>updateStatus(s),{signal:s.lifecycle.signal});
    return loadCatalog(s);
  }
  function unmount() {
    if (!active) return;
    active.lifecycle.abort();
    clearInterval(active.statusTimer);
    active.root.querySelector('[data-io-terms]')?.replaceChildren();
    active.root.querySelector('[data-io-realized]')?.replaceChildren();
    active=null;
  }
  window.WorkbenchIndexOptions={panel,mount,unmount,refresh};
})();
