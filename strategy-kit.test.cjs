"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const kit=require("./strategy-kit.js"),rules=require("./parser.js"),agent=require("./agent.cjs");
const config=require("./examples/low-volatility.json");
test("filter uses only observed closes and rejects unknown expressions",()=>{
  const spec=kit.validate({score:{metric:"returnPct",days:2},direction:"desc",filters:[{indicator:{metric:"maGapPct",days:2},op:">",value:0}]});
  const m={symbols:["A","B"],bars:[[100,90],[110,99],[120,80],[10,1000]].map(row=>row.map(close=>({close})))};
  assert.deepEqual(kit.rank(spec,m,2),[0]);m.bars[3]=[{close:999999},{close:2}];assert.deepEqual(kit.rank(spec,m,2),[0]);
  assert.deepEqual(kit.rank(spec,m,0),[]);assert.throws(()=>kit.validate({...spec,extra:1}));
  assert.deepEqual(rules.parse("每两周调仓",config).rule,config.rule);
});
test("agent report persists the actual run and binds costs, data, engine and result",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"quant-open-test-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const r=await agent.perform("run_backtest",{strategy:config,costs:{slippageBps:7}},dir);
  const record=JSON.parse(await fs.readFile(path.join(dir,r.id+".json"),"utf8"));
  assert.equal(record.result.trades.length,r.trades);assert.ok(r.trades>0);assert.equal(record.costs.slippageBps,7);
  assert.match(r.evidence.resultSha256,/^[a-f0-9]{64}$/);assert.equal((await agent.handle({id:1,method:"tools/list"})).result.tools.length,3);
});
