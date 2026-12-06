/* Volatility by strike and activity for one full dated expiry chain. */
(() => {
  'use strict';
  const finite = Number.isFinite;
  const format = (n, digits = 2) => finite(n) ? n.toLocaleString('zh-CN', {maximumFractionDigits:digits}) : '—';

  function ratio(rows, field) {
    const total = side => {
      const contracts = rows.map(row => row[side]).filter(Boolean);
      if (!contracts.length || contracts.some(c => !finite(c[field]) || c[field] < 0)) return null;
      return contracts.reduce((sum, c) => sum + c[field], 0);
    };
    const call = total('call'), put = total('put');
    return {call, put, value: finite(call) && call > 0 && finite(put) ? put / call : null};
  }

  function smile(rows, spot) {
    const left = 57, right = 584, top = 24, bottom = 166;
    const strikes = rows.map(row => row.strike);
    const ivs = rows.flatMap(row => [row.call?.analytics?.iv, row.put?.analytics?.iv]).filter(finite);
    if (strikes.length < 2 || !ivs.length) return '<p class="small muted">该月份可估值的数据不足。</p>';
    const minK = Math.min(...strikes), maxK = Math.max(...strikes);
    if (minK === maxK) return '<p class="small muted">该月份仅有一个行权价。</p>';
    const low = Math.floor(Math.min(...ivs) * 100 / 5) * .05;
    const high = Math.max(low + .05, Math.ceil(Math.max(...ivs) * 100 / 5) * .05);
    const x = k => left + (k - minK) / (maxK - minK) * (right - left);
    const y = v => bottom - (v - low) / (high - low) * (bottom - top);
    const grid = [0, .5, 1].map(t => {
      const v = low + t * (high - low);
      return `<path class="io-profile-grid" d="M${left} ${y(v)}H${right}"/><text x="${left-8}" y="${y(v)+4}" text-anchor="end">${format(100*v,1)}%</text>`;
    }).join('');
    const labels = [minK, (minK+maxK)/2, maxK].map(k =>
      `<text x="${x(k)}" y="${bottom+20}" text-anchor="middle">${format(k,0)}</text>`).join('');
    const series = ['call','put'].map(side => {
      let previous = false;
      const line = [], dots = [];
      for (const row of rows) {
        const v = row[side]?.analytics?.iv;
        if (!finite(v)) {previous=false; continue;}
        const px = x(row.strike), py = y(v);
        line.push(`${previous?'L':'M'}${px.toFixed(2)} ${py.toFixed(2)}`);
        previous = true;
        dots.push(`<circle cx="${px}" cy="${py}" r="2.6"><title>${side==='call'?'看涨':'看跌'} · 行权价 ${format(row.strike)} · IV ${format(v*100)}%</title></circle>`);
      }
      return `<g class="io-profile-${side}"><path fill="none" d="${line.join(' ')}"/>${dots.join('')}</g>`;
    }).join('');
    const reference = finite(spot) && spot >= minK && spot <= maxK
      ? `<path class="io-profile-spot" d="M${x(spot)} ${top}V${bottom}"><title>标的收盘 ${format(spot)}</title></path>` : '';
    return `<svg viewBox="0 0 620 195" role="img" aria-label="横轴为行权价，纵轴为年化隐含波动率，标的收盘位置用竖虚线标出">${grid}${labels}${reference}${series}</svg>`;
  }

  function futureComparison(chain) {
    const comparison = chain.futures_basis;
    if (!comparison) return '';
    const text = {matched:'已核对同一到期日',absent:'当日未收录同月份期货',expiry_unconfirmed:'期货到期日待核实',unavailable:'当日期货行情待核实'};
    const symbol = /^(IF|IH|IM)\d{4}$/.test(comparison.symbol) ? comparison.symbol : '对应期货';
    const fields = [['股指期货结算', comparison.settlement], ['期货基差', comparison.basis],
      ['期权合成远期', comparison.forward], ['合成远期减期货', comparison.spread]];
    return `<details class="io-profile io-basis"><summary>同月股指期货与期权合成远期</summary>
      <p><b>${symbol}</b> · ${text[comparison.status] || '待核实'} · 单位为指数点</p>
      <dl>${fields.map(([title,value])=>`<div><dt>${title}</dt><dd>${format(value)}</dd></div>`).join('')}</dl>
      <p class="small muted">基差为期货结算价减去当日指数收盘。合成远期使用看涨、看跌均有成交的最近最多五档行权价，
      各按 K + e<sup>rT</sup> ×（看涨结算价 − 看跌结算价）估算后取中位数。日终估值采用不同采价时段。
      ${comparison.strikes?.length ? '本次取样 '+comparison.strikes.map(k=>format(k,2)).join('、')+' 点。' : '本次缺少可用报价或有效剩余期限。'}</p></details>`;
  }

  function render(chain) {
    if (!chain?.rows?.length) return '';
    const rows = chain.rows;
    const items = [['成交量', 'volume'], ['持仓量', 'open_interest']].map(([label, field]) => {
      const r = ratio(rows, field);
      return `<tr><th scope="row">${label}</th><td>${format(r.call,0)}</td><td>${format(r.put,0)}</td><td>${format(r.value,3)}</td></tr>`;
    }).join('');
    return `<details class="io-profile"><summary>波动率曲线与看跌看涨比</summary><div class="io-profile-body">
      <div><h3>各行权价隐含波动率</h3><div class="io-profile-legend"><span>看涨</span><span>看跌</span><small>虚线为标的收盘</small></div>${smile(rows,chain.spot)}</div>
      <div><h3>全月合约活跃度</h3><table><thead><tr><th>指标</th><th>看涨（手）</th><th>看跌（手）</th><th>看跌 / 看涨</th></tr></thead><tbody>${items}</tbody></table>
      <p class="small muted">按本月全部已挂牌合约汇总。分母为零或数据不全时，比值留空。</p></div></div></details>` + futureComparison(chain);
  }
  window.WorkbenchOptionProfile = {render};
})();
