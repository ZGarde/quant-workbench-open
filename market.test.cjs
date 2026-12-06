'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {parse,flows,payoff}=require('./market.js');
const example=name=>fs.readFileSync(path.join(__dirname,'examples',name),'utf8');
const head='date,symbol,open,close,sector,net_flow\n';
test('prices are cents, consistent dates and stable universe order; missing flows remain unknown',()=>{
  const ds=parse(head+'2026-01-05,B,10.02,10.03,"行业,材料",-200\n2026-01-05,A,12,12.93,制造,\n');
  assert.deepEqual(ds.market.symbols,['A','B']);
  assert.deepEqual(ds.market.bars,[[{open:1200,close:1293},{open:1002,close:1003}]]);
  assert.deepEqual(flows(ds.rows,'2026-01-05'),{count:2,known:1,groups:[['行业,材料',-200]]});
});
test('duplicate, malformed and incomplete data are refused',()=>{
  for(const text of [
    head+'2026-02-30,A,1,1,,',
    head+'2026-01-05,A,1.009,1,,',
    head+'2026-01-05,A,1,-1,,',
    head+'2026-01-05,A,1,1,,\n2026-01-05,A,1,1,,',
    head+'2026-01-05,A,1,1,,\n2026-01-05,B,2,2,,\n2026-01-06,A,1,1,,',
    head+'2026-01-05,A,NaN,1,,',
    head+'2026-01-05,A,1,1,,"900',
    'date,open,close,close\n2025-01-01,1,1,1'
  ])assert.throws(()=>parse(text));
});
test('samples parse, manual append retains source identity and prefix',()=>{
  for(const kind of ['stocks','ticks','commodities','options'])assert.equal(parse(example(kind+'.csv')).kind,kind);
  const origin='upload:stocks.csv',a=parse(example('stocks.csv'),origin),b=parse(example('stock-append/stocks.csv'),origin);
  assert.equal(a.market.sourceId,b.market.sourceId);assert.notEqual(a.market.version,b.market.version);
  assert.equal(b.market.dates.length,a.market.dates.length+10);
  assert.deepEqual(b.market.dates.slice(0,a.market.dates.length),a.market.dates);
  assert.deepEqual(b.market.bars.slice(0,a.market.bars.length),a.market.bars);
  assert.notEqual(parse(example('stocks.csv'),'feed:stocks.csv').market.sourceId,a.market.sourceId);
});
test('tick timestamps are standardized across time zones',()=>{
  const csv='time,symbol,last,previous_close\n',a='2026-01-06T10:02:03+08:00,X,10,9';
  assert.equal(parse(csv+a).rows[0].time,'2026-01-06T02:02:03.000Z');
  assert.throws(()=>parse(csv+a+'\n2026-01-06T02:02:03Z,X,10,9'),/重复/);
  assert.throws(()=>parse(csv+a.replace('+08:00','')),/时区/);
});
test('sample tick baseline agrees with the previous daily close',()=>{
  const stocks=parse(example('stocks.csv')).rows,ticks=parse(example('ticks.csv')).rows;
  for(const tick of ticks){
    const prior=stocks.filter(r=>r.symbol===tick.symbol && r.date<tick.time.slice(0,10)).at(-1);
    assert.equal(prior.close,Math.round(tick.previous_close*100));
  }
});
test('expiry payoff uses premiums, multipliers, side, and identical settlement terms',()=>{
  const a=parse(example('options.csv')).rows,call=a.find(r=>r.type==='C'),put=a.find(r=>r.type==='P'&&r.strike===call.strike&&r.date===call.date);
  const legs=[{row:call,quantity:1},{row:put,quantity:-1}];
  assert.ok(Math.abs(payoff(legs,4110)-((4110-call.strike)-call.premium+put.premium)*call.multiplier)<1e-8);
  assert.throws(()=>payoff([{row:call,quantity:0.5}],4110));
  assert.throws(()=>payoff([...legs,{row:{...call,expiry:'2027-09-19'},quantity:1}],4110));
  assert.throws(()=>payoff(legs,-5));
});
test('denominators and option terms remain consistent',()=>{
  const c='date,chain,stage,symbol,name,close,unit\n2026-01-05,steel,raw,A,M,12,EUR\n2026-01-06,steel,raw,A,M,13,USD';
  const o='date,underlying,symbol,expiry,type,strike,premium,spot,multiplier\n2026-01-05,X,X-C,2026-03-01,C,5,1,6,100\n2026-01-06,X,X-C,2026-03-01,C,6,1,6,100';
  assert.throws(()=>parse(c),/单位/);assert.throws(()=>parse(o),/条款/);
});
