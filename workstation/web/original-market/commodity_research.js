/* Evidence shown directly beside the selected futures contract. */
(() => {
  'use strict';
  const api='/api/workbench/commodities';
  let land,paranaguaLand,brazilLand;
  const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num=v=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:3}):'—';
  const sign=v=>typeof v==='number'?(v>0?'+':'')+num(v):'—';
  const stamp=v=>v?String(v).replace('T',' ').replace(/\.\d+(?=[Z+-]|$)/,''):'';
  const link=(label,url)=>/^https?:\/\//i.test(url||'')?`<a href="${h(url)}" rel="noopener noreferrer" target="_blank">${h(label)} ↗</a>`:h(label);
  const port=p=>p?.port || (p?.country?p.country+'（港口未披露）':'未披露');
  const hasCoordinates=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon);
  const coastalDeclaration=(r,d)=>r.origin?.port==='巴拉那瓜'&&d?.unlocode==='BRSSZ';
  const mapped=r=>[r.origin,r.destination].every(hasCoordinates);
  const validFix=p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)&&Number.isFinite(Date.parse(p.observed_at));
  function positionTrack(r){
    const p=r?.position;
    if(p?.leg_status==='outbound')return p.track;
    if(p?.leg_status==='post_unberthing')return p.movement_history;
  }
  function trackPoints(r){
    const points=positionTrack(r)?.points;
    return points?.length>=2&&points.every(validFix)?points:[];
  }
  function portDistanceHistory(r){
    const declared=r.declared_next_port,p=r.position;
    if(!declared?.reported_at||!p?.declared_port_name||declared.port!==p.declared_port_name)return '';
    const points=trackPoints(r).filter(x=>Number.isFinite(x.distance_from_declared_port_nm)&&Date.parse(x.observed_at)>=Date.parse(declared.reported_at));
    if(points.length<2)return '';
    const first=points[0],last=points.at(-1);
    const gaps=(p.movement_history?.gaps||[]).filter(g=>Date.parse(g.from_at)>=Date.parse(first.observed_at)&&Date.parse(g.to_at)<=Date.parse(last.observed_at));
    const gap=gaps.length?Math.max(...gaps.map(g=>g.hours)):0;
    const obs=x=>link(loadingTime.format(new Date(x.observed_at)),x.source_url)+' 约 '+num(x.distance_from_declared_port_nm)+' 海里';
    return `<p data-r-port-distances>距${h(declared.port)}参考点的实测报位（北京时间） · ${obs(first)} → ${obs(last)}。${gap?'这段时间有报位间断，最长 '+num(gap)+' 小时。':''}</p>`;
  }
  function motionText(m){
    if(!m)return '';
    const parts=[];
    if(Number.isFinite(m.sog_knots))parts.push('船报对地航速 '+num(m.sog_knots)+' 节');
    if(m.nav_status_label)parts.push('船报状态 '+m.nav_status_label);
    return parts.join(' · ');
  }
  function arrivalEvidence(r){
    const d=r.declared_next_port,c=r.santos_call,m=r.position?.reported_motion;
    if(!d||!c)return '';
    if(c.status==='anchorage_confirmed'){
      return `<small data-r-arrival-evidence>港务局登记 · 北京时间 ${h(loadingTime.format(new Date(c.arrival_at)))} 抵达${h(c.port)}锚地。本票货物的卸港和实卸量待核。</small>`;
    }
    const ship=m&&[1,5].includes(m.nav_status)?'北京时间 '+h(loadingTime.format(new Date(m.observed_at)))+' 船报'+h(m.nav_status_label)+'。':'';
    const checked=c.last_success_at||c.checked_at;
    const past=Number.isFinite(Date.parse(d.eta))&&Date.parse(checked)>=Date.parse(d.eta)&&(c.last_success_status||c.status)==='not_found';
    return ship||past?`<small data-r-arrival-evidence>${ship}${past?'申报预计抵达时刻已过，港方在北京时间 '+h(loadingTime.format(new Date(checked)))+' 的抵锚表中仍未匹配本航次。':'港方抵锚时间待核。'}</small>`:'';
  }
  function positionCard(r){
    const p=r.position;
    if(!validFix(p))return r.position_note?`<div class="cf-r-position"><b>船位</b> ${h(r.position_note)} ${r.position_lookup_url?link('查看船位来源',r.position_lookup_url):''}</div>`:'';
    const elapsed=Math.max(0,(Date.now()-Date.parse(p.observed_at))/3600000);
    const age=elapsed<1?Math.round(elapsed*60)+' 分钟前':elapsed<48?Math.round(elapsed)+' 小时前':Math.floor(elapsed/24)+' 天前';
    const phase={outbound:'与离开作业港后的航段相符',preloading:'报位时尚未确认该船已载货驶往下一港',port_area:'船位在装货港附近，货种和实装吨数由港方作业表披露',post_unberthing:'港方离泊后约 '+num(Math.round(p.minutes_after_unberthing))+' 分钟，报位距装港参考点约 '+num(p.distance_from_port_nm)+' 海里',mismatch:'申报目的地与这段船期不同',unconfirmed:'尚不能确认对应哪一段航程'}[p.leg_status]||'航段待确认';
    const label={outbound:mapped(r)?'图上实测报位':'匹配离港航段的报位',preloading:'本航次离港前报位',port_area:'与装货记录配对的港区报位',post_unberthing:'离开泊位后的实测船位'}[p.leg_status]||'待匹配航段的报位';
    const approach=p.declared_port_name&&Number.isFinite(p.distance_from_declared_port_nm)?`距申报挂靠港${p.declared_port_name}参考点约 ${num(p.distance_from_declared_port_nm)} 海里。实际靠泊待港方记录确认。`:'';
    const ended=Number.isFinite(Date.parse(p.monitor_until))&&Date.now()>=Date.parse(p.monitor_until);
    return `<div class="cf-r-position"><b>${elapsed>6?'历史报位 · ':''}${h(label)} · ${h(age)}</b><p>${h(stamp(p.observed_at))} · ${h(phase)}。 ${h(approach)} ${h(p.precision||'')} ${p.reported_destination?'船端申报 '+h(p.reported_destination):''}</p>
      ${motionText(p.reported_motion)?`<p data-r-motion>${link(motionText(p.reported_motion),p.reported_motion.source_url)} · 北京时间 ${h(loadingTime.format(new Date(p.reported_motion.observed_at)))} 的位置报文。靠泊和货物作业另以港方记录核对。</p>`:''}
      ${portDistanceHistory(r)}${ended?`<small data-r-fix-cutoff>本航段的船位采集窗口截至北京时间 ${h(loadingTime.format(new Date(p.monitor_until)))}，此处保留最后一份已核报文。${r.santos_call?'港方实到表的核验时间另列在下方。':''}</small>`:''}
      <small>${h(p.match_basis||'')} · ${link(p.source_name||'AIS 来源',p.source_url)}　${p.attribution_url?link(p.attribution||'来源授权',p.attribution_url):h(p.attribution)}</small></div>`;
  }
  function qty(r){
    if(r.source_kind==='foreign_port_operations'&&Number.isFinite(r.destination_discharged_quantity))
      return '实卸 '+num(r.destination_discharged_quantity)+' '+r.unit;
    if(r.quantity!=null)return (r.quantity_qualifier||'')+num(r.quantity)+' '+(r.unit||'');
    if(Number.isFinite(r.quantity_gt))return '船载超过 '+num(r.quantity_gt)+' '+r.unit;
    const observed=r.berth_movement?.last_loading_actual_tonnes;
    if(Number.isFinite(observed))return '离泊前已装 '+num(observed)+' 吨';
    if(Number.isFinite(r.planned_transfer_quantity))return '计划转运 '+num(r.planned_transfer_quantity)+' 吨，实卸量未披露';
    return r.total_quantity!=null?'合计'+(r.total_quantity_qualifier||'')+' '+num(r.total_quantity)+' '+(r.unit||''):'货量未披露';
  }
  function fixDetails(r,side){
    const p=r.position,declared=r.declared_next_port?.kind==='ais_declared'?r.declared_next_port:null;
    const schedule=r.source_type==='港务局船期',movement=r.berth_movement,loading=r.loading_progress;
    const quantity=Number.isFinite(loading?.actual_tonnes)?'在泊累计已装 '+num(loading.actual_tonnes)+' 吨':
      schedule&&r.quantity!=null?'船期预报 '+qty(r):qty(r);
    const basis=r.quantity==null&&Number.isFinite(movement?.last_loading_actual_tonnes)?
      '同一作业最后一份在泊港表所载累计量，最终结单量待核。':r.quantity_basis;
    const plan=loading?.planned_tonnes??movement?.planned_tonnes;
    const known={discharged:'已完卸',discharge_operations:'已靠泊作业',berthed:'已靠泊',arrived:'已到港，靠泊待核',transshipped:'已在锚地过驳'}[r.destination_evidence_level];
    const next=declared?link('船方申报拟往 '+declared.port,declared.source_url):
      r.next_reported_port?h(r.next_reported_port)+'（来源披露，抵达待核）':schedule?'船期表列 '+h(port(r.destination)):'未披露';
    const call=r.santos_call,confirmed=call?.status==='anchorage_confirmed';
    const discharged=known?link(port(r.destination)+' · '+known,r.destination_source_url):
      r.destination?.country&&!schedule?h(r.destination.country)+' · 具体卸港待核':'未披露';
    const time=new Date(p.observed_at).toISOString().slice(0,19).replace('T',' ')+' UTC';
    const cutoff=Number.isFinite(Date.parse(p.monitor_until))?'<small>本航段采集窗口截至 '+h(stamp(p.monitor_until))+'</small>':'';
    return `<section id="cf-voyage-fix-info" data-r-fix-details class="cf-r-fix-details ${side}" aria-label="本航次的实测报位" hidden>
      <div class="cf-r-fix-head"><div><small>${h(r.snapshot_status||r.source_type)}</small><b>${h(r.vessel)}</b><small>IMO ${h(r.imo||p.imo||'未披露')}</small></div><button type="button" data-r-map-close data-r-fix-close aria-label="关闭船位详情">关闭</button></div>
      <dl><dt>货物</dt><dd>${h(r.cargo||'未披露')} · ${h(quantity)}${Number.isFinite(plan)?'（计划 '+num(plan)+' 吨）':''}<small>${h(basis||'')}</small></dd>
      <dt>作业港</dt><dd>${h(port(r.origin))}</dd><dt>下一港</dt><dd>${next}${confirmed?'<small>'+link('港方已记录抵达'+call.port+'锚地',call.source_url)+'</small>':''}</dd>
      <dt>${r.destination_evidence_level==='transshipped'?'交接地点':r.destination_evidence_level==='arrived'?'货船抵达港':'货物卸港'}</dt><dd>${discharged}</dd></dl>
      <div class="cf-r-fix-source"><time datetime="${h(p.observed_at)}">实测报位 · ${h(time)}</time>${cutoff}${link('船位报文',p.source_url)}　${link('船货原件',r.source_url)}</div></section>`;
  }
  const portStages={arrived:'已到港，靠泊及实卸待核',berthed:'已靠泊',discharge_operations:'已靠泊作业',discharged:'已完成接卸',transshipped:'已完成锚地过驳'};
  const receiverStages={received_at_plant:'已证实货物进厂',planned_plant_use:'已披露采购和用料计划',imported_for_resale:'进口商负责分销，最终用料厂待核',import_transshipment:'参与进口原油过驳，进厂情况待核',unloading_at_plant_terminal:'电厂码头已开始卸货，到厂计量和投料待核',berthed_at_plant_terminal:'本船已靠电厂码头，实卸量与电厂入库量待核'};
  receiverStages.stored_at_terminal='项目确认接卸并入库';
  receiverStages.chemical_terminal_berth='已靠泊化工基地码头，入罐和生产领料量待核';
  receiverStages.delivered_project_intended='已交付接收方，后续工程用量待核';
  function portArrivalStatus(r){
    if(r.destination_evidence_level==='transshipped')return '已在锚地过驳';
    if(r.destination_port_entry_at)return '进港 '+stamp(r.destination_port_entry_at);
    if(r.destination_arrival_at)return stamp(r.destination_arrival_at);
    if(r.operation_date_note)return r.operation_date_note;
    if(r.destination_evidence_level==='discharged')return '已证实到港完卸，靠泊日期未披露';
    if(r.destination_evidence_level==='discharge_operations')return '已证实在目的港作业，实际抵达时刻未披露';
    return '暂无到港确认';
  }
  function confirmedPort(r){
    const issuerDischarge=r.source_kind==='issuer_shipment'&&r.destination_evidence_level==='discharge_operations'&&r.operation_date_note&&r.destination_source_published_at;
    const completedVoyage=r.source_kind==='coastal_voyage_report'&&r.destination_evidence_level==='discharged'&&r.voyage_id&&r.origin_loading_period&&r.available_at;
    return (r.source_kind==='destination_port_notice'&&r.destination?.country==='中国'||r.source_kind==='foreign_port_operations'||issuerDischarge||completedVoyage)&&r.destination?.port&&hasCoordinates(r.destination)&&
      r.vessel&&r.cargo&&portStages[r.destination_evidence_level]&&(r.actual_at||r.operation_date_note)&&r.destination_source_url;
  }
  const documentedDeparture=r=>r.actual_departure&&r.origin_source_url&&hasCoordinates(r.origin)&&r.origin.port;
  function originDetails(r,side){
    if(r.origin_loading_period)return `<section id="cf-voyage-origin-info" data-r-origin-details class="cf-r-fix-details ${side}" aria-label="装运原件" hidden>
      <div class="cf-r-fix-head"><div><small>装港凭证</small><b>${h(r.origin.port)}</b> · ${h(r.vessel)}</div><button type="button" data-r-map-close aria-label="关闭装港凭证">关闭</button></div>
      <p>${h(r.origin_loading_period)}已装船 ${h(qty(r))} ${h(r.cargo)}。${r.receiver?'买方为'+h(r.receiver)+'。':'货主未披露。'}</p><p>${h(r.quantity_basis)}</p>${link(r.origin_source_title,r.origin_source_url)}</section>`;
    return `<section id="cf-voyage-origin-info" data-r-origin-details class="cf-r-fix-details ${side}" aria-label="启航凭证" hidden>
      <div class="cf-r-fix-head"><div><small>启航凭证</small><b>${h(r.origin.port)}</b><small>${h(r.vessel)} · ${h(r.cargo)}</small></div><button type="button" data-r-map-close aria-label="关闭启航凭证">关闭</button></div>
      <dl><dt>实际离港日</dt><dd>${h(r.actual_departure)}</dd><dt>${r.total_quantity!=null&&r.quantity==null?'报道合计载货':'该船所载'}</dt><dd>${h(qty(r))}</dd></dl><small>${h(r.quantity_basis)}</small>
      <div class="cf-r-fix-source">${link(r.origin_source_title||'启航原件',r.origin_source_url)}<small>凭证发布 ${h(stamp(r.origin_source_published_at))}</small></div></section>`;
  }
  function receiverImportScale(r){
    const c=r.receiver_import_context;
    if(!c || !Number.isFinite(r.quantity) || !(c.tonnes_over>0))return '';
    // The denominator is strictly above the reported threshold. Round the upper bound outward.
    const upper=(Math.ceil(r.quantity*10000/c.tonnes_over)/100).toFixed(2);
    const date=c.disclosed_at.slice(0,10), prior=c.earlier_call;
    return `<div class="cf-r-fix-source" data-r-receiver-import><b>占这家进口商经松下进口量的多少？</b>
      <small>${h(c.scope)}，${h(c.period_start)} 至 ${h(date)} 披露时已超过 ${num(c.tonnes_over/10000)} 万吨，同比增长 ${num(c.yoy_at_least_pct)}% 以上。</small>
      <small>按船载约 ${num(r.quantity/10000)} 万吨折算，低于累计进口量的 <b>${upper}%</b>。实际入厂及投炉量待核。</small>
      ${link('进口商累计进口量原文',r.source_url)}
      ${prior?`<small>同港历史船次 · ${h(prior.arrived_on)}，“${h(prior.vessel)}”轮从${h(prior.origin_country)}载 ${num(prior.onboard_tonnes_over/10000)} 万余吨${h(prior.cargo)}靠泊松下，货物运往同一家企业。</small>
      ${link(prior.disclosed_on+' 现场报道',prior.source_url)}`:''}</div>`;
  }
  function portDetails(r,side){
    const date=r.destination_discharged_at||r.operation_observed_at||r.destination_port_entry_at||r.destination_arrival_at;
    const dateBasis=r.destination_discharged_at?(r.destination_evidence_level==='transshipped'?'完成过驳':'完成接卸'):
      r.operation_observed_at?'现场作业':r.destination_port_entry_at?'实际进港':r.destination_evidence_level==='arrived'?'实际到港':'实际靠泊';
    const published=r.destination_source_published_at||r.source_published_at;
    const handled=Number.isFinite(r.destination_discharged_quantity);
    const weight=handled?(r.destination_evidence_level==='transshipped'?'本次过驳 ':'本次实卸 ')+num(r.destination_discharged_quantity)+' '+r.unit:
      Number.isFinite(r.quantity)?'船载 '+qty(r):qty(r);
    return `<section id="cf-voyage-port-info" data-r-port-details class="cf-r-fix-details ${side}" aria-label="目的港实货凭证" hidden>
      <div class="cf-r-fix-head"><div><small>目的港实货凭证</small><b>${h(r.destination.port)}</b><small>${h(r.vessel)} · ${h(r.cargo)}</small></div><button type="button" data-r-map-close aria-label="关闭目的港凭证">关闭</button></div>
      <dl><dt>货量口径</dt><dd>${h(weight)}</dd><dt>作业状态</dt><dd>${h(portStages[r.destination_evidence_level])}</dd>
      <dt>${dateBasis}日期</dt><dd>${h(date?stamp(date):r.operation_date_note||'未披露')}</dd>
      ${r.destination_port_exit_at?`<dt>实际离港</dt><dd>${h(stamp(r.destination_port_exit_at))}</dd>`:''}
      ${r.receiver?`<dt>${h(r.receiver_role||'收货方')}</dt><dd>${h(r.receiver)}${r.receiver_security_code?' · <code>'+h(r.receiver_security_code)+'</code>':''}
      ${r.downstream_stage==='received_at_plant'?'<small>已进厂 · '+h(stamp(r.downstream_received_at))+'</small>':r.downstream_stage==='imported_for_resale'?'<small>'+h(receiverStages.imported_for_resale)+'</small>':''}
      ${r.receiver_security_basis?'<small>'+h(r.receiver_security_name)+' · '+h(r.receiver_security_basis)+'</small>':''}</dd>`:''}</dl>
      <small>${h(r.destination_evidence)}</small>${r.customs_context?'<small>'+h(r.quantity_basis)+'</small>':''}${receiverImportScale(r)}<div class="cf-r-fix-source">${published?'<small>凭证发布 '+h(stamp(published))+'</small>':r.available_at?'<small>凭证最迟可核 '+h(stamp(r.available_at))+'</small>':''}
      ${link('目的港作业原件',r.destination_source_url)}　${r.source_url!==r.destination_source_url?link('本票货源记录',r.source_url):''}
      ${r.source_kind==='foreign_port_operations'&&r.destination.coordinate_source_url?link('港区坐标原件',r.destination.coordinate_source_url):''}
      ${r.receiver_security_source_url?link('上市公司披露',r.receiver_security_source_url):''}</div></section>`;
  }
  const panel=()=>`<section class="cf-rs" aria-label="船货、库存与经营影响"><div class="cf-section-head"><h3>船货、库存与经营影响</h3><button type="button" data-r-update>更新资料</button></div>
    <div data-r-sector></div><div data-r-brief></div><div data-r-timing></div><div class="cf-r-tabs" role="group" aria-label="证据类别"><button data-r-tab="voyages">船货与流向</button><button data-r-tab="inventory">库存与卫星</button><button data-r-tab="business">经营影响与验证</button></div>
    <div data-r-note role="status"></div><div data-r-body>正在读取该品种的公开记录…</div></section>`;
  // A running desktop can keep its original in-memory company catalogue until its next launch.
  // Import this published disclosure only; current market and port observations stay with the native packet.
  const groupedDce=new Set(['A','C','LH']);
  const read=code=>window.WorkbenchRequests.request(api+'/'+encodeURIComponent(code)+'/research');
  function defaultTab(packet){
    const ships=packet.voyages.rows;
    if(ships.length&&ships.every(row=>/上游|原料/.test(row.relation||''))){
      const hasOwnReceipts=packet.inventory.series.some(series=>
        (series.contract_receipts||series.id==='registered-'+packet.symbol)&&
        new Set(series.points.filter(p=>p.date&&p.source_url&&Number.isFinite(p.value)).map(p=>p.date)).size>=2);
      if(hasOwnReceipts)return 'inventory';
    }
    if(ships.length||packet.voyages.flows?.length||packet.arrivals?.series?.length)return 'voyages';
    if(packet.rice_auctions?.rows?.length)return 'business';
    if(packet.inventory.series.length||packet.inventory.scenes.length)return 'inventory';
    return 'business';
  }
  function orderedRows(rows,term,productName){
    const now=Date.now(), search=String(term||'').toLowerCase();
    function score(r){
      const text=shipTerms(r);
      const t=Date.parse(r.actual_at||r.destination_port_exit_at||r.destination_port_entry_at||r.arrival_estimate||r.planned_at||r.source_published_at);
      const age=Number.isFinite(t)?Math.abs(now-t)/86400000:9999;
      const outbound=r.position?.leg_status==='outbound'&&now-Date.parse(r.position.observed_at)<7*86400000;
      const loadingAge=now-Date.parse(r.loading_progress?.observed_at);
      const loading=loadingAge>=0&&loadingAge<=12*3600000;
      const declared=r.declared_next_port?.kind==='ais_declared';
      return (search && text.includes(search)?10000:0)+(mapped(r)?40:0)+(age<=14?100:0)+(outbound?20:0)+(loading?45:0)+(declared&&age<=7?55:0)+(r.cargo===productName?5:0)-Math.min(age,500)/10;
    }
    return [...rows].sort((a,b)=>score(b)-score(a));
  }
  function shipTerms(r){
    return [r.vessel,r.imo,r.voyage_id,r.cargo,port(r.origin),port(r.destination),r.next_reported_port,r.declared_next_port?.port,r.declared_next_port?.unlocode,r.receiver,r.receiver_security_code].filter(Boolean).join(' ').toLowerCase();
  }
  const matchesVoyageFilter={
    loadings:r=>Boolean(r.loading_progress), port_fixes:r=>r.position?.leg_status==='port_area',
    mapped, declared_ports:r=>Boolean(r.declared_next_port), positions:r=>r.position?.leg_status==='outbound',
    arrivals:r=>Boolean(r.destination_arrival_at||['discharged','discharge_operations'].includes(r.destination_evidence_level)), receivers:r=>Boolean(r.receiver)
  };
  const loadingTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Hong_Kong',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function loadingHistory(history){
    if(!history||history.sample_count<2)return '';
    const local=t=>loadingTime.format(new Date(t));
    const tonnage=v=>num(v)+' 吨';
    const change=history.last_change;
    return `<div class="cf-r-port-stock" data-r-loading-history>
      ${change?`<b>最近一次披露变化　${sign(change.change_tonnes)} 吨</b>
        <span>北京时间 ${h(local(change.from_observed_at))} 至 ${h(local(change.to_observed_at))}，累计实装 ${tonnage(change.from_actual_tonnes)} → ${tonnage(change.to_actual_tonnes)}。${change.change_tonnes<0?'港方下修了累计量。':''}</span>
        <small data-r-loading-change-version>变化终点的现存版本（北京时间） · 港表生成 ${h(portReportTime(change.to_issued_at,'Asia/Shanghai'))} · 本机读取该版 ${h(portReportTime(change.to_checked_at,'Asia/Shanghai',true))}。公网首次可读时刻未披露。</small>`:'<b>留存的相邻港表中尚未核到吨数变化。</b>'}
      <small>近 48 小时本机留存 ${num(history.sample_count)} 期港表。北京时间 ${h(local(history.first_observed_at))} 至 ${h(local(history.latest_observed_at))}，${tonnage(history.first_actual_tonnes)} → ${tonnage(history.latest_actual_tonnes)}，净变化 ${sign(history.change_tonnes)} 吨。</small></div>`;
  }
  function portReportTime(value,zone,seconds=false){
    if(!value||!Number.isFinite(Date.parse(value)))return '未记录';
    return new Date(value).toLocaleString('zh-CN',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(seconds?{second:'2-digit'}:{})});
  }
  function movementTimeline(movement,source){
    const timeline=movement?.status_timeline;
    if(!timeline?.first_movement)return '';
    const initial=timeline.first_movement.unberthed_at;
    const revised=initial&&Date.parse(initial)!==Date.parse(movement.unberthed_at);
    const report=(label,row)=>row?`<p><b>${h(label)} · ${h(row.section)}</b><small>港表观测 ${h(portReportTime(row.observed_at,'Asia/Shanghai'))} · 港表生成 ${h(portReportTime(row.issued_at,'Asia/Shanghai'))} · 本机读取该版 ${h(portReportTime(row.checked_at,'Asia/Shanghai',true))}</small></p>`:'';
    return `<details class="cf-r-method" data-r-movement-timeline><summary>离泊后，港表何时改列</summary>
      ${revised?`<p>最早版本记载北京时间 ${h(portReportTime(initial,'Asia/Shanghai'))} 离泊，最新港表修订为 ${h(portReportTime(movement.unberthed_at,'Asia/Shanghai'))}。</p>`:''}
      ${timeline.late_at_berth_count>0?`<p>${revised?'按最早版本的离泊时刻计算，之后':'实际离泊后，'}仍有 ${num(timeline.late_at_berth_count)} 期留存港表把该船列在泊。研究当时的行情时，应按当时能读到的记录判断。</p>`:''}
      <small>以下均为北京时间（UTC+8）</small>${report('改列前最近的在泊记录',timeline.previous_at_berth)}${report('留存最早的离泊记录',timeline.first_movement)}
      <small>${h(timeline.coverage_note||'各时刻对应本机留存的港表版本。')} ${link('港方作业表',source)}</small></details>`;
  }
  function departureTonnage(m){
    const last=Number.isFinite(m.last_loading_actual_tonnes);
    const local=(time,seconds=false)=>h(portReportTime(time,'Asia/Shanghai',seconds));
    return `${last?`<div data-r-predeparture-load><b>离泊前最后一次在泊观测 · 累计实装 ${num(m.last_loading_actual_tonnes)} 吨</b>
      <small>北京时间（UTC+8）</small><small>港表观测　${local(m.last_loading_observed_at)}</small>
      <small>该版港表生成　${local(m.last_loading_issued_at)}</small>
      ${m.last_loading_witnessed_by?`<small>本机已有快照（最迟可见）　${local(m.last_loading_witnessed_by,true)}</small>
      <small>观测时刻对应累计吨数。快照证明本机至迟在该时刻已有这份港表。</small>`:
      `<small>本机读取该版　${local(m.last_loading_checked_at,true)}</small><small>观测时刻对应累计吨数。生成和读取栏分别记录港方出表与本机取得该版的时间。</small>`}</div>`:'<small>本机尚无可核对的离泊前在泊实装记录。</small>'}
      ${Number.isFinite(m.planned_tonnes)?`<small>作业计划 ${num(m.planned_tonnes)} 吨。</small>`:''}
      <small data-r-departure-actual>${Number.isFinite(m.reported_actual_tonnes)?'离泊表实装栏披露 '+num(m.reported_actual_tonnes)+' 吨。':'离泊表未披露最终实装吨数。'}</small>`;
  }
  function loadingProgress(r, inventory){
    const p=r.loading_progress;
    if(!p||!Number.isFinite(p.actual_tonnes)||!(p.planned_tonnes>0))return '';
    const pct=p.actual_tonnes/p.planned_tonnes*100;
    const last=p.previous_observed_at&&Number.isFinite(p.previous_actual_tonnes);
    const brazil='America/Sao_Paulo',beijing='Asia/Shanghai',shift=p.reporting_shift;
    function reportTable(zone,caption){
      const row=(label,observed,issued,checked,first,amount)=>`<tr><th scope="row">${label}</th><td>${h(portReportTime(observed,zone))}</td>
        <td>${h(portReportTime(issued,zone))}</td><td>${checked?h(portReportTime(checked,zone,true)):'—'}${first&&checked&&Date.parse(first)<Date.parse(checked)?`<small>该版最早留存读取 ${h(portReportTime(first,zone,true))}</small>`:''}</td><td>${num(amount)} 吨</td></tr>`;
      return `<table><caption>${caption}</caption><thead><tr><th>港表</th><th>观测时刻</th><th>港表生成</th><th>本机成功读取</th><th>累计实装</th></tr></thead>
        <tbody>${last?row('上期',p.previous_observed_at,p.previous_issued_at,p.previous_checked_at,p.previous_first_read_at,p.previous_actual_tonnes):''}
        ${row('本期',p.observed_at,p.issued_at,r.checked_at,p.first_read_at,p.actual_tonnes)}</tbody></table>`;
    }
    const shiftTimes=zone=>portReportTime(shift.start_at,zone)+' 至 '+portReportTime(shift.end_at,zone)+'，最迟申报 '+portReportTime(shift.due_at,zone);
    const series=inventory?.series?.find(v=>v.port_key==='paranagua'&&v.cargo===r.cargo);
    const stock=series?.points?.at(-1);
    const priorStock=series?.points?.at(-2);
    return `<div class="cf-r-loading" data-r-loading><strong>${h(r.vessel)} · ${h(r.cargo)}实装进度</strong>
      <span>已装 <b>${num(p.actual_tonnes)} 吨</b> / 计划 ${num(p.planned_tonnes)} 吨（${num(Math.round(pct*10)/10)}%）</span>
      <progress max="${p.planned_tonnes}" value="${Math.min(p.planned_tonnes,p.actual_tonnes)}" aria-label="港口披露的累计装船进度"></progress>
      ${pct>=100?'<small>港表累计吨数已达到计划量，离泊时间以港方离泊记录为准。</small>':''}
      <small>泊位 ${h(p.berth)} · 码头作业方 ${h(p.operator)}</small>
      <div data-r-loading-times>${reportTable(beijing,'同一泊位作业 · 北京时间（UTC+8）')}
        ${last&&Number.isFinite(p.change_tonnes)?`<span>较上次观测 <b>${sign(p.change_tonnes)} 吨</b>。${h(p.revision_note||'')}</span>`:''}
        <small>本机读取仅列有记录的版本。公网首次可读时刻未披露。</small>
        <details class="cf-r-method" data-r-loading-local><summary>查看巴西当地时刻（UTC−3）</summary>${reportTable(brazil,'港表当地时间')}</details></div>
      ${loadingHistory(p.history_48h)}
      ${shift?`<details class="cf-r-method" data-r-loading-shift><summary>港表观测时最近结束的申报班次</summary>
        <p>巴西当地（UTC−3）· ${h(shiftTimes(brazil))}<br>北京时间（UTC+8）· ${h(shiftTimes(beijing))}</p>
        <small>运营方须在每个六小时班次结束后一小时内向 APPA 登记装卸量及停工等事项。公网刷新时刻另计；连续相等的累计量不能证明现场停工。 ${link('港方规则第 2.4.4(a) 条',shift.source_url)}</small></details>`:''}
      <small>${link('免费查阅港方在泊作业表',r.source_url)}</small>
      ${stock?`<div class="cf-r-port-stock" data-r-port-stock><b>${h(series.label)} · ${num(stock.value)} ${h(series.unit)}</b>
        ${priorStock?`<small>${h(priorStock.date)} 至 ${h(stock.date)}（${num(series.interval_days)} 天），${num(priorStock.value)} → ${num(stock.value)} ${h(series.unit)}，库存变化 ${sign(stock.value-priorStock.value)} ${h(series.unit)}。</small>`:''}
        <small>${h(stock.date)} · ${h(series.scope)}。港存按走廊和货种汇总，各船实际领用量另待货单核对。 ${link('库存日报',stock.source_url)}</small></div>`:''}</div>`;
  }
  function plantLink(s){
    return s.packet.exposure.plant?.length?'<button type="button" data-r-go-plant>对照天津压榨厂的采购、投料与油粕销售</button>':'';
  }
  function declarationHistory(rows){
    if(!rows?.length||rows.length===1&&rows[0].kind!=='ais_no_onward_port')return '';
    const list=rows.map(v=>{
      const action=v.kind==='ais_no_onward_port'?'本次船报未列可识别的拟往港':'申报拟往 '+(v.port||v.reported_destination);
      const eta=v.kind!=='ais_no_onward_port'&&v.eta?'，预计抵达 '+loadingTime.format(new Date(v.eta)):'';
      return '<li>北京时间 '+h(loadingTime.format(new Date(v.reported_at)))+' '+h(action+eta)+'</li>';
    });
    return '<details class="cf-r-method"><summary>挂靠港或预计抵达时间的历次申报（'+rows.length+'）</summary><ol>'+list.join('')+'</ol></details>';
  }
  function receivingPortCall(call){
    if(!call)return '';
    const confirmed=call.status==='anchorage_confirmed';
    const asOf=call.checked_at?'北京时间 '+loadingTime.format(new Date(call.checked_at)):'';
    const status=confirmed?'港务局已记录抵达锚地':call.status==='not_found'?'港方实到表尚无匹配船次':call.status==='source_unavailable'?'本次未能读取港方实到表':'等待港方实到表';
    const failed=call.last_attempt_status==='source_unavailable'||call.status==='source_unavailable';
    const lastResult=call.last_success_status==='anchorage_confirmed'?'已匹配抵锚记录':call.last_success_status==='not_found'?'未匹配到本航次':'已完成核查';
    const lastCheck=failed&&call.last_attempt_at?`<small>北京时间 ${h(loadingTime.format(new Date(call.last_attempt_at)))} 读取失败。${call.last_success_at?'上次成功核查 '+h(loadingTime.format(new Date(call.last_success_at)))+'，'+lastResult+'。':''}</small>`:'';
    const ops=confirmed?(call.operations||[]).map(op=>h(op.cargo)+' · '+(op.operation==='EMB'?'计划装货':'计划卸货')+(Number.isFinite(op.planned_tonnes)?' '+num(op.planned_tonnes)+' 吨':'')).join('，'):'';
    return `<div class="cf-r-flow" data-r-port-call><strong>${h(call.port)} · ${h(status)}</strong>
      ${confirmed?`<span>北京时间 ${h(loadingTime.format(new Date(call.arrival_at)))} 抵锚 · 当地航次 ${h(call.port_call)} · IMO ${h(call.imo)}</span>`:''}
      ${ops?'<small>港方待作业记录 · '+ops+'</small>':''}${lastCheck}<small>${h(asOf)}${asOf?' 查表。':''}${confirmed?h(call.scope):'本票货物的卸港和实际卸量待核。'} ${link('港方锚地实到表',call.source_url)}　${link('核对当地船次',call.identity_source_url)}</small></div>`;
  }
  function scheduleHistory(history){
    if(!history?.first_seen_at)return '';
    const labels={cargo:'货物',quantity:'港表吨数',next_port:'下一挂靠地',eta:'预计到作业港',etd:'预计离作业港',status:'港方状态'};
    const field=(k,v)=>{
      if(v==null||v==='')return '未披露';
      if(k==='quantity')return num(v)+' 吨';
      if(k==='status')return ({Due:'预计到港','At anchor':'在锚地','In port':'在港',Departed:'已离开作业港'})[v]||String(v);
      return Array.isArray(v)?v.join('、'):stamp(v);
    };
    const changes=history.changes||[];
    const items=[...changes].reverse().map(e=>`<li>${h(stamp(e.observed_at))} 读到
      ${Object.entries(e.fields).map(([k,v])=>h(labels[k]||k)+' '+h(field(k,v.before))+' → '+h(field(k,v.after))).join('，')}</li>`).join('');
    return `<details class="cf-r-method"><summary>这次港口记录的变更（${num(history.change_count??changes.length)}）</summary>
      <p>首次实读 ${h(stamp(history.first_seen_at))}，最近实读 ${h(stamp(history.last_seen_at))}。</p>
      <small>首次所见 · ${Object.entries(history.first||{}).filter(([k])=>labels[k]).map(([k,v])=>h(labels[k])+' '+h(field(k,v))).join('，')}</small>
      ${items?'<ul>'+items+'</ul>':'<p>截至最近实读，尚无已核实的改报。</p>'}<small>${h(history.identity_basis)}</small></details>`;
  }
  function shipmentScale(record, series){
    const date=(record.actual_at||record.planned_at||'').slice(0,10);
    if(record.destination?.country!=='中国'||record.unit!=='吨'||!(record.quantity>0)||!date)return '';
    const cargo=record.cargo==='铁矿砂'?'铁矿石':record.cargo;
    const candidates=(series||[]).filter(r=>r.cargo===cargo&&r.latest>0&&date>=r.latest_date);
    const reference=candidates.find(r=>r.scope==='中国47港')||(candidates.length===1?candidates[0]:null);
    if(!reference)return '';
    const multiplier={吨:1,万吨:10000}[reference.unit];
    if(!multiplier)return '';
    const percent=record.quantity/(reference.latest*multiplier)*100;
    return `<div class="cf-r-flow" data-r-shipment-scale><strong>这船货有多大</strong>
      <span>${h(record.vessel)} 记录货量 ${h(qty(record))}，相当于对照期到港量的 <b>${percent<0.01?'&lt;0.01':percent.toFixed(2)}%</b>。</span>
      <small>${h(reference.scope)} · ${h(reference.latest_start)} 至 ${h(reference.latest_date)} · ${num(reference.latest)} ${h(reference.unit)}。两者只比较规模，这艘船实际到港的证据见上方记录。 ${link('到港量来源',reference.source_url)}</small></div>`;
  }
  function sugarTrade(s){
    const d=s.packet.sugar_trade;
    if(!d||d.months?.length!==2)return '';
    const table=d.months.map(r=>`<tr><th scope="row">${h(r.month)}</th><td>${num(r.world_tonnes)}</td><td>${num(r.china_tonnes)}</td><td>${num(r.china_share_pct)}%</td></tr>`).join('');
    return `<section class="cf-r-series" data-r-sugar-trade><h4>巴西出口的原蔗糖，有多少发往中国大陆</h4>
      <table><thead><tr><th>出口月</th><th>全球合计（吨）</th><th>其中中国大陆（吨）</th><th>中国大陆占比</th></tr></thead><tbody>${table}</tbody></table>
      <p>较上月，对全球出口 ${sign(d.change.world_tonnes)} 吨，其中对中国大陆 ${sign(d.change.china_tonnes)} 吨。出口申报按月汇总，单船最终卸港和国内工厂收货需另查航次、货单和到港记录。</p>
      <details class="cf-r-method"><summary>核对出口口径和原始资料</summary><p>${h(d.scope)}</p>
        <small>${h(d.access)} · 来源更新 ${h(d.published_date)} · 本机首次核对 ${h(stamp(d.first_read_at))}</small>
        ${d.verification?.verified_at?'<small>'+h(d.verification.method)+' · '+h(stamp(d.verification.verified_at))+'</small>':''}
        ${d.warning?'<small>'+h(d.warning)+'</small>':''}
        <small>${link('巴西官方贸易统计',d.source_url)} · ${link('逐项净重数据',d.bulk_url)}</small></details>
      ${s.packet.exposure.disclosures?.length?'<button type="button" data-r-go-sugar>查看国内糖企的加工和销售业务</button>':''}</section>`;
  }
  function portActivity(data,record){
    const groups=new Map();
    for(const row of data?.rows||[]){
      if(!row.matched_record_ids?.includes(record.record_id))continue;
      const key=row.port_id+'|'+row.role;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(row);
    }
    if(!groups.size)return '';
    const roles={origin:'作业港',destination:'记录目的港',declared_next_port:'船方申报下一港'};
    const metric=(name,a,b,delta)=>`<tr><th scope="row">${h(name)}</th><td>${num(a)}</td><td>${num(b)}</td><td>${sign(delta)}</td></tr>`;
    const cards=Array.from(groups.values(),series=>{
      const a=series[0], counts=series.find(r=>r.status==='complete');
      const rows=counts?metric('干散货船靠港（艘次）',counts.previous.portcalls,counts.latest.portcalls,counts.change.portcalls):'';
      const tonnes=series.map(r=>r.status==='complete'?metric(r.direction==='export'?'全港估算装出（吨）':'全港估算卸入（吨）',r.previous.tonnes,r.latest.tonnes,r.change.tonnes):'').join('');
      const missing=series.filter(r=>r.status!=='complete').map(r=>{
        const dates=[...(r.previous?.missing_dates||[]),...(r.latest?.missing_dates||[])];
        return '<small>'+h(r.direction==='export'?'装出资料':'卸入资料')+'待核'+(dates.length?'，缺少可用日值 '+h(dates.join('、')):'')+'。</small>';
      }).join('');
      return `<details class="cf-r-method" data-r-port-activity="${h(a.port_id)}"><summary>${h(a.port)} · ${h(roles[a.role])} · 全港干散货船活动</summary>
        ${counts?`<table><thead><tr><th>口径</th><th>${h(counts.previous.start)} 至 ${h(counts.previous.end)}</th><th>${h(counts.latest.start)} 至 ${h(counts.latest.end)}</th><th>两期变化</th></tr></thead><tbody>${rows}${tonnes}</tbody></table>`:''}
        ${missing}
        <p>按全港同类船舶统计，覆盖多种货物。单船所载货物、实际靠泊及装卸吨数见该航次的港方记录。</p>
        <small>${link('IMF 港口日值',a.source_url)} · ${link('估算方法',a.methodology_url)}${a.checked_at?' · 本机核对 '+h(stamp(a.checked_at)):''}</small></details>`;
    }).join('');
    const errors=(data.errors||[]).map(e=>'<small>'+h(e)+'</small>').join('');
    return `<section data-r-selected-port-activity>${cards}${errors}</section>`;
  }
  function voyageCard(s){
    const {rows,notes,flows=[]}=s.packet.voyages;
    const arrivals=(s.packet.arrivals?.series||[]).map(r=>`<div class="cf-r-flow"><strong>${h(r.label)}</strong><span>
      ${h(r.previous_start)} 至 ${h(r.previous_date)} · ${num(r.previous)} → ${h(r.latest_start)} 至 ${h(r.latest_date)} · <b>${num(r.latest)} ${h(r.unit)}</b></span>
      <small>较上期 ${sign(r.change)} ${h(r.unit)} · ${h(r.scope)} · ${h(r.relation)} · ${link('本期公布',r.source_url)} · ${link('上期公布',r.previous_source_url)}</small>
      ${r.notes?`<small>${h(Array.isArray(r.notes)?r.notes.join(' '):r.notes)}</small>`:''}${r.access?`<small>${h(r.access)} · 来源发布 ${h(stamp(r.source_published_at))}</small>`:''}</div>`).join('');
    const future=(s.packet.arrivals?.forecasts||[]).map(f=>`<p>${h(f.cargo)} · ${h(f.period_start)} 至 ${h(f.period_end)} · 经营者预报 ${num(f.value)} ${h(f.unit)}。
      ${h(f.notes)} ${link('原报告',f.source_url)}</p>`).join('');
    const arrivalBlock=arrivals?'<h4>中国港口到港量</h4>'+arrivals+plantLink(s)+(future?'<details class="cf-r-method"><summary>另查经营者当时的到港预报</summary>'+future+'</details>':''):'';
    const compares=flows.map(f=>`<div class="cf-r-flow"><strong>${h(f.label)}</strong><span>${h(f.previous_date)}　${num(f.previous)} → ${h(f.latest_date)}　<b>${num(f.latest)} ${h(f.unit)}</b></span>
      <small>变化 ${sign(f.change)} ${h(f.unit)} · ${h(f.scope)} · ${link('原始统计',f.source_url)}</small>${f.notes?.length?`<small>${h(Array.isArray(f.notes)?f.notes.join(' '):f.notes)}</small>`:''}</div>`).join('');
    if(!rows.length)return `${arrivalBlock}<p class="cf-r-empty">当前公开源没有这个品种的具名船货记录。</p>${sugarTrade(s)}${compares}`;
    const ordered=orderedRows(rows,s.ctx.term(),s.ctx.products.get(s.ctx.code)?.name);
    const matches=matchesVoyageFilter[s.shipFilter];
    const record=ordered.find(r=>r.record_id===s.ship)||(matches&&ordered.find(matches))||ordered[0];
    s.ship=record.record_id;
    const tag=record.snapshot_status||record.source_type;
    const associated=record.relation||record.cargo_relation||'';
    const when=record.actual_at||record.planned_at;
    const transfer=record.destination_evidence_level==='transshipped';
    const declared=record.declared_next_port?.kind==='ais_declared'?record.declared_next_port:null;
    const points=trackPoints(record), track=positionTrack(record);
    const credits=[...new Map(points.map(p=>[p.attribution_url,p.attribution])).entries()].map(([url,label])=>link(label,url)).join(' · ');
    const received=record.destination_discharged_quantity;
    const receipt=received!=null?' · '+num(received)+' '+(record.unit||''):'';
    const opt=ordered.map(r=>`<option value="${h(r.record_id)}"${r.record_id===s.ship?' selected':''}>${h(r.vessel)} · ${h(r.cargo)} · ${h(r.declared_next_port?'船报拟往'+r.declared_next_port.port:port(r.destination))} · ${h(r.snapshot_status||r.source_type)} ${h((r.actual_at||r.planned_at||'').slice(0,10))}</option>`).join('');
    return `<label class="cf-r-choose">公开船货记录（${rows.length}条）<select data-r-ship aria-label="选择具名船货记录">${opt}</select></label>
      <figure class="cf-r-voyage"><header><div><small>${h(tag)} · ${h(record.source_type)}</small><strong>${h(record.vessel)}</strong></div><div class="cf-r-load"><b>${h(record.cargo)}</b><span>${h(qty(record))}</span></div></header>
      ${[record.origin,record.destination].some(hasCoordinates)?'<div class="cf-r-map-stage"><div class="cf-r-map-surface"><canvas data-r-map role="img" aria-label="本次记录中有位置资料的港区"></canvas></div></div>':''}
      ${points.length?`<div class="cf-r-track"><button type="button" data-r-zoom aria-pressed="${Boolean(s.zoom)}">${s.zoom?'返回两港全图':'放大实测航段'}</button><span>${points.length} 个历史报位，${num(track.gaps?.length||0)} 处间断。橙线连接相邻观测。</span><small>${credits}</small></div>`:''}
      <figcaption><b>${h(port(record.origin))} → ${h(declared?'船方申报拟往 '+declared.port:port(record.destination))}</b>${arrivalEvidence(record)}<small>${declared?(hasCoordinates(declared)?(coastalDeclaration(record,declared)?'虚线表示船方申报的下一挂靠意向。':'图中标出作业港与申报港，沿途航迹按实测报位展示。'):'港口位置尚待核实。')+'本票货物的卸港'+h(port(record.destination))+'。':documentedDeparture(record)&&confirmedPort(record)?'地图标出两篇报道共同核实的启航港与到达港。':mapped(record)?'两港连线为流向示意。':[record.origin,record.destination].some(hasCoordinates)?'图上仅标出能定位的港区。':'来源只披露部分地点。'} ${declared?'':h(record.route_basis||'按原始记录展示目的地。')}</small>
      ${documentedDeparture(record)?'<small>点「起」核对离港报道与载货量。'+(confirmedPort(record)?'点「到」可核目的港作业凭证。':'目的港实际到港待核。')+'</small>':confirmedPort(record)?'<small>点目的港的「到」字可查看本航次的实货凭证。</small>':''}
      ${['port_area','post_unberthing'].includes(record.position?.leg_status)?'<small>圆点标装货港，菱形标该船的近似报位，船位坐标取整到 0.1°。</small>':''}
      ${[record.origin,record.destination,declared].filter(loc=>loc?.coordinate_source_url).map(loc=>'<small>'+link(loc.coordinate_basis||'港区位置来源',loc.coordinate_source_url)+'</small>').join('')}<small data-r-land-credit></small></figcaption></figure>
      ${declared?`<div class="cf-r-position" data-r-declared-port><b>船方申报下一挂靠 · ${h(declared.port)}${declared.unlocode?'（'+h(declared.unlocode)+'）':''}</b><p>北京时间 ${h(loadingTime.format(new Date(declared.reported_at)))} 申报${declared.eta?'，船报预计抵达 '+h(loadingTime.format(new Date(declared.eta))):''}。 ${record.santos_call?.status==='anchorage_confirmed'?'抵达时间见港方锚地记录。':h(declared.note)}</p><small>${h(stamp(declared.reported_at))} · ${link('航次报文来源',declared.source_url)}　${link(declared.attribution||'数据来源',declared.attribution_url)}</small>
        ${declared.unlocode_source_url?`<small>${link('港口代码',declared.unlocode_source_url)}</small>`:''}
        ${declared.arrival_lookup?`<small>${link(declared.arrival_lookup.source_title,declared.arrival_lookup.source_url)} · ${h(declared.arrival_lookup.scope)} ${link(declared.arrival_lookup.access,declared.arrival_lookup.access_url)}</small>`:''}
        ${record.destination_schedule_reference?`<details><summary>核对另一港的船期</summary><p>${h(record.destination_schedule_reference.note)} ${link('船代申报原表',record.destination_schedule_reference.source_url)}</p></details>`:''}</div>`:''}
      ${s.ctx.code==='BU'&&record.source_kind==='foreign_port_operations'?'<section data-r-bu-port-reports data-cf-source-code="BU"></section>':''}
      ${declarationHistory(record.declared_next_port_history)}
      ${positionCard(record)}
      ${receivingPortCall(record.santos_call)}
      ${loadingProgress(record,s.packet.inventory)}
      ${points.length?`<details class="cf-r-method" data-r-track-history><summary>逐点核对历史航迹 · UTC</summary>${points.map((p,i)=>`<p>${h(stamp(p.observed_at))} · ${num(p.lat)}°, ${num(p.lon)}° · ${link(p.source_name||p.attribution||'报位来源',p.source_url)}${p.reported_motion?' · '+h(motionText(p.reported_motion)):''}${i&&p.break_before?' · 前段资料间断':''}</p>`).join('')}<small>${h(track.note)}</small></details>`:''}
      ${scheduleHistory(record.schedule_history)}
      <dl class="cf-r-facts"><div><dt>货物与吨数口径</dt><dd>${h(record.quantity_basis||'货量见原始记录')}${associated?' · '+h(associated):''}</dd></div>
      ${record.arrival_estimate?`<div><dt>作业港预计到港（ETA）</dt><dd>${h(stamp(record.arrival_estimate))}</dd></div>`:''}
      ${when?`<div><dt>${record.source_type==='港务局船期'?'作业港预计离港（ETD）':'原始记录日期'}</dt><dd>${h(stamp(when))}<small>${h(record.time_basis)}</small></dd></div>`:''}
      ${record.origin_departure_at?`<div><dt>作业港实际离港</dt><dd>${h(stamp(record.origin_departure_at))}</dd></div>`:''}
      ${documentedDeparture(record)?`<div><dt>启航报道</dt><dd>${h(record.actual_departure)} 从${h(record.origin.port)}载货离港。 ${link(record.origin_source_title,record.origin_source_url)}</dd></div>`:''}
      ${record.berth_movement?`<div data-r-berth-movement><dt>实际离开作业泊位</dt><dd><b>${h(record.vessel)}</b> · 北京时间 ${h(loadingTime.format(new Date(record.berth_movement.unberthed_at)))} · ${h(record.berth_movement.berth)} 号泊位<small>港表原时刻 ${h(stamp(record.berth_movement.unberthed_at))} · ${h(record.berth_movement.section)} · ${h(record.snapshot_status)} · 作业号 ${h(record.berth_movement.programming)}</small>
        ${departureTonnage(record.berth_movement)}${movementTimeline(record.berth_movement,record.source_url)}</dd></div>`:''}
      <div><dt>${transfer?'锚地实际过驳':'目的港实际到港'}</dt><dd>${h(portArrivalStatus(record))}${record.destination_discharged_at?' · '+(transfer?'过驳完成 ':'完卸 ')+h(stamp(record.destination_discharged_at)):''}${h(receipt)}${record.destination_evidence?'<small>'+h(record.destination_evidence)+'</small>':''}${record.destination_source_url?' '+link(transfer?'过驳记录':'目的港记录',record.destination_source_url):''}</dd></div>
      ${record.receiver?`<div data-r-receiver><dt>${h(record.receiver_role||'下游接收方')}</dt><dd>${h(record.receiver)} · ${h(receiverStages[record.downstream_stage]||'来源披露的交易对手')}${record.downstream_received_at?' · '+h(stamp(record.downstream_received_at)):''}<small>厂内实收 ${record.downstream_received_quantity!=null?num(record.downstream_received_quantity)+' 吨':'吨数未披露'}</small>${record.receiver_security_source_url?'<small data-symbol="'+h(record.receiver_security_code)+'">'+link('上市公司披露 · '+record.receiver_security_code,record.receiver_security_source_url)+'</small>':''}
      ${record.receiver_security_source_url&&/^\d{6}\.(SH|SZ|BJ)$/.test(record.receiver_security_code)?`<button type="button" class="cf-cc-jump" data-cf-profile-stock="${h(record.receiver_security_code)}" data-cf-profile-voyage="${h(record.record_id)}">查${h(record.receiver_security_name||record.receiver_security_code)}的最新公司档案</button>`:''}</dd></div>`:''}
      ${transfer&&record.next_reported_port?`<div><dt>过驳后的下一港</dt><dd>${h(record.next_reported_port)} · 尚无该港到港确认</dd></div>`:''}</dl>
      <div class="cf-links">${link(record.source_title||'原始船货记录',record.source_url)} ${record.tracking_url?link('查看该船最近一次公开 AIS 报位',record.tracking_url):''}</div>
      <p class="cf-small">${record.destination_source_published_at&&record.destination_source_url!==record.source_url?'作业记录披露 '+h(stamp(record.destination_source_published_at))+'　':''}${record.source_published_at?'来源发布 '+h(stamp(record.source_published_at))+'　':''}${record.checked_at?'读取 '+h(stamp(record.checked_at))+'　':''}${record.tracking_url?'岸基报位随覆盖更新，远洋卫星船位可能需订阅。':''}</p>
      ${shipmentScale(record,s.packet.arrivals?.series)}${portActivity(s.packet.port_activity,record)}${hedlandFlow(s.packet.validation.hedland_equity)}${sugarTrade(s)}${arrivalBlock}${compares?'<h4>同口径货流变化</h4>'+compares:''}
      ${notes.length?`<details class="cf-r-method"><summary>船期与货单口径</summary>${notes.map(n=>'<p>'+h(n)+'</p>').join('')}</details>`:''}`;
  }
  async function draw(canvas,r,zoom=false){
    if(!canvas||!r)return;
    if(!land)land=fetch('/static/original-market/commodity_land.json').then(res=>res.json()).catch(()=>{land=null;return null;});
    const declared=!hasCoordinates(r.destination)&&r.declared_next_port?.kind==='ais_declared'&&hasCoordinates(r.declared_next_port)?r.declared_next_port:null;
    const regional=coastalDeclaration(r,declared);
    const inBay=r.origin?.port==='巴拉那瓜'&&!declared&&!hasCoordinates(r.destination)&&
      (r.position?.leg_status!=='post_unberthing'||r.position.near_port);
    if(inBay&&!paranaguaLand)paranaguaLand=fetch('/static/original-market/commodity_paranagua_land.json').then(res=>res.ok?res.json():null).catch(()=>{paranaguaLand=null;return null;});
    if(regional&&!brazilLand)brazilLand=fetch('/static/original-market/commodity_brazil_coast.json').then(res=>res.ok?res.json():null).catch(()=>{brazilLand=null;return null;});
    const localCoast=regional?await brazilLand:inBay?await paranaguaLand:null;
    const world=localCoast?.rings?.length?localCoast:await land;if(!canvas.isConnected)return;
    const credit=canvas.closest('figure')?.querySelector('[data-r-land-credit]');
    if(credit&&world?.url)credit.innerHTML=link(world.source||'海岸线来源',world.url);
    const w=860,ht=250,ctx=canvas.getContext('2d',{willReadFrequently:true});
    canvas.width=w;canvas.height=ht;
    const sites=[r.origin,declared||r.destination].filter(hasCoordinates);
    if(!sites.length)return;
    const a=sites[0],b=sites.at(-1);
    const wrap=(x,center)=>center+((x-center+540)%360-180);
    const fix=validFix(r.position)&&['outbound','preloading','port_area','post_unberthing'].includes(r.position.leg_status)?r.position:null;
    const track=trackPoints(r), local=zoom&&track.length>=2;
    const via=hasCoordinates(r.via)&&r.via.source_url&&sites.length===2?r.via:null;
    const bounds=local?track:[...sites,...(via?[via]:[]),...(fix?[fix]:[]),...track];
    const xs=bounds.map(p=>wrap(p.lon,bounds[0].lon)), ys=bounds.map(p=>p.lat);
    const xmin=Math.min(...xs),xmax=Math.max(...xs),ymin=Math.min(...ys),ymax=Math.max(...ys);
    const sameCountryPorts=sites.length===2&&confirmedPort(r)&&r.origin?.country===r.destination.country;
    const minSpan=local?0.5:inBay||sameCountryPorts?2.5:regional?3.5:16;
    const cx=(xmin+xmax)/2,cy=(ymin+ymax)/2,spanX=Math.max(minSpan,(xmax-xmin)*1.45,(ymax-ymin)*w/ht*1.3);
    const spanY=spanX*ht/w;
    const project=(lon,lat)=>[(wrap(lon,cx)-cx)*w/spanX+w/2,(cy-lat)*ht/spanY+ht/2];
    ctx.fillStyle='#deedf0';ctx.fillRect(0,0,w,ht);
    ctx.fillStyle='#f8f8ed';ctx.strokeStyle='#b8cdc5';ctx.lineWidth=.8;
    const west=cx-spanX/2,east=cx+spanX/2;
    for(const ring of world?.rings||[]){
      const lon=ring.map(point=>point[0]);
      // The coastline source splits land at ±180°. Draw the visible copies without wrapping individual vertices.
      const firstCopy=Math.ceil((west-Math.max(...lon))/360),lastCopy=Math.floor((east-Math.min(...lon))/360);
      for(let copy=firstCopy;copy<=lastCopy;copy++){
        ctx.beginPath();
        ring.forEach(([longitude,latitude],i)=>{
          const x=(longitude+360*copy-cx)*w/spanX+w/2,y=(cy-latitude)*ht/spanY+ht/2;
          if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
        });
        ctx.closePath();ctx.fill();ctx.stroke();
      }
    }
    const [x1,y1]=project(a.lon,a.lat),[x2,y2]=project(b.lon,b.lat);
    if(sites.length===2&&!local&&(!declared||regional)&&!(documentedDeparture(r)&&confirmedPort(r))){
      const routeColor=declared?'#8b6f31':'#176a65';
      const points=[[x1,y1],...(via?[project(via.lon,via.lat)]:[]),[x2,y2]];
      ctx.strokeStyle=routeColor;ctx.lineWidth=2.5;ctx.setLineDash(declared?[3,6]:[7,4]);ctx.beginPath();ctx.moveTo(x1,y1);
      points.slice(1).forEach(([x,y])=>ctx.lineTo(x,y));ctx.stroke();ctx.setLineDash([]);
      for(let i=1;i<points.length;i++){
        const [ax,ay]=points[i-1],[bx,by]=points[i];
        ctx.save();ctx.translate(ax+(bx-ax)*.56,ay+(by-ay)*.56);ctx.rotate(Math.atan2(by-ay,bx-ax));ctx.fillStyle=routeColor;ctx.beginPath();ctx.moveTo(7,0);ctx.lineTo(-6,5);ctx.lineTo(-6,-5);ctx.fill();ctx.restore();
      }
    }
    track.forEach((p,i)=>{
      const [x,y]=project(p.lon,p.lat);ctx.strokeStyle='#c36e31';ctx.fillStyle='#b95c27';ctx.lineWidth=2;
      if(i&&p.break_before===false){const prior=track[i-1];ctx.beginPath();ctx.moveTo(...project(prior.lon,prior.lat));ctx.lineTo(x,y);ctx.stroke();}
      ctx.beginPath();ctx.arc(x,y,local?4:2.5,0,2*Math.PI);ctx.fill();
      if(local&&(i===0||i===track.length-1&&p.observed_at!==fix?.observed_at)){
        const t=new Date(p.observed_at).toISOString().slice(5,16).replace('T',' ');
        const label=(i===0?'首个报位 ':'最后报位 ')+t+' UTC';
        ctx.font='bold 13px "Microsoft YaHei", sans-serif';
        const tx=Math.max(4,Math.min(w-ctx.measureText(label).width-5,x+8)),ty=Math.max(18,y-9);
        ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.strokeText(label,tx,ty);ctx.fillText(label,tx,ty);
      }
    });
    for(const loc of [...sites,...(via?[via]:[])]){
      const [x,y]=project(loc.lon,loc.lat);if(x<0||x>w||y<0||y>ht)continue;
      if(loc===r.destination&&confirmedPort(r)){
        addMapMarker(canvas,x,y,'port',r.vessel+' · '+loc.port+' 的实货凭证',portDetails(r,x>w/2?'at-left':'at-right'));
      }
      if(loc===r.destination&&r.planned_destination_source_url&&!confirmedPort(r)){
        const side=x>w/2?'at-left':'at-right';
        addMapMarker(canvas,x,y,'intent',r.vessel+' · 拟到'+loc.port,
          `<section id="cf-voyage-intent-info" data-r-intent-details class="cf-r-fix-details ${side}" hidden><div class="cf-r-fix-head"><b>拟到港 · ${h(loc.port)}</b><button type="button" data-r-map-close>关闭</button></div><p>${h(r.vessel)} · ${h(r.destination_evidence)}</p>${link('装船安排原件',r.planned_destination_source_url)}</section>`);
      }
      if(loc===r.origin&&(documentedDeparture(r)||r.origin_loading_period)){
        addMapMarker(canvas,x,y,'origin',r.vessel+' · '+loc.port+(r.origin_loading_period?' 装船凭证':' 启航凭证'),originDetails(r,x>w/2?'at-left':'at-right'),r.origin_loading_period?'cf-r-loading-marker':'');
      }
      if(loc===via||(loc===r.origin&&r.origin_note)){
        const kind=loc===via?'via':'origin', detail=loc===via?loc.detail:r.origin_note;
        addMapMarker(canvas,x,y,kind,loc.port+' · '+(kind==='via'?'转关记录':'发运记录'),
          `<section id="cf-voyage-${kind}-info" data-r-${kind}-details class="cf-r-fix-details ${x>w/2?'at-left':'at-right'}" hidden><div class="cf-r-fix-head"><b>${h(loc.port)}</b><button type="button" data-r-map-close>关闭</button></div><p>${h(detail)}</p><small>${h(loc.coordinate_basis)}</small>${link('货运原件',kind==='via'?loc.source_url:r.origin_source_url)} · ${link('定位依据',loc.coordinate_source_url)}</section>`);
      }
      ctx.fillStyle=loc===declared?'#79612b':'#145c55';ctx.beginPath();ctx.arc(x,y,5,0,7);ctx.fill();
      const label=port(loc)+(loc===declared?'（船方申报）':'');ctx.font='bold 15px "Microsoft YaHei", sans-serif';const tw=ctx.measureText(label).width;
      const tx=Math.max(4,Math.min(w-tw-5,x+9)),ty=Math.max(18,Math.min(ht-6,y-7));
      ctx.lineWidth=4;ctx.strokeStyle='#f4f8f4';ctx.strokeText(label,tx,ty);ctx.fillText(label,tx,ty);
    }
    if(fix){
      const [x,y]=project(fix.lon,fix.lat);
      if(x<0||x>w||y<0||y>ht)return;
      ctx.fillStyle=fix.leg_status==='outbound'?'#b14523':'#475673';ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.beginPath();
      ctx.moveTo(x,y-8);ctx.lineTo(x+7,y);ctx.lineTo(x,y+8);ctx.lineTo(x-7,y);ctx.closePath();ctx.fill();ctx.stroke();
      const label=({outbound:'离港后报位 ',preloading:'离港前报位 ',port_area:'装货港区报位 ',post_unberthing:'离泊后报位 '}[fix.leg_status])+new Date(fix.observed_at).toISOString().slice(5,16).replace('T',' ')+' UTC';
      ctx.font='bold 13px "Microsoft YaHei", sans-serif';const xx=Math.max(4,Math.min(w-ctx.measureText(label).width-5,x+11)),yy=Math.min(ht-7,y+20);
      ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.strokeText(label,xx,yy);ctx.fillText(label,xx,yy);
      addMapMarker(canvas,x,y,'fix',r.vessel+' 的实测船位详情',fixDetails(r,x>w/2?'at-left':'at-right'));
    }
  }
  function addMapMarker(canvas,x,y,kind,label,detail,extraClass=''){
    const marker=document.createElement('button'),surface=canvas.parentElement;
    marker.type='button';marker.className='cf-r-'+kind+'-marker';marker.setAttribute('data-r-'+kind,'');
    if(['origin','intent','via'].includes(kind))marker.classList.add('cf-r-port-marker');
    if(extraClass)marker.classList.add(extraClass);
    marker.setAttribute('aria-label',label);marker.title=label;
    marker.setAttribute('aria-expanded','false');marker.setAttribute('aria-controls','cf-voyage-'+kind+'-info');
    marker.style.left=(100*x/canvas.width)+'%';marker.style.top=(100*y/canvas.height)+'%';
    surface.append(marker);surface.parentElement.insertAdjacentHTML('beforeend',detail);
  }
  function toggleMapMarker(marker,open){
    const stage=marker.closest('.cf-r-map-stage');
    for(const button of stage.querySelectorAll('button[aria-controls]')){
      const show=button===marker&&open,panel=stage.querySelector('#'+button.getAttribute('aria-controls'));
      panel.hidden=!show;button.setAttribute('aria-expanded',String(show));
      if(button===marker)(show?panel.querySelector('[data-r-map-close]'):button).focus({preventScroll:true});
    }
  }
  const sceneImage=p=>p.preview_local_url||p.preview_data_uri||p.preview_url;
  function sceneOverlay(pictures){
    if(pictures.length!==2)return '';
    const [a,b]=pictures;
    if(![a,b].every(sceneImage)||a.site!==b.site||!a.tile_id||a.tile_id!==b.tile_id||a.orbit!==b.orbit||
      !Array.isArray(a.bbox_wgs84)||JSON.stringify(a.bbox_wgs84)!==JSON.stringify(b.bbox_wgs84))return '';
    return `<details class="cf-r-method cf-r-overlay"><summary>在同一位置拖动对比两期影像</summary>
      <div class="cf-r-wipe"><img src="${h(sceneImage(b))}" loading="lazy" alt="${h(b.date)} 卫星影像">
        <img class="cf-r-earlier" src="${h(sceneImage(a))}" loading="lazy" alt="${h(a.date)} 卫星影像"><i aria-hidden="true"></i></div>
      <label>左侧 ${h(a.date)}　｜　右侧 ${h(b.date)}<input type="range" min="0" max="100" value="50" data-r-wipe aria-label="移动两期影像的比较分界"></label></details>`;
  }
  function dceHierarchy(d){
    if(!groupedDce.has(d.code)||!d.hierarchy_checked||!Array.isArray(d.groups))return '';
    const branchTotal=d.groups.reduce((sum,group)=>sum+group.children_sum[1],0);
    const detail=d.groups.map(group=>{
      const rows=group.children.map(r=>'<tr><td>'+h([r[0],r[1]].filter(Boolean).join(' · '))+'</td><td>'+num(r[2])+'</td><td>'+num(r[3])+'</td><td>'+sign(r[4])+'</td></tr>').join('');
      return '<details><summary>'+h(group.parent[1])+' · 总库 '+num(group.parent[3])+' 手 · '+group.children.length+' 处分库</summary>'+
        '<table><thead><tr><th>分库</th><th>上期（手）</th><th>本期（手）</th><th>增减（手）</th></tr></thead><tbody>'+rows+'</tbody></table></details>';
    }).join('');
    const publicRefs=(d.publicReports||[]).map(row=>link(row.date+' 免费公开日报',row.source_url)+' · 公布 '+h(stamp(row.public_by))).join('　');
    return '<details class="cf-r-method" data-r-dce-hierarchy><summary>核对集团总库与分库 · '+h(d.latest_date)+'</summary>'+
      '<p>各集团只计总库，另加独立库点，合计 '+num(d.total.latest)+' 手。分库余额 '+num(branchTotal)+' 手已包含在集团余额中。</p>'+
      detail+(publicRefs?'<p>'+publicRefs+'</p>':'')+'<small>'+h(d.access)+' · 本机核对 '+h(stamp(d.hierarchy_checked_at))+
      (d.access==='免费公开'?'':'　'+link('仓单字段与权限','https://tushare.pro/document/2?doc_id=140'))+'</small></details>';
  }
  function warehouseTable(d,term){
    if(!d)return '';
    const statuses={reconciled:'逐库合计已与交易所总数核对',reported_rows:'按已披露库点汇总，已对照两期逐库读数',aggregate_only:'交易所只公布总数',partial:'部分明细可核',unavailable:'暂缺明细'};
    const unit=h(d.unit||''), key=(term||'').trim().toLowerCase(), total=d.total;
    const focus=r=>key&&r.warehouse.toLowerCase().includes(key);
    const place=r=>[r.region,r.warehouse].filter(Boolean).join(' · ');
    const sameLink=d.previous_source_url&&d.previous_source_url===d.source_url;
    const sources=sameLink?link('仓单资料入口',d.source_url):[d.previous_source_url&&link('上期日报',d.previous_source_url),d.source_url&&link('本期日报',d.source_url)].filter(Boolean).join(' · ');
    const leading=d.rows.filter(r=>Number.isFinite(r.change)&&r.change!==0).slice(0,3);
    return `<section class="cf-r-series"><h4>本次仓单变化来自哪些仓库</h4><p>${h(d.previous_date||'—')} 至 ${h(d.latest_date||'—')} · ${h(statuses[d.status]||'待核')}
      ${Number.isFinite(total.latest)?' · 本期仓单总数 '+num(total.latest)+' '+unit:''}${Number.isFinite(total.change)?'，较上期'+(total.change===0?'持平':' '+sign(total.change)+' '+unit):''}</p>
      ${leading.length?'<p>'+leading.map(r=>h(place(r))+' '+sign(r.change)+' '+unit).join('　')+'</p>':''}
      ${d.rows.length?`<details class="cf-r-method"${d.rows.some(focus)?' open':''}><summary>逐库明细（${d.rows.length}）</summary>
        <table><thead><tr><th>地区与库名</th><th>类型</th><th>上期</th><th>本期</th><th>增减（${unit}）</th></tr></thead>
        <tbody>${d.rows.map(r=>`<tr${focus(r)?' class="cf-r-found"':''}><td>${h(place(r))}</td><td>${h(r.kind)}</td><td>${num(r.previous)}</td><td>${num(r.latest)}</td><td>${sign(r.change)}</td></tr>`).join('')}</tbody></table></details>`:''}
      ${dceHierarchy(d)}${(d.errors||[]).map(msg=>'<small>'+h(msg)+'</small>').join('')}<small>${h(d.scope)}　${sources}</small></section>`;
  }
  function weeklyWarehouseTable(d,term){
    if(!d||d.status!=='reconciled'||!d.rows?.length)return '';
    const key=(term||'').trim().toLowerCase(), focus=r=>key&&r.warehouse.toLowerCase().includes(key);
    const opposite=d.rows.find(r=>r.physical_change*r.receipts_change<0);
    const flat=d.rows.find(r=>r.physical_change===0&&r.receipts_change!==0);
    const words=v=>v===0?'持平':(v>0?'增加 ':'减少 ')+num(Math.abs(v))+' '+h(d.unit);
    const example=r=>h(r.warehouse)+'：符合交割品质的实物'+words(r.physical_change)+'，其中已制仓单'+words(r.receipts_change)+'。';
    const row=(r,name)=>`<tr${r.warehouse&&focus(r)?' class="cf-r-found"':''}><th scope="row">${h(name)}</th><td>${num(r.previous_physical)} → ${num(r.latest_physical)}</td><td>${sign(r.physical_change)}</td><td>${num(r.previous_receipts)} → ${num(r.latest_receipts)}</td><td>${sign(r.receipts_change)}</td></tr>`;
    return `<section class="cf-r-series" data-r-weekly-warehouses><h4>同一仓库的实物和仓单</h4>
      <p>${link(d.previous_date,d.previous_source_url)} 至 ${link(d.latest_date,d.source_url)} · 共 ${d.rows.length} 库，交割品质实物${words(d.totals.physical_change)}，其中已制仓单${words(d.totals.receipts_change)}。</p>
      ${[opposite,flat].filter(Boolean).map(r=>'<p>'+example(r)+'</p>').join('')}
      <details class="cf-r-method"${d.rows.some(focus)?' open':''}><summary>查看逐库两期实物和仓单（${h(d.unit)}）</summary>
        <table><thead><tr><th>地区与库名</th><th>实物上期 → 本期</th><th>实物增减</th><th>仓单上期 → 本期</th><th>仓单增减</th></tr></thead>
        <tbody>${d.rows.map(r=>row(r,r.region+' · '+r.warehouse)).join('')}</tbody><tfoot>${row(d.totals,'合计')}</tfoot></table>
        <small>${h(d.scope)} · 本机核对 ${h(stamp(d.read_at))}</small></details></section>`;
  }
  function warrantTrend(item){
    if(!item?.id?.startsWith('registered-')||item.delta==null)return '';
    const points=item.points.slice(-5);
    if(points.length<3||!points.every((p,i)=>Number.isFinite(p.value)&&(!i||p.date>points[i-1].date)))return '';
    const deltas=points.slice(1).map((p,i)=>p.value-points[i].value);
    const latest=deltas.at(-1),prior=points.at(-2);
    const counts=[['减少',deltas.filter(x=>x<0).length],['增加',deltas.filter(x=>x>0).length],['持平',deltas.filter(x=>x===0).length]];
    const percent=prior.value>0?'，最新一期较前期 '+sign(Math.round(latest/prior.value*10000)/100)+'%':'';
    return `<p data-r-warrant-trend>${h(points[0].date)} 至 ${h(points.at(-1).date)} 的 ${points.length} 次仓单披露中，相邻两期${counts.filter(v=>v[1]).map(v=>v[0]+' '+v[1]+' 次').join('、')}。最近两段的变化依次为 ${sign(deltas.at(-2))}、${sign(latest)} ${h(item.unit)}${percent}。</p>`;
  }
  function hedlandFlow(study){
    const row=study?.rows.at(-1)?.current;
    if(row?.status!=='valid')return '';
    return `<section class="cf-r-series" data-r-hedland-flow><h4>澳大利亚黑德兰港 · 铁矿石实际出口</h4>
      <p>${h(row.month)} 全部目的地合计 <strong>${num(row.reported_tonnes/10000)} 万吨</strong>。港务局在 ${link(row.published_date,row.source_url)} 公布。</p>
      <button type="button" data-r-go-hedland>查看发运变化与两家上市公司的历史表现</button></section>`;
  }
  const names={voyages:'船货记录',flows:'两期流量',arrivals:'到港统计',port_activity:'港口活动',inventory:'库存资料',series:'时间序列',scenes:'卫星图像',
    exposure:'产业与公司敞口',company_evidence:'公司经营披露',validation:'验证与历史研究',recent_cases:'已存档异动',forward:'前向观察',
    published_at:'发布时间',assembled_at:'整理时间',date:'日期',value:'数值',unit:'单位',source_url:'原始来源',sources:'资料来源',
    previous_date:'对照日期',latest_date:'最近日期',status:'状态',metric:'指标',scope:'口径',method:'方法',notes:'说明',symbol:'品种',
    role:'业务关系',entity:'经营主体',company:'公司',records:'记录',price:'价格',volume:'数量',stock_code:'证券代码',title:'标题',summary:'摘要',
    points:'各期观测',source_published_at:'来源发布时间',checked_at:'核对时间',comparison:'比较口径',evidence:'证据',report:'报告',source:'来源',
    findings:'观测提示',checks:'核查项',observations:'本地定量观测',forecast:'预报',forecast_at:'预报时间',record_count:'记录数',label:'项目'};
  const dateLabel=x=>[x?.published_at||x?.date||x?.source_published_at||x?.observed_at||x?.period,x?.label||x?.title||x?.company||x?.vessel||x?.stock_code||x?.id].filter(Boolean).join(' · ');
  function renderFields(host,data) {
    const leaf=value=>{
      if(typeof value==='string'&&/^https?:\/\//i.test(value)){
        const a=document.createElement('a');a.textContent=value;a.href=value;a.target='_blank';a.rel='noopener noreferrer';return a;
      }
      const span=document.createElement('span');
      span.textContent=value===null?'—':typeof value==='boolean'?(value?'是':'否'):String(value);return span;
    };
    function entry(key,value){
      if(value===null||typeof value!=='object'){
        const line=document.createElement('p');
        line.append((names[key]||key)+' · ',leaf(value));return line;
      }
      const children=Object.entries(value);
      const details=document.createElement('details');details.className='cf-r-method';
      const title=document.createElement('summary');
      title.textContent=[names[key]||key,dateLabel(value),children.length+' 项'].filter(Boolean).join(' · ');
      details.append(title);let filled=0;
      function more(){
        const stop=Math.min(filled+50,children.length);
        for(;filled<stop;filled++){const [k,v]=children[filled];details.append(entry(Array.isArray(value)?String(filled+1):k,v));}
        if(filled<children.length){const button=document.createElement('button');button.textContent='再显示 50 项';button.onclick=()=>{button.remove();more();};details.append(button);}
      }
      details.addEventListener('toggle',()=>{if(details.open&&!filled)more();});return details;
    }
    host.replaceChildren(...Object.entries(data).filter(([k,v])=>k!=='available'&&v!==null).map(([k,v])=>entry(k,v)));
  }
  const groupBy={
    voyages:['voyages','arrivals','port_activity'],
    inventory:['inventory','observations'],
    business:['exposure','company_evidence','validation','forward','recent_cases']
  };
  function inventoryView(data,term){
    const inv=data.inventory;
    const series=inv.series.map(row=>{
      const points=(row.points||[]).filter(x=>x&&typeof x==='object');
      const dates=points.map(x=>x.date).filter(Boolean);
      return '<details class="cf-r-method"><summary>'+h(row.label||row.id)+' · '+points.length+' 期</summary>'+
        '<p>'+h([row.scope,row.unit,dates[0],dates.at(-1)].filter(Boolean).join(' · '))+'</p>'+
        warrantTrend({...row,points})+'<table><thead><tr><th>日期</th><th>观测值</th><th>单位</th><th>来源</th></tr></thead><tbody>'+
        points.map(x=>'<tr><td>'+h(x.date)+'</td><td>'+num(x.value)+'</td><td>'+h(x.unit||row.unit)+'</td><td>'+link('原始记录',x.source_url||row.source_url)+'</td></tr>').join('')+
        '</tbody></table></details>';
    }).join('');
    const scenes=inv.scenes.map(x=>'<p>'+h(x.date)+' · '+h(x.site)+' '+link('查看定位影像',x.viewer_url||x.source_url)+'</p>').join('');
    return series+scenes+(inv.warehouse_breakdown?warehouseTable(inv.warehouse_breakdown,term):'')+
        (inv.weekly_warehouse_breakdown?weeklyWarehouseTable(inv.weekly_warehouse_breakdown,term):'');
  }
  function businessView(packet){
    const v=packet.validation;
    const facts=(packet.company_evidence||[]).flatMap(c=>(c.groups||[]).flatMap(g=>(g.records||[]).map(r=>({c,g,r}))));
    const disclosures=facts.map(({c,g,r})=>'<tr><td>'+h(c.company)+'<br>'+h(c.stock_code)+'</td><td>'+h(g.role_label||g.role)+' · '+h(g.metric||g.product)+'</td><td>'+h(r.period||r.period_end||r.published_at)+'</td><td>'+num(r.reported_quantity)+' '+h(r.reported_unit)+'</td><td>'+link('查阅披露',r.source_url||r.asof_source_url)+'</td></tr>').join('');
    return '<div class="cf-r-validation"><h4>'+h(v.headline||'经营影响与验证')+'</h4><p>'+h(v.scope||v.method)+'</p>'+
      (v.summary_lines||[]).map(line=>'<p>'+h(line)+'</p>').join('')+'</div>'+
      (disclosures?'<table><thead><tr><th>公司</th><th>关系与指标</th><th>披露期间</th><th>披露数量</th><th>原件</th></tr></thead><tbody>'+disclosures+'</tbody></table>':'');
  }
  async function mount(root,ctx){
    const s={root,ctx,ship:'',tab:'voyages',zoom:false};
    const body=root.querySelector('[data-r-body]'),status=root.querySelector('[data-r-note]');
    const button=root.querySelector('[data-r-update]');
    async function refresh(){
      button.disabled=true;
      try{
        const packet=await read(ctx.code);if(!root.isConnected)return;
        if(!packet.available){
          s.packet=null;status.textContent='本机尚未导入该品种的专题资料。可在下方导入自己的研究包。';body.replaceChildren();return;
        }
        s.packet=packet;s.tab=defaultTab(packet);status.textContent=[packet.symbol,packet.assembled_at&&'整理 '+stamp(packet.assembled_at),packet.published_at&&'发布 '+stamp(packet.published_at)].filter(Boolean).join(' · ');render();
      }catch(e){if(root.isConnected)status.textContent='专题资料读取失败 · '+e.message;}
      finally{button.disabled=false;}
    }
    function render(){
      if(!s.packet)return;
      const data=s.packet;
      root.querySelectorAll('[data-r-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.rTab===s.tab)));
      body.replaceChildren();
      try{
        const html=s.tab==='voyages'?voyageCard(s):s.tab==='inventory'?inventoryView(data,ctx.term()):businessView(data);
        body.innerHTML=html;
        if(s.tab==='voyages')draw(body.querySelector('[data-r-map]'),data.voyages.rows.find(r=>r.record_id===s.ship),s.zoom);
      }catch{
        const p=document.createElement('p');p.textContent='该资料包使用了其他字段结构，可在下方展开原始记录。';body.append(p);
      }
      const fields={};
      for(const k of groupBy[s.tab])if(data[k]!=null)fields[k]=data[k];
      if(s.tab==='business'){
        for(const [k,v] of Object.entries(data))if(!Object.values(groupBy).flat().includes(k)&&!['available','symbol'].includes(k)&&v!=null)fields[k]=v;
      }
      const detail=document.createElement('section');const name=document.createElement('h4');name.textContent='按记录查阅来源、时间与完整字段';body.append(name,detail);renderFields(detail,fields);
    }
    root.addEventListener('click',e=>{
      const b=e.target.closest('button');if(!b)return;
      if(b.dataset.rTab){s.tab=b.dataset.rTab;render();}
      else if(b.hasAttribute('data-r-zoom')){s.zoom=!s.zoom;render();}
      else if(b.hasAttribute('data-r-update'))refresh();
    });
    root.addEventListener('change',e=>{if(e.target.hasAttribute('data-r-ship')){s.ship=e.target.value;s.zoom=false;render();}});
    await refresh();
  }
  window.WorkbenchCommodityResearch={panel,mount,readPacket:read};
})();
