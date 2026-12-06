/* Paid closing data are private to the desktop workbench. */
(() => {
  'use strict';
  const base = '/api/workbench/listed-options';
  const ask = (path, options) => window.WorkbenchPublicIndexOptions?.listed
    ? window.WorkbenchPublicIndexOptions.listed(path, options)
    : window.WorkbenchRequests.request(base + path, {timeout:120000, ...options});
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const num = value => Number.isFinite(value) ? value.toLocaleString('zh-CN', {maximumFractionDigits:6}) : '—';
  const opts = (items, selected) => items.map(([key,name]) =>
    `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(name)}</option>`).join('');
  const reasons = {busy:'正在归档，请稍后刷新。', no_session:'当日尚未收市或为休市日。',
    not_published:'该交易日期暂无归档。'};

  function attach(root, signal) {
    if (window.WorkbenchPublicIndexOptions && !window.WorkbenchPublicIndexOptions.listed) return;
    const tabs = root.querySelector('[data-lo-tabs]');
    const panel = root.querySelector('[data-lo-panel]');
    if (!tabs || !panel) return;
    tabs.hidden = false;
    const scope = root.querySelector('[data-io-index-area]');
    let sequence = 0;
    let catalog;
    const form = panel.querySelector('form');
    const publicArchive = Boolean(window.WorkbenchPublicIndexOptions?.listed);
    if (publicArchive) {
      const dates = document.createElement('select');
      dates.name = 'trade_date';
      form.elements.trade_date.replaceWith(dates);
    }
    const status = panel.querySelector('[role=status]');
    const market = panel.querySelector('[data-lo-market]');
    async function load() {
      const id = ++sequence;
      const f = form.elements;
      status.textContent = '正在读取盘后合约链…';
      market.replaceChildren();
      try {
        if (!catalog || publicArchive) catalog = await ask('');
        if (id !== sequence || signal.aborted) return;
        if (!f.exchange.options.length) f.exchange.innerHTML = opts(Object.entries(catalog.exchanges), 'SSE');
        if (publicArchive) {
          const dates = catalog.dates[f.exchange.value] || [];
          f.trade_date.innerHTML = opts(dates.map(d=>[d,d]), dates.includes(f.trade_date.value) ? f.trade_date.value : dates[0]);
        }
        const query = new URLSearchParams({exchange:f.exchange.value});
        for (const key of ['trade_date','underlying','month']) if (f[key].value) query.set(key, f[key].value);
        const data = await ask('/chain?' + query, {force:true});
        if (id !== sequence || signal.aborted) return;
        f.underlying.innerHTML = opts(data.underlyings.map(x=>[x,[x,data.underlying_names?.[x]].filter(Boolean).join(' · ')]), data.underlying);
        f.month.innerHTML = opts(data.months.map(x=>[x,x]), data.month);
        if (reasons[data.status]) { status.textContent = data.trade_date + ' · ' + reasons[data.status]; return; }
        status.textContent = `${data.trade_date} · ${catalog.exchanges[data.exchange]} · 归档 ${num(data.total_contracts)} 个合约 · 当前 ${num(data.rows.length)} 个 · ${data.source_label || '000666 国外线路'}` +
          (data.unidentified ? ` · ${num(data.unidentified)} 个合约的参数待补` : '') + (data.refresh_pending ? ' · 补采待重试，显示同日归档' : '');
        const before = data.comparison_date ? '相对 ' + data.comparison_date + ' 归档' : '缺少前一期归档';
        const etf = ['SSE','SZSE'].includes(data.exchange);
        const hasMultiplier = etf && data.rows.some(r=>Number.isFinite(r.multiplier));
        const headlines = ['合约','方向','行权价','开','高','低','收','结算','成交量','持仓量','成交量变化','持仓量变化'];
        if (hasMultiplier) headlines.push('乘数');
        if (etf) headlines.push('到期日');
        market.innerHTML = `<p class="io-footnote">${esc(before)} · 成交量和持仓量单位为手。空值显示为 —。</p><div class="lo-scroll"><table class="lo-table"><thead><tr>` +
          headlines.map(s=>'<th scope="col">'+s+'</th>').join('') + '</tr></thead><tbody>' + data.rows.map(r=>{
            const side = {C:'看涨', P:'看跌'}[r.side] || '—';
            const cells = [esc(r.ts_code),side,num(r.strike),...['open','high','low','close','settle','vol','oi','vol_change','oi_change'].map(k=>num(r[k]))];
            if (hasMultiplier) cells.push(num(r.multiplier));
            if (etf) cells.push(esc(r.expiry || '—'));
            return '<tr>'+cells.map(v=>'<td>'+v+'</td>').join('')+'</tr>';
          }).join('') + '</tbody></table></div>';
      } catch (err) { if (sequence === id && !signal.aborted) status.textContent='盘后链读取失败 · '+err.message; }
    }
    tabs.addEventListener('click', e=>{
      const button = e.target.closest('[data-lo-view]');
      if (!button) return;
      const listed = button.dataset.loView === 'listed';
      tabs.querySelectorAll('button').forEach(node=>node.setAttribute('aria-pressed', String(node === button)));
      panel.hidden = !listed;
      scope.hidden = listed;
      if (listed) load();
      else sequence++;
    }, {signal});
    form.addEventListener('submit', e=>{e.preventDefault(); load();}, {signal});
    form.addEventListener('change', e=>{
      if (['exchange','trade_date'].includes(e.target.name)) form.elements.underlying.replaceChildren();
      if (e.target.name !== 'month') form.elements.month.replaceChildren();
      load();
    }, {signal});
  }

  function minutePanel(host, symbol, day) {
    if (!host || (window.WorkbenchPublicIndexOptions && !window.WorkbenchPublicIndexOptions.listed)) return;
    host.innerHTML='<details class="lo-minutes"><summary>股指期权历史分钟回放</summary><form class="io-controls"><label>交易日期 <input name="day" type="date" required></label><button>读取分钟线</button></form><p role="status" class="io-status"></p><div data-lo-replay></div></details>';
    const form = host.querySelector('form'), status = host.querySelector('[role=status]'), result = host.querySelector('[data-lo-replay]');
    form.elements.day.value=day || new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
    let seq=0;
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      const id=++seq;
      const query=new URLSearchParams({symbol,trade_date:form.elements.day.value});
      result.replaceChildren(); status.textContent='正在读取历史分钟线…';
      try {
        const data=await ask('/index-minutes?'+query, {force:true});
        if (!host.isConnected || seq!==id) return;
        status.textContent = `${data.symbol || symbol} · ${data.trade_date || form.elements.day.value} · ` +
          (data.message || reasons[data.status] || (num(data.rows.length) + ' 根 1 分钟线 · ' + (data.source_label || '000666 国外历史数据') + (data.status === 'partial' ? ' · 尾盘数据待核' : '')));
        if (!data.rows.length) return;
        result.innerHTML='<div class="io-controls"><button type="button" data-lo-prev>上一分钟</button><input type="range" min="0" value="0" aria-label="回放时点"><button type="button" data-lo-next>下一分钟</button><output></output></div><canvas width="700" height="105" aria-label="截至回放时点的收盘价走势"></canvas><div class="lo-scroll"></div>';
        const slider=result.querySelector('input'), graph=result.querySelector('canvas'), previous=result.querySelector('[data-lo-prev]'), next=result.querySelector('[data-lo-next]');
        const closingOnly = data.rows.every(b=>b.open == null && b.high == null && b.low == null && b.oi == null);
        const headers = closingOnly ? ['时间','分钟末价','成交量'] : ['时间','开','高','低','收','成交量','持仓量'];
        const fields = closingOnly ? ['close','vol'] : ['open','high','low','close','vol','oi'];
        slider.max=data.rows.length-1;
        function draw() {
          const n=Number(slider.value), bars=data.rows.slice(0,n+1);
          previous.disabled=n===0; next.disabled=n===data.rows.length-1;
          result.querySelector('output').textContent=bars[n].trade_time.slice(11);
          const ctx=graph.getContext('2d');
          ctx.clearRect(0,0,graph.width,graph.height);
          const prices=bars.map(x=>x.close).filter(Number.isFinite);
          const low=Math.min(...prices), high=Math.max(...prices);
          ctx.strokeStyle='#186a60';ctx.lineWidth=2;ctx.beginPath();
          let contiguous=false;
          bars.forEach((b,i)=>{
            if (!Number.isFinite(b.close)) {contiguous=false;return;}
            const x=3+i*(graph.width-6)/Math.max(1,bars.length-1), y=high===low ? graph.height/2 : 4+(high-b.close)/(high-low)*(graph.height-8);
            if (contiguous) ctx.lineTo(x,y); else ctx.moveTo(x,y);
            contiguous=true;
          });
          ctx.stroke();
          result.querySelector('.lo-scroll').innerHTML='<table class="lo-table"><thead><tr>'+
            headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
            bars.slice(-10).reverse().map(b=>'<tr><td>'+esc(b.trade_time.slice(11))+'</td>'+
              fields.map(k=>'<td>'+num(b[k])+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
        }
        slider.oninput=draw;previous.onclick=()=>{slider.stepDown();draw();};next.onclick=()=>{slider.stepUp();draw();};draw();
      } catch(err) {if(id===seq) status.textContent='历史分钟读取失败 · '+err.message;}
    });
  }

  window.WorkbenchListedOptions={attach,minutePanel};
})();
