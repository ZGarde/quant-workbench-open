/* Contract-local adapter for the price renderer shared with the stock workbench. */
(() => {
  'use strict';
  const selector='[data-cf-price-chart]', instances=new WeakMap();
  const labels={daily:'日K',minute:'单日分时',five_day:'五日分时',minute_k:'分钟K'};
  const periods=[1,3,5,15,30,60],defaultMa=[5,10,20];
  const maKey='llm-alpha.commodity-chart.ma.v1';
  const price=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5});
  const numeric=v=>v!==null && v!==undefined && v!=='' && Number.isFinite(Number(v)) ? Number(v) : null;
  const fmt=v=>numeric(v)===null ? '—' : price.format(Number(v));
  const node=(box,key)=>box.querySelector('[data-mw="'+key+'"]');
  const boxOf=root=>root?.matches?.(selector) ? root : root?.querySelector?.(selector);
  const resize=new ResizeObserver(entries=>{
    for(const entry of entries) {
      const a=instances.get(entry.target);
      if(a && a.width!==entry.contentRect.width) {
        a.width=entry.contentRect.width;
        if(a.plotRows.length)render(a);
      }
    }
  });

  function panel() {
    return `<section class="cf-price-chart" data-cf-price-chart aria-label="监测合约价格图">
      <header><h4 data-cpc-title>合约价格走势</h4><span data-cpc-unit></span></header>
      <div class="cf-price-tools"><div role="group" aria-label="图表周期" class="cf-price-modes">
      ${Object.entries(labels).map(([key,label])=>'<button type="button" data-cpc-mode="'+key+'" aria-pressed="'+(key==='daily')+'">'+label+'</button>').join('')}</div>
      <label>分钟周期 <select data-cpc-period aria-label="分钟K线周期"></select></label>
      <label data-cpc-feed-label hidden>分钟来源 <select data-cpc-feed>
        <option value="standard">新浪 · 常用周期</option><option value="live">000666 · 国内实时一分钟</option>
        <option value="history">000666 · 国外历史一分钟</option></select></label>
      <label data-cpc-date-label hidden>回放交易日 <input type="date" data-cpc-date></label>
      <label data-cpc-archive-label hidden>回放交易日 <select data-cpc-archive aria-label="已归档交易日"></select></label>
      <button type="button" data-cpc-replay hidden>按交易日回放一分钟线</button>
      <label>可见区间 <select data-mw="range" aria-label="图表可见区间">
        <option value="all">全部记录</option><option value="20">最近20条</option><option value="60" selected>最近60条</option><option value="120">最近120条</option></select></label>
      <button type="button" data-cpc-zoom="in" aria-label="放大图表">＋</button><button type="button" data-cpc-zoom="out" aria-label="缩小图表">－</button></div>
      <small data-cpc-period-note hidden></small>
      <p data-cpc-session-tail hidden><span></span> <a target="_blank" rel="noopener noreferrer">核对一分钟原件</a></p>
      <div data-cpc-legend class="cf-price-legend"></div>
      <details><summary>设置均线周期</summary><form data-cpc-ma class="cf-price-tools"><label>周期
        <input aria-label="均线周期" name="periods" maxlength="30" size="14"></label><button type="submit">应用</button><span role="status"></span></form></details>
      <div data-mw="chart-tip" class="cf-price-tip"></div><button type="button" data-cpc-review hidden></button>
      <button type="button" data-cpc-company-asof hidden></button>
      <div data-mw="chart" class="cf-price-plot"></div>
      <div class="cf-price-pan"><label>历史区间 <input type="range" data-mw="pan" min="0" max="0" value="0" aria-label="平移期货历史区间"></label><span data-mw="range-label">—</span></div>
      <div data-mw="chart-source" class="cf-price-source"></div><a data-cpc-source-link hidden target="_blank" rel="noopener noreferrer">查看行情来源</a>
      <a data-cpc-volume-link hidden target="_blank" rel="noopener noreferrer">核对成交量来源</a>
      <details data-cpc-basis hidden><summary>价量口径与读取时间</summary><p></p></details>
      <details data-cpc-check hidden><summary>对照同一交易日的分钟窗口与日K</summary><div></div></details></section>`;
  }
  function setPeriods(a,available,inventory) {
    if(inventory && typeof inventory==='object') {
      a.periodStates=new Map(periods.map(n=>{
        const item=inventory[n];
        const state=item?.available===true?'available':item?.state==='empty'?'empty':
          (!item || item.state==='pending'?'pending':'unavailable');
        return [n,state];
      }));
      a.available=periods.filter(n=>a.periodStates.get(n)==='available');
      return;
    }
    if(!Array.isArray(available))return;
    a.periodStates=null;
    a.available=periods.filter(n=>available.map(Number).includes(n));
  }
  function availability(root,manifest) {
    const a=instances.get(boxOf(root));
    if(!a || manifest?.symbol!==a.options.symbol || manifest.contract!==a.selected || !manifest.periods)return false;
    setPeriods(a,manifest.available_periods,manifest.periods);controls(a);return true;
  }
  function reviewDay(a,day) {
    a.reviewDate=day;
    const button=a.host.querySelector('[data-cpc-review]');
    button.hidden=!(day && typeof a.options.openReviewDay==='function' && a.options.canReviewDay?.(day));
    button.textContent=button.hidden?'':'查看 '+day+' 开盘前已知资料';
  }
  function companyCutoff(mode,row) {
    if(!row || row.forming || row.partial)return '';
    // Intraday trade_date can be Monday while the actual bar closed on Friday night.
    const endpoint=mode==='daily' ? row.trade_date+'T15:00:00+08:00' : row.time;
    if(!/(?:Z|[+-]\d{2}:\d{2})$/.test(endpoint))return '';
    const end=Date.parse(endpoint);
    if(!Number.isFinite(end) || end>Date.now())return '';
    return new Date(end+8*3600000).toISOString().slice(0,16);
  }
  function companyAction(a) {
    const button=a.host.querySelector('[data-cpc-company-asof]'),at=a.companyCutoff;
    button.hidden=!(at && typeof a.options.openCompanyAt==='function' && a.options.canOpenCompanyAt?.(at));
    button.textContent=button.hidden?'':'查看 '+at.replace('T',' ')+' 北京时间已公开的公司公告';
  }
  function refreshCompanyAction(root) {
    const a=instances.get(boxOf(root));
    if(a)companyAction(a);
  }
  function controls(a) {
    const box=a.host, none=!a.selected || a.available?.length===0;
    box.querySelector('[data-cpc-title]').textContent=[a.options.name,a.selected,'合约价格走势'].filter(Boolean).join(' · ');
    box.querySelector('[data-cpc-unit]').textContent=[a.unit,'成交量（手）'].filter(Boolean).join('　');
    for(const button of box.querySelectorAll('[data-cpc-mode]')) {
      const mode=button.dataset.cpcMode;
      button.disabled=!a.selected || (mode!=='daily' && none);
      button.setAttribute('aria-pressed',String(mode===a.mode));
    }
    const select=box.querySelector('[data-cpc-period]');
    const statusLabel={empty:'已查无数据',pending:'待核验',unavailable:'暂无已发布数据'};
    select.replaceChildren(...periods.map(n=>{
      const hint=statusLabel[a.periodStates?.get(n)];
      const option=new Option(n+'分钟'+(hint?' · '+hint:''),String(n)); option.disabled=Boolean(a.available && !a.available.includes(n));
      return option;
    }));
    select.value=String(a.period);
    const selectable=(a.options.paidMinutes || a.options.publicMinutes) && a.mode==='minute_k';
    const replay=box.querySelector('[data-cpc-replay]');
    replay.hidden=!a.options.publicMinutes || (selectable && a.feed==='history');
    replay.disabled=!a.selected;
    box.querySelector('[data-cpc-feed-label]').hidden=!selectable;
    box.querySelector('[data-cpc-feed]').value=a.feed;
    box.querySelector('[data-cpc-date-label]').hidden=!(selectable && a.options.paidMinutes && a.feed==='history');
    box.querySelector('[data-cpc-archive-label]').hidden=!(selectable && a.options.publicMinutes && a.feed==='history');
    select.disabled=none || a.mode!=='minute_k' || (selectable && a.feed!=='standard');
    const note=box.querySelector('[data-cpc-period-note]');
    const states=a.periodStates && a.selected ? [...a.periodStates.values()] : [];
    note.hidden=!states.length || states.every(s=>s==='available');
    note.textContent=Object.entries(statusLabel).map(([state,title])=>{
      const ns=periods.filter(n=>a.periodStates?.get(n)===state);
      return ns.length?ns.join('、')+'分钟'+title:'';
    }).filter(Boolean).join('。');
    node(box,'range').value=a.range;
    box.querySelectorAll('[data-cpc-zoom]').forEach(b=>{b.disabled=!a.plotRows.length;});
    node(box,'pan').disabled=!a.plotRows.length;
  }
  function sourceLink(link,address) {
    link.hidden=true;link.removeAttribute('href');
    if(!address)return;
    try {
      const url=new URL(address);
      if(['http:','https:'].includes(url.protocol) && !url.username && !url.password) {
        link.href=url.href;link.hidden=false;
      }
    } catch { /* Missing public source page. */ }
  }
  function priceCheck(box,p) {
    const disclosure=box.querySelector('[data-cpc-check]'),check=p.price_check;
    disclosure.hidden=!(p.mode!=='daily' && check?.minute && check.daily);
    if(disclosure.hidden){disclosure.open=false;return;}
    const content=disclosure.querySelector('div');
    const compare=(label,row)=>label+'　开 '+fmt(row.open)+'　高 '+fmt(row.high)+'　低 '+fmt(row.low)+'　收 '+fmt(row.close);
    content.replaceChildren();
    const lines=['交易日 '+check.trade_date+'，'+check.period+'分钟窗口含 '+fmt(check.count)+' 根，从 '+check.first_time+' 至 '+check.last_time+'。',
      compare('分钟窗口',check.minute),compare('日K',check.daily),'分钟窗口可能遗漏开盘或极值。全日最高、最低以完整日K为准。'];
    for(const line of lines){const para=document.createElement('p');para.textContent=line;content.append(para);}
    for(const [title,address] of [['分钟行情来源',p.source_url],['日K来源',check.daily_source_url]]) {
      const link=document.createElement('a');link.textContent=title;link.target='_blank';link.rel='noopener noreferrer';
      sourceLink(link,address);content.append(link,document.createTextNode('　'));
    }
  }
  function metadata(a) {
    const box=a.host,p=a.payload || {},source=node(box,'chart-source');
    sourceLink(box.querySelector('[data-cpc-source-link]'),p.source_url);
    sourceLink(box.querySelector('[data-cpc-volume-link]'),p.volume_source_url);
    priceCheck(box,p);
    const tail=box.querySelector('[data-cpc-session-tail]'),t=p.session_tail;
    tail.hidden=!(t && a.mode==='minute_k' && t.contract===a.selected && t.period===a.period &&
      t.bar_end===a.plotRows.at(-1)?.time && t.trade_date===a.plotRows.at(-1)?.trade_date);
    if(!tail.hidden){
      const reason=t.kind==='incomplete_triples'?'，末段缺少连续三根已结束的一分钟线':'，来源未给出覆盖末段的本周期K线';
      tail.querySelector('span').textContent=`${t.session_label}已结束。${t.period}分钟K止于 ${t.bar_end.slice(11,16)}，收 ${fmt(t.bar_close)}。`+
        `同合约 ${t.minute_end.slice(11,16)} 的一分钟线收 ${fmt(t.minute_close)} ${a.unit}，晚 ${t.gap_minutes} 分钟${reason}。`;
      sourceLink(tail.querySelector('a'),t.minute_source_url);
    }
    const forming=a.plotRows.at(-1)?.forming;
    const text=[p.source_name,p.access,p.asof && (forming?'本机读取 ':'数据截至 ')+p.asof];
    if(forming)text.push('末根形成中，区间结束时标 '+(p.bar_end || a.plotRows.at(-1).time));
    const explanation=box.querySelector('[data-cpc-basis]');
    const basis=[p.price_basis,p.retrieved_at && '价格源读取 '+p.retrieved_at,p.volume_as_of && '成交量来源读取 '+p.volume_as_of].filter(Boolean);
    explanation.hidden=!basis.length;explanation.querySelector('p').textContent=basis.join(' · ');
    if(p.volume_basis)text.push(p.volume_basis);
    if(a.plotRows.length && a.plotRows.every(r=>r.volume===null))text.push('这一时段未取得可核成交量，量柱留空');
    else if(a.plotRows.some(r=>r.volume===null))text.push('缺少成交量的记录留空');
    if(a.plotRows.length && a.mode!=='daily') {
      const days=new Set(a.plotRows.map(r=>r.trade_date));
      const basis=a.mode==='minute_k' ? '分钟K' : '分钟收盘价连线';
      text.push(a.period+basis+'，覆盖 '+days.size+' 个交易日');
    }
    if(p.note)text.push(String(p.note));
    source.textContent=text.filter(Boolean).join(' · ');
  }
  function setDailyComparisons(rows) {
    const lots=v=>Number.isSafeInteger(v) && v>=0;
    const closed=row=>row && !row.forming && [row.open,row.high,row.low,row.close].every(v=>v!==null);
    rows.forEach((r,i)=>{
      if(!closed(r))return;
      const previous=rows[i-1];
      if(closed(previous) && lots(previous.open_interest) && lots(r.open_interest))
        r.oiChange=r.open_interest-previous.open_interest;
      if(i<20 || !lots(r.volume))return;
      const window=rows.slice(i-20,i);
      if(!window.every(item=>closed(item) && lots(item.volume)))return;
      const total=window.reduce((sum,item)=>sum+item.volume,0);
      if(total>0)r.volumeRatio=r.volume*20/total;
    });
  }
  function realBars(a,p) {
    const rows=new Map();
    for(const bar of Array.isArray(p.bars) ? p.bars : []) {
      if(!bar || (bar.contract && bar.contract!==a.selected) || !bar.time ||
        !/^\d{4}-\d{2}-\d{2}$/.test(bar.trade_date || '') || !Number.isFinite(Date.parse(bar.time)))continue;
      const row={time:bar.time,trade_date:bar.trade_date,source:p.source_name,forming:bar.forming===true,partial:bar.forming===true||bar.partial===true};
      for(const key of ['open','high','low','close','volume','open_interest'])row[key]=numeric(bar[key]);
      rows.set(Date.parse(row.time),row);
    }
    const sorted=[...rows].sort(([x],[y])=>x-y).map(([,row])=>row);
    if(a.mode==='daily')setDailyComparisons(sorted);
    if(a.mode==='daily' || a.mode==='minute_k')return sorted.filter(r=>[r.open,r.high,r.low,r.close].every(v=>v!==null));
    const actual=sorted.filter(r=>r.close!==null);
    const days=[...new Set(actual.map(r=>r.trade_date))].sort().slice(a.mode==='minute' ? -1 : -5);
    return actual.filter(r=>days.includes(r.trade_date));
  }
  function render(a) {
    const box=a.host,engine=window.WorkbenchMarketWatch;
    controls(a);metadata(a);
    const legend=box.querySelector('[data-cpc-legend]');
    legend.replaceChildren();
    if(!a.plotRows.length || !engine?.priceChart) {
      const plot=node(box,'chart');plot.replaceChildren();
      const msg=document.createElement('p');
      msg.textContent=a.notice || a.payload?.note || '该合约当前周期暂无可核行情。';plot.append(msg);
      node(box,'chart-tip').textContent='';node(box,'range-label').textContent='无有效记录';node(box,'pan').max='0';
      a.chartView=null;a.lastChartKey=null;reviewDay(a,null);a.companyCutoff='';companyAction(a);return;
    }
    const rows=a.plotRows,p=a.payload,shared=engine.priceChart;
    a.maPeriods.forEach((period,i)=>{
      const item=document.createElement('span');item.textContent='━ MA'+period;item.style.color=shared.colors[i];legend.append(item);
    });
    legend.append(document.createTextNode('按实收记录计算，窗口不足时留空'));
    const five=a.mode==='five_day', lineMode=five || a.mode==='minute';
    shared.draw(a,{rows,actual:rows,mod:{units:{volume:'手'}},five,lineMode,averages:engine.analytics.movingAverages(rows,a.maPeriods),
      baseline:rows[0].close,baselineLabel:'首条收盘',sessionDay:r=>r.trade_date,priceText:fmt,
      width:Math.max(295,Math.min(850,node(box,'chart').clientWidth || 850)),
      connected:(left,right)=>Boolean(left && right && left.trade_date===right.trade_date &&
        Date.parse(right.time)-Date.parse(left.time)===a.period*60000),
      detail:(r,time,averages,i)=>{
        reviewDay(a,r.trade_date);
        a.companyCutoff=companyCutoff(a.mode,r);companyAction(a);
        return [time,'交易日 '+r.trade_date,r.forming && '形成中，按区间结束时间标记','开 '+fmt(r.open)+'　高 '+fmt(r.high)+'　低 '+fmt(r.low)+'　收 '+fmt(r.close)+' '+a.unit,
        r.volume===null?'未取得成交量':'成交量 '+fmt(r.volume)+' 手',r.open_interest!==null && '持仓量 '+fmt(r.open_interest)+' 手',
        r.volumeRatio!==undefined && '成交量为前20根日K均量的 '+(r.volumeRatio>0 && r.volumeRatio<0.005?'不足0.01':r.volumeRatio.toFixed(2))+' 倍',
        r.oiChange!==undefined && '持仓较上一根 '+(r.oiChange>0?'+':'')+fmt(r.oiChange)+' 手',
        ...averages.map(series=>'MA'+series.period+' '+fmt(series.values[i])),p.source_name].filter(Boolean).join(' · ');
      }
    });
    if(five)node(box,'chart-source').append(' · 右轴相对首条实际收盘 '+fmt(rows[0].close));
  }
  function update(root,p) {
    const a=instances.get(boxOf(root));
    if(!p || !a || !a.selected || p.contract!==a.selected || (p.symbol && p.symbol!==a.options.symbol) ||
        p.mode!==a.mode || (a.mode==='minute_k' && Number(p.period)!==a.period))return false;
    if(a.mode!=='daily' && !periods.includes(Number(p.period)))return false;
    a.serial++;
    if(a.mode!=='daily')a.period=Number(p.period);
    setPeriods(a,p.available_periods,p.period_states);
    a.payload=p;a.unit=p.price_unit || a.options.unit || '';
    if(a.options.publicMinutes && Array.isArray(p.archiveDates)){
      const select=a.host.querySelector('[data-cpc-archive]');
      select.replaceChildren(...p.archiveDates.map(day=>new Option(day,day)));
      select.value=p.replayDate || '';
    }
    a.plotRows=realBars(a,p);a.notice='';
    if(a.mode==='daily')a.lastChartKey=null;
    render(a);return true;
  }
  async function load(a) {
    const serial=++a.serial,mode=a.mode;
    a.payload=null;a.plotRows=[];a.notice=a.selected ? '正在读取'+a.selected+'的'+labels[mode]+'…' : (a.options.unavailableReason || '等待当前品种的监测合约。');
    render(a);
    if(!a.selected || typeof a.options.load!=='function')return;
    try {
      const feed=mode==='minute_k' && (a.options.paidMinutes || a.options.publicMinutes) ? a.feed : 'standard';
      const data=await a.options.load({symbol:a.options.symbol,contract:a.selected,mode,period:mode==='daily'?'daily':a.period,
        feed,tradeDate:feed==='history'?a.host.querySelector(a.options.publicMinutes?'[data-cpc-archive]':'[data-cpc-date]').value:null});
      if(serial!==a.serial)return;
      if(!update(a.host,data)){a.notice='未收到匹配当前合约和周期的行情。';render(a);}
    } catch {
      if(serial===a.serial){a.notice='本次行情读取失败，可重新选择该周期。';render(a);}
    }
  }
  function switchMode(a,mode,period) {
    window.WorkbenchMarketWatch.priceChart.finishDrag(a);
    a.mode=mode;a.period=mode==='minute_k' && a.feed!=='standard'?1:period;a.range=mode==='minute' || mode==='five_day'?'all':'60';
    a.offset=0;a.windowAnchor=null;a.chartCursorKey=null;a.crosshairVisible=false;a.lastChartKey=null;
    return load(a);
  }
  function mount(root,options={}) {
    const box=boxOf(root);if(!box)return;
    const prior=instances.get(box),source=window.WorkbenchMarketWatch?.priceChart;
    if(!source) {node(box,'chart').textContent='价格图表组件尚未加载。';return;}
    const contract=options.contract || '';
    if(prior && prior.selected===contract && prior.options.symbol===options.symbol) {
      const messageChanged=!contract && options.unavailableReason!==prior.options.unavailableReason;
      prior.options=options;setPeriods(prior,options.available_periods);
      if(messageChanged){prior.notice=options.unavailableReason || '等待当前品种的监测合约。';render(prior);return;}
      if(options.initial && options.initial!==prior.initial){prior.initial=options.initial;update(box,options.initial);}
      controls(prior);reviewDay(prior,prior.reviewDate);companyAction(prior);return;
    }
    if(prior){prior.serial++;prior.controller.abort();source.finishDrag(prior);}
    const parseMa=window.WorkbenchMarketWatch.analytics.parseMaPeriods;
    let ma=defaultMa;
    try {const stored=localStorage.getItem(maKey);if(stored)ma=parseMa(stored);} catch {}
    const a={host:box,selected:contract,options,mode:'daily',feed:'standard',period:5,range:'60',offset:0,maPeriods:ma,
      available:null,plotRows:[],initial:options.initial,unit:options.unit || '',serial:0,controller:new AbortController()};
    instances.set(box,a);setPeriods(a,options.available_periods);a.redrawPlot=()=>render(a);
    const on=(el,event,fn,opt={})=>el.addEventListener(event,fn,{...opt,signal:a.controller.signal});
    source.bind(a,on);
    const form=box.querySelector('[data-cpc-ma]'),input=form.elements.periods;
    input.value=a.maPeriods.join(',');
    on(form,'submit',event=>{
      event.preventDefault();
      try {
        a.maPeriods=parseMa(input.value);input.value=a.maPeriods.join(',');
        try {localStorage.setItem(maKey,input.value);} catch {}
        form.querySelector('[role=status]').textContent='已应用';render(a);
      } catch(error) {form.querySelector('[role=status]').textContent=error.message;}
    });
    on(box,'click',event=>{
      if(event.target.closest('[data-cpc-company-asof]')){
        if(a.companyCutoff && a.options.canOpenCompanyAt?.(a.companyCutoff))a.options.openCompanyAt?.(a.companyCutoff);
        return;
      }
      if(event.target.closest('[data-cpc-review]')){
        if(a.reviewDate && a.options.canReviewDay?.(a.reviewDate))a.options.openReviewDay?.(a.reviewDate);
        return;
      }
      const mode=event.target.closest('[data-cpc-mode]')?.dataset.cpcMode;
      if(mode){const period=mode==='minute_k' && (a.available || periods).includes(a.period) ? a.period : (a.available?.[0] || 5);
        switchMode(a,mode,period);return;}
      const zoom=event.target.closest('[data-cpc-zoom]')?.dataset.cpcZoom;
      if(zoom && a.chartView)source.zoom(a,a.chartView.count*(zoom==='in'?.6:1.7));
    });
    on(box.querySelector('[data-cpc-period]'),'change',event=>switchMode(a,'minute_k',Number(event.target.value)));
    const replayDate=box.querySelector('[data-cpc-date]');
    if(options.publicMinutes){
      const feeds=box.querySelector('[data-cpc-feed]').options;
      feeds[0].textContent='常用分钟周期';
      feeds[1].textContent='最新交易日 · 公开一分钟';
      feeds[2].textContent='历史交易日 · 公开一分钟';
    }
    replayDate.max=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    replayDate.value=replayDate.max;
    on(box.querySelector('[data-cpc-feed]'),'change',event=>{a.feed=event.target.value;switchMode(a,'minute_k',a.period);});
    on(replayDate,'change',()=>{if(replayDate.value && replayDate.validity.valid)switchMode(a,'minute_k',1);});
    on(box.querySelector('[data-cpc-archive]'),'change',()=>switchMode(a,'minute_k',1));
    on(box.querySelector('[data-cpc-replay]'),'click',()=>{a.feed='history';switchMode(a,'minute_k',1);});
    on(node(box,'range'),'change',event=>{a.range=event.target.value;a.offset=0;a.windowAnchor=null;render(a);});
    on(node(box,'pan'),'input',event=>{if(a.chartView)source.setWindow(a,a.chartView.count,Number(event.target.value));});
    resize.observe(box);
    if(!update(box,options.initial))load(a);
  }
  window.WorkbenchCommodityChart={panel,mount,update,availability,refreshCompanyAction};
})();
