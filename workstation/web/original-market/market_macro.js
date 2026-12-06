/* Independent cached macro panel; no browser request goes to a data vendor. */
(() => {
  'use strict';
  const BASE='/api/workbench/market-macro';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const numeric=v=>v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v));
  const fmt=v=>numeric(v)?Number(v).toLocaleString('zh-CN',{maximumFractionDigits:4}):'暂无数据';
  const stamp=v=>v?String(v).replace('T',' ').slice(0,19):'尚未采集';
  const priority=['cn_cpi:nt_yoy','cn_pmi:pmi010000','us_tycr:y10','us_tycr:spread_10y_2y','fx_usdcnh:bid_close','index_spx:close','index_n225:close','index_gdaxi:close','hibor:1m','cn_m:m2_yoy','shibor:1w','cn_gdp:gdp_yoy'];
  let active=null;
  function panel(){return `<section id="mw-global-macro" class="mw-card mm-shell" aria-label="全球宏观数据"><div class="mw-cardhead"><div><h2>全球宏观</h2><small>经济发布 · 利率与流动性 · 全球市场</small></div><label><input type="checkbox" data-mm="auto">自动采集</label><button type="button" data-mm="refresh">检查最新发布</button></div><p class="mm-note">宏观随来源发布更新；日度与财经日历每30分钟检查，月度与季度每6小时检查。</p><div class="mm-controls"><label>地区 <select data-mm="region" aria-label="宏观地区"><option value="">全部地区</option></select></label><label>指标类别 <select data-mm="category" aria-label="宏观指标类别"><option value="">全部类别</option></select></label><label class="mm-search">搜索 <input type="search" data-mm="search" aria-label="搜索宏观指标与事件" placeholder="通胀 / 非农 / 利率 / 国家"></label></div><p data-mm="status" class="mm-status" role="status">读取本地宏观缓存…</p><div data-mm="cards" class="mm-cards"></div><button type="button" data-mm="expand" class="mm-expand" hidden>展开全部指标</button><section class="mm-history"><div class="mm-chart-head"><label>历史指标 <select data-mm="series" aria-label="选择宏观历史指标"></select></label><button type="button" data-mm="reset">重置图表</button></div><div data-mm="chart-title" class="mm-chart-title"></div><div data-mm="chart" class="mm-chart" tabindex="0" aria-label="宏观历史图，可滚轮缩放及拖动"></div><div data-mm="tooltip" class="mm-tooltip" role="status">移到图表查看具体值；滚轮缩放，拖动平移。</div><input data-mm="pan" type="range" min="0" max="0" value="0" aria-label="移动宏观历史区间"><p data-mm="chart-source" class="mm-note"></p></section><section class="mm-calendar"><div class="mm-chart-head"><h3>全球经济发布日历</h3><select data-mm="events-mode" aria-label="财经日历筛选"><option value="">已发布与预告</option><option value="released">已有公布值</option><option value="upcoming">等待公布</option></select></div><p data-mm="calendar-note" class="mm-note"></p><div data-mm="events" class="mm-events"></div><button type="button" data-mm="more" hidden>查看更多事件</button></section><details class="mm-evidence"><summary>来源状态与数据口径</summary><div data-mm="sources"></div><p class="mm-note">统计期不等于公布时间。保留首次收到时间与修订记录；当前宏观面板用于观察，尚未接入自动策略信号。外汇日线沿用来源 GMT 日期。</p></details></section>`;}
  function valid(a){return active===a&&a.host.isConnected;}
  function el(a,key){return a.host.querySelector(`[data-mm="${key}"]`);}
  async function request(a,path,body){
    const ctl=new AbortController();a.controllers.add(ctl);const t=setTimeout(()=>ctl.abort(),20000);
    try{const r=await fetch(BASE+path,{credentials:'same-origin',cache:'no-store',signal:ctl.signal,...(body!==undefined?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();if(!r.ok)throw Error(data.detail||data.message||'本地服务读取失败');return data;}
    finally{clearTimeout(t);a.controllers.delete(ctl);}
  }
  function filters(a){return {region:el(a,'region').value,category:el(a,'category').value,q:el(a,'search').value.trim().toLowerCase()};}
  function filteredCards(a){const f=filters(a),rank=id=>priority.includes(id)?priority.indexOf(id):100;return (a.data?.cards||[]).filter(x=>(!f.region||x.region===f.region)&&(!f.category||x.category===f.category)&&(!f.q||[x.label,x.region,x.category,x.api].join(' ').toLowerCase().includes(f.q))).sort((a,b)=>rank(a.id)-rank(b.id));}
  function options(a,key,values,label){const node=el(a,key),current=node.value;node.innerHTML=`<option value="">${label}</option>`+values.map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('');node.value=values.includes(current)?current:'';}
  function spark(values){if(values.length<2)return '';const ys=values.map(x=>x.value),min=Math.min(...ys),span=Math.max(...ys)-min||1;return `<svg class="mm-spark" viewBox="0 0 160 32" aria-hidden="true"><polyline points="${values.map((x,i)=>`${i*160/(values.length-1)},${29-(x.value-min)/span*25}`).join(' ')}"/></svg>`;}
  function renderCards(a){
    const cards=filteredCards(a),visible=a.expanded?cards:cards.slice(0,12);
    el(a,'cards').innerHTML=visible.map(c=>`<button type="button" class="mm-metric ${c.id===a.selected?'mm-selected':''}" data-mm-series="${esc(c.id)}"><span class="mm-metric-label">${esc(c.label)}</span><strong>${esc(fmt(c.value))}<small>${numeric(c.value)?esc(c.unit):''}</small></strong><span>${esc(c.region)} · ${esc(c.frequency)} · ${esc(c.period||'数据期未知')}</span>${spark(c.sparkline||[])}<span class="mm-metric-status ${c.error_code?'mm-warning':''}">${c.error_code?'本次采集未成功，保留历史值':c.status==='NOT_COLLECTED'?'等待首次采集':!numeric(c.value)?'该字段尚未返回有效值':'最近检查 '+esc(stamp(c.checked_at))}</span></button>`).join('')||'<p class="mm-empty">没有符合筛选条件的指标。</p>';
    el(a,'expand').hidden=cards.length<=12;el(a,'expand').textContent=a.expanded?'收起指标':`展开全部 ${cards.length} 个指标`;
    const old=el(a,'series').value;el(a,'series').innerHTML=cards.map(c=>`<option value="${esc(c.id)}">${esc(c.label)}${numeric(c.value)?'':'（暂无值）'}</option>`).join('');
    const selected=cards.some(x=>x.id===a.selected)?a.selected:(cards.find(x=>numeric(x.value))||cards[0])?.id;
    if(selected){el(a,'series').value=selected;if(selected!==a.selected||!a.history)select(a,selected);}
    else{a.selected=null;a.history=null;draw(a);}
  }
  function renderEvents(a){
    const f=filters(a),mode=el(a,'events-mode').value;
    const rows=(a.data?.calendar||[]).filter(x=>(!f.region||x.country===f.region)&&(!f.q||[x.country,x.event,x.currency].join(' ').toLowerCase().includes(f.q))&&(!mode||(mode==='released'?(x.value!==null&&x.value!==undefined&&x.value!==''):!x.value)));
    const shown=rows.slice(0,a.eventLimit),value=v=>esc(v===null||v===undefined||v===''?'未提供':v);
    el(a,'events').innerHTML=shown.length?`<table><thead><tr><th>来源日期 / 时刻</th><th>地区</th><th>事件</th><th>公布值</th><th>前值</th><th>预测值</th></tr></thead><tbody>${shown.map(e=>`<tr><td>${esc(e.date)}<small>${esc(e.time||'时刻未知')}</small></td><td>${esc(e.country)}<small>${esc(e.currency)}</small></td><td>${esc(e.event)}</td><td>${value(e.value)}</td><td>${value(e.pre_value)}</td><td>${value(e.fore_value)}</td></tr>`).join('')}</tbody></table>`:'<p class="mm-empty">当前筛选下暂无财经事件。接口错误与覆盖范围可在来源状态查看。</p>';
    el(a,'more').hidden=shown.length>=rows.length;el(a,'more').textContent=`再显示50条（已显示 ${shown.length} / ${rows.length}）`;
    const truncated=(a.data?.sources||[]).filter(x=>x.possibly_truncated).length;
    el(a,'calendar-note').textContent=`近14日及未来2日，按来源原始时刻展示（时区未认证）。${rows.length}条符合条件。${truncated?`${truncated}个日期触及单日100条上限，覆盖可能不完整。`:''}预测值来自供应商，并非本系统预测。`;
  }
  function renderSources(a){
    const sources=a.data?.sources||[],labels={AVAILABLE:'读取成功',EMPTY:'本次无记录',ERROR:'读取失败'};
    el(a,'sources').innerHTML=`<div class="mm-events"><table><thead><tr><th>接口 / 请求分区</th><th>状态</th><th>检查时间</th><th>最近成功</th><th>原因</th></tr></thead><tbody>${sources.map(s=>`<tr><td>${esc(s.id)}</td><td>${esc(labels[s.status]||s.status)}</td><td>${esc(stamp(s.checked_at))}</td><td>${esc(stamp(s.last_success_at))}</td><td>${esc([s.error_code,s.error_detail,s.possibly_truncated?'返回达到100条，可能不完整':''].filter(Boolean).join(' · ')||'—')}</td></tr>`).join('')}</tbody></table></div>`;
  }
  async function load(a){
    if(!valid(a)||a.loading)return;a.loading=true;
    try{const data=await request(a,'/snapshot');if(!valid(a))return;const changed=data.updated_at!==a.data?.updated_at;a.data=data;
      el(a,'status').textContent=(data.running?'后台正在检查新发布，已收到的数据逐项显示。':'本地缓存 · ')+` 最近保存 ${stamp(data.updated_at)} · ${data.cards.filter(x=>numeric(x.value)).length}/${data.cards.length} 个指标有值`+(data.worker_error?' · 后台采集异常：'+data.worker_error:'');
      el(a,'refresh').disabled=Boolean(data.running);
      if(changed||!a.rendered){options(a,'region',data.regions||[],'全部地区');options(a,'category',data.categories||[],'全部类别');renderCards(a);renderEvents(a);renderSources(a);a.rendered=true;if(a.selected&&a.history&&changed)select(a,a.selected,true);}
    }catch(e){if(valid(a)&&e.name!=='AbortError')el(a,'status').textContent='本地宏观暂时读取失败，保留现有画面：'+e.message;}
    finally{a.loading=false;if(valid(a)){clearTimeout(a.timer);a.timer=setTimeout(()=>load(a),a.data?.running?5000:30000);}}
  }
  async function select(a,id,keepWindow=false){
    a.selected=id;const serial=++a.serial;
    el(a,'series').value=id;
    for(const node of a.host.querySelectorAll('[data-mm-series]'))node.classList.toggle('mm-selected',node.dataset.mmSeries===id);
    try{const h=await request(a,'/history?series_id='+encodeURIComponent(id));if(!valid(a)||serial!==a.serial)return;a.history=h;if(!keepWindow){a.count=h.rows?.length||0;a.offset=0;}draw(a);}
    catch(e){if(valid(a)&&serial===a.serial&&e.name!=='AbortError')el(a,'chart').textContent='历史记录读取失败：'+e.message;}
  }
  function chartRows(a){const rows=(a.history?.rows||[]).filter(x=>numeric(x.value));a.count=Math.max(Math.min(rows.length,a.count||rows.length),Math.min(5,rows.length));a.offset=Math.max(0,Math.min(rows.length-a.count,a.offset||0));return rows.slice(a.offset,a.offset+a.count);}
  function draw(a){
    const h=a.history,rows=chartRows(a),host=el(a,'chart'),pan=el(a,'pan');pan.max=Math.max(0,(h?.rows?.length||0)-rows.length);pan.value=a.offset||0;pan.disabled=!Number(pan.max);
    el(a,'chart-title').textContent=h?.label?`${h.label} · ${h.unit}`:'选择一个指标查看历史';
    el(a,'chart-source').innerHTML=h?.source?`${esc(h.source)} · ${esc(h.period_note)} · ${rows.length}条可见 / ${h.rows?.length||0}条历史 · <a href="${esc(h.documentation)}" target="_blank" rel="noopener">接口说明 ↗</a>`:'';
    if(!rows.length){host.innerHTML='<div class="mm-empty">该指标还没有有效历史数据。</div>';a.geometry=null;return;}
    const width=Math.max(300,host.clientWidth||800),height=240,l=76,r=24,t=20,b=37,ys=rows.map(x=>Number(x.value)),low=Math.min(...ys),high=Math.max(...ys),pad=(high-low)*.08||Math.max(Math.abs(low)*.03,.1),min=low-pad,max=high+pad;
    const x=i=>l+(width-l-r)*(rows.length===1?.5:i/(rows.length-1)),y=v=>t+(height-t-b)*(max-v)/(max-min);
    const points=rows.map((row,i)=>`${x(i).toFixed(2)},${y(row.value).toFixed(2)}`).join(' '),ticks=[0,.25,.5,.75,1];
    host.innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(h.label)}历史变化"><title>${esc(h.label)}，${esc(rows[0].period)}至${esc(rows.at(-1).period)}</title>${ticks.map(q=>`<line x1="${l}" x2="${width-r}" y1="${t+q*(height-t-b)}" y2="${t+q*(height-t-b)}" class="mm-gridline"/><text x="${l-8}" y="${t+q*(height-t-b)+4}" text-anchor="end">${esc(fmt(max-q*(max-min)))}</text>`).join('')}<polyline class="mm-line" points="${points}"/><circle cx="${x(rows.length-1)}" cy="${y(rows.at(-1).value)}" r="3" fill="#087d71"/><text x="${l}" y="${height-10}">${esc(rows[0].period)}</text><text x="${width-r}" y="${height-10}" text-anchor="end">${esc(rows.at(-1).period)}</text></svg>`;
    a.geometry={rows,width,l,r};
  }
  function tooltip(a,event){const g=a.geometry;if(!g)return;const rect=el(a,'chart').getBoundingClientRect(),i=Math.max(0,Math.min(g.rows.length-1,Math.round(((event.clientX-rect.left)/rect.width*g.width-g.l)/(g.width-g.l-g.r)*(g.rows.length-1))));const row=g.rows[i];el(a,'tooltip').textContent=`${row.period} · ${fmt(row.value)} ${a.history.unit} · 首次收到 ${stamp(row.first_seen_at)}${row.publication_time?' · 来源公布 '+row.publication_time:''}`;}
  function destroy(){if(!active)return;clearTimeout(active.timer);for(const c of active.controllers)c.abort();active.resize?.disconnect();active.cleanups.forEach(fn=>fn());active=null;}
  function mount(parent){
    destroy();const host=parent?.matches?.('.mm-shell')?parent:parent?.querySelector?.('.mm-shell');if(!host)return null;
    const a=active={host,data:null,history:null,selected:null,serial:0,controllers:new Set(),cleanups:[],eventLimit:50,expanded:false,count:0,offset:0};
    function on(node,type,fn,opts){node.addEventListener(type,fn,opts);a.cleanups.push(()=>node.removeEventListener(type,fn,opts));}
    for(const key of ['region','category','search'])on(el(a,key),key==='search'?'input':'change',()=>{a.eventLimit=50;renderCards(a);renderEvents(a);});
    on(el(a,'expand'),'click',()=>{a.expanded=!a.expanded;renderCards(a);});
    on(el(a,'cards'),'click',e=>{const card=e.target.closest('[data-mm-series]');if(card)select(a,card.dataset.mmSeries);});
    on(el(a,'series'),'change',()=>select(a,el(a,'series').value));on(el(a,'events-mode'),'change',()=>{a.eventLimit=50;renderEvents(a);});on(el(a,'more'),'click',()=>{a.eventLimit+=50;renderEvents(a);});
    on(el(a,'reset'),'click',()=>{a.count=a.history?.rows?.length||0;a.offset=0;draw(a);});on(el(a,'pan'),'input',()=>{a.offset=Number(el(a,'pan').value);draw(a);});
    on(el(a,'refresh'),'click',async()=>{el(a,'refresh').disabled=true;try{const r=await request(a,'/refresh',{});if(valid(a)){el(a,'status').textContent=r.message;load(a);}}catch(e){if(valid(a)){el(a,'refresh').disabled=false;el(a,'status').textContent='采集未提交：'+e.message;}}});
    const chart=el(a,'chart');on(chart,'wheel',e=>{if(!a.geometry)return;e.preventDefault();const old=a.count,factor=e.deltaY>0?1.25:.8,total=a.history.rows.length;a.count=Math.max(5,Math.min(total,Math.round(old*factor)));a.offset+=Math.floor((old-a.count)/2);draw(a);},{passive:false});
    on(chart,'pointerdown',e=>{if(!a.geometry||e.button!==0)return;a.drag={x:e.clientX,offset:a.offset};chart.setPointerCapture(e.pointerId);});on(chart,'pointermove',e=>{if(a.drag&&a.geometry){a.offset=a.drag.offset-Math.round((e.clientX-a.drag.x)/chart.clientWidth*a.count);draw(a);}tooltip(a,e);});on(chart,'pointerup',()=>{a.drag=null;});on(chart,'pointercancel',()=>{a.drag=null;});
    on(chart,'keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();a.offset+=(e.key==='ArrowLeft'?-1:1)*Math.max(1,Math.round(a.count*.1));draw(a);}});
    if(window.ResizeObserver){a.resize=new ResizeObserver(()=>{if(valid(a)&&a.history)draw(a);});a.resize.observe(chart);}
    request(a,'/auto').then(v=>{if(valid(a))el(a,'auto').checked=v.enabled;}).catch(()=>{});
    on(el(a,'auto'),'change',async e=>{
      try{await request(a,'/auto',{enabled:e.target.checked});}
      catch(err){if(valid(a)){el(a,'auto').checked=!el(a,'auto').checked;el(a,'status').textContent=err.message;}}
    });
    load(a);return a;
  }
  window.MarketMacro={panel,mount,destroy};
})();
