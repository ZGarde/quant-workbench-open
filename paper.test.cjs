'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=require('./engine.js'), book=require('./paper.js');
const config={cash:100000,lookback:5,topN:2,intervalWeeks:1};
const costs={commissionBps:8,minCommission:7,stampBps:5,transferBps:0.2,slippageBps:30};
const data=engine.makeMarket(), friday=data.dates.indexOf('2025-01-03');
const feed=(end)=>({...data,sourceId:'local:stocks.csv',dates:data.dates.slice(0,end+1),bars:data.bars.slice(0,end+1)});
const last=arr=>arr[arr.length-1];
test('creation uses last observed close, starts empty, and locks the selected costs',async()=>{
  const account=await book.create('低频',config,costs,feed(friday),'V2');
  assert.deepEqual(account.result.dates,['2025-01-03']);
  assert.deepEqual(account.result.trades,[]);assert.equal(account.result.finalCash,config.cash);
  assert.deepEqual(account.costs,costs);assert.equal(account.inception,'2025-01-03');assert.equal(account.version,'V2');
  assert.strictEqual(await book.advance(account,feed(friday)),account);
});
test('later updates are idempotent after serialization, match same-period backtest and reconcile to the cent',async()=>{
  const first=await book.create('测试',config,costs,feed(friday));
  const monday=await book.advance(first,feed(friday+1));
  assert.ok(monday.result.trades.length); assert(monday.result.trades.every(t=>t.signalDate==='2025-01-03' && t.date==='2025-01-06'));
  const saved=JSON.parse(JSON.stringify(monday)); assert.strictEqual(await book.advance(saved,feed(friday+1)),saved);
  const market=feed(friday+36), current=await book.advance(saved,market);
  assert.deepEqual(current.result,engine.run(config,costs,{...market,startIndex:friday}));
  const batch=await book.advance(first,market); assert.deepEqual(batch.result,current.result);
  const positions=new Map(); let cash=config.cash*100, fees=0;
  for(const trade of current.result.trades) {
    assert.ok(trade.signalDate<trade.date);const q=(trade.side==='BUY'?1:-1)*trade.qty, f=Math.round(trade.fee*100);
    cash-=q*Math.round(trade.price*100)+f; fees+=f; positions.set(trade.symbol,(positions.get(trade.symbol)||0)+q);
    assert.ok(cash>=0 && positions.get(trade.symbol)>=0);
  }
  assert.equal(fees,Math.round(current.result.fees*100));assert.equal(cash,Math.round(current.result.finalCash*100));
  let nav=cash;
  for (const [symbol,qty] of positions) {nav+=qty*last(market.bars)[market.symbols.indexOf(symbol)].close; assert.equal(current.result.positions[symbol],qty);}
  assert.equal(nav,Math.round(last(current.result.nav)*100));
});
test('updated old prices, different sources, and stale prefixes never replace a stored ledger',async()=>{
  const account=await book.create('测试',config,costs,feed(friday)), market=structuredClone(feed(friday+4));
  const baseline=JSON.stringify(account);
  await assert.rejects(book.advance(account,{...market,sourceId:'local:another.csv'}),/行情来源/);
  await assert.rejects(book.advance(account,feed(friday-1)),/历史行情/);
  market.bars[friday-5][0].close++;await assert.rejects(book.advance(account,market),/历史行情/);
  assert.equal(baseline,JSON.stringify(account));
});
test('if a different execution result would overwrite past dates, advancement is rejected',async()=>{
  const a=await book.create('测试',config,costs,feed(friday));const progressed=await book.advance(a,feed(friday+1));
  progressed.result.trades[0].fee+=1;
  await assert.rejects(book.advance(progressed,feed(friday+2)),/原账本不一致/);
});
test('comparison rebases using common dates and supports different initial capital',()=>{
  const a={result:{dates:['2025-02-10','2025-02-11','2025-02-12','2025-02-13'],nav:[90,100,140,150]}},
    b={result:{dates:['2025-02-11','2025-02-13'],nav:[10000,8000]}};
  const rows=book.compare([a,b]);assert.deepEqual(rows.map(row=>row.date),['2025-02-11','2025-02-13']);
  assert.deepEqual(rows[0].values,[0,0]);assert.equal(rows[1].values[0],50);assert(Math.abs(rows[1].values[1]+20)<1e-9);
  assert.deepEqual(book.compare([a,b],'2025-02-12','2025-02-13'),[{date:'2025-02-13',values:[0,0]}]);
  assert.deepEqual(book.compare([]),[]);
});
