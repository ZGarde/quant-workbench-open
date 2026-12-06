/* Company exposure comparisons within the commodity research workspace. */
(() => {
  'use strict';
  const savedKey='alpha.commodities.companyComparison.v1';
  const kindName={disclosure:'公司经营披露',study:'历史研究披露',cargo:'本票船货凭证'};
  const webUrl=url=>typeof url==='string'&&/^https?:\/\//i.test(url);
  const beijingWallClock=ms=>new Date(ms+8*3600000).toISOString().slice(0,19);
  const asOfQuantity=r=>Number.isFinite(r.reported_quantity)?r.reported_quantity.toLocaleString('zh-CN',{maximumFractionDigits:20}):'';

  function publicationAsOf(r){
    const original=r.asof_source_url||r.source_url;
    if(!webUrl(original))return null;
    if(webUrl(r.visibility_url)&&typeof r.public_by==='string'&&
       /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(r.public_by)){
      const time=Date.parse(r.public_by);
      if(Number.isFinite(time))return {time,original,proof:r.visibility_url,
        label:'最迟已公开 '+beijingWallClock(time).replace('T',' ').replace(/:00$/,'')+' 北京时间'};
    }
    if(webUrl(r.listing_url)&&typeof r.listing_date==='string'&&/^\d{4}-\d\d-\d\d$/.test(r.listing_date)){
      const midnight=Date.parse(r.listing_date+'T00:00:00+08:00');
      if(Number.isFinite(midnight)&&beijingWallClock(midnight).startsWith(r.listing_date+'T')){
        return {time:midnight+86400000,original,proof:r.listing_url,
          label:(r.listing_venue||'公告栏')+'列示 '+r.listing_date+'，按次日北京时间 00:00 纳入'};
      }
    }
    return null;
  }

  function mount(root,{products,readPacket,reloadIndex,esc,fmt,sourceLink}){
    const saved=new Set();
    try{const keys=JSON.parse(localStorage.getItem(savedKey)||'[]');if(Array.isArray(keys))for(const k of keys)if(typeof k==='string')saved.add(k);}catch{}
    const packets=new Map(),moves=new Map(),spreadInputs=new Map();
    const spreadFacts=new WeakMap();
    let index=null,productCode='',term='',role='',onlySaved=false;
    let asOf=false,returnProduct='',requestVersion=0,displayedCutoff='';
    root.innerHTML=`<header class="cf-cc-head"><div><h2>公司敞口对照</h2><p data-cc-count aria-live="polite"></p></div><button type="button" data-cc-refresh>更新公司资料</button></header>
      <div class="cf-cc-filters"><label>品种<select data-cc-product><option value="">全部品种</option>${products.map(p=>`<option value="${esc(p.code)}">${esc(p.name)} · ${esc(p.code)}</option>`).join('')}</select></label>
      <label data-cc-normal>公司或实物线索<input type="search" data-cc-search placeholder="公司、股票代码、子公司或船名"></label>
      <label data-cc-normal>业务关系<select data-cc-role><option value="">全部关系</option><option value="purchase">采购原料</option><option value="sale">销售产品</option><option value="processing">加工用料</option><option value="planting">种植原料</option><option value="project_owner">工程发包</option><option value="contractor">工程承包</option><option value="cargo">本票船货</option><option value="study">历史研究</option></select></label>
      <label data-cc-normal class="cf-cc-checkbox"><input type="checkbox" data-cc-only>仅看已选</label>
      <button type="button" data-cc-asof-enter>按当时时点查公司公告</button>
      <label data-cc-asof-controls hidden>截止时间（北京时间）<input type="datetime-local" data-cc-asof-time></label>
      <button type="button" data-cc-asof-exit hidden>返回当前资料</button></div>
      <div data-cc-picks></div><div data-cc-results></div>`;
    const productByCode=new Map(products.map(p=>[p.code,p]));
    const key=(code,stock)=>code+'|'+stock;
    const currentRows=()=>products.flatMap(p=>(index?.[p.code]?.company_evidence||[]).map(c=>({c,p,key:key(p.code,c.stock_code)})));
    const fallback=(record,group)=>record.period||record.period_end||record.published_at||group.entity;
    const quantity=r=>Number.isFinite(r.reported_quantity)?fmt(r.reported_quantity)+' '+esc(r.reported_unit||''):'';
    const kind=g=>kindName[g.kind]||g.kind;
    const amount=(r,g)=>quantity(r)||(g.kind==='cargo'?esc(r.quantity_basis||'吨数见凭证'):'');
    function extraSources(r){
      const sources=new Map((r.additional_sources||[]).filter(x=>x.url).map(x=>[x.url,x.title||x.label||'相关披露']));
      if(r.listing_url)sources.set(r.listing_url,r.listing_venue||'公告栏记录');
      if(r.visibility_url)sources.set(r.visibility_url,'核对公开可见时间');
      if(r.receiver_security_source_url)sources.set(r.receiver_security_source_url,'核实上市主体');
      return sources.size?'<small>'+Array.from(sources,([url,label])=>sourceLink(label,url)).join('　')+'</small>':'';
    }
    function publication(r){
      const oldDocument=r.publication_basis==='公告落款日期';
      const documentDate=r.document_date||(oldDocument?r.published_at:null);
      const dates=[];
      if(documentDate)dates.push('公告落款 '+esc(documentDate));
      if(r.listing_date)dates.push(esc(r.listing_venue||'公告栏')+'列示 '+esc(r.listing_date));
      if(r.public_by)dates.push('最迟已公开 '+esc(r.public_by.replace('T',' ').replace('+08:00',' 北京时间')));
      else if(r.published_at&&!r.listing_date&&!oldDocument)dates.push('公开 '+esc(r.published_at));
      return dates.length?'<small>'+dates.join(' · ')+'</small>':'';
    }
    function evidence(r,g){
      return `<div class="cf-cc-fact"><strong>${esc(g.metric||g.product||g.role_label)}　${amount(r,g)}</strong>
        <small>${[kind(g),g.entity,fallback(r,g)].filter(Boolean).map(esc).join(' · ')} · ${sourceLink(r.page?'原件第 '+r.page+' 页':'资料原件',r.source_url)}</small>
        ${r.scope?'<p>'+esc(r.scope)+'</p>':''}${r.transmission?'<p>'+esc(r.transmission)+'</p>':''}
        ${r.share_denominator?'<small>比例分母 · '+esc(r.share_denominator)+'</small>':''}
        ${publication(r)}${extraSources(r)}</div>`;
    }
    function eligible(p,g){
      const r=g.latest;
      return g.kind==='disclosure'&&r?.scenario_eligible===true&&['purchase','sale'].includes(g.role)&&
        Number.isFinite(r.quantity)&&r.quantity>0&&p.unit==='元/'+r.unit;
    }
    function moveText(p,g){
      const change=moves.get(p.code),r=g.latest;
      if(!Number.isFinite(change))return '';
      const name=g.role==='purchase'?'采购支出':'销售金额';
      const delta=r.quantity*change/10000;
      if(!Number.isFinite(delta))return '<small>变动金额超出可计算范围。</small>';
      const billions=Math.abs(delta)>=10000?'（约 '+fmt(Math.abs(delta)/10000)+' 亿元）':'';
      return `<small class="cf-cc-result">${name}${delta===0?'不变':(delta>0?'增加 ':'减少 ')+fmt(Math.abs(delta))+' 万元'+billions}</small>`;
    }
    function chosenEvidence(p,c){
      const groups=c.groups||[];
      const inventory=groups.map(g=>g.latest?.inventory_series_id).find(Boolean);
      const shown=new Set(groups.map(g=>g.latest?.id));
      const otherProducts=currentRows().filter(row=>row.c.stock_code===c.stock_code&&row.p.code!==p.code)
        .map(row=>({p:row.p,groups:row.c.groups.filter(g=>g.source_product_code===row.p.code&&g.kind==='disclosure'&&!shown.has(g.latest?.id))}))
        .filter(row=>row.groups.length);
      const related=otherProducts.map(row=>`<button type="button" class="cf-chip" data-cc-related="${esc(row.p.code)}" data-cc-stock="${esc(c.stock_code)}">${esc(row.p.name)} · ${esc([...new Set(row.groups.map(g=>g.role_label))].join('、'))}</button>`).join(' ');
      return `<article class="cf-cc-choice" data-cf-source-code="${esc(p.code)}"><div class="cf-cc-title"><div><b>${esc(c.company)}</b><small class="mono">${esc(c.stock_code)}</small></div>
        <button type="button" data-cc-toggle="${esc(key(p.code,c.stock_code))}" aria-label="移出${esc(c.company)}">移出</button></div>
        <button type="button" class="cf-cc-jump" data-cf-profile-stock="${esc(c.stock_code)}" data-cf-profile-product="${esc(p.code)}">查产品型号、规模与交易关系</button>
        ${groups.filter(g=>g.latest).map(g=>`<div class="cf-cc-choice-line"><small>${[g.entity||c.company,fallback(g.latest,g),kind(g)].filter(Boolean).map(esc).join(' · ')}</small>
          <b>${esc(g.metric||g.product||g.role_label)}　${amount(g.latest,g)}</b>
          ${eligible(p,g)?`<span data-cc-impact="${esc(g.latest.id)}">${moveText(p,g)}</span>`:''}
          ${g.latest.scope?'<small>'+esc(g.latest.scope)+'</small>':''}
          ${g.latest.transmission?'<small>'+esc(g.latest.transmission)+'</small>':''}
          ${publication(g.latest)}${sourceLink(g.latest.page?'第 '+g.latest.page+' 页':'资料原件',g.latest.source_url)}${extraSources(g.latest)}</div>`).join('')}
          ${inventory?`<details class="cf-r-method" data-cc-stock-series="${esc(inventory)}" data-cc-issuer="${esc(c.stock_code)}"><summary>核对公司披露的产品库存</summary><div aria-live="polite"></div></details>`:''}
          ${related?'<div><small>同一家公司在其他品种的经营披露</small>'+related+'</div>':''}</article>`;
    }
    function drawPicks(){
      const rows=currentRows().filter(x=>saved.has(x.key)&&(!productCode||x.p.code===productCode));
      const byProduct=new Map();
      for(const row of rows){if(!byProduct.has(row.p.code))byProduct.set(row.p.code,[]);byProduct.get(row.p.code).push(row.c);}
      root.querySelector('[data-cc-picks]').innerHTML=[...byProduct].map(([code,companies])=>{
        const p=productByCode.get(code),quantities=companies.flatMap(c=>c.groups.filter(g=>eligible(p,g))),hasQuantity=quantities.length>0;
        const periods=new Set(quantities.map(g=>g.latest.period_start+'|'+g.latest.period_end));
        return `<section class="cf-cc-comparison"><h3>${esc(p.name)} · 已选公司对照</h3>
          ${hasQuantity?`<label class="cf-cc-shock">假设公司实际购销价变动（${esc(p.unit)}）<input type="number" step="any" data-cc-price="${esc(code)}" value="${esc(moves.get(code)??'')}" placeholder="输入正值或负值"></label>
          <p class="cf-small">按披露期购销量固定测算，未扣套保、税费或成本转嫁。${periods.size>1?'所选数量覆盖不同期间，比较金额时须先统一期间。':''}实际购销价与期货报价的对应关系须另行核对。</p>`:''}
          <div class="cf-cc-choices">${companies.map(c=>chosenEvidence(p,c)).join('')}</div>
          <div data-cc-company-operations="${esc(code)}" data-cf-source-code="${esc(code)}"></div>
          ${companies.length>=2?`<details class="cf-r-method" data-cc-study="${esc(code)}"><summary>核查所选公司的历史表现</summary><div aria-live="polite">正在读取研究…</div></details>`:''}</section>`;
      }).join('');
      for(const host of root.querySelectorAll('[data-cc-company-operations]')){
        const code=host.dataset.ccCompanyOperations;
        window.WorkbenchCommodityEventOperations?.forSelection(host,code,byProduct.get(code),{esc,sourceLink});
      }
    }
    function matchesGroup(g){return !role||g.role===role||g.kind===role;}
    function drawResults(){
      if(asOf)return;
      const area=root.querySelector('[data-cc-results]'),q=term.trim().toLowerCase();
      const rows=currentRows().filter(({p,c,key})=>(!productCode||productCode===p.code)&&(!onlySaved||saved.has(key))&&
        (c.groups||[]).some(matchesGroup)&&[c.company,c.stock_code,p.name,p.code,...c.groups.flatMap(g=>[g.entity,g.latest?.vessel])].some(t=>String(t||'').toLowerCase().includes(q)));
      root.querySelector('[data-cc-count]').textContent=index?
        new Set(rows.map(r=>r.c.stock_code)).size+' 家上市公司 · '+new Set(rows.map(r=>r.p.code)).size+' 个品种 · '+rows.length+' 条公司与品种关系':'正在读取公司证据索引';
      if(!index){area.innerHTML='<p class="cf-blank">公司经营资料正在加载。</p>';return;}
      if(!rows.length){area.innerHTML='<p class="cf-blank">'+(onlySaved?'当前条件下没有已选公司。':productCode?'该品种在当前条件下没有可核实的上市公司记录。':'没有匹配的公司经营或船货记录。')+'</p>';return;}
      area.innerHTML=rows.map(({p,c,key:k})=>{
        const groups=c.groups.filter(g=>g.latest&&matchesGroup(g));
        return `<article class="cf-cc-row" data-cc-row="${esc(k)}" data-cf-source-code="${esc(p.code)}">
          <div class="cf-cc-title"><div><strong>${esc(c.company)}</strong><small><span class="mono">${esc(c.stock_code)}</span> · ${esc(p.name)} ${esc(p.code)}</small></div>
          <button type="button" data-cc-toggle="${esc(k)}" aria-pressed="${saved.has(k)}">${saved.has(k)?'移出对照':'加入对照'}</button></div>
          ${groups.map(g=>`<p class="cf-cc-line"><span>${esc(g.role_label||kind(g))}</span> ${esc(g.metric||g.product||'')}　<b>${amount(g.latest,g)}</b> <small>${esc(fallback(g.latest,g)||'')}</small></p>`).join('')}
          <details class="cf-r-method" data-cc-evidence><summary>经营主体、各期口径与来源</summary><div data-cc-facts>${groups.map(g=>evidence(g.latest,g)).join('')}</div></details>
          <button type="button" class="cf-cc-jump" data-cf-profile-stock="${esc(c.stock_code)}" data-cf-profile-product="${esc(p.code)}">查公司产品与交易关系</button>
          <button type="button" class="cf-cc-jump" data-cc-jump="${esc(p.code)}">查看${esc(p.name)}产业链研究</button></article>`;
      }).join('');
    }
    async function drawAsOf(version){
      const code=productCode,area=root.querySelector('[data-cc-results]'),count=root.querySelector('[data-cc-count]');
      const wallClock=root.querySelector('[data-cc-asof-time]').value;
      displayedCutoff=wallClock;
      const cutoff=Date.parse(wallClock+'+08:00');
      count.textContent='历史时点 · 仅查询已留存且可核实公开时间的公司公告。';
      area.replaceChildren();
      if(!code){area.textContent='请选择一个品种。';return;}
      if(!Number.isFinite(cutoff)){area.textContent='请输入完整的北京时间截止日期和时刻。';return;}
      area.textContent='正在读取该品种的历期公告…';
      try{
        const packet=await fullPacket(code);
        if(version!==requestVersion)return;
        if(packet?.symbol!==code||!Array.isArray(packet.company_evidence))throw Error();
        const companies=[];
        for(const company of packet.company_evidence){
          const rows=[];
          for(const group of company.groups||[]){
            if(group.kind!=='disclosure')continue;
            for(const r of group.records||[]){
              const publication=publicationAsOf(r);
              if(publication&&publication.time<=cutoff)rows.push({r,publication});
            }
          }
          if(rows.length)companies.push({company,rows:rows.sort((a,b)=>b.publication.time-a.publication.time)});
        }
        const disclosures=new Set(companies.flatMap(c=>c.rows.map(x=>x.publication.original.split('#')[0])));
        count.textContent='截至 '+wallClock.replace('T',' ')+' 北京时间 · '+companies.length+' 家公司 · '+disclosures.size+' 份可核公告原件';
        area.innerHTML='<p class="cf-small">只列本工作台已留存、可核实在截止时公开的公告。仅有公告栏日期的资料从次日零时纳入。</p>'+
          (companies.length?companies.map(({company,rows})=>`<article class="cf-cc-row" data-cc-asof-row="${esc(company.stock_code)}" data-cf-source-code="${esc(code)}">
            <div class="cf-cc-title"><div><strong>${esc(company.company)}</strong><small class="mono">${esc(company.stock_code)}</small></div></div>
            <button type="button" class="cf-cc-jump" data-cf-profile-stock="${esc(company.stock_code)}" data-cf-profile-product="${esc(code)}" data-cf-profile-cutoff="${esc(wallClock+'+08:00')}">查当时公开的产品与交易关系</button>
            ${rows.map(({r,publication:p})=>`<div class="cf-cc-fact" data-cc-asof-fact="${esc(r.id)}"><strong>${esc(r.metric)}　${asOfQuantity(r)} ${Number.isFinite(r.reported_quantity)?esc(r.reported_unit||''):''}</strong>
              ${r.period?'<small>'+esc(r.period)+'</small>':''}${r.asof_fact?'<p>'+esc(r.asof_fact)+'</p>':''}
              <small>${esc(p.label)}　${sourceLink(r.source_title||'公告原件',p.original)}　${sourceLink('核对公开时间',p.proof)}</small></div>`).join('')}</article>`).join(''):
            '<p class="cf-blank">已留存资料中未查到可确认在此时公开的公告。</p>');
      }catch{if(version===requestVersion)area.textContent='未能读取该品种的完整公告资料，可点击“更新公司资料”重试。';}
    }
    function draw(){
      const version=++requestVersion;
      const enter=root.querySelector('[data-cc-asof-enter]');
      enter.hidden=asOf;enter.disabled=!productCode;enter.title=productCode?'':'请先选择一个品种';
      root.querySelector('[data-cc-asof-controls]').style.display=asOf?'':'none';
      root.querySelector('[data-cc-asof-controls]').hidden=!asOf;
      root.querySelector('[data-cc-asof-exit]').hidden=!asOf;
      for(const label of root.querySelectorAll('[data-cc-normal]'))label.style.display=asOf?'none':'';
      if(asOf){root.querySelector('[data-cc-picks]').replaceChildren();drawAsOf(version);return;}
      drawPicks();drawResults();
    }
    function fullPacket(code){
      if(!packets.has(code)){
        const pending=readPacket(code).catch(error=>{if(packets.get(code)===pending)packets.delete(code);throw error;});
        packets.set(code,pending);
      }
      return packets.get(code);
    }
    async function showStudy(d){
      const box=d.querySelector('div'),code=d.dataset.ccStudy;
      try{
        const packet=await fullPacket(code),study=packet.validation;
        box.textContent=study?.summary_lines?.join(' · ')||study?.headline||'该品种暂无本地验证记录。';
      }catch(e){box.textContent=e.message;}
    }
    async function showAll(d){
      const row=d.closest('[data-cc-row]');if(!d.open||!row)return;
      const [code,stock]=row.dataset.ccRow.split('|');
      const latest=index?.[code]?.company_evidence?.find(c=>c.stock_code===stock);
      if(!latest?.groups.some(g=>matchesGroup(g)&&g.record_count>1))return;
      try{
        const data=await fullPacket(code),issuer=data.company_evidence?.find(c=>c.stock_code===stock);
        if(!d.isConnected||!issuer)return;
        d.querySelector('[data-cc-facts]').innerHTML=issuer.groups.filter(matchesGroup)
          .map(g=>(g.records?.length?g.records:[g.latest]).filter(Boolean).map(r=>evidence(r,g)).join('')).join('');
      }catch{if(d.isConnected)d.querySelector('[data-cc-facts]').insertAdjacentHTML('beforeend','<small>较早原件暂未读到。收起再展开可重试。</small>');}
    }
    root.addEventListener('toggle',e=>{
      if(e.target.matches('details[data-cc-stock-series]')&&e.target.open){
        const d=e.target,body=d.querySelector('div'),code=d.closest('[data-cf-source-code]').dataset.cfSourceCode;
        fullPacket(code).then(packet=>{
          if(!d.isConnected)return;
          const series=packet.inventory.series.find(item=>item.id===d.dataset.ccStockSeries&&item.stock_code===d.dataset.ccIssuer);
          if(!series){body.textContent='本版尚未取得该公司的实物库存披露。';return;}
          body.innerHTML='<p>'+series.points.map(pt=>esc(pt.date)+' · '+fmt(pt.value)+' '+esc(series.unit)).join(' → ')+'</p>'+
            '<small>'+esc(series.scope)+'。'+esc(series.note)+'</small><p>'+
            [sourceLink('核对库存原表',series.points.at(-1).source_url),...(series.followup_sources||[]).map(ref=>sourceLink(ref.title,ref.url))].join('　')+'</p>';
        }).catch(()=>{if(d.isConnected)body.textContent='本次未读到库存资料，收起再展开可重试。';});
      }
      if(e.target.matches('details[data-cc-spread]'))showCokingSpread(e.target);
      if(e.target.matches('details[data-cc-evidence]'))showAll(e.target);
      if(e.target.matches('details[data-cc-study]'))showStudy(e.target);
      if(e.target.matches('details[data-cc-operation]')&&e.target.open){
        const d=e.target,body=d.querySelector('div');
        fullPacket(d.dataset.ccOperation).then(p=>{if(d.isConnected)body.textContent=p.validation?.headline||'本机暂无经营核查记录。';})
          .catch(()=>{if(d.isConnected)body.textContent='经营资料暂未读到，收起再展开可重试。';});
      }
    },true);
    root.addEventListener('click',async e=>{
      if(e.target.closest('[data-cc-asof-enter]')&&productCode){
        returnProduct=productCode;asOf=true;
        const input=root.querySelector('[data-cc-asof-time]');
        root.querySelector('[data-cc-search]').value='';
        draw();input.focus({preventScroll:true});return;
      }
      if(e.target.closest('[data-cc-asof-exit]')){
        asOf=false;productCode=returnProduct;
        root.querySelector('[data-cc-asof-time]').value='';
        root.querySelector('[data-cc-product]').value=productCode;root.querySelector('[data-cc-search]').value=term;
        draw();root.querySelector('[data-cc-asof-enter]').focus({preventScroll:true});return;
      }
      const related=e.target.closest('[data-cc-related]');
      if(related){
        productCode=related.dataset.ccRelated;term=related.dataset.ccStock;role='';onlySaved=false;
        root.querySelector('[data-cc-product]').value=productCode;root.querySelector('[data-cc-search]').value=term;
        root.querySelector('[data-cc-role]').value='';root.querySelector('[data-cc-only]').checked=false;draw();
        const row=root.querySelector('[data-cc-results] [data-cc-row]');
        row?.scrollIntoView({block:'nearest'});row?.querySelector('summary')?.focus({preventScroll:true});return;
      }
      const refresh=e.target.closest('[data-cc-refresh]');
      if(refresh){
        refresh.disabled=true;
        try{index=await reloadIndex();packets.clear();draw();}
        catch{root.querySelector('[data-cc-count]').textContent='更新失败，保留已读资料。';}
        finally{refresh.disabled=false;}return;
      }
      const b=e.target.closest('[data-cc-toggle]');if(!b)return;
      const k=b.dataset.ccToggle;
      if(saved.has(k))saved.delete(k);else saved.add(k);
      try{localStorage.setItem(savedKey,JSON.stringify([...saved]));}catch{}
      draw();
      [...root.querySelectorAll('[data-cc-toggle]')].find(el=>el.dataset.ccToggle===k)?.focus({preventScroll:true});
    });
    root.addEventListener('change',e=>{
      if(e.target.hasAttribute('data-cc-asof-time')&&asOf&&e.target.value!==displayedCutoff){draw();return;}
      if(e.target.hasAttribute('data-cc-product')){productCode=e.target.value;draw();}
      if(e.target.hasAttribute('data-cc-role')){role=e.target.value;drawResults();}
      if(e.target.hasAttribute('data-cc-only')){onlySaved=e.target.checked;drawResults();}
    });
    root.addEventListener('input',e=>{
      if(e.target.hasAttribute('data-cc-asof-time')&&asOf){draw();return;}
      if(e.target.hasAttribute('data-cc-spread-price')){
        const box=e.target.closest('[data-cc-spread]'),fact=spreadFacts.get(box);
        const periodKey=[fact.stock_code,fact.period_start,fact.period_end].join('|');
        const inputs=spreadInputs.get(periodKey)||{};
        inputs[e.target.dataset.ccSpreadPrice]=e.target.value;spreadInputs.set(periodKey,inputs);
      }
      if(e.target.hasAttribute('data-cc-search')){term=e.target.value;drawResults();}
      if(e.target.hasAttribute('data-cc-price')){
        const code=e.target.dataset.ccPrice,p=productByCode.get(code),value=e.target.valueAsNumber;
        if(Number.isFinite(value))moves.set(code,value);else moves.delete(code);
        const groups=(index?.[code]?.company_evidence||[]).flatMap(c=>c.groups).filter(g=>eligible(p,g));
        for(const node of e.target.closest('section').querySelectorAll('[data-cc-impact]')){
          const g=groups.find(x=>x.latest.id===node.dataset.ccImpact);node.innerHTML=g?moveText(p,g):'';
        }
      }
    });
    return {setIndex(value){index=value;draw();},open(code,cutoffBeijingLocal){
      if(cutoffBeijingLocal!==undefined){
        if(!asOf)returnProduct=productCode;
        productCode=productByCode.has(code)?code:'';asOf=true;
        root.querySelector('[data-cc-product]').value=productCode;root.querySelector('[data-cc-search]').value='';
        root.querySelector('[data-cc-asof-time]').value=/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(cutoffBeijingLocal)?cutoffBeijingLocal:'';
        draw();return;
      }
      if(code!==undefined)productCode=code;
      if(code!==undefined&&!asOf){term='';role='';onlySaved=false;
        root.querySelector('[data-cc-search]').value='';root.querySelector('[data-cc-role]').value='';root.querySelector('[data-cc-only]').checked=false;}
      root.querySelector('[data-cc-product]').value=productCode;draw();
    }};
  }
  window.WorkbenchCompanyCompare={mount,publicationAsOf};
})();
