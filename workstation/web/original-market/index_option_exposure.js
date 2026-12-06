/* Mark-date sensitivity of a same-series portfolio, using the chain's model marks. */
(() => {
  'use strict';
  const multiplier = 100;
  const fields = [
    ['delta', 'Delta', '元 / 指数点'], ['gamma', 'Gamma', '元 / 指数点²'],
    ['vega', 'Vega', '元 / 波动率百分点'], ['theta', 'Theta', '元 / 自然日'],
  ];
  const format = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 4});

  function aggregate(chain, context, legs) {
    const output = Object.fromEntries(fields.map(([name]) => [name, {value: null, covered: 0}]));
    const sameSeries = chain?.status === 'ok' && context && context.product === chain.product
      && context.month === chain.month && context.trade_date && context.trade_date === chain.trade_date;
    if (!sameSeries || !Array.isArray(chain.rows)) return output;
    const strikes = new Map(chain.rows.map(row => [row.strike, row]));
    for (const leg of legs) {
      if (!leg || ![-1, 1].includes(leg.direction) || !Number.isSafeInteger(leg.lots) || leg.lots <= 0) continue;
      const row = strikes.get(leg.strike);
      const quote = leg.kind === 'C' ? row?.call : leg.kind === 'P' ? row?.put : null;
      if (!quote || (leg.symbol && leg.symbol !== quote.symbol) || quote.analytics?.status !== 'ok') continue;
      const quantity = leg.direction * leg.lots * multiplier;
      for (const [name] of fields) {
        const unit = quote.analytics[name];
        if (!Number.isFinite(unit)) continue;
        const item = output[name];
        const total = (item.value ?? 0) + quantity * unit;
        if (!Number.isFinite(total)) continue;
        item.value = total;
        item.covered++;
      }
    }
    for (const item of Object.values(output)) {
      if (item.covered < legs.length) item.value = null;
    }
    return output;
  }

  function render(chain, context, legs) {
    if (!legs.length) return '';
    const values = aggregate(chain, context, legs);
    const cards = fields.map(([name, label, unit]) => {
      const {value, covered} = values[name];
      return '<div><span>' + label + '（' + unit + '）</span><strong>'
        + (Number.isFinite(value) ? format.format(value) : '—') + '</strong><small>覆盖 '
        + covered + ' / ' + legs.length + ' 腿</small></div>';
    }).join('');
    return '<details class="io-manual"><summary>组合估值日敏感度</summary><div class="io-result-metrics">'
      + cards + '</div><p class="io-help">使用所选交易日同月份、同行权价合约的模型估值，按买卖方向、手数和每点 100 元汇总。'
      + '自填入场权利金仅用于盈亏。任一腿缺少该项估值时，组合该项显示为 —。</p></details>';
  }

  if (typeof window !== 'undefined') window.WorkbenchIndexOptionExposure = {render};
  if (typeof module !== 'undefined' && module.exports) module.exports = {aggregate, render};
})();
