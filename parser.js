'use strict';

(() => {
  const defaults = Object.freeze({ cash: 100000, lookback: 20, topN: 5, intervalWeeks: 1 });
  const fields = {
    cash: ['初始资金', 1000, 10000000],
    lookback: ['回看交易日', 5, 60],
    topN: ['持股只数', 1, 8],
    intervalWeeks: ['调仓间隔（周）', 1, 4],
  };

  function validate(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) ||
        Reflect.ownKeys(value).some(key => key !== 'rule' && !Object.hasOwn(fields,key)) ||
        Object.keys(fields).some(key => !Object.hasOwn(value, key))) {
      throw Error('策略需要 cash、lookback、topN、intervalWeeks，可选 rule。');
    }
    const checked = {};
    for (const [key, [label, min, max]] of Object.entries(fields)) {
      const number = value[key];
      if (!Number.isInteger(number) || number < min || number > max) {
        throw Error(`${label}必须为 ${min} 至 ${max} 范围内的整数${key === 'cash' ? '（元）' : ''}。`);
      }
      checked[key] = number;
    }
    if (Object.hasOwn(value,'rule')) {
      const kit = globalThis.StrategyKit || (typeof require === 'function' && require('./strategy-kit.js'));
      if (!kit) throw Error('策略扩展未加载。');
      checked.rule = kit.validate(value.rule);
    }
    return checked;
  }

  const digits = '零一二三四五六七八九';
  const powers = { 十: 10, 百: 100, 千: 1000 };
  const numberPattern = '(?:[0-9]+(?:\\.[0-9]+)?万?|[零〇一二两三四五六七八九十百千万]+)';

  // Canonical spelling lets us reject ambiguous abbreviations such as 一万五.
  function spellSmall(value) {
    let result = '', gap = false;
    for (const [power, suffix] of [[1000, '千'], [100, '百'], [10, '十'], [1, '']]) {
      const n = Math.floor(value / power) % 10;
      if (!n) { if (result) gap = true; continue; }
      if (gap) result += '零';
      result += digits[n] + suffix;
      gap = false;
    }
    return result || '零';
  }

  function number(text) {
    if (/^[0-9]/.test(text)) {
      const places = text.endsWith('万') ? 4 : 0;
      const [whole, fraction = ''] = text.replace(/万$/, '').split('.');
      if (/[1-9]/.test(fraction.slice(places))) throw Error(`「${text}」换算后必须为整数。`);
      return Number(whole + fraction.padEnd(places, '0').slice(0, places));
    }
    const normalized = text.replaceAll('两', '二').replaceAll('〇', '零');
    const groups = normalized.split('万');
    const small = group => {
      let total = 0, digit = 0;
      for (const c of group) {
        if (Object.hasOwn(powers, c)) { total += (digit || 1) * powers[c]; digit = 0; }
        else digit = digits.indexOf(c);
      }
      return total + digit;
    };
    if (groups.length > 2 || !groups[0]) throw Error(`请把「${text}」改写成阿拉伯数字。`);
    const high = groups.length === 2 ? small(groups[0]) : 0;
    const low = small(groups.at(-1));
    const canonical = high ? spellSmall(high) + '万' +
      (low ? (low < 1000 ? '零' : '') + spellSmall(low) : '') : spellSmall(low);
    if (canonical !== normalized && canonical.replace(/^一十/, '十') !== normalized) {
      throw Error(`「${text}」有歧义，请用阿拉伯数字填写。`);
    }
    return high * 10000 + low;
  }

  const n = `(${numberPattern})`;
  const week = `每(?:隔)?(?:${n}(?:个)?)?周`;
  const scope = '(?:虚构|模拟)?(?:沪深)?主板(?:股|股票)';
  const security = `(?:${scope}|(?:虚构|模拟)?股票)`;
  const after = '(?:调仓|换仓|重新选股)?';
  const exact = body => new RegExp(`^(?:${body})$`, 'u');
  const replaceWeek = exact(`(?:把|将)?${week}${after}(?:改成|改为|调整为)${week}${after}`);
  const replaceQuantity = [
    ['cash', exact(`(?:把|将)?(?:初始资金|本金)(?:从|由)?${n}元?(?:改成|改为|调整为)${n}元?`)],
    ['lookback', exact(`(?:把|将)?(?:回看窗口|回看期|回看)(?:从|由)?${n}(?:个)?交易日(?:改成|改为|调整为)${n}(?:个)?交易日`)],
    ['topN', exact(`(?:把|将)?(?:持股数量|持股数|持股)(?:从|由)?${n}只(?:改成|改为|调整为)${n}只`)],
  ];
  const cash = exact(`(?:用|本金(?:为)?|初始资金(?:为)?|以)${n}(?:元)?(?:作为本金)?`);
  const interval = exact(`${week}${after}`);
  const ranking = exact(`(?:${week})?(?:选|选择|选出|买入)(?:过去|近|最近)${n}(?:个)?交易日(?:内)?(?:累计)?涨幅(?:最高的?|排名前|前)${n}只(?:${security})?`);
  const timing = exact('(?:按|在)?(?:下一个|下一|次一)交易日(?:的)?开盘(?:价)?买入');
  const top = exact(`(?:持股数(?:量)?(?:为)?|持有)${n}只(?:${security})?`);
  const lookback = exact(`(?:回看(?:窗口|期)?(?:为)?)${n}(?:个)?交易日`);

  function parse(text, base = defaults) {
    const rule = validate(base);
    if (typeof text !== 'string' || text.length > 2000) throw Error('请输入 1 至 2000 字的策略描述。');
    const normalized = text.normalize('NFKC');
    if (/[0-9][ \t]+[0-9]/.test(normalized)) throw Error('一个数值中间请勿留空格。');
    const pieces = normalized.replace(/[ \t]+/g, '').split(/[,;。\r\n]+/).filter(Boolean);
    const touched = new Set();
    let execution = false;
    const assign = (key, value, previous) => {
      if (touched.has(key)) throw Error(`一条指令中请只设置一次「${fields[key][0]}」。`);
      if (previous !== undefined && previous !== rule[key]) {
        throw Error(`当前${fields[key][0]}为 ${rule[key]}，与指令中的原值 ${previous} 不一致。`);
      }
      rule[key] = value;
      touched.add(key);
    };
    for (const piece of pieces) {
      if (piece === '其他条件不变' || piece === '其余条件不变') continue;
      let m = replaceWeek.exec(piece);
      if (m) { assign('intervalWeeks', number(m[2] ?? '一'), number(m[1] ?? '一')); continue; }
      const replacement = replaceQuantity.find(([, pattern]) => pattern.test(piece));
      if (replacement) {
        m = replacement[1].exec(piece);
        if (replacement[0] === 'lookback' && rule.rule) throw Error('自定义策略的各个窗口请在规则提案中分别设置。');
        assign(replacement[0], number(m[2]), number(m[1]));
        continue;
      }
      if ((m = cash.exec(piece))) { assign('cash', number(m[1])); continue; }
      if ((m = interval.exec(piece))) { assign('intervalWeeks', number(m[1] ?? '一')); continue; }
      if ((m = ranking.exec(piece))) {
        delete rule.rule;
        if (piece.startsWith('每')) assign('intervalWeeks', number(m[1] ?? '一'));
        assign('lookback', number(m[2]));
        assign('topN', number(m[3]));
        continue;
      }
      if ((m = top.exec(piece))) { assign('topN', number(m[1])); continue; }
      if ((m = lookback.exec(piece))) {
        if (rule.rule) throw Error('自定义策略的各个窗口请在规则提案中分别设置。');
        assign('lookback', number(m[1])); continue;
      }
      if (timing.test(piece)) { execution = true; continue; }
      throw Error(`暂不支持「${piece.slice(0, 90)}」。请使用示例中的初始资金、调仓周期、回看交易日或持股只数。`);
    }
    if (!touched.size && !execution) throw Error('请填写具体策略条件，例如“每两周调仓”。');
    return validate(rule);
  }

  const api = Object.freeze({ defaults, parse, validate });
  globalThis.PreviewRules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
