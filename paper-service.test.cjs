'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {createPaperService}=require('./paper-service.cjs');
const config={cash:100000,topN:3,lookback:5,intervalWeeks:1};
const costs={commissionBps:4,minCommission:3,slippageBps:9};
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qw-open-paper-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'feeds'),target=path.join(dir,'stocks.csv');await fs.mkdir(dir);
  const original=await fs.readFile(path.join(__dirname,'examples','stocks.csv'),'utf8');
  const appended=await fs.readFile(path.join(__dirname,'examples','stock-append','stocks.csv'),'utf8');
  await fs.writeFile(target,original);
  return {root,target,original,appended};
}
async function waitFor(fn){for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,15));}throw Error('后台轮询超时');}
test('timer advances a saved account without browser requests, retains ledger on input revision and resumes after restart',async t=>{
  const {root,target,original,appended}=await fixture(t), options={root,intervalMs:20};
  const first=createPaperService(options);t.after(()=>first.close());first.start();
  const clientId=randomUUID(),request={clientId,name:'后台模拟账户',filename:'stocks.csv',config,costs,version:'V2'};
  const {account}=await first.open(request);assert.equal(account.result.trades.length,0);assert.equal(account.result.finalCash,config.cash);
  assert.equal((await first.open(request)).account.id,account.id);assert.equal((await first.list()).accounts.length,1);
  await fs.writeFile(target,appended);await waitFor(async()=>(await first.list()).accounts[0].revision===2);
  const updated=(await first.list()).accounts[0];assert.equal(updated.result.dates.length,11);assert.ok(updated.result.trades.length>0);
  await fs.writeFile(target,original);await waitFor(async()=>(await first.list()).accounts[0].backendStatus==='blocked');
  const blocked=(await first.list()).accounts[0];assert.deepEqual(blocked.result,updated.result);assert.match(blocked.backendError,/修订|截短/);
  await first.close();await fs.writeFile(target,appended);
  const next=createPaperService(options);t.after(()=>next.close());next.start();
  await waitFor(async()=>(await next.list()).accounts[0].backendStatus==='ok');
  const restored=(await next.list()).accounts[0];assert.equal(restored.revision,2);assert.deepEqual(restored.result,updated.result);
});
test('concurrent services cannot overwrite an existing revision, invalid sources cannot create an account',async t=>{
  const {root,target,appended}=await fixture(t), a=createPaperService({root}),b=createPaperService({root});
  const request={clientId:randomUUID(),name:'test',filename:'stocks.csv',config,costs};
  assert.deepEqual((await a.list()).accounts,[]);
  for(const name of ['../stocks.csv','missing.csv'])await assert.rejects(a.open({...request,filename:name}));
  await assert.rejects(a.open({...request,marketVersion:'stale'}),/行情已更新/);
  const [openedA,openedB]=await Promise.all([a.open(request),b.open(request)]);assert.equal(openedA.account.id,openedB.account.id);
  await fs.writeFile(target,appended);await Promise.all([a.tick(),b.tick()]);
  const out=(await a.list()).accounts;assert.equal(out.length,1);assert.equal(out[0].revision,2);
  assert.ok(out[0].result.trades.length>0);await fs.unlink(target);await b.tick();assert.equal((await b.list()).accounts[0].backendStatus,'blocked');
});

test('loopback API opens a local feed account and lists its persisted executions after server restart',async t=>{
  const {createServer}=require('./server.cjs');
  const {root,target,appended}=await fixture(t);
  async function start(){
    const paper=createPaperService({root,intervalMs:25}),server=createServer({paper});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const origin='http://127.0.0.1:'+server.address().port;
    return {origin,url:origin+'/api/paper/accounts',close:async()=>{await new Promise(r=>server.close(r));await paper.close();}};
  }
  const first=await start();let alreadyClosed=false;t.after(()=>alreadyClosed?undefined:first.close());
  const body=JSON.stringify({filename:'stocks.csv',name:'HTTP 后台账户',config,costs});
  const submit=(origin,contentType='application/json')=>fetch(first.url,{method:'POST',headers:{origin,'content-type':contentType},body});
  assert.ok(!(await submit('https://unrelated.example')).ok);
  assert.ok(!(await submit(first.origin,'text/plain')).ok);
  const response=await submit(first.origin);assert.ok(response.ok);const opened=await response.json();
  assert.ok(opened.account.id);assert.equal(opened.account.result.trades.length,0);
  const read=async url=>(await (await fetch(url)).json()).accounts;
  await fs.writeFile(target,appended);
  await waitFor(async()=>(await read(first.url))[0].revision===2);
  const ledger=(await read(first.url))[0];await first.close();alreadyClosed=true;
  const second=await start();t.after(()=>second.close());
  const restored=(await read(second.url))[0];assert.equal(restored.id,opened.id);assert.equal(restored.revision,2);assert.deepEqual(restored.result,ledger.result);
});
