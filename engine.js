(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PreviewEngine = factory();
})(globalThis, function () {
  "use strict";

  const defaults = Object.freeze({ cash: 100000, lookback: 20, topN: 5, intervalWeeks: 1 });
  const assumptions = Object.freeze([
    "在新交易周首次开盘时使用上一交易日收盘信号，按收盘净值和价格计算整手目标。每手 100 股，先卖后买，资金不足时按排名减少买入手数。",
    "成交价为开盘价加买入滑点或减卖出滑点，四舍五入到分。佣金、过户费、卖出印花税分别按成交金额计算并取整到分。各日期沿用本次设置的固定费率。",
    "假设流动性充足，未模拟停牌、涨跌停队列、股息与利息。使用未复权、同一计价口径的输入。期末持仓按最后收盘价计价。",
    "基准是同一股票池的每日等权组合，以收盘价涨跌幅复合计算，不扣费用。",
  ]);
  const defaultCosts = Object.freeze({commissionBps:3, minCommission:5, transferBps:0.1, stampBps:5, slippageBps:0});
  const dayMillis = 86400000;
  const symbols = Array.from({ length: 8 }, (_, i) => (i < 4 ? "SIM-SH-" : "SIM-SZ-") + String(i % 4 + 1).padStart(2, "0"));

  function simulatedDays() {
    const dates = [];
    for (let day = Date.UTC(2024, 6, 1); day <= Date.UTC(2025, 11, 31); day += dayMillis) {
      const d = new Date(day);
      if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) dates.push(d.toISOString().slice(0, 10));
    }
    return dates;
  }

  function makeMarket() {
    const dates = simulatedDays();
    let randomState = 0xa537823b;
    function noise() {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      return randomState / 4294967296 - 0.5;
    }
    const previous = [880, 1570, 2350, 3860, 1220, 2850, 4760, 7100];
    const bars = dates.map((_, t) => {
      const common = 0.00015 + 0.0023 * Math.sin(t / 23) + 0.014 * noise();
      return previous.map((prior, i) => {
        const open = Math.max(1, Math.round(prior * (1 + 0.008 * noise())));
        const close = Math.max(1, Math.round(open * (1 + common + 0.004 * Math.sin(t / 12 + i) + 0.023 * noise())));
        previous[i] = close;
        return { open, close };
      });
    });
    return { dates, bars, symbols: symbols.slice(), startIndex: dates.indexOf("2025-01-03"), label:"合成演示行情" };
  }

  const market = makeMarket();

  function options(input) {
    if (input === null || typeof input !== "object" || Array.isArray(input)) throw new TypeError("策略参数必须是对象。");
    for (const key of Object.keys(input)) {
      if (key !== "rule" && !Object.hasOwn(defaults, key)) throw new RangeError("不支持的策略字段：" + key);
    }
    const cfg = Object.assign({}, defaults, input);
    if (!Number.isInteger(cfg.cash) || cfg.cash < 1000 || cfg.cash > 10000000) throw new RangeError("本金须为 1,000 至 10,000,000 之间的整数元。");
    for (const [key, min, max] of [["lookback", 5, 60], ["topN", 1, 8], ["intervalWeeks", 1, 4]]) {
      if (!Number.isInteger(cfg[key]) || cfg[key] < min || cfg[key] > max) throw new RangeError(key + " 须为 " + min + " 至 " + max + " 的整数。");
    }
    return cfg;
  }

  function validateCosts(input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("交易费用须为对象。");
    const costs = {...defaultCosts};
    for (const [key, value] of Object.entries(input)) {
      if (!Object.hasOwn(costs, key)) throw new RangeError("未知费用字段：" + key);
      const limit = key === "minCommission" ? 10000 : 1000;
      if (!Number.isFinite(value) || value < 0 || value > limit) throw new RangeError("费用须在 0 至 " + limit + " 之间：" + key);
      if (key === "minCommission" && Math.abs(value * 100 - Math.round(value * 100)) > 1e-8) throw new RangeError("最低佣金最多保留两位小数。");
      costs[key] = value;
    }
    return costs;
  }

  // All ledger quantities are shares and all monetary calculations use cents.
  function orderFee(value, sell, costs) {
    const commission = Math.max(Math.round(costs.minCommission * 100), Math.round(value * costs.commissionBps / 10000));
    const transfer = Math.round(value * costs.transferBps / 10000);
    const stamp = sell ? Math.round(value * costs.stampBps / 10000) : 0;
    return {commission, transfer, stamp, total: commission + transfer + stamp};
  }

  function maxAffordable(wanted, price, cash, costs) {
    let low = 0, high = Math.min(wanted / 100, Math.floor(cash / (100 * price)));
    while (low < high) {
      const mid = Math.ceil((low + high)/2), value = mid * 100 * price;
      if (value + orderFee(value, false, costs).total <= cash) low = mid;
      else high = mid - 1;
    }
    return low * 100;
  }

  function validateMarket(market) {
    if (!market || !Array.isArray(market.symbols) || !market.symbols.length || market.symbols.some(s => typeof s !== "string" || !s.trim()) ||
        new Set(market.symbols).size !== market.symbols.length || !Array.isArray(market.dates) || !market.dates.length ||
        !Array.isArray(market.bars) || market.bars.length !== market.dates.length) throw new RangeError("行情需要股票代码、日期和每日开收盘价。");
    for (const [i, date] of market.dates.entries()) {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0,10) !== date || (i > 0 && date <= market.dates[i-1])) throw new RangeError("行情日期须有效且严格递增。");
      const bars = market.bars[i];
      if (!Array.isArray(bars) || bars.length !== market.symbols.length || bars.some(bar =>
        !bar || !Number.isSafeInteger(bar.open) || !Number.isSafeInteger(bar.close) || bar.open < 1 || bar.close < 1)) {
        throw new RangeError("每只股票须有正整数分计价的开收盘数据。");
      }
    }
    if (!Number.isInteger(market.startIndex ?? 0) || (market.startIndex ?? 0) < 0 || (market.startIndex ?? 0) >= market.dates.length) throw new RangeError("回测起点超出行情覆盖。");
  }

  const weekNumber = date => Math.floor((Date.parse(date) / dayMillis + 3) / 7);

  function defaultRange(inputMarket = null) {
    const data = inputMarket ?? market;
    return {start:data.dates[data.startIndex ?? 0], end:data.dates.at(-1)};
  }

  function resolveRange(data, range) {
    if (!range) return [data.startIndex ?? 0, data.dates.length - 1];
    const {start,end}=range;
    for (const date of [start,end]) {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0,10) !== date) throw new RangeError("请填写有效的回测起止日期。");
    }
    if (start>end || start<data.dates[0] || end>data.dates.at(-1)) throw new RangeError("回测起止日期须按先后排列，且在行情覆盖范围内。");
    const first=data.dates.findIndex(d=>d>=start), last=data.dates.findLastIndex(d=>d<=end);
    if (first<0 || last<first) throw new RangeError("所选区间没有可用行情。");
    return [first,last];
  }

  function run(input = {}, costInput = {}, inputMarket = null, range = null) {
    const { cash: capital, lookback, topN, intervalWeeks, rule:rawRule } = options(input);
    const costs = validateCosts(costInput);
    const data = inputMarket ?? market;
    validateMarket(data);
    const stocks = data.symbols, [start,end] = resolveRange(data,range);
    const kit = rawRule === undefined ? null : (typeof module === "object" && module.exports ? require("./strategy-kit.js") : globalThis.StrategyKit);
    if (rawRule !== undefined && !kit) throw new Error("规则扩展模块未加载。");
    const rule = kit ? kit.validate(rawRule) : null;
    const initial = Math.round(capital * 100);
    let cash = initial, peak = initial, maxDrawdownPct = 0, fees = 0, turnover = 0, benchmarkCents = initial;
    let slippage = 0, nextWeek = null;
    const owned = stocks.map(() => 0);
    const trades = [], skips = [], dates = [], nav = [], benchmark = [];
    const mark = (row) => cash + owned.reduce((sum, quantity, i) => sum + quantity * row[i].close, 0);

    function rebalance(t) {
      const d = t - 1;
      const decision = data.bars[d], past = data.bars[d - lookback];
      if (!kit && !past) return false;
      const budget = mark(decision);
      const ranking = kit ? kit.rank(rule, data, d) : stocks.map((_, i) => i)
        .sort((a,b) => decision[b].close/past[b].close - decision[a].close/past[a].close || a-b);
      const target = owned.map(() => 0);
      for (const i of ranking.slice(0, topN)) {
        target[i] = Math.floor(budget / (topN * decision[i].close * 100)) * 100;
      }
      function execute(i, rank, sell) {
        const symbol = stocks[i];
        const delta = target[i] - owned[i];
        const open = data.bars[t][i].open;
        const price = Math.max(1, Math.round(open * (1 + (sell ? -1 : 1) * costs.slippageBps / 10000)));
        const date = data.dates[t];
        if (!sell && rank <= topN && target[i] === 0) {
          skips.push({ date, symbol, reason: "收盘预算买不足一手，目标为零。" });
        }
        if ((sell && delta >= 0) || (!sell && delta <= 0)) return;
        const qty = sell ? -delta : maxAffordable(delta, price, cash, costs);
        if (!sell && qty < delta) {
          skips.push({ date, symbol, reason: "可用现金需覆盖开盘买价与费用，少买 " + (delta - qty) + " 股。" });
        }
        if (!qty) return;
        const value = qty * price, fee = orderFee(value, sell, costs);
        if (sell && cash + value < fee.total) {
          skips.push({date,symbol,reason:"卖出所得及账上现金不足以支付本笔费用。"});
          return;
        }
        owned[i] += sell ? -qty : qty;
        cash += (sell ? value : -value) - fee.total;
        fees += fee.total;
        slippage += qty * Math.abs(price - open);
        turnover += value;
        const decisionReason = sell
          ? (rank > topN ? "跌出前 " + topN + " 名，退出持仓。" : "仍在入选名单，按等权目标减仓。")
          : "位列前 " + topN + " 名，按等权目标买入。";
        trades.push({ date, signalDate: data.dates[d], symbol, side: sell ? "SELL" : "BUY",
          qty, open:open/100, price: price / 100, fee: fee.total / 100, commission:fee.commission/100, transfer:fee.transfer/100,
          stamp:fee.stamp/100, slippage:qty*Math.abs(price-open)/100,
          reason: (rank === Infinity ? "未通过筛选，" : (kit ? "自定义规则" : lookback + " 日涨幅") + "排名第 " + rank + "，") + decisionReason });
      }
      const ranks = new Map(ranking.map((i,n) => [i,n+1]));
      for (const [i,qty] of owned.entries()) if (qty > 0) execute(i, ranks.get(i) ?? Infinity, true);
      ranking.slice(0,topN).forEach((i,n) => execute(i,n+1,false));
      return true;
    }

    for (let t = start; t <= end; t++) {
      if (t > start) {
        const week = weekNumber(data.dates[t]);
        if (week !== weekNumber(data.dates[t-1]) && (nextWeek === null || week >= nextWeek) && rebalance(t)) nextWeek = week + intervalWeeks;
        const relative = data.bars[t].reduce((sum, bar, i) => sum + bar.close / data.bars[t - 1][i].close, 0) / stocks.length;
        benchmarkCents *= relative;
      }
      const marked = mark(data.bars[t]);
      peak = Math.max(peak, marked);
      maxDrawdownPct = Math.max(maxDrawdownPct, 100 * (peak - marked) / peak);
      dates.push(data.dates[t]);
      nav.push(marked / 100);
      benchmark.push(Math.round(benchmarkCents) / 100);
    }
    return { dates, nav, benchmark, returnPct: 100 * (nav[nav.length - 1] / (initial / 100) - 1),
      maxDrawdownPct, fees: fees / 100, slippage:slippage / 100, turnover: turnover / 100, finalCash:cash/100,
      positions:Object.fromEntries(stocks.map((s,i) => [s,owned[i]])), trades, skips };
  }

  // Copy the sample so inspecting it cannot alter future replay results.
  function sample() {
    return { symbols: symbols.slice(), dates: market.dates.slice(),
      bars: market.bars.map(row => row.map(bar => ({ open: bar.open / 100, close: bar.close / 100 }))) };
  }
  return Object.freeze({ defaults, defaultCosts, defaultRange, validateCosts, assumptions, run, sample, makeMarket });
});
