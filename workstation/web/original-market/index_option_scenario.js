/* CFFEX IO, HO and MO single-expiry cash settlement, in CNY before fees. */
(() => {
  'use strict';
  const multiplier = 100;

  function finite(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw Error('请输入有限数值');
    return value;
  }

  function parseLeg(leg) {
    if (!leg || !['C', 'P'].includes(leg.kind)) throw Error('每条腿须选择看涨 C 或看跌 P');
    const strike = finite(leg.strike);
    const premium = finite(leg.premium);
    const quantity = finite(leg.quantity);
    if (strike <= 0 || premium < 0 || !Number.isSafeInteger(quantity) || quantity === 0) {
      throw Error('行权价须为正数，权利金须非负，手数须为非零整数');
    }
    return {sign: leg.kind === 'C' ? 1 : -1, strike, premium, quantity};
  }

  function zeroCrossings(knots, values, tailSlope) {
    const roots = new Set();
    const ranges = [];
    function addRange(low, high) {
      const previous = ranges.at(-1);
      if (previous && previous.high === low) previous.high = high;
      else ranges.push({low, high});
    }
    for (let i = 0; i < knots.length; i++) {
      const x = knots[i], y = values[i];
      if (y === 0) roots.add(x);
      if (i === knots.length - 1) {
        if (tailSlope === 0 && y === 0) addRange(x, null);
        if (tailSlope !== 0 && y / tailSlope < 0) roots.add(finite(x - y / tailSlope));
      } else {
        const next = values[i + 1];
        if (y === 0 && next === 0) addRange(x, knots[i + 1]);
        if (Math.sign(y) * Math.sign(next) < 0) {
          roots.add(finite(x - y / (next - y) * (knots[i + 1] - x)));
        }
      }
    }
    const isolated = [...roots].filter(x => !ranges.some(r => r.low <= x && (r.high === null || x <= r.high)));
    return {breakevens: isolated.sort((a, b) => a - b), breakeven_ranges: ranges};
  }

  function expandedGrid(grid, crossings) {
    const points = new Set(grid);
    const low = Math.min(...grid), high = Math.max(...grid);
    const boundaries = crossings.breakeven_ranges.flatMap(range =>
      [range.low, range.high].filter(x => Number.isFinite(x) && x > 0));
    for (const x of [...crossings.breakevens, ...boundaries]) {
      points.add(x);
      const margin = Math.max((high - low) * 0.03, x * 0.01);
      if (x <= low) points.add(Math.max(0, x - margin));
      if (x >= high && Number.isFinite(x + margin)) points.add(x + margin);
    }
    return [...points].sort((a, b) => a - b);
  }

  function expiryScenario({legs, settlement_prices: grid, expand_breakevens: expand = false}) {
    if (!Array.isArray(legs) || !legs.length || legs.length > 20) throw Error('组合腿数应为 1 至 20');
    if (!Array.isArray(grid) || !grid.length || grid.length > 501) throw Error('结算价情景数应为 1 至 501');
    const contracts = legs.map(parseLeg);
    const debit = finite(contracts.reduce((v, leg) => v + leg.quantity * leg.premium, 0));

    function knotPnl(price) {
      let value = 0, size = 0;
      for (const {sign, strike, premium, quantity} of contracts) {
        const intrinsic = Math.max(sign * (price - strike), 0);
        value += quantity * (intrinsic - premium);
        size += Math.abs(quantity) * (intrinsic + premium);
      }
      const result = finite(value * multiplier);
      // Remove cancellation noise only at floating-point precision.
      return Math.abs(value) <= Number.EPSILON * contracts.length * size ? 0 : result;
    }

    // The payoff is linear between 0, successive strikes, and the positive tail.
    // These extrema remain valid even if all requested chart points fall on one side.
    const knots = [...new Set([0, ...contracts.map(leg => leg.strike)])].sort((a, b) => a - b);
    const values = knots.map(knotPnl);
    const tailSlope = multiplier * contracts.reduce((v, leg) => v + (leg.sign === 1 ? leg.quantity : 0), 0);
    const last = knots.length - 1;
    const crossings = zeroCrossings(knots, values, tailSlope);
    for (const price of grid) {
      if (finite(price) < 0) throw Error('到期结算价须为非负数');
    }
    function pnl(price) {
      if (crossings.breakevens.includes(price)) return 0;
      // A vertical spread retains its full bounded payoff even when the
      // settlement is so large that individual call intrinsic values round alike.
      if (price >= knots[last]) return finite(values[last] + (price - knots[last]) * tailSlope);
      const i = knots.findIndex(x => x >= price);
      if (knots[i] === price) return values[i];
      if (values[i - 1] === values[i]) return values[i];
      const weight = (price - knots[i - 1]) / (knots[i] - knots[i - 1]);
      return finite((1 - weight) * values[i - 1] + weight * values[i]);
    }
    const prices = expand ? expandedGrid(grid, crossings) : grid;
    return {
      multiplier,
      net_premium_cny: finite(debit * multiplier),
      rows: prices.map(settlement_price => ({settlement_price, pnl_cny: pnl(settlement_price)})),
      ...crossings,
      max_profit_cny: tailSlope > 0 ? null : Math.max(0, ...values),
      max_loss_cny: tailSlope < 0 ? null : Math.max(0, -Math.min(...values)),
    };
  }

  if (typeof window !== 'undefined') window.WorkbenchIndexOptionScenario = expiryScenario;
  if (typeof module !== 'undefined' && module.exports) module.exports = expiryScenario;
})();
