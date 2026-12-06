"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("./engine.js");

test("offline browser entry and Node entry return identical results", () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "engine.js"), "utf8"), context);
  assert.equal(JSON.stringify(context.PreviewEngine.run()), JSON.stringify(engine.run(engine.defaults)));
  const snapshot = engine.sample();
  snapshot.bars[0][0].open = 0;
  assert.ok(engine.sample().bars[0][0].open > 0);
});

for (const settings of [
  engine.defaults,
  { cash: 1000, lookback: 5, topN: 8, intervalWeeks: 4 },
  { cash: 10000000, lookback: 60, topN: 1, intervalWeeks: 2 },
  { cash: 25001, lookback: 15, topN: 3, intervalWeeks: 3 },
]) {
  test("independent cash, shares, fees, dates, rank and benchmark for " + JSON.stringify(settings), () => {
    const result = engine.run(settings), market = engine.sample();
    const initial = Math.round(settings.cash * 100);
    const start = market.dates.indexOf(result.dates[0]);
    assert.equal(result.dates[0], "2025-01-03");
    assert.equal(result.dates.at(-1), "2025-12-31");
    assert.equal(result.dates.length, result.nav.length);
    assert.equal(result.benchmark.length, result.nav.length);
    const book = market.symbols.map(() => 0);
    let cash = initial, peak = initial, maxDd = 0, benchmark = initial, fees = 0, gross = 0;
    for (const [day, date] of result.dates.entries()) {
      const t = day + start;
      assert.equal(market.dates[t], date);
      const orders = result.trades.filter(order => order.date === date);
      let bought = false;
      for (const order of orders) {
        assert.equal((day - 1) % (5 * settings.intervalWeeks), 0);
        assert.equal(new Date(date + "T12:00:00Z").getUTCDay(), 1);
        assert.equal(order.signalDate, market.dates[t - 1]);
        assert.ok(order.reason.length > 0);
        assert.ok(order.qty >= 100 && order.qty % 100 === 0);
        const i = market.symbols.indexOf(order.symbol);
        assert.ok(i >= 0);
        assert.equal(order.price, market.bars[t][i].open);
        const value = order.qty * Math.round(order.price * 100);
        const charge = Math.max(500, Math.floor((value * 3 + 5000) / 10000))
          + Math.floor((value + 50000) / 100000)
          + (order.side === "SELL" ? Math.floor((value + 1000) / 2000) : 0);
        assert.equal(Math.round(order.fee * 100), charge);
        cash -= charge;
        if (order.side === "SELL") {
          assert.ok(!bought, "sell before buy");
          book[i] -= order.qty;
          cash += value;
        } else {
          assert.equal(order.side, "BUY");
          bought = true;
          const rank = market.symbols.map((_, j) => ({ j, score: market.bars[t - 1][j].close / market.bars[t - 1 - settings.lookback][j].close }))
            .sort((a, b) => b.score - a.score || a.j - b.j).slice(0, settings.topN);
          assert.ok(rank.some(x => x.j === i), "buy must have qualified on prior close");
          cash -= value;
          book[i] += order.qty;
        }
        assert.ok(cash >= 0 && book[i] >= 0);
        fees += charge;
        gross += value;
      }
      const closing = cash + book.reduce((sum, shares, j) => sum + shares * Math.round(market.bars[t][j].close * 100), 0);
      assert.equal(result.nav[day], closing / 100);
      peak = Math.max(peak, closing);
      maxDd = Math.max(maxDd, (peak - closing) / peak * 100);
      if (day) benchmark *= market.symbols.reduce((sum, _, j) => sum + market.bars[t][j].close / market.bars[t - 1][j].close, 0) / market.symbols.length;
      assert.equal(Math.round(result.benchmark[day] * 100), Math.round(benchmark));
    }
    assert.ok(Math.abs(result.maxDrawdownPct - maxDd) < 1e-10);
    assert.ok(Math.abs(result.returnPct - (result.nav.at(-1) / settings.cash - 1) * 100) < 1e-10);
    assert.equal(result.fees, fees / 100);
    assert.equal(result.turnover, gross / 100);
    if (settings.cash === 1000) {
      assert.equal(result.trades.length, 0);
      assert.ok(result.skips.length > 0);
    } else assert.ok(result.trades.length > 1);
  });
}

test("invalid values cannot silently change the strategy", () => {
  for (const bad of [{ cash: NaN }, { cash: 999 }, { cash: 1000.5 }, { lookback: 61 }, { topN: 1.5 }, { intervalWeeks: 0 }, { stopLoss: 15 }]) {
    assert.throws(() => engine.run(bad), RangeError);
  }
});

test("custom costs post to cash at effective fill prices and report the separate components", () => {
  const costs={commissionBps:6, minCommission:7, transferBps:2, stampBps:12, slippageBps:100};
  const data=engine.makeMarket(), result=engine.run(engine.defaults,costs,data);
  let cash=engine.defaults.cash*100, fees=0, slippage=0;
  const sides=new Set();
  for(const trade of result.trades) {
    const day=data.dates.indexOf(trade.date), stock=data.symbols.indexOf(trade.symbol);
    const ref=data.bars[day][stock].open, sell=trade.side==="SELL";
    const price=Math.round(ref*(sell?0.99:1.01)), value=price*trade.qty;
    assert.equal(trade.open,ref/100);
    assert.equal(trade.price,price/100);
    const commission=Math.max(700,Math.round(value*6/10000)), transfer=Math.round(value*2/10000);
    const stamp=sell?Math.round(value*12/10000):0;
    const fee=commission+transfer+stamp;
    assert.deepEqual([trade.commission,trade.transfer,trade.stamp,trade.fee],[commission/100,transfer/100,stamp/100,fee/100]);
    cash+=(sell?value:-value)-fee;
    assert.ok(cash>=0);
    fees+=fee; slippage+=Math.abs(ref-price)*trade.qty; sides.add(trade.side);
  }
  assert.equal(sides.size,2);
  assert.deepEqual([result.finalCash,result.fees,result.slippage],[cash/100,fees/100,slippage/100]);
  const noCosts=engine.run(engine.defaults,Object.fromEntries(Object.keys(costs).map(k=>[k,0])),data);
  assert.equal(noCosts.fees,0);assert.equal(noCosts.slippage,0);
});

test("dated imports fill after a holiday using the prior week's last actual close", () => {
  const dates=["2025-01-02","2025-01-03","2025-01-06","2025-01-07","2025-01-08","2025-01-09","2025-01-14","2025-01-16"];
  const market={symbols:["样本"],dates,bars:dates.map(()=>[{open:1000,close:1000}]),startIndex:5};
  const config={cash:10000,lookback:5,topN:1,intervalWeeks:1};
  const costs={commissionBps:0,minCommission:0,stampBps:0,transferBps:0,slippageBps:0};
  const free=engine.run(config,costs,market), withSlippage=engine.run(config,{...costs,slippageBps:100},market);
  assert.deepEqual([free.trades[0].signalDate,free.trades[0].date,free.trades[0].qty],["2025-01-09","2025-01-14",1000]);
  assert.equal(withSlippage.trades[0].qty,900);
  assert.equal(withSlippage.trades[0].price,10.10);
  assert.equal(withSlippage.finalCash,910);
  assert.throws(()=>engine.run(config,{commissionBps:NaN},market));
  assert.throws(()=>engine.run(config,{minCommission:0.001},market));
  assert.throws(()=>engine.run(config,{slippageBps:-1},market));
  assert.throws(()=>engine.run(config,costs,{...market,startIndex:99}));
  assert.equal(engine.run(config,costs,{...market,startIndex:dates.length-1}).trades.length,0);
});

test("filtered names can exit the portfolio and a truncated feed reproduces the same prior fills", () => {
  const data=engine.makeMarket();
  const cfg={...engine.defaults,rule:{score:{metric:"maGapPct",days:5},direction:"asc",
    filters:[{indicator:{metric:"returnPct",days:4},op:">",value:0}]}};
  const full=engine.run(cfg,{},data), n=data.startIndex+25;
  assert.ok(full.trades.some(t=>t.reason.includes("未通过筛选") && t.side==="SELL"));
  const prefix=engine.run(cfg,{},{...data,dates:data.dates.slice(0,n),bars:data.bars.slice(0,n)});
  assert.deepEqual(prefix.trades,full.trades.filter(t=>t.date<=data.dates[n-1]));
  assert.deepEqual(prefix.nav,full.nav.slice(0,prefix.nav.length));
  assert.throws(()=>engine.run({...cfg,rule:{}},{},{...data,startIndex:data.dates.length-1}));
});

test("a selected period starts in cash, uses earlier observations only for warm-up and excludes later bars", () => {
  const data=engine.makeMarket(), cash=engine.defaults.cash, range={start:"2025-05-02",end:"2025-05-18"};
  const result=engine.run(engine.defaults,{},data,range);
  assert.deepEqual([result.dates[0],result.dates.at(-1),result.nav[0]],["2025-05-02","2025-05-16",cash]);
  assert.equal(result.trades[0].signalDate,"2025-05-02");
  assert.equal(result.trades[0].date,"2025-05-05");
  const n=data.dates.indexOf("2025-05-16")+1;
  assert.deepEqual(result,engine.run(engine.defaults,{},{...data,dates:data.dates.slice(0,n),bars:data.bars.slice(0,n)},{...range,end:"2025-05-16"}));
  assert.throws(()=>engine.run({}, {},data,{start:"2025-05-17",end:"2025-05-18"}),/没有可用行情/);
  assert.throws(()=>engine.run({}, {},data,{start:"2026-01-01",end:"2026-01-04"}),/覆盖/);
});
