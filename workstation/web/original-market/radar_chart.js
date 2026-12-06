/* Shared by the workbench and saved offline reports. No external dependencies. */
"use strict";
window.WorkbenchRadar = (() => {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const colors = ['#007a70','#bd4a38','#4f68bd','#9b53a2','#a66a00','#087caa','#768622','#d15b88','#584ac0','#55786e'];
  const valid = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
  function render(host, payload) {
    if (!host) return;
    const dates = payload.chart?.dates || [], series = payload.chart?.series || [];
    if (!dates.length || !series.length) { host.textContent = '本次窗口没有可绘制的行业资金流。'; return; }
    const selected = new Set(series.slice(0,10).map((_, i) => i));
    const scale = payload.unit === 'CNY' ? 1e8 : 1, unit = payload.unit === 'CNY' ? '亿元' : (payload.unit === 'provider_net_amount_unit_not_reinterpreted' ? '供应商原始金额单位' : (window.WorkbenchLabels?.value(payload.unit,'unit') || payload.unit || '原始单位'));
    const classification = window.WorkbenchLabels?.value(payload.classification,'classification') || payload.classification || '';
    let mode = 'cumulative';
    host.innerHTML = `<div class="radar-comparison"><div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap"><label>资金流口径 <select data-radar-mode><option value="cumulative">窗口累计净流入</option><option value="daily">每日净流入</option></select></label><strong data-radar-count></strong><button type="button" class="button compact" data-radar-clear>清空选择</button><button type="button" class="button compact" data-radar-reset>恢复前10行业</button></div><p>${escape(payload.as_of || dates.at(-1))} · ${escape(payload.classification ? classification : '')} · 单位：${escape(unit)}。默认按本次排名选取前10行业；同一坐标轴比较金额，缺数保留断点。</p><details><summary>搜索并选择行业（最多10个）</summary><input type="search" data-radar-search placeholder="搜索行业名称或代码" aria-label="搜索对比行业"><div data-radar-choices style="max-height:200px;overflow:auto;display:flex;flex-wrap:wrap;gap:8px;padding:10px 0">${series.map((s,i)=>`<label data-choice-name="${escape(s.name+' '+s.code)}" style="min-width:160px"><input type="checkbox" data-radar-series="${i}" ${selected.has(i)?'checked':''}> ${escape(s.name)} <small>${escape(s.code)}</small></label>`).join('')}</div><p data-radar-warning role="status"></p></details><p style="font-size:13px">下方显示全部已选行业，点击行业名即可取消选择并释放名额。</p><div data-radar-legend style="display:flex;flex-wrap:wrap;gap:6px;margin:12px 0"></div><div data-radar-plot></div><div data-radar-tooltip aria-live="polite" style="min-height:90px;font-size:13px"></div></div>`;
    const query = selector => host.querySelector(selector);
    function draw() {
      query('[data-radar-count]').textContent = `已选并显示 ${selected.size} / 10 个行业`;
      const active = [...selected];
      host.querySelectorAll('[data-radar-series]').forEach(box=>{box.checked=selected.has(Number(box.dataset.radarSeries));});
      const values = active.flatMap(i => (series[i][mode] || []).filter(valid).map(v => Number(v)/scale));
      const min = Math.min(0,...values), max = Math.max(0,...values), range = max-min || 1;
      const bottom = 330, left = 92, width = 870, height = 280;
      const x = i => left + i / Math.max(dates.length-1,1) * width, y = v => bottom-(v-min)/range*height;
      const color = i => colors[[...selected].indexOf(i) % colors.length];
      const lines = active.map(i => {
        let path = '', continuing = false;
        dates.forEach((_, j) => { const value = series[i][mode]?.[j]; if (!valid(value)) { continuing=false; return; } path += `${continuing?'L':'M'}${x(j).toFixed(2)},${y(Number(value)/scale).toFixed(2)} `; continuing=true; });
        return `<path data-radar-line="${escape(series[i].code)}" d="${path}" fill="none" stroke="${color(i)}" stroke-width="2.4"><title>${escape(series[i].name)}</title></path>`;
      }).join('');
      const grids = Array.from({length:5}, (_, i) => { const value=min+range*i/4, yy=y(value); return `<line x1="${left}" x2="${left+width}" y1="${yy}" y2="${yy}" stroke="#dce5eb"/><text x="${left-10}" y="${yy+4}" text-anchor="end" font-size="12" fill="#536579">${value.toLocaleString('zh-CN',{maximumFractionDigits:2})}</text>`; }).join('');
      const ticks = [...new Set([0,Math.floor((dates.length-1)/3),Math.floor((dates.length-1)*2/3),dates.length-1])].map(i=>`<text x="${x(i)}" y="355" text-anchor="${i===0?'start':i===dates.length-1?'end':'middle'}" font-size="12" fill="#536579">${escape(dates[i])}</text>`).join('');
      query('[data-radar-plot]').innerHTML = `<svg viewBox="0 0 1000 380" role="img" aria-label="${selected.size}个行业资金流同图比较" style="width:100%;min-height:240px;background:#f8fbfc;touch-action:pan-y"><text x="${left}" y="25" font-size="14" fill="#263e50">${mode==='daily'?'每日净流入':'窗口累计净流入'}（${escape(unit)}）</text>${grids}<line x1="${left}" x2="${left+width}" y1="${y(0)}" y2="${y(0)}" stroke="#a6b8c4"/>${lines}${ticks}<line data-radar-cursor y1="45" y2="${bottom}" stroke="#8395a4" stroke-dasharray="4 3" visibility="hidden"/></svg>`;
      query('[data-radar-legend]').innerHTML = [...selected].map(i=>`<button type="button" data-radar-toggle="${i}" aria-label="取消选择${escape(series[i].name)}" title="取消选择，释放一个名额" aria-pressed="true" style="border:1px solid ${color(i)};background:white;border-radius:5px;padding:5px 8px;color:${color(i)};cursor:pointer">━ ${escape(series[i].name)} ×</button>`).join('');
      function inspect(index) {
        const cursor=query('[data-radar-cursor]'); cursor.setAttribute('x1',x(index));cursor.setAttribute('x2',x(index));cursor.setAttribute('visibility','visible');
        query('[data-radar-tooltip]').innerHTML=active.length?`<strong>${escape(dates[index])}</strong><div style="display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:6px">${active.map(i=>{const value=series[i][mode]?.[index];return `<span style="color:${color(i)}">${escape(series[i].name)}：<b>${valid(value)?(Number(value)/scale).toLocaleString('zh-CN',{maximumFractionDigits:3})+' '+escape(unit):'数据缺失'}</b></span>`;}).join('')}</div>`:'尚未选择行业。请在上方搜索行业后勾选，可同时比较最多10个行业。';
      }
      query('svg').addEventListener('pointermove', event => {const rect=event.currentTarget.getBoundingClientRect();const local=(event.clientX-rect.left)/rect.width*1000;inspect(Math.max(0,Math.min(dates.length-1,Math.round((local-left)/width*(dates.length-1)))));});
      inspect(dates.length-1);
    }
    query('[data-radar-mode]').addEventListener('change', event => {mode=event.target.value;draw();});
    query('[data-radar-search]').addEventListener('input', event => {const needle=event.target.value.trim().toLowerCase();host.querySelectorAll('[data-choice-name]').forEach(label=>{label.style.display=label.dataset.choiceName.toLowerCase().includes(needle)?'':'none';});});
    query('[data-radar-choices]').addEventListener('change', event => {const box=event.target.closest('[data-radar-series]');if(!box)return;const index=Number(box.dataset.radarSeries);if(box.checked&&selected.size>=10){box.checked=false;query('[data-radar-warning]').textContent='最多对比10个行业；请先取消一个，再选择其他行业。';return;}query('[data-radar-warning]').textContent='';if(box.checked)selected.add(index);else selected.delete(index);draw();});
    query('[data-radar-clear]').addEventListener('click',()=>{selected.clear();query('[data-radar-warning]').textContent='';draw();});
    query('[data-radar-reset]').addEventListener('click',()=>{selected.clear();query('[data-radar-warning]').textContent='';series.slice(0,10).forEach((_,i)=>selected.add(i));host.querySelectorAll('[data-radar-series]').forEach(box=>{box.checked=selected.has(Number(box.dataset.radarSeries));});draw();});
    query('[data-radar-legend]').addEventListener('click', event=>{const button=event.target.closest('[data-radar-toggle]');if(!button)return;const i=Number(button.dataset.radarToggle);selected.delete(i);query('[data-radar-warning]').textContent='';draw();});
    draw();
  }
  return {render};
})();
