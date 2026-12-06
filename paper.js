/* Account NAV and executions are calculated by the same engine as strategy reports. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'), require('node:crypto').webcrypto);
  else root.PaperBook = factory(root.PreviewEngine, root.crypto);
})(globalThis, function (engine, crypto) {
  'use strict';
  const model = 'daily-open-paper/1';
  const copy = value => JSON.parse(JSON.stringify(value));
  const last = items => items[items.length - 1];

  function source(market) {
    return String(market.sourceId || market.label || 'builtin-demo');
  }

  async function historyHash(market, count) {
    // Only fields read by the execution engine bind the ledger. Volume or file
    // timestamps may legitimately change without affecting the observed prices.
    const observed = market.dates.slice(0, count).map((date, i) =>
      [date, market.bars[i].map(bar => [bar.open, bar.close])]);
    const bytes = new TextEncoder().encode(JSON.stringify([market.symbols, observed]));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }

  async function create(name, config, inputCosts, market, version = '') {
    const title = String(name ?? '').trim();
    if (!title || title.length > 60) throw Error('请填写 1 至 60 字的账户名。');
    const startIndex = market.dates.length - 1;
    const costs = engine.validateCosts(inputCosts);
    const result = engine.run(config, costs, {...market, startIndex});
    return {
      id: crypto.randomUUID(), name: title, model, revision: 1,
      createdAt: new Date().toISOString(), version: String(version),
      config: copy({...engine.defaults, ...config}), costs, sourceId: source(market),
      sourceLabel: market.label || '内置合成行情', symbols: market.symbols.slice(),
      inception: last(market.dates), startIndex, observedCount: market.dates.length,
      historyHash: await historyHash(market, market.dates.length), result,
    };
  }

  async function advance(account, market) {
    if (account.model !== model) throw Error('账本版本与当前撮合模型不同。');
    if (source(market) !== account.sourceId || JSON.stringify(market.symbols) !== JSON.stringify(account.symbols)) {
      throw Error('当前行情来源或股票池与开户记录不同。');
    }
    if (market.dates.length < account.observedCount || market.dates[account.startIndex] !== account.inception ||
        await historyHash(market, account.observedCount) !== account.historyHash) {
      throw Error('已观察的历史行情发生修订或截短，请补回原文件前缀再同步。');
    }
    if (market.dates.length === account.observedCount) return account;
    const result = engine.run(account.config, account.costs, {...market, startIndex:account.startIndex});
    // Protect observed days across changes to installed code as well as data.
    const previous = account.result;
    const through = last(previous.dates);
    for (const key of ['dates','nav','benchmark','trades','skips']) {
      const prefix = key === 'trades' || key === 'skips'
        ? result[key].filter(row => row.date <= through)
        : result[key].slice(0, previous.dates.length);
      if (JSON.stringify(prefix) !== JSON.stringify(previous[key])) throw Error('重新计算与原账本不一致，已停止续算。');
    }
    return {...account, revision: account.revision + 1, observedCount: market.dates.length,
      historyHash: await historyHash(market, market.dates.length), result};
  }

  function compare(accounts, from = '', until = '') {
    if (!accounts.length) return [];
    const indices = accounts.map(a => new Map(a.result.dates.map((date,i) => [date, i])));
    const common = accounts[0].result.dates.filter(date => (!from || date >= from) && (!until || date <= until) && indices.every(index => index.has(date)));
    return common.map(date => ({date, values: accounts.map((a,i) => {
      const base = a.result.nav[indices[i].get(common[0])];
      return base > 0 ? (a.result.nav[indices[i].get(date)] / base - 1) * 100 : null;
    })}));
  }
  return Object.freeze({create, advance, compare, source});
});
