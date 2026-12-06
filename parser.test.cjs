'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { defaults, parse, validate } = require('./parser.js');

test('完整示例可创建规则，改写只修改已有版本中的调仓间隔', () => {
  const initial = parse('用十万元，每周选过去二十个交易日涨幅最高的五只沪深主板股票，按下一交易日开盘买入。');
  assert.deepEqual(initial, defaults);
  const revised = parse('把每周调仓改成每两周，其他条件不变。', initial);
  assert.deepEqual(revised, { ...defaults, intervalWeeks: 2 });
  assert.deepEqual(initial, defaults);
  assert.throws(() => parse('把每周调仓改成每两周，其他条件不变。', revised), /原值/);
});

test('阿拉伯和中文金额、名次、频率、窗口均实际写入', () => {
  assert.deepEqual(parse('初始资金 2.5 万元，每四周调仓，选最近５个交易日涨幅排名前８只虚构主板股'), {
    cash: 25000, intervalWeeks: 4, lookback: 5, topN: 8,
  });
  assert.deepEqual(parse('本金为一千零一元；每两周选择过去六十个交易日累计涨幅前三只股票'), {
    cash: 1001, intervalWeeks: 2, lookback: 60, topN: 3,
  });
  assert.equal(parse('用一千万元').cash, 10000000);
  assert.equal(parse('用十一万零五元').cash, 110005);
  assert.equal(parse('用2.51万元').cash, 25100);
  assert.throws(() => parse('用1000.25元'), /整数/);
  assert.throws(() => parse('用一万五元'), /歧义/);
});

test('每个直接修改和带原值的修改均保留其余三个规则', () => {
  assert.equal(parse('把本金从十万元改为二十万元').cash, 200000);
  assert.equal(parse('把持股数从五只改为两只').topN, 2);
  assert.equal(parse('将回看窗口从二十个交易日改成六十个交易日').lookback, 60);
  assert.equal(parse('回看期为十个交易日').lookback, 10);
  assert.equal(parse('持有七只').topN, 7);
  for (const bad of ['把本金从两万元改为十万元', '持股从两只改成五只', '回看从五个交易日改为十个交易日']) {
    assert.throws(() => parse(bad), /原值/);
  }
});

test('超出能力的条件不得退化成类似规则，失败不改动已有版本', () => {
  for (const text of [
    '每周调仓，加上5%止损', '每周调仓，纳入科创板', '每周选过去20个交易日跌幅最高的5只股票',
    '每周选过去20个交易日涨幅最低的5只股票', '每周选过去20个交易日涨幅最高的5只沪深主板股票且排除银行',
    '用10万元，当日收盘买入', '每周选过去20个交易日涨幅最高的5只美股', '每周调仓，改为做空',
    '', '其余条件不变', '每周调仓，每两周调仓', '每10天调仓', '持有2.5只',
    '买入10万股', '用1e5元', '用-100000元', '用1 2万元',
  ]) {
    const original = { ...defaults };
    assert.throws(() => parse(text, original), undefined, text);
    assert.deepEqual(original, defaults);
  }
});

test('验证封闭字段、类型及上下限', () => {
  const bounds = { cash: [1000, 10000000], lookback: [5, 60], topN: [1, 8], intervalWeeks: [1, 4] };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    for (const n of [min, max]) assert.equal(validate({ ...defaults, [key]: n })[key], n);
    for (const n of [min - 1, max + 1, null, String(min), NaN, Infinity, false]) {
      assert.throws(() => validate({ ...defaults, [key]: n }));
    }
    assert.throws(() => validate({ ...defaults, [key]: min + 0.5 }));
  }
  for (const value of [null, [], {}, { ...defaults, extra: 0 }, { ...defaults, [Symbol('x')]: 0 }]) {
    assert.throws(() => validate(value));
  }
  assert.throws(() => parse('用10万元', { cash: 3000 }));
});

test('普通浏览器脚本和 CommonJS 暴露相同接口', () => {
  const world = {};
  vm.runInNewContext(readFileSync(join(__dirname, 'parser.js'), 'utf8'), world);
  assert.equal(world.PreviewRules.parse('每三周调仓').intervalWeeks, 3);
  assert.equal(globalThis.PreviewRules.parse, parse);
});
