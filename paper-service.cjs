'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const book=require('./paper.js');
const marketData=require('./market.js');
const rules=require('./strategy-kit.js');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const snapshot=/^([0-9a-f-]{36})\.(\d{10})\.json$/;
const fileName=/^[\p{L}\p{N} _.-]{1,96}\.csv$/iu;

function createPaperService({root, intervalMs=15000}) {
  const store=path.resolve(root,'.local','paper'), feeds=path.resolve(root,'feeds');
  const status=new Map(); let updatedAt=null, timer=null, previous=Promise.resolve(), polling=false;
  const serial=fn=>{const job=previous.then(fn);previous=job.catch(()=>{});return job;};
  const filename=(id,rev)=>path.join(store,`${id}.${String(rev).padStart(10,'0')}.json`);

  async function directory(create=false) {
    if(create) await fs.mkdir(store,{recursive:true});
    try {if(path.relative(store,await fs.realpath(store))!=='')throw Error('账本存储目录不可用。');}
    catch(e) {if(e.code==='ENOENT' && !create)return false;throw e;}
    return true;
  }
  async function readLedger(retry=true) {
    if(!await directory())return [];
    const newest=new Map();
    for(const entry of await fs.readdir(store,{withFileTypes:true})) {
      const m=entry.isFile() && snapshot.exec(entry.name);
      if(m && uuid.test(m[1])) newest.set(m[1],Math.max(Number(m[2]),newest.get(m[1]) || 0));
    }
    try {
      return await Promise.all([...newest].map(async ([id,rev])=>{
        const a=JSON.parse(await fs.readFile(filename(id,rev),'utf8'));
        if(a.id!==id || a.revision!==rev || a.mode!=='service')throw Error('模拟账本记录无效。');
        return a;
      }));
    } catch(e) {if(retry && e.code==='ENOENT')return readLedger(false);throw e;}
  }
  async function persist(a) {
    // Link a fully written revision into place once. Two service processes cannot
    // overwrite one another's committed revision or expose partly written JSON.
    await directory(true);
    const tmp=path.join(store,randomUUID()+'.tmp'), target=filename(a.id,a.revision);
    try {
      const h=await fs.open(tmp,'wx',0o600);
      try {await h.writeFile(JSON.stringify(a));await h.sync();} finally {await h.close();}
      await fs.link(tmp,target);
      // Keep the preceding revision as a crash-recovery point.
      if(a.revision>2) await fs.unlink(filename(a.id,a.revision-2)).catch(()=>{});
    } finally {await fs.unlink(tmp).catch(()=>{});}
  }
  async function marketFor(name) {
    if(typeof name!=='string' || !fileName.test(name) || path.basename(name)!==name)throw Error('请选择 feeds 目录中的股票日线 CSV。');
    const file=path.join(feeds,name);
    let text;
    try {
      if(path.relative(file,await fs.realpath(file))!=='')throw Error('linked');
      const stat=await fs.stat(file);if(!stat.isFile() || stat.size>marketData.maxLength)throw Error('size');
      text=await fs.readFile(file,'utf8');
    } catch {throw Error('行情文件不可读，请检查文件名、大小和 feeds 目录。');}
    const ds=marketData.parse(text,'feed:'+name);
    if(ds.kind!=='stocks')throw Error('后台账户只接受股票日线 CSV。');
    return ds.market;
  }
  function open(request) {return serial(async()=>{
    if(!request || typeof request!=='object' || Array.isArray(request) || typeof request.name!=='string' ||
        !request.config || typeof request.config!=='object' || Array.isArray(request.config))throw Error('开户参数无效。');
    const {name,filename:feedName,config,costs,clientId}=request;
    if(clientId!==undefined && !uuid.test(clientId))throw Error('开户请求编号无效。');
    if(clientId) {const existing=(await readLedger()).find(a=>a.id===clientId);if(existing)return {id:existing.id,account:existing};}
    const market=await marketFor(feedName);
    if(request.marketVersion && request.marketVersion!==market.version)throw Error('行情已更新，请刷新股票日线后再开户。');
    const spec={...config};if('rule' in spec)spec.rule=rules.validate(spec.rule);
    const a={...await book.create(name,spec,costs,market,String(request.version || '').slice(0,80)),mode:'service',feedFilename:feedName};
    if(clientId)a.id=clientId;
    try{await persist(a);}catch(e){
      if(clientId && e.code==='EEXIST') {const existing=(await readLedger()).find(a=>a.id===clientId);if(existing)return {id:clientId,account:existing};}
      throw e;
    }
    status.set(a.id,{backendStatus:'ok',backendError:''});return {id:a.id,account:a};
  });}
  function list() {return serial(async()=>({updatedAt,accounts:(await readLedger()).map(a=>({...a,...(status.get(a.id) || {backendStatus:'pending',backendError:''})}))}));}
  function tick() {return serial(async()=>{
    const markets=new Map();
    for(const a of await readLedger()) {
      try {
        if(!markets.has(a.feedFilename))markets.set(a.feedFilename,marketFor(a.feedFilename));
        const next=await book.advance(a,await markets.get(a.feedFilename));
        if(next!==a)try {await persist(next);} catch(e){if(e.code!=='EEXIST')throw e;}
        status.set(a.id,{backendStatus:'ok',backendError:''});
      } catch(e) {status.set(a.id,{backendStatus:'blocked',backendError:e.code?'保存或读取后台账本失败。':e.message});}
    }
    updatedAt=new Date().toISOString();
  });}
  function poll(){if(!polling){polling=true;tick().catch(()=>{}).finally(()=>{polling=false;});}}
  return {open,list,tick,start(){if(!timer){poll();timer=setInterval(poll,intervalMs);timer.unref();}},
    close(){if(timer)clearInterval(timer);timer=null;return previous;}};
}
module.exports={createPaperService};
