/* Commodity research. Public market observations are independent of the account feed. */
(() => {
  'use strict';
  const base = '/api/workbench/commodities';
  const request = (url, options={}) => window.WorkbenchRequests.request(url, options);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = value => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN',{maximumFractionDigits:3}) : '—';
  const signed = value => typeof value === 'number' ? (value > 0 ? '+' : '') + fmt(value) + '%' : '—';
  const tone = value => value > 0 ? 'cf-up' : value < 0 ? 'cf-down' : '';
  const time = value => String(value || '').replace('T',' ').slice(0,19);
  const sourceLink = (text,url) => /^https?:\/\//i.test(url || '') ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)} ↗</a>` : esc(text);
  const states = {live:'盘中',closed:'已休市',stale:'报价滞后',missing:'暂无报价',unavailable:'暂无报价'};
  let active, landPromise;
  let selection = 'I', group = '', port = '', search = '', evidenceFilter = '', view = 'all';
  const interestKey = 'alpha.commodities.products.v1';
  const interests = new Map();
  try { for(const [k,v] of JSON.parse(localStorage.getItem(interestKey)||'[]')) interests.set(k,v); } catch {}
  const panel = () => `<section id="commodity-workspace" class="cf-shell" aria-label="商品期货产业链">
    <header class="cf-head"><div><h1>商品期货产业链</h1><p>从价格异动追踪产地、物流、库存与上下游产品。</p></div><span id="cf-time">正在读取品种目录</span></header>
    <div id="cf-catalog-message" role="status"></div><div id="cf-scope" class="cf-small"></div>
    <div id="cf-main"></div></section>`;
  function layout(s) {
    const groups = [...new Set(s.products.map(p=>p.group))];
    const hubs = [...new Map(Object.values(s.network).flatMap(x=>(x.nodes||[]).map(n=>[n.id,n.name]))).entries()].sort((a,b)=>a[1].localeCompare(b[1],'zh'));
    s.main.innerHTML = `<div class="cf-rail" aria-label="市场覆盖"><div><span>目录品种</span><strong>${s.products.length}</strong></div><div><span>取得报价</span><strong id="cf-covered">—</strong></div><div><span>日线异动</span><strong id="cf-count">—</strong></div></div>
      <div class="cf-tools"><div class="cf-tabs"><button data-view="all">全部品种</button><button data-view="alerts">日线异动</button><button data-view="saved">产品观察清单</button><button data-cf-company-tab aria-pressed="false">公司敞口对照</button></div>
      <div class="cf-filters"><input type="search" id="cf-search" placeholder="搜索品种或上下游产品" aria-label="搜索品种、产品、船名、港口、仓库或企业" value="${esc(search)}">
      <select id="cf-group" aria-label="板块"><option value="">全部板块</option>${groups.map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join('')}</select>
      <select id="cf-port" aria-label="按地点反查品种"><option value="">按港口或地点查品种</option>${hubs.map(([id,name])=>`<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select></div></div>
      <section id="cf-company-area" class="cf-company-area" aria-label="公司敞口对照" hidden></section>
      <div class="cf-grid"><section class="cf-list" aria-label="品种行情"><div id="cf-list-head"></div><div id="cf-rows" class="cf-rows"></div><p id="cf-method" class="cf-small"></p></section><article id="cf-detail" class="cf-detail"></article></div>`;
    s.root.querySelector('#cf-group').value=group;
    s.root.querySelector('#cf-port').value=port;
    list(s);
  }
  function list(s){
    const q=search.trim().toLowerCase();
    const items=s.products.filter(p=>{
      const research=s.index?.[p.code];
      const matching=[p.code,p.name,p.group,...p.upstream,...p.downstream,...(research?.terms||[])].some(v=>String(v).toLowerCase().includes(q));
      return matching && (!group || p.group===group) && (!port || s.network[p.code]?.nodes?.some(n=>n.id===port)) &&
        (!evidenceFilter||!s.index||Boolean(research?.[evidenceFilter])) &&
        (view!=='alerts'||s.quotes.get(p.code)?.alert) && (view!=='saved'||[...interests.values()].some(item=>item.code===p.code));
    });
    if(view==='alerts')items.sort((a,b)=>strength(s.quotes.get(b.code))-strength(s.quotes.get(a.code)));
    else if(view==='all')items.sort((a,b)=>Number(s.quotes.has(b.code))-Number(s.quotes.has(a.code)));
    for(const b of s.root.querySelectorAll('[data-view]'))b.setAttribute('aria-pressed',String(!s.companyMode&&!s.eventMode&&!s.profileMode&&view===b.dataset.view));
    s.root.querySelector('#cf-list-head').innerHTML=`<h2>${view==='alerts'?'日线异动':view==='saved'?'产品观察清单':'品种行情'} <small>${items.length}</small></h2><div class="cf-colhead"><span>品种 / 监测合约</span><span>最新价</span><span>较昨结</span></div>`;
    const rows=s.root.querySelector('#cf-rows');
    rows.innerHTML=items.map(p=>{
      const r=s.quotes.get(p.code)||{};
      const saved=view==='saved' ? [...interests.values()].filter(x=>x.code===p.code).map(x=>x.name).join('、') : '';
      return `<button class="cf-row" data-code="${esc(p.code)}" aria-pressed="${selection===p.code}">
        <span><b>${esc(p.name)}</b>${r.alert?'<i>异动</i>':''}<small>${esc(r.contract||p.code)} · ${esc(p.exchange)}${saved?' · '+esc(saved):''}</small></span>
        <span>${fmt(r.price)}<small>${esc(states[r.status]||(s.received?'暂无报价':'读取中'))}</small></span>
        <span class="${tone(r.change_pct)}">${signed(r.change_pct)}</span></button>`;
    }).join('') || `<p class="cf-blank">${view==='saved'?'在品种详情点击下游产品旁的「关注」，即可在这里查看。':view==='alerts'?(s.received?'当前筛选范围内没有触发规则的日线报价。':'正在检查日线报价。'):'没有符合筛选条件的品种。'}</p>`;
    if(items.length && !items.some(p=>p.code===selection))select(s,items[0].code);
    else if(!items.length){selection='';s.detailEpoch++;s.detailEvidence=null;s.root.querySelector('#cf-detail').innerHTML='<p class="cf-blank">选择一个品种查看产业链。</p>';}
  }
  function strength(r){return Math.max(Math.abs(r?.change_pct||0),Math.abs(r?.change_5m_pct||0));}
  function updateQuote(s){
    const target=s.root.querySelector('#cf-quote');if(!target)return;
    const p=s.byCode.get(selection),r=s.quotes.get(selection)||{};
    if(!p)return;
    syncChart(s,p,r);
    target.innerHTML=`<div class="cf-quote-number">${fmt(r.price)} <small>${esc(p.unit)}</small></div>
      <div class="cf-quote-stats"><span>较昨结 <b class="${tone(r.change_pct)}">${signed(r.change_pct)}</b></span><span>当日成交量 <b class="${tone(r.change_5m_pct)}">${fmt(r.volume)}</b></span></div>
      <div class="cf-quote-foot">${esc(r.contract||p.code)} · ${esc(states[r.status]||(s.received?'暂无报价':'等待行情'))}${r.source_time?' · 行情时间 '+esc(time(r.source_time)):''}${r.alert_reason?' · '+esc(r.alert_reason):''}${r.reason?' · '+esc(r.reason):''}</div>`;
  }
  function productButton(code,name){
    const saved=interests.has(code+'|'+name);
    return `<button class="cf-chip cf-save" data-save="${esc(name)}" aria-pressed="${saved}" title="${saved?'移出观察清单':'关注此产品'}">${esc(name)} <small>${saved?'已关注':'＋关注'}</small></button>`;
  }
  function select(s,code){
    const product=s.byCode.get(code);if(!product)return;
    
    selection=code;
    for(const button of s.root.querySelectorAll('[data-code]'))button.setAttribute('aria-pressed',String(button.dataset.code===code));
    s.detailEvidence=null;
    const kind={freight_index:' · 运价指数',monthly_average:' · 月均价合约'}[product.kind]||'';
    s.root.querySelector('#cf-detail').innerHTML=`<div class="cf-product"><div><div class="cf-kicker">${esc(product.group)} / ${esc(product.exchange_name||product.exchange)}${esc(kind)}</div><h2>${esc(product.name)} <small>${esc(product.code)}</small></h2></div><div id="cf-quote"></div></div>
      <label>行情合约 <select data-contract></select></label><div data-cf-contract-chart>${window.WorkbenchCommodityChart?.panel()||''}</div>
      <details class="cf-chain-top"><summary>产地与上下游 <span>${esc(product.regions[0]?.areas.slice(0,2).join('、')||'')}　·　下游 ${esc(product.downstream.slice(0,2).join('、'))}</span></summary>
      <div class="cf-flow"><div><h4>上游投入</h4>${product.upstream.map(x=>`<span class="cf-chip">${esc(x)}</span>`).join('')}</div><div><h4>下游产品与用途</h4>${product.downstream.map(x=>productButton(code,x)).join('')}</div></div>
      <h4>主要产地与供应地</h4><ul class="cf-regions">${product.regions.map(r=>`<li><b>${esc(r.stage)}</b>${esc(r.areas.join('、'))}</li>`).join('')}</ul>
      ${(product.leaders||[]).map(l=>`<div class="cf-leader"><b>${esc(l.stage)}全球第 ${esc(l.rank)}</b> ${esc(l.area)} · ${esc(l.period)}${/^\d{4}$/.test(l.period)?' 年':''} · ${l.estimated?'约 ':''}${fmt(l.value)} ${esc(l.unit)}　${sourceLink('统计口径',l.source_url)}
        ${l.published_at?`<small>数据版本 ${esc(l.published_at)}　${l.download_url?sourceLink('原始数据',l.download_url):''}</small>`:''}${l.rank_scope?`<small>${esc(l.rank_scope)}</small>`:''}${l.scope_note?`<small>${esc(l.scope_note)} ${l.scope_source_url?sourceLink('品级或地区口径',l.scope_source_url):''}</small>`:''}</div>`).join('')}
      <div class="cf-links">${product.sources.map(x=>sourceLink(x.title,x.url)).join(' ')}</div></details>
      <div class="cf-company-shortcut"><button type="button" data-cf-company-open="${esc(code)}">对照${esc(product.name)}相关上市公司</button></div>
      ${window.WorkbenchCommodityResearch.panel()}
      <section><h3>异动原因核查</h3><div id="cf-causes"></div></section>
      <section><div class="cf-section-head"><h3>航线、到港与库存</h3><label>导入我的研究资料 <input type="file" data-evidence-file accept=".json,application/json"></label><button type="button" data-example>下载填写样表</button></div><div id="cf-evidence" aria-live="polite">读取本地观测…</div></section>`;
    updateQuote(s);causes(s);loadEvidence(s,false);
    window.WorkbenchCommodityResearch.mount(s.root.querySelector('.cf-rs'),{
      code,published:false,quotes:()=>s.quotes,products:s.byCode,sector:()=>null,alert:()=>null,term:()=>search,initialTerm:search
    });

  }
  function causes(s){
    const target=s.root.querySelector('#cf-causes'),p=s.byCode.get(selection);
    if(!target||!p)return;
    const checks=[...new Set([...(p.drivers||[]),...(s.detailEvidence?.checks||[])])];
    const findings=s.detailEvidence?.findings || [];
    target.innerHTML=`${findings.length?'<h4>已有观测提示</h4><ul>'+findings.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':''}<h4>还需核对</h4><ul>${checks.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`;
  }
  function evidence(s,data){
    const nodes=data.nodes||[],routes=data.routes||[],obs=data.observations||[];
    const target=s.root.querySelector('#cf-evidence');
    target.innerHTML=`<p class="cf-small">${esc(data.coverage || '')} ${esc(data.refresh_status || '')}${data.refreshed_at?' · '+esc(time(data.refreshed_at)):''}</p>
      ${(data.errors||[]).map(x=>`<p class="cf-warn">${esc(x)}</p>`).join('')}
      ${nodes.length?`<figure class="cf-map"><canvas role="img" aria-label="${esc(nodes.map(n=>n.name).join('、'))}"></canvas><figcaption>节点与航线示意 · 点击地点反查相关品种 · Natural Earth</figcaption></figure>
      <div class="cf-node-list">${nodes.map((n,i)=>`<button data-hub="${esc(n.id)}"><b>${i+1}</b> ${esc(n.name)}</button>`).join('')}</div>
      <div class="cf-links">${nodes.filter(n=>n.imagery_url).map(n=>sourceLink(n.name+'卫星图',n.imagery_url)).join(' ')}</div>
      <ul class="cf-route-list">${routes.map(r=>`<li>${sourceLink(r.label,r.source_url)}</li>`).join('')}</ul>`:''}
      <h4>可核查观测</h4>${obs.length?obs.map(o=>{
        const change=o.change==null?'':`<span class="cf-delta">${esc(o.comparison||'较上期')} ${o.change>0?'+':''}${fmt(o.change)} ${esc(o.unit)}</span>`;
        return `<div class="cf-observation"><div><b>${esc(o.label)}</b><small>${esc(o.kind)} · ${esc(o.date||'日期未知')}${o.collected_at?' · 采集 '+esc(time(o.collected_at)):''}</small><small>${esc(o.note||'')}</small></div><div><strong>${fmt(o.value)} <small>${esc(o.unit)}</small></strong>${change}${sourceLink('数据来源',o.source_url)}</div></div>`;
      }).join(''):'<p class="cf-blank">当前没有可用的定量观测。</p>'}
      <h4>数据来源与访问方式</h4><ul class="cf-providers">${(data.sources||[]).map(x=>`<li><div>${sourceLink(x.label,x.url)} <small class="${x.access==='付费订阅'?'cf-paid':''}">${esc(x.access)}</small></div><span>${esc(x.detail)}</span></li>`).join('')}</ul>`;
    if(nodes.length)drawMap(s,target.querySelector('canvas'),nodes,routes);
  }
  async function drawMap(s,canvas,nodes,routes){
    if(!landPromise)landPromise=fetch('/static/original-market/commodity_land.json').then(r=>{if(!r.ok)throw Error();return r.json();}).catch(()=>{landPromise=null;return null;});
    const land=await landPromise;
    if(active!==s || !canvas.isConnected)return;
    const ctx=canvas.getContext('2d'),w=1000,h=420;
    canvas.width=w;canvas.height=h;
    const project=(lon,lat)=>[(lon+180)*w/360,(82-lat)*h/146];
    ctx.fillStyle='#e3eff0';ctx.fillRect(0,0,w,h);
    if(land){ctx.fillStyle='#f8faf6';ctx.strokeStyle='#c2d0c9';ctx.lineWidth=1;
      for(const ring of land.rings){ctx.beginPath();ring.forEach(([lon,lat],i)=>{const [x,y]=project(lon,lat);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});ctx.closePath();ctx.fill();ctx.stroke();}}
    const coords = new Map(nodes.map(n=>[n.id,project(n.lon,n.lat)]));
    ctx.strokeStyle='#478180';ctx.lineWidth=2.3;ctx.setLineDash([7,6]);
    for(const route of routes){
      const a=coords.get(route.from),b=coords.get(route.to);if(!a||!b)continue;
      let x=b[0];if(Math.abs(x-a[0])>w/2)x+=x>a[0]?-w:w;
      for(const offset of [-w,0,w]){ctx.beginPath();ctx.moveTo(a[0]+offset,a[1]);ctx.lineTo(x+offset,b[1]);ctx.stroke();}
    }
    ctx.setLineDash([]);ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold 16px Arial';
    const markers=new Map();
    for(const n of nodes){
      const [lonX,latY]=coords.get(n.id);
      const offsets=[[0,0],[-25,0],[25,0],[0,-25],[0,25],[-23,-23],[23,23],[-23,23],[23,-23]];
      const valid=offsets.map(([dx,dy])=>[lonX+dx,latY+dy]).filter(([x,y])=>x>=11 && x<=w-11 && y>=11 && y<=h-11);
      const point=valid.find(([x,y])=>[...markers.values()].every(([mx,my])=>Math.hypot(x-mx,y-my)>=23)) || valid[0] || [lonX,latY];
      markers.set(n.id,point);
      if(point[0]!==lonX || point[1]!==latY){ctx.strokeStyle='#346e69';ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(lonX,latY);ctx.lineTo(...point);ctx.stroke();}
    }
    nodes.forEach((n,i)=>{const [x,y]=markers.get(n.id);ctx.fillStyle='#145d57';ctx.beginPath();ctx.arc(x,y,11,0,Math.PI*2);ctx.fill();ctx.fillStyle='white';ctx.fillText(String(i+1),x,y+.6);});
    canvas.onclick=e=>{const rect=canvas.getBoundingClientRect(),x=(e.clientX-rect.left)*w/rect.width,y=(e.clientY-rect.top)*h/rect.height;
      const hit=nodes.map(n=>({id:n.id,d:Math.hypot(markers.get(n.id)[0]-x,markers.get(n.id)[1]-y)})).sort((a,b)=>a.d-b.d)[0];
      if(hit && hit.d<18)selectHub(s,hit.id);};
  }
  function selectHub(s,id){
    port=id;view='all';group='';search='';evidenceFilter='';
    s.root.querySelector('#cf-port').value=id;s.root.querySelector('#cf-group').value='';s.root.querySelector('#cf-search').value='';
    list(s);s.root.querySelector('#cf-list-head')?.scrollIntoView({block:'nearest'});
  }
  function syncChart(s,p,r){
    const select=s.root.querySelector('[data-contract]');
    const contracts=s.contracts.filter(c=>c.product===p.code);
    const selected=contracts.find(c=>c.symbol===s.chosen[p.code])||contracts.find(c=>c.symbol===r.contract)||contracts[0];
    select.replaceChildren(...contracts.map(c=>new Option(c.symbol,c.symbol,false,c===selected)));
    select.disabled=!selected;
    if(!selected)select.add(new Option('暂无本地行情'));
    select.onchange=()=>{s.chosen[p.code]=select.value;syncQuote(s,p);updateQuote(s);};
    window.WorkbenchCommodityChart.mount(s.root.querySelector('[data-cf-contract-chart]'),{
      symbol:p.code,name:p.name,contract:selected?.symbol||'',unit:selected?.unit||p.unit,available_periods:selected?.has_minutes?[1,3,5,15,30,60]:[],
      load:params=>request(base+'/history?'+new URLSearchParams({symbol:params.symbol,contract:params.contract,mode:params.mode,period:params.period}))});
  }
  function syncQuote(s,p){
    const contracts=s.contracts.filter(c=>c.product===p.code);
    const c=contracts.find(x=>x.symbol===s.chosen[p.code])||contracts[0];if(!c)return;
    const pct=c.previous_settle>0&&Number.isFinite(c.close)?(c.close/c.previous_settle-1)*100:null;
    s.quotes.set(p.code,{price:c.close,contract:c.symbol,volume:c.volume,status:'archived',source_time:c.date,
      change_pct:pct,alert:Number.isFinite(pct)&&Math.abs(pct)>=3});
  }
  async function loadEvidence(s){
    const code=selection,id=++s.detailEpoch;
    try{
      const data=await request(base+'/'+encodeURIComponent(code)+'/evidence');
      if(s!==active||id!==s.detailEpoch)return;
      s.detailEvidence=data;causes(s);evidence(s,data);
    }catch(err){if(s===active&&id===s.detailEpoch)s.root.querySelector('#cf-evidence').textContent=err.message;}
  }
  async function companyMode(s,enabled,code) {
    s.companyMode=enabled;
    s.root.querySelector('.cf-grid').hidden=enabled;
    s.root.querySelector('#cf-company-area').hidden=!enabled;
    s.root.querySelector('[data-cf-company-tab]').setAttribute('aria-pressed',String(enabled));
    if(enabled){
      s.companies ||= window.WorkbenchCompanyCompare.mount(s.root.querySelector('#cf-company-area'),{
        products:s.products,readPacket:key=>request(base+'/'+encodeURIComponent(key)+'/research'),
        reloadIndex:()=>request(base+'/research-index'),esc,fmt,sourceLink
      });
      s.companies.setIndex(await request(base+'/research-index'));s.companies.open(code||'');
    }
    list(s);
  }
  async function mount(){
    unmount();const root=document.getElementById('commodity-workspace');if(!root)return;
    const s=active={root,main:root.querySelector('#cf-main'),quotes:new Map(),detailEpoch:0,chosen:{}};
    try{
      const packet=await request(base);if(s!==active)return;
      s.products=packet.products;s.network=packet.geography;s.contracts=packet.contracts;s.received=true;
      s.byCode=new Map(s.products.map(p=>[p.code,p]));states.archived='本地日线';
      for(const p of s.products)syncQuote(s,p);
      selection=[...s.quotes.keys()][0]||s.products[0]?.code;
      layout(s);select(s,selection);list(s);
      root.querySelector('#cf-covered').textContent=s.quotes.size;
      root.querySelector('#cf-count').textContent=[...s.quotes.values()].filter(x=>x.alert).length;
      root.querySelector('#cf-method').textContent='默认显示每个品种最新交易日成交量最大的本地合约。日线异动按同合约收盘相对上次结算变动达到 3% 标记。';
      root.querySelector('#cf-time').textContent=packet.as_of?'最新合约日期 '+packet.as_of:'等待用户同步合约行情';
      root.querySelector('#cf-group').onchange=e=>{group=e.target.value;list(s);};
      root.querySelector('#cf-port').onchange=e=>{port=e.target.value;list(s);};
      root.querySelector('#cf-search').oninput=e=>{search=e.target.value;list(s);};
      root.addEventListener('change',async e=>{
        if(!e.target.matches('[data-evidence-file]')||!e.target.files.length)return;
        const code=selection,file=e.target.files[0],note=root.querySelector('#cf-catalog-message');
        try{
          const packet=JSON.parse(await file.text());
          await request(base+'/'+encodeURIComponent(code)+'/evidence',{method:'POST',body:JSON.stringify(packet)});
          note.textContent='已保存 '+code+' 的本地研究资料。';if(selection===code)select(s,code);
        }catch(err){note.textContent='导入失败 · '+err.message;}
      });
      root.addEventListener('click',e=>{
        const b=e.target.closest('button');if(!b)return;
        if(b.dataset.code)select(s,b.dataset.code);
        else if(b.dataset.view){view=b.dataset.view;companyMode(s,false);}
        else if(b.hasAttribute('data-cf-company-tab')||b.hasAttribute('data-cf-company-open'))companyMode(s,true,b.dataset.cfCompanyOpen);
        else if(b.dataset.ccJump||b.dataset.cfProfileProduct){companyMode(s,false);select(s,b.dataset.ccJump||b.dataset.cfProfileProduct);}
        else if(b.dataset.hub)selectHub(s,b.dataset.hub);
        else if(b.hasAttribute('data-example')){
          const example={symbol:selection,observations:[{label:'填写观测指标',kind:'库存',date:'',value:null,unit:'吨',source_url:'',note:''}],
            checks:[],findings:[],sources:[],company_evidence:[],
            voyages:{rows:[],flows:[],notes:[]},inventory:{series:[],scenes:[],sources:[]},
            exposure:{pairs:[],plant:[],downstream:[],disclosures:[]},validation:{cases:[],sources:[]}
};
          const href=URL.createObjectURL(new Blob([JSON.stringify(example,null,2)],{type:'application/json'}));
          const a=document.createElement('a');a.href=href;a.download=selection+'-research.json';a.click();
          setTimeout(()=>URL.revokeObjectURL(href),1000);
        }else if(b.dataset.save){
          const name=b.dataset.save,key=selection+'|'+name;
          if(interests.has(key))interests.delete(key);else interests.set(key,{code:selection,name});
          try{localStorage.setItem(interestKey,JSON.stringify([...interests]));}catch{}
          b.outerHTML=productButton(selection,name);if(view==='saved')list(s);
        }
      });
    }catch(err){if(s===active)root.querySelector('#cf-catalog-message').textContent=err.message;}
  }
  function unmount(){active=null;}
  window.WorkbenchCommodities={panel,mount,unmount,refresh:mount};
})();
