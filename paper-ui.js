/* IndexedDB isolates paper records to this browser and this installation's origin. */
(() => {
  'use strict';
  const book = window.PaperBook;
  const last = arr => arr[arr.length - 1];
  const money = n => n.toLocaleString('zh-CN', {minimumFractionDigits:2, maximumFractionDigits:2});
  const pct = n => n == null ? '—' : n.toFixed(2) + '%';
  const el = (tag, value, cls) => {
    const out = document.createElement(tag);
    if (value != null) out.textContent = value;
    if (cls) out.className = cls;
    return out;
  };
  function button(label, click) {
    const b = el('button',label,'action secondary'); b.type='button'; b.addEventListener('click',click); return b;
  }
  function table(headings, values) {
    const wrap=el('div',null,'paper-table'), t=el('table'), head=t.createTHead().insertRow(), body=t.createTBody();
    for (const name of headings) head.append(el('th',name));
    for (const cells of values) { const row=body.insertRow(); for (const c of cells) row.append(el('td',c)); }
    wrap.append(t); return wrap;
  }
  function download(account) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(account,null,2)],{type:'application/json'}));
    const link = el('a'); link.href=url; link.download='paper-'+account.id+'.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  let database;
  function connect() {
    if (!database) database = new Promise((resolve,reject) => {
      const req = indexedDB.open('quant-open-paper-v1',1);
      req.onupgradeneeded = () => req.result.createObjectStore('accounts',{keyPath:'id'});
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    }).catch(err => { database=null; throw err; });
    return database;
  }
  async function accounts() {
    const db = await connect();
    return new Promise((resolve,reject) => {
      const req = db.transaction('accounts').objectStore('accounts').getAll();
      req.onsuccess = () => resolve(req.result.sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
      req.onerror = () => reject(req.error);
    });
  }
  async function commit(account, expected) {
    const db = await connect();
    return new Promise((resolve,reject) => {
      const tx = db.transaction('accounts','readwrite'); const store = tx.objectStore('accounts');
      const query = store.get(account.id); let updated=false;
      query.onsuccess = () => {
        if ((query.result?.revision || 0) === expected) { store.put(account); updated=true; }
      };
      tx.oncomplete=()=>resolve(updated); tx.onabort=()=>reject(tx.error || Error('账户保存失败。'));
    });
  }
  const activeMarket = () => window.OpenDesk?.activeMarket?.() || window.PreviewEngine.makeMarket();
  let selected='', chosen=null, view=null, situation='', queued=Promise.resolve();
  let compareFrom='', compareUntil='', showBenchmark=false;
  const errors=new Map();
  const localServer=location.protocol==='http:' && location.hostname==='127.0.0.1';
  let backendReady=false, serverRecords=[], backendIssue='';
  async function refreshBackend() {
    if(!localServer)return;
    try {
      const response=await fetch('/api/paper/accounts',{cache:'no-store'});
      if(!response.ok)throw Error('后台账户服务暂不可用。');
      const snapshot=await response.json();if(!Array.isArray(snapshot.accounts))throw Error('后台账户服务不可用。');
      serverRecords=snapshot.accounts;backendReady=true;backendIssue='';
    } catch {backendIssue=backendReady || serverRecords.length?'后台服务连接中断，上次读取的账本仍可查看。':'';backendReady=false;}
  }
  function activeFeed(market){try{const [source]=JSON.parse(market.sourceId);return typeof source==='string' && source.startsWith('feed:')?source.slice(5):'';}catch{return '';}}
  async function sync() {
    const market=activeMarket(), records=await accounts(); let progressed=0, matched=0;
    for (const a of records) {
      if (a.sourceId !== book.source(market)) continue;
      matched++;
      try {
        const next=await book.advance(a,market);
        if (next !== a && await commit(next, a.revision)) progressed++;
        errors.delete(a.id);
      } catch (error) { errors.set(a.id,error.message); }
    }
    return {progressed,matched};
  }
  function scheduleSync(manual=false) {
    queued = queued.then(sync).then(({progressed,matched})=>{
      if (manual) situation = progressed ? `${progressed} 个账户已续记新交易日。` : matched ? '已核对当前行情。各账户的最近日期与异常提示见下方。' : '当前行情没有对应的账户。';
      if (view?.root.isConnected) void paint(view);
    }).catch(error=>{situation=error.message; if(view?.root.isConnected) void paint(view);});
    return queued;
  }
  window.addEventListener('market-changed',()=>scheduleSync());
  window.addEventListener('load',()=>scheduleSync());

  function details(host, account, market) {
    const r=account.result, block=el('section',null,'paper-detail');
    block.append(el('h3', account.name));
    block.append(el('p', `${account.mode==='service'?'本机后台账户':'浏览器账户'} · ${account.sourceLabel} · 初始资金 ${money(account.config.cash)} 元 · ${account.version || '策略版本'} · 覆盖 ${account.inception} 至 ${last(r.dates)}`));
    const costs=account.costs;
    block.append(el('p',`双边佣金 ${costs.commissionBps} bp，单笔最低 ${money(costs.minCommission)} 元，双边过户 ${costs.transferBps} bp，卖出印花税 ${costs.stampBps} bp，单边滑点 ${costs.slippageBps} bp。`));
    if(account.mode==='service')block.append(el('p', account.backendError || (account.backendStatus==='ok'?'后台持续检查 feeds/'+account.feedFilename:'等待后台检查行情。'), account.backendError?'paper-issue':''));
    else if (errors.has(account.id)) block.append(el('p',errors.get(account.id),'paper-issue'));
    else if (account.sourceId !== book.source(market)) block.append(el('p','当前选用了其他行情。切回开户时的数据源后可续记。','paper-issue'));
    const summary=el('dl',null,'paper-metrics');
    for(const [k,v] of [['收盘净值',money(last(r.nav))],['可用现金',money(r.finalCash)],['累计收益',pct(r.returnPct)],['累计费用',money(r.fees)],['滑点价差',money(r.slippage)]]) {
      const pair=el('div'); pair.append(el('dt',k),el('dd',v)); summary.append(pair);
    }
    block.append(summary, el('h4','期末持仓'));
    const positions=Object.entries(r.positions).filter(([,qty])=>qty>0);
    if (positions.length) block.append(table(['标的','股数'],positions)); else block.append(el('p','空仓。'));
    block.append(el('h4',`模拟成交（${r.trades.length} 笔）`));
    if(r.trades.length) block.append(table(['成交日','信号日','标的','方向','数量','开盘价','成交价','费用','原因'],r.trades.slice().reverse().map(t=>[t.date,t.signalDate,t.symbol,t.side==='BUY'?'买入':'卖出',t.qty,money(t.open),money(t.price),money(t.fee),t.reason])));
    else block.append(el('p','暂无成交。新交易周首个观测日开盘才可能按规则调仓。'));
    if(r.skips.length) {
      const skipped=el('details'); skipped.append(el('summary',`查看 ${r.skips.length} 条未执行记录`),table(['日期','标的','原因'],r.skips.slice().reverse().map(s=>[s.date,s.symbol,s.reason]))); block.append(skipped);
    }
    block.append(button('导出账本 JSON',()=>download(account))); host.append(block);
  }

  function paper(host, list) {
    const market=activeMarket(), run=window.OpenDesk?.currentRun?.();
    host.append(el('p',`开户以 ${market.label || '合成行情'} 的最新收盘日 ${last(market.dates)} 为起点。浏览器账户在打开页面时续算。接入 feeds 股票日线后，可选择本机后台账户；独立服务运行期间每 15 秒检查新日线，关闭浏览器也会继续。电脑休眠或服务停止后，下次启动会按新增日线补算。`));
    const form=el('form',null,'paper-toolbar'), name=el('input'); name.maxLength=60; name.required=true;
    name.setAttribute('aria-label','账户名称'); name.placeholder='账户名称'; name.value=`模拟账户 ${list.length+1}`;
    const open=el('button','以当前回测版本开户','action primary'); open.type='submit'; open.disabled=!run;
    const mode=el('select');mode.setAttribute('aria-label','账本保存位置');
    const personal=el('option','当前浏览器账户');personal.value='browser';mode.append(personal);
    const headless=el('option',activeFeed(market)?'本机后台账户':'本机后台账户（需接入 feeds 股票日线）');headless.value='service';
    headless.disabled=!backendReady || !activeFeed(market);mode.append(headless);
    const clientId=window.crypto.randomUUID();
    const feedback=el('span',situation,'paper-status'); feedback.setAttribute('role','status');
    form.append(name,mode,open,button('同步浏览器账本 / 刷新后台状态',()=>scheduleSync(true)), feedback);
    form.addEventListener('submit',async e=>{
      e.preventDefault(); if(open.disabled) return; open.disabled=true;
      try {
        const plan=window.OpenDesk.currentRun(); if(!plan) throw Error('请先运行并保存一个回测版本。');
        let a;const version=`版本 ${plan.version || 1}`;
        if(mode.value==='service') {
          const current=activeMarket(), filename=activeFeed(current); if(!backendReady || !filename) throw Error('请先在数据与接口接入本机 feeds 股票日线。');
          const response=await fetch('/api/paper/accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,name:name.value,config:plan.config,costs:plan.costs,version,filename,marketVersion:current.version})});
          const body=await response.json();if(!response.ok || !body.account) throw Error(body.error || '后台开户失败。');a=body.account;
        } else {
          a=await book.create(name.value,plan.config,plan.costs,activeMarket(),version);
          if(!await commit(a,0)) throw Error('开户未写入，请再试一次。');
        }
        selected=a.id; situation=`${a.name} 已开户。`; if(view?.root.isConnected) await paint(view);
      } catch(error) { feedback.textContent=error.message; open.disabled=false; }
    });
    host.append(form);
    if(!run) host.append(el('p','请先在「策略与回测」运行并保存一个版本。'));
    if(!list.length) return;
    const select=el('select'); select.setAttribute('aria-label','查看账户');
    for(const a of list) {const opt=el('option',`${a.name} · ${a.mode==='service'?'后台':'浏览器'} · ${a.inception}`); opt.value=a.id; select.append(opt);}
    const a=list.find(item=>item.id===selected) || last(list); selected=a.id; select.value=a.id;
    select.onchange=()=>{selected=select.value; void paint(view);}; host.append(select); details(host,a,market);
  }

  const colors=['#185b47','#a35128','#3b6085','#7c529b','#757527','#246d73'];
  function chart(rows, selectedAccounts) {
    const canvas=el('canvas'); canvas.width=1000; canvas.height=260;
    canvas.setAttribute('role','img'); canvas.setAttribute('aria-label','所选账户在共同交易日的累计收益走势，下表提供数值');
    const ctx=canvas.getContext('2d'); if(!ctx) return canvas;
    const values=rows.flatMap(r=>r.values).filter(Number.isFinite); let low=0,high=0;
    for(const value of values){low=Math.min(low,value);high=Math.max(high,value);} if(low===high) {low-=1;high+=1;}
    const y=v=>222-185*(v-low)/(high-low); const start=Date.parse(rows[0].date), span=Date.parse(last(rows).date)-start;
    const x=r=>80+885*(Date.parse(r.date)-start)/(span || 1);
    ctx.font='16px system-ui'; ctx.fillStyle='#44544c'; ctx.strokeStyle='#c7d3cb';
    for(const v of [low,(low+high)/2,high]) {ctx.beginPath();ctx.moveTo(78,y(v));ctx.lineTo(967,y(v));ctx.stroke();ctx.fillText(pct(v),2,y(v)+4);}
    for(let j=0;j<selectedAccounts.length;j++) {
      ctx.strokeStyle=ctx.fillStyle=colors[j%colors.length]; ctx.lineWidth=2.5; ctx.beginPath(); let pen=false;
      for(const row of rows){ const value=row.values[j]; if(value==null){pen=false;continue;} if(pen)ctx.lineTo(x(row),y(value));else ctx.moveTo(x(row),y(value));pen=true; } ctx.stroke();
      const v=last(rows).values[j]; if(v!=null) {ctx.beginPath();ctx.arc(x(last(rows)),y(v),3,0,Math.PI*2);ctx.fill();}
    }
    ctx.fillStyle='#44544c';ctx.fillText(rows[0].date,78,248); if(rows.length>1) ctx.fillText(last(rows).date,870,248); return canvas;
  }
  function comparison(host,list) {
    host.append(el('p','选取账户后，收益从共同覆盖的第一个收盘日归零，按各自净值计算。'));
    if(!list.length) {host.append(el('p','请先在「连续模拟账户」建立账户。'));return;}
    if(chosen===null) chosen=new Set(list.slice(-2).map(a=>a.id));
    const picker=el('fieldset',null,'paper-picker'); picker.append(el('legend','对比账户'));
    for(const a of list) {
      const label=el('label'),box=el('input'); box.type='checkbox'; box.checked=chosen.has(a.id);
      box.onchange=()=>{ if(box.checked) chosen.add(a.id);else chosen.delete(a.id); void paint(view); };
      label.append(box,el('span',`${a.name} · ${a.sourceLabel}`)); picker.append(label);
    }
    const baseLabel=el('label'), base=el('input');base.type='checkbox';base.checked=showBenchmark;
    base.onchange=()=>{showBenchmark=base.checked;void paint(view);};
    baseLabel.append(base,el('span','显示各股票池的等权基准'));picker.append(baseLabel);host.append(picker);
    const dates=el('div',null,'paper-toolbar');
    for(const [title,initial,change] of [['从',compareFrom,value=>{compareFrom=value;}],['至',compareUntil,value=>{compareUntil=value;}]]) {
      const label=el('label',title+' '), input=el('input');input.type='date';input.value=initial;
      input.onchange=()=>{change(input.value);void paint(view);};label.append(input);dates.append(label);
    }
    dates.append(button('全部日期',()=>{compareFrom=compareUntil='';void paint(view);}));host.append(dates);
    const selectedAccounts=list.filter(a=>chosen.has(a.id));
    if(showBenchmark) {
      const sources=new Set();
      for(const a of selectedAccounts.slice()) {
        if(sources.has(a.sourceId)) continue;
        sources.add(a.sourceId);
        selectedAccounts.push({name:a.sourceLabel+' · 池内等权基准',result:{dates:a.result.dates,nav:a.result.benchmark}});
      }
    }
    const rows=book.compare(selectedAccounts,compareFrom,compareUntil);
    if(!rows.length){host.append(el('p',selectedAccounts.length?'没有共同覆盖的交易日。':'请选择账户。'));return;}
    const legend=el('div',null,'paper-legend'); selectedAccounts.forEach((a,i)=>{const line=el('span',a.name);line.style.borderColor=colors[i%colors.length];legend.append(line);});
    host.append(el('p',`${rows[0].date} 至 ${last(rows).date}，共 ${rows.length} 个共同观测日。`),legend,chart(rows,selectedAccounts),table(['日期',...selectedAccounts.map(a=>a.name)],rows.slice().reverse().map(r=>[r.date,...r.values.map(pct)])));
  }

  async function paint(target) {
    if(!target) return;
    const seq=++target.seq;
    try {
      const [local]=await Promise.all([accounts(),refreshBackend()]);if(view!==target || seq!==target.seq || !target.root.isConnected) return;
      const list=[...local,...serverRecords].sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      const wrap=el('div');if(backendIssue)wrap.append(el('p',backendIssue,'paper-issue'));if(target.tab==='paper')paper(wrap,list);else comparison(wrap,list);
      target.root.replaceChildren(wrap);
    } catch(error){if(view===target && seq===target.seq) target.root.replaceChildren(el('p',`读取本地账本失败：${error.message}`));}
  }
  function render(host,tab) {
    const root=el('section',null,'paper-panel'); host.replaceChildren(root); view={root,tab,seq:0}; return paint(view);
  }
  if(localServer) setInterval(async()=>{
    const target=view;
    if(!target?.root.isConnected || document.hidden || !serverRecords.length || target.root.contains(document.activeElement))return;
    const stamp=()=>[backendIssue,...serverRecords.map(a=>[a.id,a.revision,a.backendStatus,a.backendError].join('/'))].join('|');
    const before=stamp();await refreshBackend();if(stamp()!==before && view===target && target.root.isConnected)void paint(target);
  },15000);
  window.PaperDesk=Object.freeze({render,sync:scheduleSync});
})();
