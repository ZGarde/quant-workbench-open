/* Local snapshot observer: one poll loop, no direct provider calls or trading orders. */
(() => {
  'use strict';
  const BASE='/api/workbench/market-watch',NS='http://www.w3.org/2000/svg';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const list=v=>Array.isArray(v)?v:[];
  const number=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
  const num=(v,d=2)=>number(v)===null?'—':Number(v).toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d});
  const pct=v=>number(v)===null?'—':`${Number(v)>0?'+':''}${num(v)}%`;
  const money=v=>number(v)===null?'—':Math.abs(v)>=1e8?num(v/1e8)+'亿':Math.abs(v)>=1e4?num(v/1e4)+'万':num(v);
  const tone=v=>number(v)===null||Number(v)===0?'mw-neutral':Number(v)>0?'mw-up':'mw-down';
  const symbol=r=>String(r?.symbol||r?.ts_code||r?.code||'');
  const rowTime=r=>r?.source_time||r?.datetime||r?.trade_time||r?.timestamp||r?.time||r?.trade_date||r?.date||r?.source_date||'';
  const MA_KEY='llm-alpha.market-watch.ma.v1',MA_COLORS=['#df9220','#7154bd','#238ca7','#c35789','#667d27','#92613d'];
  function parseMaPeriods(value){const parts=String(value).trim().split(/[,，\s]+/);if(!parts.length||parts.length>6||parts.some(s=>!/^\d+$/.test(s)||Number(s)<1||Number(s)>250))throw Error('请输入1至6个1–250的正整数，用逗号分隔');const values=parts.map(Number);if(new Set(values).size!==values.length)throw Error('均线周期不能重复');return values;}
  function loadMaPeriods(){try{return parseMaPeriods(localStorage.getItem(MA_KEY)||'3,5,9,12');}catch(_){return [3,5,9,12];}}
  function movingAverages(rows,periods){return periods.map(period=>{let sum=0,unknown=0;return {period,values:rows.map((row,i)=>{const value=number(row.close??row.price);if(value===null)unknown++;else sum+=value;if(i>=period){const old=number(rows[i-period].close??rows[i-period].price);if(old===null)unknown--;else sum-=old;}return i+1>=period&&!unknown?sum/period:null;})};});}
  function aggregateMinutes(rows,period,sampledAt){
    if(![1,3,5,15,30,60].includes(period))throw Error('不支持的分钟周期');
    const minutes=new Map();for(const row of rows){const stamp=Date.parse(rowTime(row));if(Number.isFinite(stamp)&&number(row.close??row.price)!==null)minutes.set(Math.floor(stamp/60000),row);}
    const groups=new Map(),sampled=Date.parse(sampledAt||'');
    for(const [stamp,row] of [...minutes].sort((a,b)=>a[0]-b[0])){
      if(Number.isFinite(sampled)&&stamp*60000>sampled)continue;
      const china=new Date(stamp*60000+8*3600000).toISOString(),day=china.slice(0,10),minute=Number(china.slice(11,13))*60+Number(china.slice(14,16));
      const start=minute>=570&&minute<=690?570:minute>=780&&minute<=900?780:null;if(start===null)continue;
      // End-labelled minute records use (09:30,11:30] / (13:00,15:00].
      // A record exactly at a session boundary is kept separately, never counted twice.
      const boundary=minute===start,slot=boundary?-1:Math.floor((minute-start-1)/period),endMinute=boundary?start:start+(slot+1)*period;
      const source_time=`${day}T${String(Math.floor(endMinute/60)).padStart(2,'0')}:${String(endMinute%60).padStart(2,'0')}:00+08:00`,key=day+'|'+start+'|'+slot;
      if(!groups.has(key))groups.set(key,{source_time,rows:[],expected_count:boundary?1:period,boundary});groups.get(key).rows.push(row);
    }
    return [...groups.values()].map(group=>{const values=group.rows,first=values[0],last=values.at(-1),end=Date.parse(group.source_time),fields=['open','high','low','volume'],complete=values.every(r=>!r.partial)&&fields.every(key=>values.every(r=>number(r[key])!==null)),updating=Number.isFinite(sampled)&&end>=Math.floor(sampled/60000)*60000;
      const out={...last,source_time:group.source_time,open:number(first.open),high:values.every(r=>number(r.high)!==null)?Math.max(...values.map(r=>Number(r.high))):null,low:values.every(r=>number(r.low)!==null)?Math.min(...values.map(r=>Number(r.low))):null,close:number(last.close??last.price),volume:values.every(r=>number(r.volume)!==null)?values.reduce((sum,r)=>sum+Number(r.volume),0):null,observed_count:values.length,expected_count:group.expected_count,partial:values.length<group.expected_count||!complete||updating,updating,boundary:group.boundary,first_observation:rowTime(first),last_observation:rowTime(last)};
      out.coverage_note=`${values.length}/${group.expected_count}分钟${group.boundary?' · 时段边界快照':''}${out.partial?' · 未完整':''}${updating?' · 更新中':''}`;return out;});
  }
  const featureNames={quotes:'股票分钟行情',etf_quotes:'ETF分钟行情',index_quotes:'指数批量行情',minute_history:'当日分时（股票 / ETF / 指数）',intraday_five_day:'连续五日分时',market_minutes:'全市场分钟行情',market_reference:'当日行情基准',daily:'历史日K',chips:'历史筹码分布',chip_metrics:'筹码统计',market:'日终市场截面',indices:'日终指数',industry_flow:'日终行业资金',auction:'开盘竞价结果',calendar:'交易日历'};
  const phaseNames={CONTINUOUS_AM:'上午交易',CONTINUOUS_PM:'下午交易',TRADING:'交易时段',CONTINUOUS:'交易时段',LUNCH_BREAK:'午间休市',LUNCH:'午间休市',CLOSED:'已休市',NON_TRADING_DAY:'非交易日',PRE_OPEN:'开盘前',OPEN_AUCTION:'开盘集合竞价',CLOSE_AUCTION:'收盘集合竞价',CALENDAR_UNKNOWN:'交易日历待核对',BEFORE_OPEN:'开盘前',AFTER_CLOSE:'已收盘',CONTINUOUS_TRADING:'连续交易',MIDDAY_BREAK:'午间休市',CLOSING_AUCTION:'收盘集合竞价',OPENING_AUCTION:'开盘集合竞价',CLOSED_WEEKEND:'周末休市',CLOSED_NON_TRADING_DAY:'非交易日',PREOPEN_PAUSE:'开盘前等待'};
  const NEWS_BASE='/api/workbench/news';
  const NEWS_HOSTS=new Set(['www.sse.com.cn','sse.com.cn','static.sse.com.cn','www.szse.cn','szse.cn','disc.static.szse.cn','www.cninfo.com.cn','cninfo.com.cn','static.cninfo.com.cn','www.gov.cn','www.csrc.gov.cn','www.findesk.cn','ffd.findesk.cn','view.inews.qq.com','news.qq.com','new.qq.com','finance.qq.com','pdf.dfcfw.com','data.eastmoney.com','finance.eastmoney.com','www.cls.cn','www.10jqka.com.cn','news.10jqka.com.cn','stock.10jqka.com.cn','finance.sina.com.cn','www.yicai.com','www.cs.com.cn','www.stcn.com','wallstreetcn.com','www.news.cn','finance.ifeng.com','field.10jqka.com.cn','fe.10jqka.com.cn','www.jwview.com']);
  function newsUrl(value){try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch(_){return null;}}
  const newsIdentity=e=>String(e.content_hash||e.provider_id||e.id||[e.title,e.source,e.published_at,e.first_seen_at].join('|'));
  const newsProvider=e=>e.api_name||e.provider||'news';
  function newsPanel(){return `<section id="mw-finance-news" class="mw-card mw-news" aria-label="财经新闻"><div class="mw-cardhead"><div><h2>财经新闻</h2></div><div class="mw-actions"><button data-act="news-settings">采集来源设置</button><label>导入资讯 JSON<input type="file" data-news-import accept="application/json,.json"></label><button type="button" data-act="news-example">样表</button><button data-act="news-refresh">单次采集新闻</button><button data-act="news-subscription">读取订阅状态…</button></div></div><nav class="mw-news-views" aria-label="新闻视图"><button data-act="news-view" data-view="feed" aria-pressed="true">全部快讯</button><button data-act="news-view" data-view="alerts" aria-pressed="false">持仓与自选提醒 <span data-mw="news-alert-badge" hidden aria-live="polite"></span></button><button data-act="news-view" data-view="review" aria-pressed="false">行业复盘</button></nav>
      <div class="mw-news-controls" data-mw="news-desk-controls" hidden>
        <label data-mw="news-scope-label">关注范围 <select data-mw="news-scope" aria-label="新闻关注范围"></select></label>
        <label data-mw="news-industry-label">行业 <input type="search" data-mw="news-industry" list="mw-news-industries" placeholder="全部行业" maxlength="80"></label><datalist id="mw-news-industries"></datalist>
        <label>证据类型 <select data-mw="news-kind"></select></label><label>来源日期 <input type="date" data-mw="news-date"></label>
        <button data-act="news-desk-apply">查询</button>
      </div><div class="mw-news-status" data-mw="news-desk-context" role="status" hidden></div><div class="mw-news-quote" data-mw="news-quote" hidden><strong>申万行业行情</strong><span data-mw="news-quote-value" role="status"></span><button data-act="news-quote-refresh">更新所选行业行情</button></div>
      <div class="mw-news-controls"><label>浏览来源 <select data-mw="news-source" aria-label="筛选新闻来源"><option value="">全部来源</option><option value="news">快讯</option><option value="major_news">报道</option><option value="anns_d">公告</option><option value="irm_qa_sh">上证问答</option><option value="irm_qa_sz">深证问答</option><option value="research_report">研报</option><option value="cctv_news">新闻联播</option><option value="npr">政策</option></select></label><label>搜索 <input data-mw="news-search" type="search" placeholder="标题 / 正文 / 来源" aria-label="搜索新闻"></label><button data-act="news-apply" data-mw="news-apply" hidden></button></div><div class="mw-news-status" data-mw="news-status" role="status">正在读取本地新闻记录…</div><div class="mw-news-error" data-mw="news-error" role="status" hidden></div><div class="mw-news-sources" data-mw="news-sources"></div><div class="mw-news-list" data-mw="news-list" tabindex="0" aria-label="新闻列表"></div><div class="mw-news-page" data-mw="news-page" hidden><button data-act="news-prev">上一页</button><span data-mw="news-page-label"></span><button data-act="news-next">下一页</button></div></section>`;}
  let active=null,lastView=null;
  Object.assign(phaseNames,{CONTINUOUS_TRADING:'连续交易',MIDDAY_BREAK:'午间休市',CLOSED_NON_TRADING_DAY:'非交易日',CLOSED_WEEKEND:'周末休市'});
  function panel(){return `<section id="market-watch" class="mw-shell" aria-label="实时盯盘工作台">
    <header class="mw-header"><div class="mw-title"><h1>市场盯盘</h1><span class="mw-eyebrow">MARKET WATCH · 本地观察台</span></div><div class="mw-actions"><span class="mw-phase" data-mw="phase">核对交易时段</span><label class="mw-inline"><input type="checkbox" data-mw="auto" checked>5秒界面刷新</label><button class="mw-portfolio-jump" data-act="portfolio-jump" aria-controls="mw-account-portfolios">账户组合 ↓</button><button class="mw-portfolio-jump" data-act="news-jump" aria-controls="mw-finance-news">财经新闻 ↓</button><button class="mw-portfolio-jump" data-act="macro-jump" aria-controls="mw-global-macro">全球宏观 ↓</button><button data-act="refresh">刷新快照</button><button data-act="settings">采集设置</button><button class="mw-primary" data-act="toggle">启用采集</button></div></header>
    ${window.WorkbenchAutoUpdates?.panel?.()||''}
    <div class="mw-status" data-mw="status" role="status">正在读取本地缓存，不直接请求行情供应商…</div><div class="mw-error" data-mw="error" role="alert" hidden></div><div class="mw-indices" data-mw="indices"></div>
    <div class="mw-grid"><section class="mw-card mw-watch"><div class="mw-cardhead"><h2>自选池</h2><button data-act="search" aria-label="查询并添加股票">＋ 添加</button></div><div class="mw-watch-tools"><select data-mw="group" aria-label="自选分组"><option value="">全部自选</option></select></div><div class="mw-watch-list" data-mw="watchlist"></div><div class="mw-watch-foot">红涨绿跌 · 股票/ETF元、指数点<br>最新分钟记录有延迟，请核对源时间。</div></section>
    <section class="mw-card mw-chart"><div class="mw-quotehead" data-mw="quote"></div><div class="mw-toolbar"><div class="mw-segment" role="group" aria-label="图表周期"><button data-act="chart" data-mode="minute" aria-pressed="true">单日分时</button><button data-act="chart" data-mode="five_day" aria-pressed="false">五日分时</button><button data-act="chart" data-mode="minute_k" aria-pressed="false">分钟K</button><button data-act="chart" data-mode="daily" aria-pressed="false">日K</button></div><select data-mw="period" aria-label="K线周期"><option value="1">1分钟</option><option value="3">3分钟</option><option value="5">5分钟</option><option value="15">15分钟</option><option value="30">30分钟</option><option value="60">60分钟 / 1小时</option><option value="daily">日K</option></select><select data-mw="range" aria-label="图表可见区间"><option value="all">全部记录</option><option value="20">最近20条</option><option value="60">最近60条</option><option value="120">最近120条</option></select><button data-act="zoom-in" aria-label="放大图表">＋</button><button data-act="zoom-out" aria-label="缩小图表">－</button><button data-act="position" title="记录虚拟持仓">记录持仓</button></div><form class="mw-ma-settings" data-form="ma"><label>MA周期 <input name="periods" data-mw="ma-periods" aria-label="均线周期" value="3,5,9,12" maxlength="30" placeholder="3,5,9,12"></label><button type="submit">应用</button><span data-mw="ma-status" role="status">分时按分钟；K线按根数</span></form><div class="mw-ma-legend" data-mw="ma-legend"></div><div class="mw-chart-tip" data-mw="chart-tip" tabindex="0" aria-label="图表数据详情">悬停或用方向键查看记录 · 滚轮缩放 · 拖拽平移 · Shift＋滚轮横移</div><div class="mw-chart-canvas" data-mw="chart"></div><div class="mw-chart-nav"><span>历史区间</span><input data-mw="pan" type="range" min="0" max="0" value="0" aria-label="移动图表历史区间"><span data-mw="range-label">—</span></div><div class="mw-source" data-mw="chart-source"></div></section>
    <section class="mw-card mw-chips"><div class="mw-cardhead"><h2>筹码峰</h2><small>历史日终</small></div><div class="mw-chip-tools"><button data-act="chips-focus">聚焦有效价位</button><button data-act="chips-reset">重置全量</button></div><div class="mw-source" data-mw="chips-source">选择股票读取历史分布</div><div class="mw-chips-svg" data-mw="chips"></div><div class="mw-chip-window" data-mw="chips-window"></div><div class="mw-chip-stats" data-mw="chip-stats"></div></section>
    <div class="mw-bottom"><section class="mw-card mw-heat"><div class="mw-cardhead"><h2>市场热力图</h2><small data-mw="heat-asof">读取行情时间</small></div><div class="mw-heat-controls"><select data-mw="heat-source-mode" aria-label="热力图数据来源"><option value="realtime">实时分钟行情</option><option value="daily">最近收盘行情</option></select><select data-mw="heat-mode" aria-label="热力图类型"><option value="industry">行业对比</option><option value="stocks">个股对比</option><option value="watch">我的自选</option></select><input data-mw="heat-filter" type="search" placeholder="筛选行业 / 股票" aria-label="筛选热力图"><button data-act="heat-reset" title="重置热力图筛选">重置</button></div><div class="mw-breadth" data-mw="breadth"></div><div class="mw-heat-grid" data-mw="heat"></div><div class="mw-caption" data-mw="heat-source"></div></section>
    <section id="mw-account-portfolios" class="mw-card mw-portfolio" aria-label="账户组合与手工组合"><div class="mw-cardhead"><h2>虚拟组合</h2><div class="mw-actions"><button data-act="manual-expand" data-mw="manual-expand">展开盈亏明细</button><button data-act="position">＋ 手工持仓</button></div></div><div class="mw-portfolio-modes" role="group" aria-label="组合来源"><button data-act="portfolio-mode" data-mode="paper" aria-pressed="false">连续模拟账户 <span data-mw="paper-count">0</span></button><button data-act="portfolio-mode" data-mode="manual" aria-pressed="true">手工组合</button></div><div class="mw-paper-search" data-mw="paper-search-bar" hidden><label>搜索账户<input type="search" data-mw="portfolio-search" placeholder="账户名称 / 策略 / 行业 / 版本" aria-label="搜索连续模拟账户" autocomplete="off"></label><button data-act="portfolio-search-clear" disabled>清空</button><span data-mw="paper-search-count" role="status" aria-live="polite"></span></div><div class="mw-paper-cards" data-mw="paper-portfolios" hidden></div><div class="mw-portfolio-summary" data-mw="portfolio-summary"></div><div class="mw-table-scroll" data-mw="positions"></div><div class="mw-caption" data-mw="portfolio-caption">数量与成本为手工记录，不发送委托。缺少有效行情时，市值和盈亏保留未知。</div></section></div></div>
    ${window.MarketMacro?.panel?.()||''}
    ${newsPanel()}

    <details class="mw-aux"><summary>市场辅助数据 · 板块资金 / 开盘竞价 / 交易日历 <span data-mw="aux-summary"></span></summary><div class="mw-aux-grid"><section><div class="mw-cardhead"><h2>行业 / 概念资金</h2><a href="#radar">资金雷达对比 ↗</a></div><div class="mw-toolbar"><input type="search" data-mw="flow-filter" placeholder="筛选板块名称 / 代码" aria-label="筛选日终板块资金"></div><div data-mw="flow" class="mw-table-scroll"></div></section><section><div class="mw-cardhead"><h2>焦点股开盘竞价</h2></div><div data-mw="auction"></div></section><section><div class="mw-cardhead"><h2>交易日历与观测缓存</h2></div><div data-mw="calendar"></div></section></div></details>
    <dialog class="mw-dialog" data-mw="dialog"><div class="mw-cardhead"><h2 data-mw="dialog-title"></h2><button data-act="dialog-close" aria-label="关闭窗口">关闭</button></div><div class="mw-dialog-body" data-mw="dialog-body"></div></dialog>
    </section>`;}
  function moduleOf(snapshot,key){const raw=snapshot?.modules?.[key];return raw&&typeof raw==='object'?raw:{};}
  function rowsOf(mod){return list(mod.rows||mod.data?.rows||mod.data||mod.items);}
  function sourceLabel(mod){return [mod.source||mod.provider,mod.source_time?`源时间 ${mod.source_time}`:mod.source_date?`截至 ${mod.source_date}`:'源时间未提供',mod.fetched_at?`读取 ${mod.fetched_at}`:null].filter(Boolean).join(' · ');}
  function providerName(id) {
    return ({dataapi_000666:'000666 DataAPI',quantdata888:'QuantData',tencent:'腾讯行情'})[id] || id || '';
  }
  function providerRoute(id,route) {
    const name=providerName(id);
    return name && [name,({domestic:'国内线路',abroad:'国外线路'})[route]].filter(Boolean).join(' · ');
  }
  function recordSource(source) {
    if (!source) return '';
    const [id,...api]=String(source).split('/');
    return [providerName(id),...api].join(' / ');
  }
  function quoteSources(caps={}) {
    const groups=new Map(),index=caps.index_quotes||{};
    // Earlier collectors expose their domestic 000666 routing in the index capability.
    const legacyDomestic=!index.source_id && index.api==='rt_idx_k' && /000666\s*国内线路/.test(index.publication_note||'');
    const domesticApis={quotes:'rt_min',etf_quotes:'rt_etf_min',index_quotes:'rt_idx_k'};
    for(const [key,name] of [['quotes','股票'],['etf_quotes','ETF'],['index_quotes','指数']]) {
      const cap=caps[key]||{};
      const source=providerRoute(cap.source_id,cap.request_route) ||
        (legacyDomestic && cap.api===domesticApis[key] ? providerRoute('dataapi_000666','domestic') : '');
      if(!source) continue;
      if(!groups.has(source)) groups.set(source,[]);
      groups.get(source).push(name);
    }
    return [...groups].map(([source,features])=>features.length===3?source:features.join('、')+' '+source).join('；');
  }
  function unavailable(mod,fallback,sampledAt){
    if(mod.error_code) {
      const code=String(mod.error_code);
      const reason=code.match(/_GATE_(COOLDOWN|INTERVAL_BUSY|BUSY)_NO_REQUEST$/)?.[1];
      const gateMessage={COOLDOWN:'共享采集冷却',INTERVAL_BUSY:'等待共享接口请求间隔',BUSY:'其他采集请求正在进行'}[reason];
      const message=gateMessage||(code==='NETWORK_OR_RESPONSE_ERROR'?'行情接口网络或响应异常':/AUTH|PERMISSION|CREDENTIAL/.test(code)?'接口授权暂不可用':'该项数据请求未成功');
      const retry=Date.parse(mod.retry_at),details=[providerRoute(mod.attempt_source_id,mod.attempt_route),message];
      if(mod.request_made===false || (mod.request_made==null && code.endsWith('_NO_REQUEST'))) details.push('本次未发出网络请求');
      if(Number.isFinite(retry)) details.push(retry<=Date.parse(sampledAt)?'已到重试时间，等待采集':'下次允许重试 '+new Date(retry).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}));
      if(!gateMessage) details.push(code);
      return details.filter(Boolean).join(' · ');
    }
    return mod.null_reason||mod.reason||mod.message||fallback||'本地暂未收到该项数据';
  }
  function empty(title,note=''){return `<div class="mw-empty"><strong>${esc(title)}</strong><span>${esc(note)}</span></div>`;}
  function svg(tag,attrs={},text){const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(text!==undefined)n.textContent=text;return n;}
  function mount(target){unmount();const host=typeof target==='string'?document.querySelector(target):target||document.getElementById('market-watch');if(!host)return;const a=active={host,snapshot:null,selected:'',mode:'minute',period:1,maPeriods:loadMaPeriods(),range:'all',offset:0,auto:true,pending:false,timer:null,searchTimer:null,controllers:new Set(),cleanups:[],generation:1,history:null,historyKey:null,historyRequest:0,historyAttemptKey:null,historyAttemptAt:0,historyLoadingKey:null,observedMinutes:new Map(),group:'',heatMode:'industry',heatSource:'realtime',heatFilter:'',lastChartKey:null,news:null,newsVisible:null,newsNext:null,newsSource:'',newsSearch:'',newsPending:false,newsAttemptAt:-Infinity};
    if(lastView){Object.assign(a,lastView);a.showingPriorSnapshot=Boolean(a.snapshot);}
    const on=(element,event,handler,options)=>{element.addEventListener(event,handler,options);a.cleanups.push(()=>element.removeEventListener(event,handler,options));};
    on(host,'click',e=>handleClick(a,e));on(host,'change',e=>handleChange(a,e));on(host,'input',e=>handleInput(a,e));on(host,'submit',e=>handleSubmit(a,e));on(host,'keydown',e=>{const row=e.target.closest('.mw-stock');if(row&&e.target===row&&['Enter',' '].includes(e.key)){e.preventDefault();selectStock(a,row.dataset.symbol);}});
    on(host,'change',async e=>{
      if(!e.target.matches('[data-news-import]')||!e.target.files[0])return;
      try{
        const result=await request(a,'/import',JSON.parse(await e.target.files[0].text()),'POST',NEWS_BASE);
        await loadNews(a,true);
        if(alive(a)){q(a,'news-error').textContent='本机新增 '+result.saved+' 条新闻修订';q(a,'news-error').hidden=false;}
      }catch(err){if(alive(a)){q(a,'news-error').textContent=err.message;q(a,'news-error').hidden=false;}}
    });
    bindPriceGestures(a,on);
    q(a,'ma-periods').value=a.maPeriods.join(',');
    const chips=q(a,'chips');on(chips,'wheel',e=>chipsWheel(a,e),{passive:false});on(chips,'pointerdown',e=>chipsDragStart(a,e));on(chips,'pointermove',e=>chipsPointerMove(a,e));on(chips,'pointerup',e=>finishChipsDrag(a,e));on(chips,'pointercancel',e=>finishChipsDrag(a,e));on(chips,'lostpointercapture',e=>finishChipsDrag(a,e));on(chips,'pointerleave',()=>{if(!a.chipsDrag)a.chipsView?.hide?.();});
    const resume=()=>{if(alive(a)&&a.auto&&!document.hidden){poll(a);loadNews(a);schedule(a);}};
    on(document,'visibilitychange',resume);on(window,'focus',resume);
    const closeUpdates=window.WorkbenchAutoUpdates?.mount(host,()=>{poll(a);loadNews(a,true);});
    if(closeUpdates)a.cleanups.push(closeUpdates);
    on(q(a,'dialog'),'close',()=>{if(q(a,'dialog').open)return;a.portfolioId=null;a.portfolioRequest=(a.portfolioRequest||0)+1;q(a,'dialog').classList.remove('mw-portfolio-dialog');});
    render(a);window.MarketMacro?.mount?.(host);poll(a);loadNews(a);schedule(a);return a;
  }
  function unmount(){const a=active;if(!a)return;window.MarketMacro?.destroy?.();if(a.snapshot){lastView={};for(const key of ['snapshot','selected','mode','period','range','offset','group','heatMode','heatSource','heatFilter','portfolioMode','history','historyKey','historyDay','fiveHistory','fiveHistoryKey','observedMinutes','windowAnchor','news','newsVisible','newsSource','newsSearch'])lastView[key]=a[key];}finishChartDrag(a);finishChipsDrag(a);active=null;a.generation++;clearTimeout(a.timer);clearTimeout(a.searchTimer);a.controllers.forEach(c=>c.abort());a.controllers.clear();a.cleanups.forEach(fn=>fn());const dialog=a.host.querySelector('dialog');if(dialog?.open)dialog.close();}
  const q=(a,name)=>a.host.querySelector(`[data-mw="${name}"]`);
  const alive=a=>a===active&&a.host.isConnected;
  function newsSourceName(id){return {news:'财经快讯',major_news:'新闻报道',anns_d:'公司公告',irm_qa_sh:'上证问答',irm_qa_sz:'深证问答',npr:'政策',research_report:'研究报告',cctv_news:'新闻联播'}[id]||id||'本机来源';}
  function newsTime(value){if(!value)return '来源未提供';const date=new Date(value);return Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):String(value);}
  function newsStatusName(status){return {NOT_COLLECTED:'尚未采集',COLLECTED_METADATA:'已收到新闻',NO_PARSEABLE_NEWS_METADATA:'本次未收到可解析新闻',UNAVAILABLE:'本次采集失败',PARTIAL_AVAILABLE:'部分来源暂不可用',REFRESHING:'正在采集',COOLDOWN:'等待下次采集'}[status]||'本地新闻记录';}
  function newsReason(value){const code=String(value||'');if(!code)return '';const names={FFD_CREDENTIAL_NOT_CONFIGURED:'尚未配置 FFD 访问凭据',PROVIDER_COOLDOWN_ACTIVE:'来源处于请求冷却期',QUOTA_RESERVE:'剩余额度已达保留线',FFD_NEWS_PROVIDER_REJECTED:'来源拒绝新闻请求，请核对新闻权限',NO_PARSEABLE_NEWS_METADATA:'来源未返回可解析的新闻记录',TENCENT_NEWS_INVALID_RESPONSE:'腾讯响应格式发生变化',TENCENT_NEWS_REDIRECT_REJECTED:'腾讯请求跳转未通过来源校验',Timeout:'来源响应超时',ReadTimeout:'来源响应超时',ConnectTimeout:'连接新闻来源超时',ConnectionError:'暂时无法连接新闻来源',JSONDecodeError:'来源返回内容无法解析'};if(names[code])return names[code];if(/_HTTP_\d+$/.test(code)){const status=code.match(/\d+$/)[0];return status==='429'?'来源限制请求频率，将按采集间隔重试':status==='401'||status==='403'?'来源暂未允许此次访问':'新闻来源服务暂不可用（'+status+'）';}if(/TIMEOUT/i.test(code))return '新闻来源响应超时';if(/NETWORK|CONNECTION/i.test(code))return '新闻来源网络连接暂不可用';if(/PARSE|JSON|RESPONSE|PAYLOAD/i.test(code))return '来源响应未通过内容校验';return /^[A-Z_0-9]+$/.test(code)?'本次采集未完成，技术原因见提示':code;}
  function newsRows(data){return list(data?.events||data?.items);}
  function receiveNews(a,data){
    a.news=data;const rows=newsRows(data),signature=JSON.stringify(rows.map(newsIdentity));
    if(a.newsVisible===null||!a.newsVisible.length){a.newsVisible=rows;a.newsSignature=signature;a.newsNext=null;renderNewsList(a);}
    else if(signature!==a.newsSignature)a.newsNext=rows;
    else a.newsNext=null;
    renderNewsState(a);
  }
  function renderNewsState(a){
    if(!alive(a))return;const n=a.news||{},selected=list(n.selected_sources),enabled=n.subscription_enabled===true;
    q(a,'news-status').textContent=[n.refreshing?'正在采集；继续显示已有新闻':newsStatusName(n.status),enabled?'每10分钟自动采集已开启':'自动采集已关闭',selected.length?'采集来源：'+selected.map(newsSourceName).join('、'):null,n.last_retrieved_at?'最后收到 '+newsTime(n.last_retrieved_at):'尚无成功采集时间'].filter(Boolean).join(' · ');
    const refresh=a.host.querySelector('[data-act=news-refresh]'),subscription=a.host.querySelector('[data-act=news-subscription]');refresh.disabled=Boolean(n.refreshing)||Boolean(a.newsMutation);refresh.textContent=n.refreshing?'正在采集…':'单次采集新闻';subscription.disabled=!a.news||Boolean(a.newsMutation);subscription.textContent=enabled?'停止定时采集':'开启每10分钟采集';
    const sourceIds=newsSources(n);q(a,'news-sources').innerHTML=sourceIds.map(id=>{const item=n.sources?.[id]||{},collect=selected.includes(id);return `<span class="${collect&&item.status==='UNAVAILABLE'?'mw-feed-warning':''}" title="${esc(item.reason||'')}">${esc(newsSourceName(id))}：${collect?esc(newsStatusName(item.status||'NOT_COLLECTED')):'未选入采集来源（只显示旧记录）'}${item.last_retrieved_at?' · 最近成功 '+esc(newsTime(item.last_retrieved_at)):''}${collect&&item.reason?' · '+esc(item.reason_plain||newsReason(item.reason)):''}</span>`;}).join('');
    a.host.querySelector('[data-act=news-settings]').disabled=!a.news||Boolean(a.newsMutation);
    const pending=q(a,'news-apply');pending.hidden=Boolean(a.newsView&&a.newsView!=='feed')||!a.newsNext;const current=new Set(list(a.newsVisible).map(newsIdentity)),added=list(a.newsNext).filter(e=>!current.has(newsIdentity(e))).length;pending.textContent=added?'查看 '+added+' 条更新':'更新新闻列表';
  }
  const newsKindNames={flash:'快讯',article:'媒体报道',announcement:'上市公告',qa:'投资者问答',policy:'政策文件',report:'券商研报',transcript:'新闻联播'};
  function newsSources(n){return [...new Set([...list(n.available_sources).map(s=>s.id),...Object.keys(n.sources||{})])];}
  function newsPublication(e){
    if(e.published_at)return newsTime(e.published_at);
    return e.published_date?e.published_date+'（仅日期）':'来源未提供';
  }
  function newsClusters(records){
    const grouped=[],byKey=new Map();
    for(const item of records){
      const day=item.published_date||String(item.published_at||'').slice(0,10);
      const media=['flash','article'].includes(item.kind||'article');
      const key=media&&day&&item.cluster_id&&!item.retracted?item.cluster_id+'|'+day:null;
      const peers=key&&byKey.get(key);
      if(peers){peers.push(item);continue;}
      const group=[item];grouped.push(group);if(key)byKey.set(key,group);
    }
    return grouped;
  }
  function newsItem(group){
    const e=group[0],url=newsUrl(e.url||e.source_url||e.original_url);
    const body=String(e.text||e.summary||e.description||''),title=e.title||e.headline||body.split(/[。！？\n]/)[0]?.slice(0,100)||'未提供标题';
    const showBody=body&&body!==title;
    const times=list(group.map(row=>row.first_seen_at).filter(Boolean)).sort((a,b)=>Date.parse(a)-Date.parse(b));
    const byline=[newsKindNames[e.kind]||'',e.source,e.industry,...list(e.symbols)].filter(Boolean).map(value=>'<span>'+esc(value)+'</span>').join('');
    const matches=list(e.matches).map(m=>esc(m.symbol)+' · '+esc(list(m.groups).join('、'))).join('<br>');
    const more=group.length>1?'<details><summary>同题来源 '+group.length+' 条</summary>'+group.map(row=>{
      const link=newsUrl(row.url),name=esc(row.source||newsSourceName(newsProvider(row)));
      return '<p>'+(link?'<a target="_blank" rel="noopener noreferrer" href="'+esc(link)+'">'+name+'</a>':name)+' · 首见 '+esc(newsTime(row.first_seen_at))+'</p>';
    }).join('')+'</details>':'';
    return `<article class="mw-news-item" data-news-id="${esc(newsIdentity(e))}"><div class="mw-news-byline"><span>${esc(newsSourceName(newsProvider(e)))}</span>${byline}${e.retracted?'<strong>来源已撤回</strong>':''}</div><h3>${esc(title)}</h3>${matches?'<p class="mw-news-matches">'+matches+'</p>':''}${showBody?(body.length>300?'<details><summary>'+esc(body.slice(0,160))+'… 展开正文</summary><p>'+esc(body)+'</p></details>':'<p>'+esc(body)+'</p>'):''}
      <div class="mw-news-times"><span>发布 ${esc(newsPublication(e))}</span><span>本地首见 ${esc(newsTime(times[0]))}</span></div><div class="mw-news-links">${url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原文 ↗</a>`:'<span>无可打开的原文链接</span>'}${more}
      <details><summary>来源记录</summary><dl><dt>本次版本可见</dt><dd>${esc(newsTime(e.available_at||e.retrieved_at))}</dd><dt>来源更新</dt><dd>${esc(newsTime(e.updated_at))}</dd><dt>修订</dt><dd>${esc(e.revision||1)}</dd>${e.api_name?'<dt>来源接口</dt><dd>'+esc(e.api_name)+'</dd>':''}</dl></details></div></article>`;
  }
  function renderNewsList(a){
    const target=q(a,'news-list'),scroll=target.scrollTop,desk=a.newsView&&a.newsView!=='feed';
    const needle=a.newsSearch.toLowerCase().trim(),sourceRows=list(desk?a.newsDesk?.events:a.newsVisible);
    const rows=sourceRows.filter(e=>(!a.newsSource||newsProvider(e)===a.newsSource)&&(!needle||[e.title,e.headline,e.source,e.provider_name,e.text,e.industry,...list(e.symbols)].join(' ').toLowerCase().includes(needle)));
    const grouped=desk?rows.map(row=>[row]):newsClusters(rows);
    let title='暂无已获取新闻',note='可单次采集或调整来源';
    if(sourceRows.length){title='本页没有符合筛选的新闻';note='可放宽来源或搜索条件';}
    else if(desk){title=a.newsDeskPending?'正在读取本地归档…':'暂无匹配记录';note=a.newsView==='alerts'?'按当前持仓和自选的证券代码匹配公告与问答':'可更改行业、证据类型或来源日期';}
    target.innerHTML=grouped.length?grouped.map(newsItem).join(''):empty(title,note);target.scrollTop=scroll;
  }
  function recordNewsAlert(a,event,markRead){
    const badge=q(a,'news-alert-badge'),id=event&&newsIdentity(event);
    let seen=a.lastNewsAlertSeen;
    try{
      if(markRead&&id)localStorage.setItem('workbench.news.latestHoldingAlert',id);
      seen=localStorage.getItem('workbench.news.latestHoldingAlert')||seen;
    }catch(_){/* The current window still tracks read alerts without persistent storage. */}
    if(markRead&&id)a.lastNewsAlertSeen=seen=id;
    badge.hidden=!id||id===seen;
    badge.textContent=badge.hidden?'':'有更新';
    badge.parentElement.title=event?'最近匹配 · '+(event.title||''):'';
  }
  async function checkNewsAlert(a){
    const revision=a.news?.sources?.dataapi?.last_retrieved_at;
    if(!revision||a.newsView==='alerts'||a.newsAlertChecking||revision===a.newsAlertRevision)return;
    a.newsAlertChecking=true;
    try{
      const overview=await request(a,'/desk?view=alerts&scope=all&limit=1',undefined,undefined,NEWS_BASE);
      if(alive(a)&&a.newsView!=='alerts'){recordNewsAlert(a,list(overview.events)[0],false);a.newsAlertRevision=revision;}
    }catch(_){/* An unavailable archive leaves the last observed alert in place. */}
    finally{a.newsAlertChecking=false;}
  }
  function newsScopeOptions(a){
    const el=q(a,'news-scope'),selected=el.value||'all',fixed=[['all','全部持仓和自选'],['holdings','全部当前持仓'],['watchlist','手工自选'],['manual','手工持仓']];
    const options=fixed.concat(list(a.newsAccounts).map(r=>[r.scope,r.name]));
    el.innerHTML=options.map(([value,label])=>'<option value="'+esc(value)+'">'+esc(label)+'</option>').join('');
    el.value=options.some(([value])=>value===selected)?selected:'all';
  }
  function renderIndustryQuote(a,quote){
    const box=q(a,'news-quote'),show=a.newsView==='review'&&Boolean(a.newsDeskFilters?.industry);
    box.hidden=!show;if(!show)return;
    const target=q(a,'news-quote-value');
    if(!quote||quote.status!=='AVAILABLE'){
      const reasons={NO_SESSION:'该日暂无已收录的行情',NO_MATCH:'未匹配到同名申万指数',AMBIGUOUS:'同名指数有多个，请输入指数代码',PUBLICATION_UNAVAILABLE:'本地行情分区暂不可读'};
      target.textContent=[a.newsDeskFilters.industry,quote?.date||a.newsDeskFilters.date,reasons[quote?.status]||'暂无行情'].filter(Boolean).join(' · ');return;
    }
    const live=quote.source==='rt_sw_k';
    target.textContent=[quote.name,quote.symbol,live?quote.source_time:quote.date,number(quote.close)===null?null:(live?'最新 ':'收盘 ')+num(quote.close,2)+' 点',
      number(quote.change_pct)===null?null:'涨跌 '+pct(quote.change_pct),number(quote.volume_wan_shares)===null?null:'成交量 '+num(quote.volume_wan_shares,2)+' 万股',
      number(quote.amount_wan_yuan)===null?null:'成交额 '+num(quote.amount_wan_yuan/1e4,2)+' 亿元',quote.source].filter(Boolean).join(' · ');
  }
  function switchNewsView(a,view){
    if(!['feed','alerts','review'].includes(view))return;
    a.newsView=view;a.newsDeskSeq=(a.newsDeskSeq||0)+1;a.newsDeskPending=false;a.newsDesk=null;a.newsOffset=0;
    a.host.querySelectorAll('[data-act=news-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===view)));
    q(a,'news-desk-controls').hidden=view==='feed';q(a,'news-page').hidden=view==='feed';q(a,'news-desk-context').hidden=view==='feed';
    q(a,'news-scope-label').hidden=view!=='alerts';q(a,'news-industry-label').hidden=view!=='review';
    q(a,'news-source').value=a.newsSource='';q(a,'news-search').value=a.newsSearch='';
    q(a,'news-error').hidden=true;q(a,'news-quote').hidden=true;renderNewsState(a);
    if(view!=='feed'){
      newsScopeOptions(a);
      const kinds=view==='alerts'?['announcement','qa']:['policy','report','transcript','qa'];
      q(a,'news-kind').innerHTML='<option value="">全部类型</option>'+kinds.map(k=>'<option value="'+k+'">'+newsKindNames[k]+'</option>').join('');
      loadNewsDesk(a,true);
    }else renderNewsList(a);
  }
  async function loadNewsDesk(a,apply=false){
    const view=a.newsView;if(!view||view==='feed')return;
    if(apply){
      a.newsOffset=0;a.newsDesk=null;
      a.newsDeskFilters={view,scope:view==='alerts'?q(a,'news-scope').value:'all',kind:q(a,'news-kind').value,date:q(a,'news-date').value,industry:view==='review'?q(a,'news-industry').value.trim():''};
    }
    const filters=a.newsDeskFilters,offset=a.newsOffset||0,seq=a.newsDeskSeq=(a.newsDeskSeq||0)+1;
    a.newsDeskPending=true;if(apply)q(a,'news-quote').hidden=true;q(a,'news-desk-context').textContent='正在读取本地归档…';
    for(const action of ['news-next','news-prev'])a.host.querySelector('[data-act='+action+']').disabled=true;
    if(!a.newsDesk)renderNewsList(a);
    try{
      const data=await request(a,'/desk?'+new URLSearchParams({...filters,offset}),undefined,undefined,NEWS_BASE);
      if(!alive(a)||seq!==a.newsDeskSeq)return;
      const prior=a.newsDesk;
      a.newsDeskPending=false;a.newsDesk=data;
      if(view==='alerts'){
        if(filters.scope==='all'&&!filters.kind&&!filters.date&&!offset)recordNewsAlert(a,list(data.events)[0],true);
        const choices=list(data.accounts);if(JSON.stringify(choices)!==JSON.stringify(a.newsAccounts)){a.newsAccounts=choices;newsScopeOptions(a);}
      }else{
        const names=new Set([...list(a.snapshot?.heatmap?.daily?.industries).map(r=>r.industry),...list(data.events).map(r=>r.industry)].filter(Boolean));
        a.host.querySelector('#mw-news-industries').innerHTML=[...names].sort().map(name=>'<option value="'+esc(name)+'"></option>').join('');
      }
      const context=view==='alerts'?'按当前范围内 '+data.symbol_count+' 个证券代码精确匹配':'按来源日期回看政策、研报和公司问答；未标行业的文件可在全部行业查看。';
      q(a,'news-desk-context').textContent=context;renderIndustryQuote(a,data.industry_quote);
      q(a,'news-page-label').textContent='第 '+(1+Math.floor(offset/50))+' 页 · '+list(data.events).length+' 条';
      a.host.querySelector('[data-act=news-prev]').disabled=!offset;
      a.host.querySelector('[data-act=news-next]').disabled=!data.has_more;
      if(!prior||JSON.stringify(prior.events)!==JSON.stringify(data.events))renderNewsList(a);
      if(apply||!prior||prior.offset!==offset)q(a,'news-list').scrollTop=0;
    }catch(error){
      if(!alive(a)||seq!==a.newsDeskSeq||error.name==='AbortError')return;
      a.newsDeskPending=false;q(a,'news-desk-context').textContent='归档读取失败，可点查询重试 · '+error.message;
      if(a.newsDesk){a.newsOffset=a.newsDesk.offset;a.host.querySelector('[data-act=news-prev]').disabled=!a.newsOffset;a.host.querySelector('[data-act=news-next]').disabled=!a.newsDesk.has_more;}
      else {q(a,'news-page-label').textContent='';renderNewsList(a);}
    }
  }
  async function loadNews(a,force=false){
    if(!alive(a)||a.newsPending)return;const interval=a.news?.refreshing?5000:30000;if(!force&&performance.now()-a.newsAttemptAt<interval)return;
    a.newsPending=true;a.newsAttemptAt=performance.now();try{const data=await request(a,'',undefined,undefined,NEWS_BASE);if(!alive(a))return;receiveNews(a,data);q(a,'news-error').hidden=true;checkNewsAlert(a);if(a.newsView&&a.newsView!=='feed'&&!a.newsDeskPending)await loadNewsDesk(a);}catch(error){if(alive(a)&&error.name!=='AbortError'){q(a,'news-error').textContent='新闻读取失败，保留当前列表：'+error.message;q(a,'news-error').hidden=false;}}finally{a.newsPending=false;}
  }
  async function newsAction(a,act,button){
    if(act==='news-example'){
      const url=URL.createObjectURL(new Blob([JSON.stringify({api_name:'anns_d',records:[{ts_code:'',title:'',ann_date:'',url:'',content:''}]},null,2)],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='news-template.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
    }

    if(act==='news-view'){switchNewsView(a,button.dataset.view);return;}
    if(act==='news-quote-refresh'){
      const filters=a.newsDeskFilters,seq=a.newsDeskSeq;if(!filters?.industry)return;
      button.disabled=true;
      try{const quote=await request(a,'/industry-quote?'+new URLSearchParams({industry:filters.industry,date:filters.date}),{},'POST',NEWS_BASE);
        if(alive(a)&&a.newsDeskSeq===seq)renderIndustryQuote(a,quote);
      }catch(error){if(alive(a)&&a.newsDeskSeq===seq)q(a,'news-quote-value').textContent='更新失败 · '+error.message;}
      finally{if(button.isConnected)button.disabled=false;}return;
    }
    if(act==='news-desk-apply'){await loadNewsDesk(a,true);return;}
    if(act==='news-prev'||act==='news-next'){
      a.newsOffset=Math.max(0,(a.newsOffset||0)+(act==='news-next'?50:-50));await loadNewsDesk(a);return;
    }
    if(act==='news-jump'){q(a,'news-source').focus({preventScroll:true});a.host.querySelector('#mw-finance-news').scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});return;}
    if(act==='news-apply'){a.newsVisible=a.newsNext||a.newsVisible;a.newsSignature=JSON.stringify(list(a.newsVisible).map(newsIdentity));a.newsNext=null;renderNewsList(a);q(a,'news-list').scrollTop=0;renderNewsState(a);q(a,'news-list').focus({preventScroll:true});return;}
    if(act==='news-settings'){if(!a.news)return;q(a,'dialog-title').textContent='财经新闻采集来源';q(a,'dialog-body').innerHTML=`<p>选择要实际更新的来源。浏览来源筛选不会改变这里的设置。</p><fieldset><legend>采集来源（至少选一个）</legend>${newsSources(a.news).map(id=>`<label class="mw-inline"><input type="checkbox" data-news-collect="${esc(id)}" ${list(a.news.selected_sources).includes(id)?'checked':''}>${esc(newsSourceName(id))}</label>`).join('')}</fieldset><p><label class="mw-inline"><input type="checkbox" data-news-auto ${a.news.subscription_enabled?'checked':''}>每10分钟自动采集</label></p><p class="mw-caption">FFD 使用已配置的 FFD 凭证与额度；腾讯公开资讯无需该凭证。各来源故障和最近成功时间分别显示。</p><p data-news-settings-error role="alert" hidden></p><button class="mw-primary" data-act="news-settings-save">保存并采集一次</button>`;q(a,'dialog').showModal();return;}
    let sourceConfig=null;if(act==='news-settings-save'){sourceConfig={enabled:q(a,'dialog-body').querySelector('[data-news-auto]').checked,sources:[...q(a,'dialog-body').querySelectorAll('[data-news-collect]:checked')].map(el=>el.dataset.newsCollect)};const error=q(a,'dialog-body').querySelector('[data-news-settings-error]');if(!sourceConfig.sources.length){error.textContent='请至少选择一个采集来源。';error.hidden=false;return;}error.hidden=true;}
    if(a.newsMutation||!a.news)return;a.newsMutation=true;button.disabled=true;renderNewsState(a);
    try{let data=await request(a,act==='news-refresh'?'/refresh':'/subscription',act==='news-refresh'?{}:sourceConfig||{enabled:!a.news.subscription_enabled},'POST',NEWS_BASE);if(alive(a)){receiveNews(a,data);q(a,'news-error').hidden=true;if(sourceConfig){q(a,'dialog').close();}}}
    catch(error){if(alive(a)){q(a,'news-error').textContent='新闻操作未完成，保留当前列表：'+error.message;q(a,'news-error').hidden=false;const settingsError=sourceConfig&&q(a,'dialog-body').querySelector('[data-news-settings-error]');if(settingsError&&q(a,'dialog').open){settingsError.textContent='保存未成功：'+error.message;settingsError.hidden=false;}}}
    finally{a.newsMutation=false;if(button.isConnected)button.disabled=false;if(alive(a))renderNewsState(a);}
  }
  function showError(a,error){if(!alive(a))return;const n=q(a,'error');n.textContent=error?String(error.message||error):'';n.hidden=!error;}
  // Cold local portfolio history can take longer than 20 seconds. Keep one
  // bounded read alive; the existing pending guards still prevent overlapping polls.
  async function request(a,path='',body,method,base=BASE){const controller=new AbortController();a.controllers.add(controller);const requestMethod=method||(body===undefined?'GET':'POST'),timeoutMs=base===BASE&&(path==='/snapshot'||/^\/portfolios\/[^/?]+$/.test(path))&&requestMethod==='GET'&&body===undefined?60000:20000;let timedOut=false;const timeout=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);try{const response=await fetch(base+path,{method:requestMethod,credentials:'same-origin',signal:controller.signal,cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});let value;try{value=await response.json();}catch(_){throw Error(`本地服务响应无效 (${response.status})`);}if(!response.ok)throw Error(typeof(value.detail||value.message||value.error)==='string'?(value.detail||value.message||value.error):JSON.stringify(value.detail||value.error||value));return value;}catch(error){if(timedOut)throw Error('本地服务超过'+timeoutMs/1000+'秒未响应；'+(a.snapshot?'仍显示上次快照':'尚未取得首个快照')+'，正在等待下次重试');throw error;}finally{clearTimeout(timeout);a.controllers.delete(controller);}}
  function schedule(a,continuing=false){clearTimeout(a.timer);if(!alive(a)||!a.auto)return;if(!continuing)a.deadline=performance.now()+5000;a.timer=setTimeout(()=>{if(!document.hidden){poll(a);loadNews(a);}const now=performance.now();do{a.deadline+=5000;}while(a.deadline<=now);schedule(a,true);},Math.max(0,a.deadline-performance.now()));}
  async function poll(a){if(!alive(a)||a.pending)return;a.pending=true;if(!a.snapshot){a.snapshotError=null;renderPendingSnapshot(a);}try{const data=await request(a,'/snapshot');if(!alive(a))return;
    const restored=a.showingPriorSnapshot&&!a.focusChangedLocally,remoteSelection=data.settings?.selected_symbol;
    a.snapshot=data;a.snapshotError=null;a.showingPriorSnapshot=false;
    // Another window may have changed focus while this module was absent.
    // Reconcile its first fresh snapshot, preserving mode/zoom for the same stock.
    if(!a.selected||(restored&&remoteSelection&&remoteSelection!==a.selected)){
      a.selected=remoteSelection||symbol(list(data.watchlist)[0])||symbol(list(data.positions)[0]);
      a.mode=minuteSupported(a)?'minute':'daily';a.range=a.mode==='daily'?'60':'all';a.offset=0;
      a.history=null;a.historyKey=null;a.historyDay=null;a.fiveHistory=null;a.fiveHistoryKey=null;
      a.historyRequest++;a.fiveHistoryRequest=(a.fiveHistoryRequest||0)+1;a.historyLoadingKey=null;a.fiveHistoryLoadingKey=null;
      a.historyAttemptKey=null;a.fiveHistoryAttemptKey=null;a.windowAnchor=null;a.chartCursorKey=null;a.crosshairVisible=false;a.lastChartKey=null;
      a.chipsWindow=null;a.chipsContext=null;
    }
    if(!minuteSupported(a)&&a.mode!=='daily'){a.mode='daily';a.range='60';a.offset=0;a.windowAnchor=null;}
    else if(a.mode==='minute_k'&&!candlesSupported(a)){a.mode='minute';a.range='all';a.offset=0;a.windowAnchor=null;}
    rememberQuotes(a);render(a);showError(a,null);loadHistory(a);if(a.mode==='five_day')loadFiveHistory(a);loadPortfolioDetail(a);
  }catch(error){if(alive(a)&&error.name!=='AbortError'){a.snapshotError=error.message;if(!a.snapshot)renderPendingSnapshot(a);showError(a,'读取本地快照失败：'+error.message);}}finally{a.pending=false;}}
  async function mutate(a,path,body,method){try{await request(a,path,body,method);if(alive(a)){await poll(a);return true;}}catch(error){if(alive(a))showError(a,error);}return false;}
  function renderPendingSnapshot(a){
    const failed=Boolean(a.snapshotError),title=failed?'本地快照读取失败':'正在读取本地快照',note=failed?'尚未取得自选、行情和账户数据，请点击“重试读取”。':'自选、行情和账户数据正在读取，请稍候。';
    q(a,'phase').textContent='交易时段待读取';q(a,'status').textContent=title+' · 采集开关、证券数量和账户数量尚未读取'+(a.auto?' · 每5秒自动重试':'');
    q(a,'indices').innerHTML=empty('指数数据待读取',note);q(a,'watchlist').innerHTML=empty(failed?'自选池读取失败':'正在读取自选池',note);
    q(a,'quote').innerHTML='<h2>'+esc(title)+'</h2>';q(a,'chart').innerHTML=empty('走势图待读取',note);q(a,'chart-tip').textContent='等待本地行情快照';q(a,'chart-source').textContent=note;q(a,'range-label').textContent='—';
    q(a,'chips').innerHTML=empty('筹码数据待读取');q(a,'chips-source').textContent='数据日期待读取';q(a,'chip-stats').textContent='—';
    q(a,'heat-asof').textContent='更新时间待读取';q(a,'breadth').textContent='市场覆盖数量待读取';q(a,'heat').innerHTML=empty('热力图待读取',note);q(a,'heat-source').textContent=note;
    q(a,'paper-count').textContent='—';q(a,'paper-portfolios').hidden=false;q(a,'paper-portfolios').innerHTML=empty(failed?'模拟账户读取失败':'正在读取模拟账户',note);
    for(const key of ['portfolio-summary','positions','manual-expand'])q(a,key).hidden=true;
    q(a,'portfolio-caption').textContent='账户数量、持仓和收益尚未读取。';q(a,'aux-summary').textContent='辅助数据待读取';
    for(const key of ['flow','auction','calendar'])q(a,key).innerHTML=empty('正在读取本地数据');
    a.host.querySelector('[data-act="toggle"]').textContent='采集状态待读取';a.host.querySelector('[data-act="refresh"]').textContent=failed?'重试读取':'刷新快照';
    // Do not let missing settings turn a toggle into an unintended enable or
    // submit default cash/features before the first committed snapshot arrives.
    a.host.querySelectorAll('[data-act],.mw-grid button,.mw-grid input,.mw-grid select,.mw-aux input').forEach(control=>{if(!control.disabled&&!['refresh','macro-jump','dialog-close'].includes(control.dataset.act)&&!String(control.dataset.act||'').startsWith('news-')){control.dataset.snapshotWaiting='true';control.disabled=true;}});
  }
  function render(a){if(!alive(a))return;if(!a.snapshot){renderPendingSnapshot(a);return;}a.host.querySelectorAll('[data-snapshot-waiting]').forEach(button=>{button.disabled=false;delete button.dataset.snapshotWaiting;});a.host.querySelector('[data-act="refresh"]').textContent='刷新快照';renderStatus(a);renderWatchlist(a);renderQuote(a);renderIndices(a);renderChart(a);renderChips(a);renderHeat(a);renderPortfolio(a);renderAux(a);}
  function renderStatus(a){
    if(!a.snapshot)return;
    const settings=a.snapshot.settings||{};
    q(a,'phase').textContent='本地行情';
    a.host.querySelector('[data-act="toggle"]').textContent=settings.enabled?'暂停采集':'启用采集';
    q(a,'status').textContent=[settings.enabled?'服务商订阅已启用 · 每 '+settings.seconds+' 秒':'服务商订阅已暂停',
      settings.last_status, '本地读取 '+a.snapshot.sampled_at,'界面 '+(a.auto?'每5秒刷新':'手动刷新')].filter(Boolean).join(' · ');
  }
  function closingObservation(sourceTime,snapshot){
    const observed=Date.parse(sourceTime),sampled=Date.parse(snapshot.sampled_at);
    const start=Date.parse(snapshot.clock.date+'T14:57:00+08:00');
    return observed>=start&&observed<=sampled&&chinaDay(sourceTime)===snapshot.clock.date;
  }
  async function recoverClose(a){
    if(a.closeRequestPending)return;
    a.closeRequestPending=true;
    renderStatus(a);
    try{
      await request(a,'/refresh',{},'POST');
      if(alive(a)){a.closeRequestDay=a.snapshot.clock.date;await poll(a);}
    }catch(error){if(alive(a))showError(a,error);}
    finally{a.closeRequestPending=false;if(alive(a))renderStatus(a);}
  }
  function quoteStateLabel(quote){if(quote.status==='FRESH'&&['public_index_quote','index_quote'].includes(quote.source_kind))return '指数批量行情';return {FRESH:'分钟行情',DELAYED:'行情已延迟 · 最后记录',PROVIDER_ERROR_LAST_OBSERVED:'采集失败 · 最后记录',SOURCE_TIME_UNKNOWN:'源时间未知 · 不作为实时行情',SOURCE_TIME_IN_FUTURE:'源时间异常 · 不作为实时行情',PRICE_UNKNOWN:'最新价格未知',NOT_COLLECTED:'尚未收到分钟行情',LAST_OBSERVED_MARKET_CLOSED:'休市 · 最后分钟记录'}[quote.status]||'';}
  function quoteFor(a,code){const s=a.snapshot||{};const entry=[...list(s.watchlist),...list(s.positions)].find(r=>symbol(r)===code);if(entry?.quote)return entry.quote;if(s.index_quotes?.[code])return s.index_quotes[code];if(s.selected_symbol===code&&s.selected_quote)return s.selected_quote;for(const key of ['quotes','etf_quotes','index_quotes']){const match=rowsOf(moduleOf(s,key)).find(r=>symbol(r)===code);if(match)return match;}return {};}
  function instrument(a,code=a.selected){const s=a.snapshot||{};return [...list(s.watchlist),...list(s.positions),...rowsOf(moduleOf(s,'indices'))].find(r=>symbol(r)===code)||{};}
  function isIndex(a,code=a.selected){const entry=instrument(a,code),selected=a.snapshot?.selected_instrument;return String((selected?.symbol===code?selected.asset_type||selected.kind:null)||entry.asset_type||entry.kind||entry.instrument_type||entry.type||'').toLowerCase()==='index'||rowsOf(moduleOf(a.snapshot,'indices')).some(r=>symbol(r)===code);}
  function instrumentCapability(a,key){const selected=a.snapshot?.selected_instrument,entry=instrument(a);return (selected?.symbol===a.selected?selected.instrument_capabilities?.[key]??selected.capabilities?.[key]:undefined)??entry.instrument_capabilities?.[key]??entry.capabilities?.[key];}
  function minuteSupported(a){return instrumentCapability(a,'minute_history')===true||selectedRows(a,'minute_history').some(r=>validMinute(a,r))||selectedRows(a,'intraday_five_day').some(r=>validMinute(a,r));}
  function candlesSupported(a){
    if(!isIndex(a))return instrumentCapability(a,'minute_candles')!==false;
    const day=a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at);
    return instrumentCapability(a,'minute_candles')===true&&selectedRows(a,'minute_history').some(r=>
      r.source_kind==='minute_bar'&&chinaDay(rowTime(r))===day&&validMinute(a,r)&&
      [r.open,r.high,r.low,r.close].every(v=>number(v)!==null));
  }
  function nameFor(a,code){const s=a.snapshot||{};const found=[...list(s.watchlist),...list(s.positions),...rowsOf(moduleOf(s,'market')),...rowsOf(moduleOf(s,'indices'))].find(r=>symbol(r)===code);return found?.name||code||'选择一只股票';}
  function displayQuote(a,code){
    const quote=quoteFor(a,code);
    if(code!==a.selected)return quote;
    const day=a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at);
    const records=[...selectedRows(a,'minute_history'),...selectedRows(a,'intraday_five_day'),...(a.historyKey===code?list(a.history?.rows):[]),...(a.observedMinutes.get(code)?.rows?.values()||[])];
    let latest=null,latestTime=validMinute(a,quote)?Date.parse(quote.source_time):0,receipt=Date.parse(quote.fetched_at)||0;
    for(const row of records){
      const time=Date.parse(row.source_time),received=Date.parse(row.fetched_at)||0;
      if((time>latestTime||time===latestTime&&received>receipt)&&chinaDay(row.source_time)===day&&validMinute(a,row)){latest=row;latestTime=time;receipt=received;}
    }
    if(!latest)return quote;
    const price=number(latest.close??latest.price),prior=number(latest.pre_close)??(chinaDay(quote.source_time)===day?number(quote.pre_close):null);
    const age=(Date.parse(a.snapshot.sampled_at)-latestTime)/1000;
    const trading=['CONTINUOUS_AM','CONTINUOUS_PM','CONTINUOUS_TRADING','OPEN_AUCTION','CLOSING_AUCTION'].includes(a.snapshot.clock?.phase);
    return {...latest,price,pre_close:prior,change_pct:prior>0?(price/prior-1)*100:null,age_seconds:age,
      status:!trading?'LAST_OBSERVED_MARKET_CLOSED':age>120?'DELAYED':'FRESH'};
  }
  function priceView(a,code){
    const quote=displayQuote(a,code);
    if(isIndex(a,code)&&number(quote.price)!==null&&!quote.source_time)return {price:quote.price,change:quote.change_pct??quote.pct_change,label:'指数日终',time:quote.source_date||moduleOf(a.snapshot,'indices').source_date,quote,historical:true};
    if(number(quote.price)!==null)return {price:quote.price,change:quote.change_pct??quote.observed_change_pct,label:quote.status&&quote.status!=='FRESH'?quoteStateLabel(quote):(number(quote.change_pct)===null?'监控以来':'当日'),time:quote.source_time,quote,historical:false};
    const index=isIndex(a,code),mod=moduleOf(a.snapshot,index?'indices':'market'),row=rowsOf(mod).find(r=>symbol(r)===code);
    return {price:row?.price??row?.close,change:row?.pct_change,label:index?'指数日终':'最近收盘',time:row?.source_date||mod.source_date,quote,historical:true};
  }
  function renderWatchlist(a){
    const rows=list(a.snapshot?.watchlist),group=q(a,'group'),manualGroups=[...new Set(rows.filter(r=>r.manual!==false).map(r=>r.group||'我的自选'))],strategyGroups=list(a.snapshot?.watch_groups);
    const options='<option value="">全部自选</option>'+manualGroups.map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join('')+(strategyGroups.length?'<optgroup label="模拟策略 · 卖出后保留">'+strategyGroups.map(g=>`<option value="${esc(g.id)}">${esc(g.label)}（持有${g.holding_count} / 累计${g.count}）</option>`).join('')+'</optgroup>':'');
    if(group.dataset.options!==options){group.innerHTML=options;group.dataset.options=options;}
    group.value=[...manualGroups,...strategyGroups.map(g=>g.id)].includes(a.group)?a.group:'';a.group=group.value;
    const selectedGroup=strategyGroups.find(g=>g.id===a.group);
    const visible=rows.filter(r=>!a.group||(r.manual!==false&&(r.group||'我的自选')===a.group)||list(r.strategy_groups).some(g=>g.id===a.group));
    const note=selectedGroup?`<div class="mw-caption">${esc(selectedGroup.account_name)} · 当前持有 ${selectedGroup.holding_count} 只，累计 ${selectedGroup.count} 只。卖出后保留，组内全部股票持续更新。</div>`:'';
    q(a,'watchlist').innerHTML=note+(visible.length?visible.map(r=>{const code=symbol(r),view=priceView(a,code),members=list(r.strategy_groups),membership=members.find(g=>g.id===a.group),state=membership?(membership.held?`当前持有 ${num(membership.quantity,0)} 股`:'历史持有 · 已保留'):members.length?`策略分组 ${members.length} 个 · ${members.some(g=>g.held)?'当前有持仓':'历史持有'}`:'';return `<div class="mw-stock ${a.selected===code?'selected':''}" data-symbol="${esc(code)}" tabindex="0" role="button" aria-label="查看 ${esc(r.name||code)}"><strong>${esc(r.name||code)}</strong><span class="${tone(view.change)}">${num(view.price)}</span><small>${esc(code)}</small><span class="${tone(view.change)}">${pct(view.change)}</span>${state?`<small style="grid-column:1/3" class="mw-strategy-membership">${esc(state)}</small>`:''}<small style="grid-column:1/3">${view.label} · ${esc(view.time||'暂无源数据日期')}</small>${r.manual!==false&&!selectedGroup?`<button class="mw-delete" data-act="remove-watch" data-symbol="${esc(code)}" aria-label="移除手工自选 ${esc(r.name||code)}">×</button>`:''}</div>`;}).join(''):empty(selectedGroup?'策略尚无持仓记录':'自选池为空',selectedGroup?'以后产生实际模拟持仓或成交，会自动出现在此分组':'点击“添加”查询代码或名称'));
  }
  function renderQuote(a){
    const view=priceView(a,a.selected),quote=view.quote,change=quote.change_pct;
    q(a,'quote').innerHTML=`<h2>${esc(nameFor(a,a.selected))}</h2><small>${esc(a.selected)}${isIndex(a)?' · 指数 / 点':''}</small><strong class="mw-price ${tone(view.change)}">${num(view.price)}</strong>${view.historical?`<span class="${tone(view.change)}">${isIndex(a)?'指数日终':'最近收盘'} ${esc(view.time||'日期待获取')} · 日涨跌 ${pct(view.change)}</span><small>${isIndex(a)?minuteSupported(a)?'指数日终参考；分时以图表中的源时间为准':'指数仅有日K；当前无分钟行情能力':'历史参考；当前行情未知'}</small>`:`<span class="${tone(change)}">当日 ${pct(change)}</span>${number(quote.observed_change_pct)!==null?`<small title="基准 ${esc(quote.observed_baseline_time)}" class="${tone(quote.observed_change_pct)}">监控以来 ${pct(quote.observed_change_pct)}</small>`:''}<small>${esc(quote.source_time||'源时间未知')}${number(quote.age_seconds)!==null?' · 延迟 '+num(quote.age_seconds,0)+'秒':''}${number(change)===null?' · 交易所昨收未提供':''}</small>`}`;
    const state=quoteStateLabel(quote);if(state&&(!isIndex(a)||quote.source_time))q(a,'quote').insertAdjacentHTML('beforeend',`<small data-mw="quote-state" class="${!['FRESH','LAST_OBSERVED_MARKET_CLOSED'].includes(quote.status)?'mw-feed-warning':''}">${esc(state)}</small>`);
    if(!view.historical && number(quote.price)!==null && quote.source) q(a,'quote').insertAdjacentHTML('beforeend',`<small data-mw="quote-record-source">该笔行情来源 ${esc(recordSource(quote.source))}</small>`);
  }
  function renderIndices(a){
    const mod=moduleOf(a.snapshot,'indices'),cached=rowsOf(mod),live=a.snapshot?.index_quotes||{};
    const codes=[...new Set([...Object.keys(live),...cached.map(symbol)])].slice(0,5);
    q(a,'indices').innerHTML=codes.length?codes.map(code=>{
      const daily=cached.find(r=>symbol(r)===code)||{},r=code===a.selected?displayQuote(a,code):live[code]||{},observed=number(r.price)!==null,row=observed?r:daily;
      const source=recordSource(row.source||(observed?'':mod.source));
      const label=row.source_time?`${quoteStateLabel(row)||'行情'} · ${row.source_time.slice(11,19)}`:`日终 · ${row.source_date||mod.source_date||'暂无日期'}`;
      return `<div class="mw-index" data-index-symbol="${esc(code)}" title="${esc(source)}"><small>${esc(row.name||daily.name||code)} · ${esc(label)}</small><strong>${num(row.price??row.close)}</strong><span class="${tone(row.change_pct??row.pct_change)}">${pct(row.change_pct??row.pct_change)}</span></div>`;
    }).join(''):`<div class="mw-index"><small>指数 · ${esc(unavailable(mod,'本地未提供指数记录'))}</small><strong>—</strong></div>`;
  }

  function selectedRows(a,key){const mod=moduleOf(a.snapshot,key),rows=rowsOf(mod);if(mod.symbol&&mod.symbol!==a.selected)return [];return rows.filter(r=>!symbol(r)||symbol(r)===a.selected);}
  const chinaDay=value=>{const time=Date.parse(value||'');return Number.isFinite(time)?new Date(time+8*3600000).toISOString().slice(0,10):null;};
  // Upgrade old cumulative-only display caches without rewriting permanent
  // source archives. Missing minutes are not collapsed into a false one-minute
  // bar, and daily counters restart independently for every security/session.
  function cumulativeActivity(rows){
    const previous=new Map();return rows.slice().sort((a,b)=>Date.parse(rowTime(a))-Date.parse(rowTime(b))).map(original=>{
      const row={...original};if(row.source!=='tencent/day'&&row.cumulative_volume_unit!=='shares')return row;
      const time=Date.parse(rowTime(row));if(!Number.isFinite(time))return row;
      const day=chinaDay(rowTime(row)),clock=new Date(time+8*3600000).toISOString().slice(11,19),key=symbol(row)+'|'+day,prior=previous.get(key);
      const priorClock=prior?new Date(prior.time+8*3600000).toISOString().slice(11,19):'',adjacent=prior&&(time-prior.time===60000||(priorClock==='11:30:00'&&clock==='13:00:00'));
      for(const field of ['volume','amount']){
        if(number(row[field])!==null&&Number(row[field])>=0)continue;
        const total=number(row['cumulative_'+field]),before=number(prior?.row['cumulative_'+field]);let value=null,method='unavailable_missing_previous_minute';
        if(total!==null&&total>=0){if(clock==='09:30:00'){value=total;method='opening_auction_cumulative';}else if(adjacent&&before!==null&&before>=0){if(total>=before){value=total-before;method='adjacent_cumulative_difference';}else method='unavailable_cumulative_reset';}}
        else method='unavailable_source_total';row[field]=value;row[field+'_method']=method;
      }
      Object.assign(row,{volume_unit:'shares',amount_unit:'CNY',cumulative_volume_unit:'shares',cumulative_amount_unit:'CNY'});previous.set(key,{time,row});return row;
    });
  }
  // Trading-session slots leave unavailable observations blank and remove only
  // scheduled overnight/lunch closures; they are never interpolated prices.
  function fiveDaySlots(rows,expectedDays=[]){
    const byMinute=new Map();for(const row of rows){const stamp=Date.parse(rowTime(row));if(Number.isFinite(stamp)&&number(row.close??row.price)!==null){const key=Math.floor(stamp/60000);byMinute.set(key,mergeMinute(byMinute.get(key),row));}}
    for(const row of cumulativeActivity([...byMinute.values()]))byMinute.set(Math.floor(Date.parse(rowTime(row))/60000),row);
    const actualDays=[...new Set(rows.map(r=>chinaDay(rowTime(r))).filter(Boolean))].sort();
    const days=[...new Set((expectedDays.length?expectedDays:actualDays).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().slice(-5),slots=[];
    for(const day of days)for(const [start,end] of [[570,690],[780,900]])for(let minute=start;minute<=end;minute++){
      const source_time=`${day}T${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}:00+08:00`,row=byMinute.get(Math.floor(Date.parse(source_time)/60000));
      slots.push(row?{...row,close:number(row.close??row.price),session_date:day}:{source_time,source_date:day,session_date:day,close:null,price:null,volume:null,missing:true});
    }
    return slots;
  }
  function minuteConnected(previous,current){return previous&&number(previous.close??previous.price)!==null&&number(current.close??current.price)!==null&&chinaDay(rowTime(previous))===chinaDay(rowTime(current))&&Math.floor(Date.parse(rowTime(current))/60000)-Math.floor(Date.parse(rowTime(previous))/60000)<=1;}
  function validMinute(a,row){const time=Date.parse(row?.source_time||''),sampled=Date.parse(a.snapshot?.sampled_at||'');return number(row?.close??row?.price)!==null&&row?.status!=='SOURCE_TIME_IN_FUTURE'&&Number.isFinite(time)&&time<=(Number.isFinite(sampled)?sampled:Date.now())+5000;}
  function mergeMinute(first,next){
    if(!first)return {...next};
    const time=row=>Date.parse(row.source_time)||0,receipt=row=>Date.parse(row.fetched_at)||0;
    const nextIsNewer=time(next)>time(first)||(time(next)===time(first)&&receipt(next)>=receipt(first)),newer=nextIsNewer?next:first,older=nextIsNewer?first:next;
    const merged={...older,...newer,close:number(newer.close??newer.price),price:number(newer.price??newer.close)};
    for(const key of ['open','high','low','volume','amount'])if(number(newer[key])===null&&number(older[key])!==null)merged[key]=older[key];
    if(['open','high','low','volume'].every(key=>number(newer[key])!==null))merged.partial=Boolean(newer.partial);
    // A cached price-only quote must not erase a downloaded candle. If a newer
    // partial quote changes its close, retained extrema are still observations,
    // not newly inferred highs/lows or a claim that the candle is complete.
    if(number(newer.close??newer.price)!==number(older.close??older.price)&&['open','high','low','volume'].some(key=>number(newer[key])===null))merged.partial=true;
    if(number(merged.high)!==null&&merged.close>Number(merged.high)){merged.high=null;merged.partial=true;}
    if(number(merged.low)!==null&&merged.close<Number(merged.low)){merged.low=null;merged.partial=true;}
    return merged;
  }
  function rememberQuotes(a){
    const s=a.snapshot||{},day=s.clock?.date||chinaDay(s.sampled_at),codes=[...new Set([...list(s.watchlist),...list(s.positions)].map(symbol).filter(code=>code&&code!==a.selected).concat(a.selected).filter(Boolean))];
    for(const [code,entry] of a.observedMinutes)if(day&&entry.day<day)a.observedMinutes.delete(code);
    for(const code of codes){const quote=quoteFor(a,code);if(!validMinute(a,quote))continue;const sourceDay=chinaDay(quote.source_time);if(day&&sourceDay!==day)continue;
      const entry=a.observedMinutes.get(code)?.day===sourceDay?a.observedMinutes.get(code):{day:sourceDay,rows:new Map()};
      const minute=Math.floor(Date.parse(quote.source_time)/60000);entry.rows.set(minute,mergeMinute(entry.rows.get(minute),{...quote,symbol:code,close:quote.price}));
      while(entry.rows.size>300)entry.rows.delete(Math.min(...entry.rows.keys()));
      a.observedMinutes.delete(code);a.observedMinutes.set(code,entry);
    }
    while(a.observedMinutes.size>64)a.observedMinutes.delete(a.observedMinutes.keys().next().value);
  }
  async function loadHistory(a){
    if(!alive(a)||!a.selected||!minuteSupported(a))return;
    const code=a.selected,day=a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at);if(!day)return;
    const key=code+'|'+day,now=performance.now();
    if(a.historyLoadingKey===key||(a.historyAttemptKey===key&&now-a.historyAttemptAt<60000))return;
    const serial=++a.historyRequest;a.historyLoadingKey=key;a.historyAttemptKey=key;a.historyAttemptAt=now;
    if(a.historyKey!==code||a.historyDay!==day){a.history=null;a.historyKey=null;}
    try{const data=await request(a,'/history?'+new URLSearchParams({symbol:code,day,limit:'2000'}));
      if(!alive(a)||serial!==a.historyRequest||a.selected!==code||(a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at))!==day)return;
      // Only local observed samples from the requested symbol and session may
      // backfill the chart; current snapshot quotes take precedence below.
      const rows=list(data.rows).filter(row=>(!symbol(row)||symbol(row)===code)&&chinaDay(row.source_time)===day&&validMinute(a,row));
      a.history={...data,rows};a.historyKey=code;a.historyDay=day;renderWatchlist(a);renderQuote(a);renderIndices(a);renderChart(a);
    }catch(error){if(alive(a)&&serial===a.historyRequest&&error.name!=='AbortError')showError(a,'读取本地分钟观察历史失败：'+error.message);}
    finally{if(serial===a.historyRequest)a.historyLoadingKey=null;}
  }
  async function loadFiveHistory(a){
    if(!alive(a)||!a.selected||!minuteSupported(a))return;
    const code=a.selected,day=a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at);if(!day)return;
    const key=code+'|'+day,now=performance.now();if(a.fiveHistoryLoadingKey===key||(a.fiveHistoryAttemptKey===key&&now-a.fiveHistoryAttemptAt<60000))return;
    const serial=a.fiveHistoryRequest=(a.fiveHistoryRequest||0)+1;a.fiveHistoryLoadingKey=key;a.fiveHistoryAttemptKey=key;a.fiveHistoryAttemptAt=now;
    try{const data=await request(a,'/history?'+new URLSearchParams({symbol:code,day,days:'5',limit:'10000'}));
      if(!alive(a)||serial!==a.fiveHistoryRequest||a.selected!==code||(a.snapshot?.clock?.date||chinaDay(a.snapshot?.sampled_at))!==day)return;
      const rows=list(data.rows).filter(row=>(!symbol(row)||symbol(row)===code)&&validMinute(a,row));a.fiveHistory={...data,rows};a.fiveHistoryKey=code;renderChart(a);
    }catch(error){if(alive(a)&&serial===a.fiveHistoryRequest&&error.name!=='AbortError')showError(a,'读取五日分时缓存失败，保留已收到记录：'+error.message);}
    finally{if(serial===a.fiveHistoryRequest)a.fiveHistoryLoadingKey=null;}
  }
  function chartRows(a){
    if(a.mode==='daily')return selectedRows(a,'daily').filter(r=>number(r.close??r.price)!==null).slice().sort((x,y)=>String(rowTime(x)).localeCompare(String(rowTime(y))));
    if(!minuteSupported(a))return [];
    if(a.mode==='five_day'){const mod=moduleOf(a.snapshot,'intraday_five_day'),rows=[...selectedRows(a,'intraday_five_day').map(r=>({...r,source:r.source||mod.source})),...(a.fiveHistoryKey===a.selected?list(a.fiveHistory?.rows):[]),...selectedRows(a,'minute_history'),...(a.observedMinutes.get(a.selected)?.rows?.values()||[])],quote=quoteFor(a,a.selected);if(quote.source_time)rows.push({...quote,close:quote.price});return fiveDaySlots(rows.filter(r=>validMinute(a,r)),list(mod.metadata?.expected_sessions).length?mod.metadata.expected_sessions:list(a.fiveHistory?.expected_sessions));}
    const historyModule=moduleOf(a.snapshot,'minute_history'),rows=[...selectedRows(a,'minute_history').map(row=>({...row,source:row.source||historyModule.source,fetched_at:row.fetched_at||historyModule.fetched_at})),...(a.historyKey===a.selected?list(a.history?.rows):[]),...(a.observedMinutes.get(a.selected)?.rows?.values()||[])];
    if(a.mode==='minute'){
      const mod=moduleOf(a.snapshot,'intraday_five_day');
      rows.push(...selectedRows(a,'intraday_five_day').map(row=>({...row,source:row.source||mod.source,fetched_at:row.fetched_at||mod.fetched_at})));
    }
    const quote=quoteFor(a,a.selected);
    if(number(quote.price)!==null&&quote.source_time&&quote.status!=='SOURCE_TIME_IN_FUTURE')rows.push({...quote,close:quote.price});
    const indexCandles=a.mode==='minute_k'&&isIndex(a);
    const valid=rows.filter(r=>validMinute(a,r)&&(!indexCandles||
      (r.source_kind==='minute_bar'&&[r.open,r.high,r.low,r.close].every(v=>number(v)!==null))));
    // Each plotted minute belongs to the newest actual source date. Never
    // connect Friday's downloaded history with Monday's newly observed bar.
    const day=valid.map(r=>chinaDay(r.source_time)).sort().at(-1),minutes=new Map();
    valid.filter(r=>chinaDay(r.source_time)===day).forEach(r=>{const key=Math.floor(Date.parse(r.source_time)/60000);minutes.set(key,mergeMinute(minutes.get(key),r));});
    const ordered=cumulativeActivity([...minutes].sort((x,y)=>x[0]-y[0]).map(([,r])=>r));return a.mode==='minute_k'?aggregateMinutes(ordered,a.period,a.snapshot?.sampled_at):ordered;
  }
  const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
  function chartContext(a){return a.selected+'|'+a.mode+'|'+(a.mode==='minute_k'?a.period:'');}
  function bindPriceGestures(a,on){
    const chart=q(a,'chart');on(chart,'wheel',e=>chartWheel(a,e),{passive:false});on(chart,'pointerdown',e=>chartDragStart(a,e));on(chart,'pointermove',e=>chartPointerMove(a,e));on(chart,'pointerup',e=>finishChartDrag(a,e));on(chart,'pointercancel',e=>finishChartDrag(a,e));on(chart,'lostpointercapture',e=>finishChartDrag(a,e));on(chart,'pointerleave',()=>{if(!a.drag)a.chartView?.hide?.();});
  }
  function chartPoint(view,event){
    const matrix=view?.svg?.getScreenCTM();if(!matrix)return null;
    return new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
  }
  function setChartWindow(a,count,start){
    const rows=a.plotRows ?? chartRows(a),total=rows.length;if(!total)return;
    count=clamp(Math.round(count),Math.min(5,total),total);start=clamp(Math.round(start),0,total-count);
    a.range=count===total?'all':String(count);a.offset=total-count-start;
    a.windowAnchor=a.offset>0?{context:chartContext(a),key:rowTime(rows[start])}:null;
    const select=q(a,'range');select.querySelectorAll('option[data-dynamic]').forEach(n=>n.remove());
    if(![...select.options].some(o=>o.value===a.range)){const option=document.createElement('option');option.value=a.range;option.textContent=count+'条（缩放）';option.dataset.dynamic='true';select.append(option);}
    if(a.redrawPlot)a.redrawPlot();else renderChart(a);
  }
  function zoomChart(a,newCount,fraction=null){
    const view=a.chartView;if(!view)return;
    newCount=clamp(Math.round(newCount),Math.min(5,view.total),view.total);
    // A five-day axis includes today's remaining empty session. Toolbar zoom
    // follows the latest observation; pointer zoom still follows the cursor.
    let anchor;if(fraction===null){fraction=1;const last=a.mode==='five_day'?view.rows.findLastIndex(r=>number(r.close??r.price)!==null):-1;anchor=last>=view.start&&last<view.start+view.count?last+1:view.start+view.count;}else anchor=view.start+clamp(fraction,0,1)*view.count;
    setChartWindow(a,newCount,anchor-clamp(fraction,0,1)*newCount);
  }
  function chartWheel(a,event){
    const view=a.chartView;if(!view?.total)return;
    event.preventDefault();event.stopPropagation();
    const point=chartPoint(view,event);if(!point)return;
    const unit=event.deltaMode===1?16:event.deltaMode===2?q(a,'chart').clientHeight:1;
    if(event.shiftKey||Math.abs(event.deltaX)>Math.abs(event.deltaY)){
      const pixels=(event.deltaX||event.deltaY)*unit,matrix=view.svg.getScreenCTM();
      a.panRemainder=(a.panRemainder||0)+pixels*view.count/Math.max(1,(view.right-view.left)*Math.hypot(matrix.a,matrix.b));
      const bars=Math.trunc(a.panRemainder);if(bars){a.panRemainder-=bars;setChartWindow(a,view.count,view.start+bars);if(a.chartView.start===0||a.chartView.start+a.chartView.count===a.chartView.total)a.panRemainder=0;}
    }else if(event.deltaY){
      const delta=clamp(event.deltaY*unit,-240,240);
      if(Math.sign(a.wheelDelta||0)!==Math.sign(delta))a.wheelDelta=0;
      a.wheelDelta=clamp((a.wheelDelta||0)+delta,-240,240);
      const count=clamp(Math.round(view.count*Math.exp(a.wheelDelta*.0025)),Math.min(5,view.total),view.total);
      if(count!==view.count){a.wheelDelta=0;zoomChart(a,count,(point.x-view.left)/(view.right-view.left));}
      else if((count===view.total&&delta>0)||(count===Math.min(5,view.total)&&delta<0))a.wheelDelta=0;
    }
    a.chartView?.showAtClient?.(event);
  }
  function chartDragStart(a,event){
    const view=a.chartView;if(!view?.total||event.button!==0||(a.drag&&a.drag.pointerId!==event.pointerId))return;
    event.preventDefault();event.stopPropagation();const matrix=view.svg.getScreenCTM();if(!matrix)return;
    a.drag={pointerId:event.pointerId,context:chartContext(a),x:event.clientX,start:view.start,count:view.count,plotPixels:(view.right-view.left)*Math.hypot(matrix.a,matrix.b)};
    const host=q(a,'chart');host.classList.add('mw-dragging');view.svg.focus({preventScroll:true});
    try{host.setPointerCapture(event.pointerId);}catch(_){/* Synthetic test input has no native pointer capture. */}
    view.showAtClient(event);
  }
  function chartPointerMove(a,event){
    const drag=a.drag;if(drag&&drag.pointerId===event.pointerId){
      if(drag.context!==chartContext(a)){finishChartDrag(a,event);return;}
      event.preventDefault();setChartWindow(a,drag.count,drag.start-(event.clientX-drag.x)*drag.count/Math.max(1,drag.plotPixels));
    }
    a.chartView?.showAtClient?.(event);
  }
  function finishChartDrag(a,event){
    if(!a.drag||(event&&event.pointerId!==a.drag.pointerId))return;
    const id=a.drag.pointerId;a.drag=null;const host=q(a,'chart');host.classList.remove('mw-dragging');
    try{if(host.hasPointerCapture(id))host.releasePointerCapture(id);}catch(_){}
  }
  function renderChart(a){const host=q(a,'chart'),rows=chartRows(a),five=a.mode==='five_day',lineMode=a.mode==='minute'||five,mod=moduleOf(a.snapshot,a.mode==='daily'?'daily':five?'intraday_five_day':'minute_history'),index=isIndex(a),averages=movingAverages(rows,a.maPeriods);
    a.host.querySelectorAll('[data-act="chart"]').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.mode===a.mode));b.disabled=b.dataset.mode==='minute_k'?!candlesSupported(a):b.dataset.mode!=='daily'&&!minuteSupported(a);});
    a.host.querySelectorAll('[data-act="position"]:not([data-symbol])').forEach(b=>b.disabled=index);
    q(a,'period').value=a.mode==='daily'?'daily':String(a.period);[...q(a,'period').options].forEach(o=>o.disabled=!candlesSupported(a)&&o.value!=='daily');
    q(a,'range').value=String(a.range);
    q(a,'ma-legend').innerHTML=a.maPeriods.map((period,i)=>`<span style="color:${MA_COLORS[i]}">━ MA${period}</span>`).join('')+`<small>${five?'按分钟槽位 · 缺失窗口留空':'当前K周期根数（日K为日数） · 不足窗口留空'}</small>`;
    const chartDay=chinaDay(rows.at(-1)?.source_time),observedDay=a.observedMinutes.get(a.selected)?.day,hasObserved=a.mode!=='daily'&&chartDay&&(observedDay===chartDay||(a.historyKey===a.selected&&a.historyDay===chartDay&&list(a.history?.rows).length));
    let backfill=null,backfillTimes=[];
    for(const key of (a.mode==='minute'?['minute_history','intraday_five_day']:a.mode==='minute_k'?['minute_history']:[])){
      const packet=moduleOf(a.snapshot,key),meta=packet.metadata||{};
      const session=meta.requested_day===chartDay&&meta.history_contract==='session_backfill_v1',
        multi=meta.history_contract==='five_session_intraday_v1'&&list(meta.sessions).includes(chartDay);
      if(!session&&!multi)continue;
      const times=selectedRows(a,key).filter(r=>chinaDay(r.source_time)===chartDay&&validMinute(a,r)).map(rowTime).sort();
      if(times.length&&(!backfill||Date.parse(times.at(-1))>Date.parse(backfillTimes.at(-1)))){backfill=packet;backfillTimes=times;}
    }
    const backfilled=Boolean(backfill);
    const backfillSource={'eastmoney/trends2':'东方财富·当日分时补齐','tencent/mkline':'腾讯行情·当日分时补齐','tencent/day':'腾讯行情·当日分时补齐','quantdata888/rt_etf_min_daily':'QuantData·ETF当日分时补齐','dataapi_000666/rt_etf_min_daily':'000666 DataAPI·ETF当日分时补齐','dataapi_000666/rt_min_daily':'000666 DataAPI·当日分钟K线'}[backfill?.source]||sourceLabel(backfill||mod);
    const awaitingBackfill=a.mode!=='daily'&&!five&&!backfilled&&list(a.snapshot?.settings?.features).includes('minute_history');
    const historyNotice=awaitingBackfill?(mod.symbol&&mod.symbol!==a.selected)||(!mod.error_code&&mod.status!=='ERROR')?'正在加载 09:30 开盘以来的分时记录':'开盘以来历史分时补齐暂不可用，最新报价独立更新':'';
    const quoteSource=String(quoteFor(a,a.selected).source||''),observedLabel=quoteSource.startsWith('dataapi_000666/')?'000666 DataAPI 最新行情':index?'本地最新指数行情':quoteSource.startsWith('quantdata888/')?'QuantData最新分钟':'本地行情记录';
    const source=backfilled?`${chartDay} ${backfillSource}${hasObserved?' + '+observedLabel:''} · 实际记录 ${backfillTimes[0]} — ${backfillTimes.at(-1)}${backfill.error_code||backfill.status==='ERROR'?' · 历史补齐刷新失败，保留上次记录':''}`:hasObserved?`${chartDay} 当天本地已采集分钟 · ${historyNotice||'只展示实际观测，缺口不补齐'}`:historyNotice||sourceLabel(mod);
    q(a,'chart-source').textContent=[a.mode==='daily'?(index?'指数日K · 点位 · 非实时':'本地历史日K · 未复权 · 非实时'):a.mode==='minute_k'?`${a.period}分钟K · 本地派生（按分钟时间作为区间结束标记） · 上下午分桶，缺分钟不补齐`:'一分钟记录 · 合并最新同日行情 · 非逐笔',source].join(' · ');
    const actual=rows.filter(r=>number(r.close??r.price)!==null),sessions=[...new Set(rows.map(r=>chinaDay(rowTime(r))).filter(Boolean))],actualSessions=[...new Set(actual.map(r=>chinaDay(rowTime(r))))];
    const first=actual[0],firstDay=chinaDay(rowTime(first)),priorClose=firstDay===sessions[0]?actual.find(r=>chinaDay(rowTime(r))===firstDay&&number(r.pre_close)>0)?.pre_close:null,baseline=number(priorClose)||number(first?.close??first?.price),baselineLabel=priorClose?'首日昨收':'首个实际记录（昨收未提供）';
    if(five){const sources=[...new Set(actual.map(r=>r.source).filter(Boolean))];q(a,'chart-source').textContent=[`最近5个交易日 · 已收到${actualSessions.length}/${sessions.length||5}日 · ${actual.length}条实际记录`,sources.length?'来源 '+sources.join(' / '):sourceLabel(mod),mod.metadata?.coverage_note,'空白为缺失记录或尚未到达的时段；午休与隔夜压缩，分日断线',mod.error_code?'本次补齐失败，保留已收到记录':''].filter(Boolean).join(' · ');}
    if(five&&actual.length)q(a,'chart-source').textContent+=` · 右轴比较基准：${baselineLabel} ${num(baseline)}`;
    if(lineMode&&actual.some(r=>['adjacent_cumulative_difference','opening_auction_cumulative'].includes(r.volume_method)))q(a,'chart-source').textContent+=' · 成交量按同日相邻累计量差分（股）；09:30为集合竞价累计量，缺口留空';
    else if(lineMode&&actual.some(r=>number(r.cumulative_volume)!==null)&&actual.every(r=>number(r.volume)===null))q(a,'chart-source').textContent+=' · 缺少同日相邻累计量记录，无法计算分钟成交量';
    if(a.mode==='minute_k'){const incomplete=rows.filter(r=>r.partial).length;q(a,'chart-source').textContent+=` · ${rows.length}根 / 未完整${incomplete}根 · 09:30/13:00边界快照单列`;}
    if(!rows.length||!actual.length){q(a,'chart-tip').textContent='暂无图表记录';a.chartView=null;a.windowAnchor=null;host.innerHTML=empty(index&&!minuteSupported(a)?'指数仅支持日K':a.selected?'暂无'+(a.mode==='daily'?'日K':five?'五日分时':'分时')+'记录':'请先选择证券',historyNotice||unavailable(mod,index&&!minuteSupported(a)?'当前没有指数分钟行情能力；等待本地指数日K':'后台将读取可用的实际分时记录；已有历史不能用日线还原'));q(a,'pan').max='0';q(a,'range-label').textContent='无有效记录';return;}
    drawPriceChart(a,{rows,actual,mod,five,lineMode,averages,baseline,baselineLabel});
  }
  // Observers supply their own sessions, prices, volume units and source text.
  // The viewport, candles, volume, averages, crosshair and keyboard stay shared.
  function drawPriceChart(a,{rows,actual,mod,five,lineMode,averages,baseline,baselineLabel,
    sessionDay=r=>chinaDay(rowTime(r)),connected=minuteConnected,detail=null,priceText=num,width=850}){
    const host=q(a,'chart');
    let count=a.range==='all'?rows.length:Math.min(rows.length,Number(a.range)||60);count=Math.max(1,count);
    if(a.windowAnchor?.context===chartContext(a)){const pinned=rows.findIndex(r=>rowTime(r)===a.windowAnchor.key);if(pinned>=0)a.offset=rows.length-count-clamp(pinned,0,rows.length-count);else{a.offset=0;a.windowAnchor=null;}}
    else a.windowAnchor=null;
    a.offset=clamp(a.offset,0,rows.length-count);const start=rows.length-count-a.offset,visible=rows.slice(start,start+count);const pan=q(a,'pan');pan.max=String(Math.max(0,rows.length-count));pan.value=String(start);q(a,'range-label').textContent=`${start+1}–${start+count} / ${rows.length}`;
    q(a,'chart-source').textContent+=(visible.length?(five?' · 最新实际记录 ':a.mode==='minute_k'?' · 末根区间结束 ':' · 图末记录 ')+rowTime(five?actual.at(-1):visible.at(-1)):'');a.chartView={...a.chartView,rows,start,count,total:rows.length};const chartKey=JSON.stringify([a.selected,a.mode,a.period,width,baseline,baselineLabel,mod.units?.volume,visible.map(r=>[rowTime(r),r.open,r.high,r.low,r.close,r.price,r.volume,r.cumulative_volume,r.source,r.pre_close,r.coverage_note,r.open_interest,r.trade_date,r.partial]),averages.map(series=>[series.period,series.values.slice(start,start+count)])]);if(a.lastChartKey===chartKey&&host.querySelector('svg'))return;a.lastChartKey=chartKey;
    let values=[...visible.flatMap(r=>[r.low??r.close??r.price,r.high??r.close??r.price]),...averages.flatMap(series=>series.values.slice(start,start+count))].map(number).filter(v=>v!==null);if(!values.length)values=actual.map(r=>Number(r.close??r.price));const low0=Math.min(...values),high0=Math.max(...values),pad=(high0-low0||high0*.01||1)*.08,low=low0-pad,high=high0+pad,W=width,H=290,L=53,R=five?58:20,T=24,B=199,V=218,VB=262,step=(W-L-R)/Math.max(1,count),x=i=>L+(i+.5)*step,y=v=>T+(high-v)/(high-low)*(B-T),maxVol=Math.max(...visible.map(r=>number(r.volume)??0),1);
    const restoreFocus=host.contains(document.activeElement);host.replaceChildren();const chart=svg('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':`${a.selected} ${a.mode==='daily'?'日K':a.mode==='minute_k'?a.period+'分钟K':five?'五日分时':'单日分时'}价格与量能图`}),tip=q(a,'chart-tip');tip.textContent='悬停或用方向键查看记录 · 滚轮缩放放大细节 · 拖拽平移 · Shift＋滚轮横移';host.append(chart);
    for(let i=0;i<5;i++){const v=low+(high-low)*i/4,yy=y(v);chart.append(svg('line',{x1:L,x2:W-R,y1:yy,y2:yy,stroke:'#e5ecee','stroke-dasharray':'3 3'}),svg('text',{x:L-6,y:yy+4,fill:'#87979e','font-size':10,'text-anchor':'end'},priceText(v)));if(five&&baseline>0)chart.append(svg('text',{x:W-R+5,y:yy+4,fill:v>=baseline?'#c94e4e':'#25816b','font-size':10,'data-percent-axis':'true'},pct((v/baseline-1)*100)));}
    chart.append(svg('text',{x:4,y:V+10,fill:'#87979e','font-size':10},'量'),svg('line',{x1:L,x2:W-R,y1:VB,y2:VB,stroke:'#dfe7e9'}));
    let line='';visible.forEach((r,i)=>{const close=number(r.close??r.price),open=number(r.open),hi=number(r.high),lo=number(r.low),xx=x(i),width=Math.max(1,Math.min(16,step*.62));if(close===null)return;const up=open===null?i===0||close>=number(visible[i-1].close??visible[i-1].price):close>=open,color=up?'#c94e4e':'#25816b';if(lineMode){const joined=connected(visible[i-1],r);line+=`${joined?'L':'M'}${xx},${y(close)} `;if(!joined&&!connected(r,visible[i+1]||{}))chart.append(svg('circle',{cx:xx,cy:y(close),r:2,fill:'#2974b1','data-isolated-minute':rowTime(r)}));}else if([open,hi,lo].every(v=>v!==null)){chart.append(svg('line',{x1:xx,x2:xx,y1:y(hi),y2:y(lo),stroke:color}),svg('rect',{x:xx-width/2,y:Math.min(y(open),y(close)),width,height:Math.max(1,Math.abs(y(open)-y(close))),fill:up?'white':color,stroke:color,opacity:r.partial?.6:1,'stroke-dasharray':r.partial?'2 2':'','data-bar-time':rowTime(r),'data-partial':String(Boolean(r.partial))}));}const vol=number(r.volume);if(vol!==null&&vol>=0)chart.append(svg('rect',{x:xx-width/2,y:VB-vol/maxVol*(VB-V),width,height:vol/maxVol*(VB-V),fill:color,opacity:.65,'data-minute-volume':rowTime(r),'data-volume-method':r.volume_method||'source_interval'}));});if(line)chart.append(svg('path',{d:line,fill:'none',stroke:'#2974b1','stroke-width':1.7,'data-intraday-line':'true'}));
    averages.forEach((series,seriesIndex)=>{
      const samples=series.values.slice(start,start+count), color=MA_COLORS[seriesIndex];
      let path='',join=false;
      samples.forEach((value,i)=>{
        if(value===null){join=false;return;}
        if(lineMode && !connected(visible[i-1],visible[i]))join=false;
        path+=(join?'L':'M')+x(i)+','+y(value)+' ';
        if(!join && !(Number.isFinite(samples[i+1]) && (!lineMode || connected(visible[i],visible[i+1])))) {
          chart.append(svg('circle',{cx:x(i),cy:y(value),r:2.3,fill:color,'data-ma-point':series.period,
            'data-ma-time':rowTime(visible[i]),'pointer-events':'none'}));
        }
        join=true;
      });
      if(path)chart.append(svg('path',{d:path,fill:'none',stroke:color,'stroke-width':1.4,'data-ma-period':series.period,'pointer-events':'none'}));
    });
    if(five){const groups=[];visible.forEach((r,i)=>{const day=sessionDay(r);if(!groups.length||groups.at(-1).day!==day)groups.push({day,start:i,end:i});else groups.at(-1).end=i;});groups.forEach((group,i)=>{if(i)chart.append(svg('line',{x1:x(group.start)-step/2,x2:x(group.start)-step/2,y1:T,y2:VB,stroke:'#a7bdc5','stroke-dasharray':'4 4','data-session-separator':group.day}));chart.append(svg('text',{x:x((group.start+group.end)/2),y:H-8,fill:'#58707a','font-size':11,'text-anchor':'middle','data-session-label':group.day},group.day.slice(5)));if(!visible.slice(group.start,group.end+1).some(r=>number(r.close??r.price)!==null))chart.append(svg('text',{x:x((group.start+group.end)/2),y:(T+B)/2,fill:'#87979e','font-size':10,'text-anchor':'middle'},'无分时记录'));});}
    else [...new Set([0,Math.floor((count-1)/2),count-1])].forEach(i=>chart.append(svg('text',{x:x(i),y:H-8,fill:'#87979e','font-size':10,'text-anchor':'middle'},(a.mode==='daily'?String(rowTime(visible[i])).slice(0,10):new Date(Date.parse(rowTime(visible[i]))+8*3600000).toISOString().slice(11,16))||rowTime(visible[i]))));
    const cross=svg('g',{'class':'mw-cross',visibility:'hidden'}),vertical=svg('line',{y1:T,y2:VB,stroke:'#6f929c','stroke-dasharray':'4 3'}),horizontal=svg('line',{x1:L,x2:W-R,stroke:'#6f929c','stroke-dasharray':'4 3'});cross.append(vertical,horizontal);chart.append(cross);
    let cursor=visible.findIndex(r=>rowTime(r)===a.chartCursorKey);if(cursor<0)cursor=count-1;
    const show=index=>{cursor=clamp(index,0,count-1);const r=visible[cursor],close=number(r.close??r.price),xx=x(cursor);a.chartCursorKey=rowTime(r);a.crosshairVisible=true;vertical.setAttribute('x1',xx);vertical.setAttribute('x2',xx);horizontal.setAttribute('visibility',close===null?'hidden':'visible');if(close!==null){horizontal.setAttribute('y1',y(close));horizontal.setAttribute('y2',y(close));}cross.setAttribute('visibility','visible');const stamp=Date.parse(rowTime(r)),time=a.mode==='daily'?String(rowTime(r)):Number.isFinite(stamp)?new Date(stamp+8*3600000).toISOString().slice(0,19).replace('T',' ')+' +08:00':String(rowTime(r));if(detail){tip.textContent=detail(r,time,averages,start+cursor);return;}if(close===null){tip.textContent=`${time} · ${Date.parse(rowTime(r))>Date.parse(a.snapshot?.sampled_at||'')?'尚未到达该分钟':'暂无该分钟记录'} · 未填充价格或成交量`;return;}tip.textContent=`${time} · 开 ${num(r.open)} 高 ${num(r.high)} 低 ${num(r.low)} 收 ${num(close)}${five&&baseline>0?' · 较'+baselineLabel+' '+pct((close/baseline-1)*100):''} · 量 ${num(r.volume,0)}${(r.volume_unit||mod.units?.volume)==='shares'?' 股':mod.units?.volume?' '+mod.units.volume:''}${r.volume_method==='opening_auction_cumulative'?'（集合竞价累计量）':r.volume_method==='adjacent_cumulative_difference'?'（相邻累计量差分）':r.volume_method==='unavailable_cumulative_reset'?'（累计量倒退，留空）':r.volume_method==='unavailable_missing_previous_minute'?'（缺少前一分钟，留空）':''}${number(r.cumulative_volume)!==null?' · 当日累计量 '+num(r.cumulative_volume,0)+(r.cumulative_volume_unit==='shares'||r.source==='tencent/day'?' 股':'（来源单位）'):''}${r.coverage_note?' · 覆盖 '+r.coverage_note+' · 末次观测 '+String(r.last_observation).replace('T',' ').slice(11,16):''}${r.source?' · '+r.source:''}${averages.map(series=>' · MA'+series.period+' '+num(series.values[start+cursor])).join('')}`;};
    a.chartView={rows,start,count,total:rows.length,svg:chart,left:L,right:W-R,showAtClient:event=>{const point=chartPoint(a.chartView,event);if(point)show(Math.floor((point.x-L)/step));},hide:()=>{a.crosshairVisible=false;cross.setAttribute('visibility','hidden');}};
    chart.setAttribute('tabindex','0');chart.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();show(clamp(cursor+(event.key==='ArrowRight'?1:-1),0,count-1));}else if(event.key==='Escape'){finishChartDrag(a);a.chartView.hide();}});
    if(a.crosshairVisible)show(cursor);if(restoreFocus)chart.focus({preventScroll:true});
  }
  function chipsRows(a){return selectedRows(a,'chips').filter(r=>number(r.price)!==null&&number(r.distribution_pct)!==null&&Number(r.distribution_pct)>=0).sort((x,y)=>Number(x.price)-Number(y.price));}
  function chipsBounds(rows){const gaps=rows.slice(1).map((r,i)=>Number(r.price)-Number(rows[i].price)).filter(x=>x>0).sort((x,y)=>x-y),step=gaps[Math.floor(gaps.length/2)]||Math.max(Number(rows[0]?.price)*.01,.01),low=Number(rows[0].price)-step/2,high=Number(rows.at(-1).price)+step/2;return {low,high,step,minSpan:Math.min(high-low,Math.max(step*3,(high-low)/1000))};}
  function focusChips(rows,bounds){const total=rows.reduce((sum,r)=>sum+Number(r.distribution_pct),0);if(!total)return {low:bounds.low,high:bounds.high};let cumulative=0,lo=null,hi=null;for(const row of rows){cumulative+=Number(row.distribution_pct);if(lo===null&&cumulative>=total*.005)lo=Number(row.price);if(hi===null&&cumulative>=total*.995)hi=Number(row.price);}const span=Math.max((hi-lo)*1.18,bounds.minSpan),middle=(hi+lo)/2;return {low:middle-span/2,high:middle+span/2};}
  function setChipsWindow(a,low,high){const view=a.chipsView;if(!view)return;const span=clamp(high-low,view.bounds.minSpan,view.bounds.high-view.bounds.low);low=clamp(low,view.bounds.low,view.bounds.high-span);a.chipsWindow={low,high:low+span};renderChips(a);}
  function chipsPoint(view,event){const matrix=view?.svg?.getScreenCTM();return matrix?new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse()):null;}
  function chipsWheel(a,event){const view=a.chipsView;if(!view)return;event.preventDefault();event.stopPropagation();const point=chipsPoint(view,event);if(!point)return;const unit=event.deltaMode===1?16:event.deltaMode===2?q(a,'chips').clientHeight:1,delta=(event.deltaY||event.deltaX)*unit,span=view.high-view.low;
    if(event.shiftKey){const shift=delta*span/Math.max(1,q(a,'chips').clientHeight);setChipsWindow(a,view.low+shift,view.high+shift);}else {const fraction=clamp((view.bottom-point.y)/(view.bottom-view.top),0,1),price=view.low+span*fraction,newSpan=clamp(span*Math.exp(clamp(delta,-240,240)*.0025),view.bounds.minSpan,view.bounds.high-view.bounds.low);setChipsWindow(a,price-newSpan*fraction,price+newSpan*(1-fraction));}a.chipsView?.showAtClient(event);
  }
  function chipsDragStart(a,event){const view=a.chipsView;if(!view||event.button!==0||a.chipsDrag)return;event.preventDefault();const matrix=view.svg.getScreenCTM();a.chipsDrag={pointerId:event.pointerId,context:a.chipsContext,y:event.clientY,low:view.low,high:view.high,pixels:(view.bottom-view.top)*Math.hypot(matrix.c,matrix.d)};const host=q(a,'chips');host.classList.add('mw-dragging');view.svg.focus({preventScroll:true});try{host.setPointerCapture(event.pointerId);}catch(_){}view.showAtClient(event);}
  function chipsPointerMove(a,event){const drag=a.chipsDrag;if(drag&&drag.pointerId===event.pointerId){if(drag.context!==a.chipsContext){finishChipsDrag(a,event);return;}event.preventDefault();const shift=(event.clientY-drag.y)*(drag.high-drag.low)/Math.max(1,drag.pixels);setChipsWindow(a,drag.low+shift,drag.high+shift);}a.chipsView?.showAtClient(event);}
  function finishChipsDrag(a,event){if(!a.chipsDrag||(event&&event.pointerId!==a.chipsDrag.pointerId))return;const id=a.chipsDrag.pointerId;a.chipsDrag=null;const host=q(a,'chips');host.classList.remove('mw-dragging');try{if(host.hasPointerCapture(id))host.releasePointerCapture(id);}catch(_){}}
  function renderChips(a){
    const mod=moduleOf(a.snapshot,'chips'),metrics=selectedRows(a,'chip_metrics')[0]||{},rows=isIndex(a)?[]:chipsRows(a),host=q(a,'chips'),index=isIndex(a);
    q(a,'chips-source').textContent=index?'指数不提供个股筹码分布':`截至 ${mod.source_date||rows[0]?.source_date||rows[0]?.trade_date||'日期待提供'} · 历史分布，非实时`;
    q(a,'chip-stats').innerHTML=index?'':`<span>加权成本<b>${num(metrics.weight_avg)}</b></span><span>获利比例<b>${pct(metrics.winner_rate)}</b></span>`;
    a.host.querySelectorAll('[data-act="chips-focus"],[data-act="chips-reset"]').forEach(button=>button.disabled=!rows.length);
    if(!rows.length){a.chipsView=null;host.innerHTML=empty(index?'指数无筹码峰':'暂无历史筹码',index?'筹码为个股历史分布，指数不适用':unavailable(mod,'供应商通常在交易日18–19点更新'));q(a,'chips-window').textContent='';return;}
    const context=a.selected+'|'+(mod.source_date||rows[0].source_date||''),bounds=chipsBounds(rows);
    if(context!==a.chipsContext){a.chipsWindow=null;a.chipsContext=context;a.chipsDefault='focus';a.chipsCursorPrice=null;a.chipsCrosshair=false;}
    if(!a.chipsWindow)a.chipsWindow=a.chipsDefault==='all'?{low:bounds.low,high:bounds.high}:focusChips(rows,bounds);
    const span=clamp(a.chipsWindow.high-a.chipsWindow.low,bounds.minSpan,bounds.high-bounds.low),low=clamp(a.chipsWindow.low,bounds.low,bounds.high-span),high=low+span;a.chipsWindow={low,high};
    const visible=rows.filter(r=>Number(r.price)>=low&&Number(r.price)<=high),windowLabel=q(a,'chips-window');windowLabel.dataset.low=low;windowLabel.dataset.high=high;windowLabel.textContent=`${num(low)}–${num(high)}元 · ${visible.length}/${rows.length}价位 · 滚轮缩放 / 左拖平移`;
    const key=JSON.stringify([context,low,high,visible.map(r=>[r.price,r.distribution_pct])]);if(a.lastChipsKey===key&&host.querySelector('svg')){a.chipsView.bounds=bounds;return;}a.lastChipsKey=key;
    const focused=host.contains(document.activeElement);host.replaceChildren();const chart=svg('svg',{viewBox:'0 0 240 300',role:'img','aria-label':'可缩放历史筹码价格分布',tabindex:0}),tip=document.createElement('div');tip.className='mw-chip-tip';tip.textContent='价格 · 筹码占比（百分点）';host.append(chart,tip);
    const T=35,B=269,L=62,R=228,y=price=>T+(high-price)/(high-low)*(B-T),max=Math.max(...visible.map(r=>Number(r.distribution_pct)),.0001),width=value=>Number(value)/max*(R-L),height=Math.max(1,Math.min(16,bounds.step/(high-low)*(B-T)*.8));
    for(let i=0;i<5;i++){const price=low+(high-low)*i/4,yy=y(price);chart.append(svg('line',{x1:L,x2:R,y1:yy,y2:yy,stroke:'#e7eef0','stroke-dasharray':'2 3'}),svg('text',{x:L-5,y:yy+3,'text-anchor':'end',fill:'#71838b','font-size':10},num(price)));}
    visible.forEach(row=>{const bar=svg('rect',{x:L,y:y(Number(row.price))-height/2,width:width(row.distribution_pct),height,fill:'#5a94ad','data-chip-price':row.price});bar.append(svg('title',{},`${num(row.price)}元 · ${num(row.distribution_pct,4)}%`));chart.append(bar);});
    chart.append(svg('text',{x:L,y:291,fill:'#71838b','font-size':9},'0%'),svg('text',{x:R,y:291,fill:'#71838b','font-size':9,'text-anchor':'end'},num(max,2)+'%'));
    const cross=svg('g',{class:'mw-cross',visibility:'hidden'}),horizontal=svg('line',{x1:L,x2:R,stroke:'#426c7c','stroke-dasharray':'3 3'}),vertical=svg('line',{y1:T,y2:B,stroke:'#426c7c','stroke-dasharray':'3 3'});cross.append(horizontal,vertical);chart.append(cross);
    let cursor=Math.max(0,visible.findIndex(r=>Number(r.price)===a.chipsCursorPrice));
    const show=i=>{if(!visible.length)return;cursor=clamp(i,0,visible.length-1);const row=visible[cursor],yy=y(Number(row.price)),xx=L+width(row.distribution_pct);a.chipsCursorPrice=Number(row.price);a.chipsCrosshair=true;horizontal.setAttribute('y1',yy);horizontal.setAttribute('y2',yy);vertical.setAttribute('x1',xx);vertical.setAttribute('x2',xx);cross.setAttribute('visibility','visible');tip.textContent=`${num(row.price)}元 · ${num(row.distribution_pct,4)}%`;};
    a.chipsView={svg:chart,bounds,low,high,top:T,bottom:B,showAtClient:event=>{const point=chipsPoint(a.chipsView,event);if(!point)return;const price=high-(point.y-T)/(B-T)*(high-low);let nearest=0;visible.forEach((r,i)=>{if(Math.abs(Number(r.price)-price)<Math.abs(Number(visible[nearest].price)-price))nearest=i;});show(nearest);},hide:()=>{a.chipsCrosshair=false;cross.setAttribute('visibility','hidden');}};
    chart.addEventListener('keydown',event=>{if(['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();show(cursor+(event.key==='ArrowUp'?1:-1));}else if(event.key==='Escape'){finishChipsDrag(a);a.chipsView.hide();}});if(a.chipsCrosshair)show(cursor);if(focused)chart.focus({preventScroll:true});
  }
  function marketRows(a){return rowsOf(moduleOf(a.snapshot,'market'));}
  function renderHeat(a){
    const live=a.heatSource!=='daily',heat=a.snapshot?.heatmap?.[live?'realtime':'daily']||{},mod=moduleOf(a.snapshot,'market');
    const coverage=heat.coverage||{},collection=heat.collection||{},watch=a.heatMode==='watch';
    const observed=live?list(heat.stocks):marketRows(a),observedMap=new Map(observed.map(r=>[symbol(r),r]));
    // Keep uncovered stocks visible as unknown; never borrow yesterday's change for live tiles.
    let all=live?marketRows(a).map(base=>({...base,pct_change:null,change_pct:null,...(observedMap.get(symbol(base))||{})})):observed;
    if(watch){all=list(a.snapshot?.watchlist).map(r=>({...r,pct_change:null,change_pct:null,...(observedMap.get(symbol(r))||{})}));}
    const delta=r=>live?r.change_pct:r.pct_change??r.change_pct,valid=all.filter(r=>number(delta(r))!==null),filter=a.heatFilter.toLocaleLowerCase();
    const closed=heat.status==='LAST_OBSERVED_MARKET_CLOSED';
    const afterClose=a.snapshot?.clock?.phase==='AFTER_CLOSE';
    const closeCoverage=afterClose&&live?`收盘时段行情 ${observed.filter(r=>closingObservation(r.source_time,a.snapshot)).length} / ${coverage.universe||all.length}`:'';

    q(a,'heat-asof').textContent=live?(closed?(coverage.observed?'休市 · 末次分钟快照':'休市 · 等待首次分钟采集'):'盘中 · 已覆盖分钟行情'):'最近收盘 · '+(heat.source_date||mod.source_date||'待提供');
    q(a,'breadth').innerHTML=`<span class="mw-up">涨 ${valid.filter(r=>Number(delta(r))>0).length}</span> · <span class="mw-down">跌 ${valid.filter(r=>Number(delta(r))<0).length}</span> · 平 ${valid.filter(r=>Number(delta(r))===0).length} · 未纳入 ${all.length-valid.length} · 可计算 ${valid.length} / ${all.length} 只${live&&!watch?`<br><small>行情已收到 ${coverage.observed||0} / ${coverage.universe||all.length} · 未收到 ${coverage.unknown||0} · ${afterClose?closeCoverage:'非新鲜行情 '+(coverage.stale||0)} · 昨收缺失 ${coverage.baseline_unknown||0}</small>`:''}`;
    let rows=[];
    if(a.heatMode==='industry')rows=list(heat.industries).map(r=>({name:r.industry,change:number(r.change_pct),count:r.covered,total:r.universe,industry:true,time:r.source_time_max}));
    else rows=all.map(r=>({name:r.name||symbol(r),symbol:symbol(r),change:number(delta(r)),industryName:r.industry||r.industry_name||'',time:r.source_time}));
    rows=rows.filter(r=>(!a.heatIndustry||r.industry||r.industryName===a.heatIndustry)&&(!filter||[r.name,r.symbol,r.industryName].filter(Boolean).join(' ').toLocaleLowerCase().includes(filter))).sort((x,y)=>(y.change??-Infinity)-(x.change??-Infinity));const shown=rows.slice(0,150);
    q(a,'heat').innerHTML=shown.length?shown.map(r=>{const intensity=Math.min(Math.abs(r.change??0)/6,1),color=r.change===null?'#eef2f3':r.change>0?`rgba(205,68,72,${.13+intensity*.58})`:r.change<0?`rgba(35,142,105,${.13+intensity*.58})`:'#edf2f3';return `<button class="mw-heat-cell" data-act="${r.industry?'industry':'select'}" ${r.industry?'data-industry="'+esc(r.name)+'"':'data-symbol="'+esc(r.symbol)+'"'} style="background:${color}" title="${esc(r.name)} · ${pct(r.change)}${r.industry?' · 已覆盖 '+r.count+'/'+r.total+'只等权平均':''}${r.time?' · '+esc(r.time):''}"><strong>${esc(r.name)}</strong><span>${pct(r.change)}</span>${r.industry?`<small>覆盖 ${r.count} / ${r.total}</small>`:''}</button>`;}).join(''):empty('暂无可计算行情',live?'等待已启用的分钟行情与同日官方昨收；未知不按零涨跌':'需先发布本地日线市场数据');
    const times=heat.source_time_min?`${heat.source_time_min} — ${heat.source_time_max}`:'尚未取得分钟行情';
    const measured=number(collection.last_cycle_seconds),cadence=measured===null?'完整一轮尚待计时':`上一轮实测 ${num(measured,1)} 秒`;
    const collectionStatus=collection.error_code?unavailable({...moduleOf(a.snapshot,'market_minutes'),...collection},null,a.snapshot?.sampled_at):'';
    q(a,'heat-source').title=live?collection.error_code||'':'';
    q(a,'heat-source').textContent=live?`${providerName(String(collection.source||'').split('/')[0])||'来源未记录的'} 分钟行情，本地按同日官方昨收计算 · 页面每5秒读取 · 每批${collection.batch_size||a.snapshot?.capabilities?.market_minutes?.max_symbols||'—'}只，目标每${collection.target_batch_interval_seconds||a.snapshot?.capabilities?.market_minutes?.min_interval_seconds||'—'}秒发起一批；${cadence}（理想调度周期 ${collection.target_cycle_seconds||'—'} 秒，慢请求会延长），非同时快照 · ${watch?'当前自选池 · ':''}源时间 ${times} · ${afterClose?closeCoverage:'全市场新鲜 '+(coverage.fresh||0)+' / '+(coverage.universe||all.length)+'；非新鲜行情 '+(coverage.stale||0)}；昨收缺失 ${coverage.baseline_unknown||0} · ${collection.enabled?'全市场采集已启用':'全市场采集未启用，可在设置开启'}${collectionStatus?(afterClose?' · 盘中采集缺口：':' · 采集异常：')+collectionStatus:''} · 行业为已覆盖股票涨跌幅等权均值。${closed?'休市时保留末次观测，不计为当前新鲜行情。':'超过3分钟的行情不计入实时行业均值。'}${rows.length>150?' 显示前150项，可筛选行业或股票。':''}`:`历史日终 ${heat.source_date||mod.source_date||'待提供'} · ${watch?'当前自选池':'本地已覆盖股票'} · 行业为已覆盖个股涨跌幅等权均值 · 点击行业查看成分股，点击个股查看图表${rows.length>150?' · 显示前150项，可筛选':''}`;
  }
  function manualValuationLabel(r){
    const v=r.valuation||{},quote=r.quote||{},status=v.quote_status||quote.status;
    if(v.status==='PUBLISHED_DAILY_REFERENCE'||v.status==='DATE_ONLY_DAILY_CLOSE')return '已发布日线收盘价 · 参考估值';
    if(v.status==='LIVE')return '分钟行情 · 参考估值';
    if(v.status==='LAST_OBSERVED_REFERENCE')return ({LAST_OBSERVED_MARKET_CLOSED:'休市末次行情 · 参考估值',PROVIDER_ERROR_LAST_OBSERVED:'采集异常 · 末次行情参考',DELAYED:'行情延迟 · 末次行情参考'})[status]||'历史末次行情 · 参考估值';
    return ({NOT_COLLECTED:'尚未采集到行情',PROVIDER_ERROR:'采集暂未成功',PROVIDER_ERROR_LAST_OBSERVED:'采集异常，末次行情暂不可用',INVALID_SOURCE_TIME:'行情时间无效',FUTURE_SOURCE_TIME:'行情时间超前'})[status]||'尚无可用参考价';
  }
  function manualQuoteSource(v){const source=String(v.source||'');return /000666/.test(source)?'000666 DataAPI 行情':/quantdata/i.test(source)?(['PUBLISHED_DAILY_REFERENCE','DATE_ONLY_DAILY_CLOSE'].includes(v.status)?'QuantData 已发布日线':'QuantData 分钟行情'):source||'尚无行情来源';}
  function renderManualPortfolio(a){
    const s=a.snapshot||{},rows=list(s.positions),p=s.portfolio||{},missing=list(p.unknown_symbols),cash=p.cash??s.settings?.cash,market=p.market_value??p.total_market_value,returnPct=number(p.unrealized_pnl)!==null&&number(p.cost_value)>0?Number(p.unrealized_pnl)/Number(p.cost_value)*100:null;
    q(a,'portfolio-summary').innerHTML=`<div><span>参考持仓市值（元）</span><b data-manual="market-value">${money(market)}</b></div><div><span>持仓浮动盈亏（元）</span><b data-manual="pnl" class="${tone(p.unrealized_pnl)}">${money(p.unrealized_pnl)}</b><span class="${tone(returnPct)}">${pct(returnPct)}</span></div><div><span>记录现金（元）</span><b>${money(cash)}</b></div><div><span>参考总资产（含现金）</span><b data-manual="total-value">${money(p.total_value)}</b></div>`;
    const warning=missing.length?`<p class="mw-paper-warning" role="status">缺少参考价：${esc(missing.join('、'))}。完整市值、总资产与盈亏暂不计算。${number(p.known_unrealized_pnl)!==null?`已知部分市值 ${money(p.known_market_value)} 元，浮动盈亏 ${money(p.known_unrealized_pnl)} 元。`:''}</p>`:'';
    q(a,'positions').innerHTML=rows.length?warning+`<table class="mw-table"><thead><tr><th>股票</th><th>数量 / 每股成本</th><th>参考价 / 行情状态</th><th>参考市值 / 浮动盈亏</th><th>盈亏比例 / 持仓权重</th><th>行情时点 / 来源</th><th>记录</th></tr></thead><tbody>${rows.map(r=>{
      const code=symbol(r),v=r.valuation||{},weight=r.weight_pct??(number(r.weight)!==null?Number(r.weight)*100:number(r.market_value)!==null&&number(p.market_value)>0?Number(r.market_value)/Number(p.market_value)*100:null),pnlPct=r.unrealized_pct??(number(r.unrealized_pnl)!==null&&number(r.cost_price)>0&&number(r.quantity)>0?Number(r.unrealized_pnl)/(Number(r.cost_price)*Number(r.quantity))*100:null);
      return `<tr data-symbol="${esc(code)}"><td>${esc(r.name||code)}<br><span class="mw-neutral">${esc(code)}</span></td><td>${num(r.quantity,0)}<br>${num(r.cost_price)}</td><td data-manual="price">${num(v.price)}<br><span class="mw-neutral">${esc(manualValuationLabel(r))}</span></td><td>${money(r.market_value)}<br><span data-manual="row-pnl" class="${tone(r.unrealized_pnl)}">${money(r.unrealized_pnl)}</span></td><td><span class="${tone(pnlPct)}">${pct(pnlPct)}</span><br><span class="mw-neutral">${number(weight)===null?'—':num(weight)+'%'} 权重</span></td><td>${esc(v.source_time||v.source_date||'等待行情')}<br><span class="mw-neutral">${esc(manualQuoteSource(v))}</span></td><td><button data-act="position" data-symbol="${esc(code)}">编辑</button><button data-act="remove-position" data-symbol="${esc(code)}" aria-label="删除 ${esc(r.name||code)} 的持仓记录">×</button></td></tr>`;
    }).join('')}</tbody></table>`:empty('尚未记录持仓','输入数量与成本后，可按已有行情观察盈亏');
    q(a,'portfolio-caption').textContent=`数量与成本为手工记录，盈亏＝参考市值－记录成本；现金不计入持仓收益。${p.reference_only?'当前含已发布收盘价或末次行情，核对每只股票的行情日期。':'每5秒读取本地行情估值。'}${list(p.valuation_dates).length>1?'各股票估值日期不同。':''}保存记录不会发送委托或自动扣减现金。`;
    const detail=q(a,'manual-detail');if(detail&&q(a,'dialog').open){const previous=detail.querySelector('.mw-paper-detail-content'),scrollTop=previous?.scrollTop||0,scrollLeft=previous?.scrollLeft||0;detail.innerHTML=manualDetailBody(a);const table=detail.querySelector('.mw-paper-detail-content');if(table){table.scrollTop=scrollTop;table.scrollLeft=scrollLeft;}}
  }
  function manualDetailBody(a){return `<div class="mw-paper-metrics">${q(a,'portfolio-summary').innerHTML}</div><p class="mw-help">${esc(q(a,'portfolio-caption').textContent)}</p><div class="mw-paper-detail-content mw-table-scroll">${q(a,'positions').innerHTML}</div>`;}
  function openManualPortfolio(a){dialog(a,'手工组合 · 盈亏明细',`<div data-mw="manual-detail">${manualDetailBody(a)}</div>`);q(a,'dialog').classList.add('mw-portfolio-dialog');}
  function paperAccounts(a){return list(a.snapshot?.paper_portfolios?.accounts);}
  function matchingPortfolios(accounts,query){const words=String(query||'').normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);return accounts.filter(r=>{const text=[r.name,r.strategy_name,r.industry,r.version,r.strategy_id].filter(Boolean).join(' ').normalize('NFKC').toLocaleLowerCase();return words.every(word=>text.includes(word));});}
  function renderPortfolioPicker(a){
    const select=q(a,'portfolio-select');if(!select)return;
    const accounts=paperAccounts(a),rows=matchingPortfolios(accounts,a.portfolioDetailSearch),selected=rows.some(r=>String(r.id)===a.portfolioId),current=accounts.find(r=>String(r.id)===a.portfolioId);
    const options=(!selected?`<option value="" selected>${esc(rows.length?'选择匹配账户（当前：'+(current?.name||'已选账户')+'）':'无匹配账户')}</option>`:'')+rows.map(r=>`<option value="${esc(r.id)}" ${String(r.id)===a.portfolioId?'selected':''}>${esc(r.name)}</option>`).join('');
    if(select._mwOptions!==options){select.innerHTML=options;select._mwOptions=options;}
    select.disabled=!rows.length;
    q(a,'portfolio-detail-search-count').textContent=`找到 ${rows.length} / ${accounts.length} 个账户${rows.length?'':'；当前详情继续保留'}`;
    const clear=a.host.querySelector('[data-act="portfolio-detail-search-clear"]');if(clear)clear.disabled=!a.portfolioDetailSearch;
  }
  function paperPreviewTiming(r){
    if(r.strategy_id!=='paper_repurchase_early_041'||r.target_kind!=='PREVIEW')return '';
    return `目标预览 · 执行日 E ${r.preview_execution_date||'未知'} · 日线截止 D ${r.preview_signal_date||'未知'} · 实际保存 ${r.preview_prepared_at||'未知'}。预览尚未生成委托，执行前重新核验。`;
  }
  const previewStates={READY:'已准备',PENDING_CONFIRMATION:'已计算，待当日复核',WAITING_DATA:'等待数据',WAITING_INTRADAY:'等待当天条件',NOT_PREPARED:'尚未准备',EXPIRED:'预览已过期',STALE:'数据已变化，等待重算'};
  function rebalanceTiming(account,detail=false){
    const timing=account.rebalance_timing||{},known=['fixed','dynamic'].includes(timing.kind),dynamic=timing.kind==='dynamic';
    const rule=known?(dynamic?['动态调仓',timing.rule].filter(Boolean).filter((v,i,all)=>all.indexOf(v)===i).join(' · '):timing.rule||'安排待同步'):'安排待同步';
    const next=known?(timing.next_date_label||(dynamic?'触发后确定':timing.next_date||'日期待确认')):'安排待同步';
    return `<span class="mw-paper-meta" data-rebalance-timing="${esc(known?timing.kind:'unknown')}">调仓规则：${esc(rule)}<br>下次计划：${esc(next)}${timing.execution_window?` · 窗口 ${esc(timing.execution_window)}`:''}</span>${detail&&timing.note?`<p class="mw-help">${esc(timing.note)}</p>`:''}`;
  }
  function previewTitle(p,day){return p?.execution_date&&p.execution_date===day?'本交易日预览':'次日预览';}
  function previewSummary(r,day){const p=r.next_session_preview;if(!p)return '';return `${previewTitle(p,day)} · ${p.execution_date||'执行日待定'} · ${previewStates[p.status]||'等待检查'}${p.decision==='HOLD'?' · 本轮不调仓':p.decision==='CASH'?' · 空仓目标':list(p.targets).length?' · '+list(p.targets).length+'只候选':''}`;}
  function portfolioNextPreview(detail,day){
    const p=detail.next_session_preview;
    if(!p)return empty('次日预览尚未准备','夜间数据就绪后自动计算；当前正式目标保留在相邻页签。');
    const rows=list(p.targets),ready=['READY','PENDING_CONFIRMATION'].includes(p.status),hold=p.decision==='HOLD',cash=p.decision==='CASH';
    const decision=hold?'本轮不调仓，继续持有；以下为策略候选。':cash?'空仓目标：本轮不持股，已有持仓按原执行窗口处理。':p.decision==='REBALANCE'?'预计按下列权重调仓。':'尚未确定调仓目标。';
    return `<section data-mw="next-session-preview"><h3>${esc(previewTitle(p,day))} · ${esc(previewStates[p.status]||'等待检查')}</h3><p class="mw-paper-timing">执行日 ${esc(p.execution_date||'待定')} · 数据截止 ${esc(p.signal_date||'待确认')}<br>准备时间 ${esc(p.prepared_at||'尚未计算')}${p.execution_window?` · 执行窗口 ${esc(p.execution_window)}`:''}</p><p class="mw-paper-note">${esc(p.reason||'后台准备后自动更新')}</p>${ready?`<p>${esc(decision)}</p>`:''}${p.requires_intraday?'<p class="mw-paper-note">需要当天盘中数据或触发条件，夜间名单尚不能确定最终买卖。</p>':''}${rows.length?portfolioTable([hold?'候选成分':'预览成分','预览权重'],rows.map(v=>`<tr><td>${portfolioStock(v)}</td><td>${v.weight==null?'—':num(Number(v.weight)*100)+'%'}</td></tr>`)):empty(ready&&cash?'空仓 · 保留现金':hold?'继续持有，不新增调仓目标':'暂无可展示的候选',ready&&cash?'现金目标也是有效策略结果。':p.reason||'等待数据与策略条件')}${p.cash_weight!=null?`<p class="mw-help">预览现金占比 ${num(Number(p.cash_weight)*100)+'%'}</p>`:''}<p class="mw-help">${hold?'未到调仓条件时不生成新委托。':'预览尚未生成委托；在原策略交易窗口复核行情、可交易性、现金与股数后执行。'}</p></section>`;
  }
  function paperStatus(r){return r.status_label||({RUNNING:'运行中',STOPPED:'已暂停',BLOCKED:'等待条件',STALE_QUOTES:'等待有效行情',ERROR:'运行异常'}[r.status])||(r.running?'运行中':'已暂停');}
  function valuationLabel(r){return r.valuation_label||({FRESH:'行情新鲜',STALE:'行情已延迟',PARTIAL:'部分行情缺失',UNKNOWN:'等待行情',CASH_ONLY:'当前空仓',DAILY_CLOSE_REFERENCE:'正式收盘参考'}[r.valuation_status])||'请核对行情时间';}
  function quoteStatusLabel(r){return r.quote_status_label||({FRESH:'行情新鲜',DELAYED:'行情延迟',STALE:'行情已延迟',UNKNOWN:'行情未知',NO_QUOTE:'缺少行情',CLOSED_LAST_OBSERVED:'休市末次行情',DATE_ONLY_DAILY_CLOSE:'正式收盘参考',PROVIDER_ERROR_LAST_OBSERVED:'采集异常 · 末次行情'}[r.quote_status])||'请核对时点';}
  function portfolioQuoteSource(r){const source=String(r.source||'');return /000666/.test(source)?'000666 DataAPI 行情':/quantdata/i.test(source)?(r.quote_status==='DATE_ONLY_DAILY_CLOSE'?'QuantData 正式日线收盘价':'QuantData分钟行情'):/ffd/i.test(source)?'账户执行行情（FFD）':source||'本地行情缓存';}
  function initializationText(r){const v=r.initialization;if(v?.mode!=='AFTER_CLOSE_SIMULATED_INITIALIZATION')return '';return `盘后按当日收盘价模拟初始化 · 生效日 ${v.effective_date||'待核对'} · 实际登记 ${v.recorded_at||'待核对'}。${v.cash_signal?(v.selection_mode==='AFTER_CLOSE_HEAT'?'收盘条件未形成可买目标，保留现金。':'策略为空仓信号，保留现金。'):`费用 ${money(v.fees)} 元，滑点 ${money(v.slippage_cost)} 元。`}`;}
  function portfolioDayNote(r){return `${r.day_return_date||'日期待核定'} · ${r.day_return_note||(r.day_return_status==='ACCOUNT_INCEPTION_NOT_FULL_DAY'?'相对账户启动；非完整交易日':r.day_return_status==='COMPLETE'?'已核验日终':r.day_return_status==='INTRADAY'?'截至估值时刻；非完整交易日':'待核定')}`;}
  function portfolioDaySummary(r){return `<span class="mw-paper-values mw-paper-day"><span>日盈亏率 <b class="${tone(r.day_return_pct)}">${pct(r.day_return_pct)}</b></span><span>日盈亏 <b class="${tone(r.day_pnl)}">${money(r.day_pnl)}</b></span></span><span class="mw-paper-meta">${esc(portfolioDayNote(r))}</span>`;}
  function portfolioMetrics(r){return `<div><span>日盈亏率</span><b class="${tone(r.day_return_pct)}">${pct(r.day_return_pct)}</b><span class="mw-paper-day-note">${esc(portfolioDayNote(r))}</span></div><div><span>日盈亏（元）</span><b class="${tone(r.day_pnl)}">${money(r.day_pnl)}</b></div><div><span>当前参考资产（元）</span><b>${money(r.nav)}</b></div><div><span>参考累计收益（元）</span><b class="${tone(r.total_pnl)}">${money(r.total_pnl)}</b></div><div><span>参考累计收益率</span><b class="${tone(r.total_return_pct)}">${pct(r.total_return_pct)}</b></div><div><span>账本现金（元）</span><b>${money(r.cash)}</b></div>`;}
  function renderPortfolio(a){
    const accounts=paperAccounts(a);if(a.portfolioMode===undefined&&a.snapshot)a.portfolioMode=accounts.length?'paper':'manual';const paper=a.portfolioMode==='paper';
    q(a,'paper-search-bar').hidden=!paper;
    q(a,'paper-count').textContent=accounts.length;q(a,'paper-portfolios').hidden=!paper;q(a,'portfolio-summary').hidden=paper;q(a,'positions').hidden=paper;q(a,'manual-expand').hidden=paper;
    a.host.querySelectorAll('[data-act="portfolio-mode"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===(paper?'paper':'manual'))));
    q(a,'portfolio-caption').textContent=paper?'自动同步连续模拟账户 · 每5秒读取本地账本，按最后已入账交易日估值。成交与调仓按各策略周期执行，未知价格不按零计算。':'数量与成本为手工记录，不发送委托。缺少有效行情时，市值和盈亏保留未知。';
    if(!paper){renderManualPortfolio(a);return;}
    const host=q(a,'paper-portfolios'),oldScroll=host.scrollTop,focusedId=host.contains(document.activeElement)?document.activeElement.dataset.id:null,filtered=matchingPortfolios(accounts,a.portfolioSearch);
    q(a,'paper-search-count').textContent=`显示 ${filtered.length} / ${accounts.length} 个账户`;
    a.host.querySelector('[data-act="portfolio-search-clear"]').disabled=!a.portfolioSearch;
    host.innerHTML=filtered.length?filtered.map(r=>`<button class="mw-paper-card" data-act="portfolio-detail" data-id="${esc(r.id)}" aria-label="查看组合 ${esc(r.name)}"><span class="mw-paper-heading"><strong>${esc(r.name||'未命名账户')}</strong><small>${esc(paperStatus(r))}</small></span><span class="mw-paper-strategy">${esc(r.strategy_name||[r.industry,r.version].filter(Boolean).join(' · ')||'连续模拟策略')}</span>${rebalanceTiming(r)}<span class="mw-paper-values"><span>参考资产 <b>${money(r.nav)}</b></span><span>收益 <b class="${tone(r.total_pnl)}">${money(r.total_pnl)}</b></span><span class="${tone(r.total_return_pct)}">${pct(r.total_return_pct)}</span></span>${portfolioDaySummary(r)}<span class="mw-paper-meta">持仓 ${esc(r.position_count??0)} 只 · ${paperPreviewTiming(r)?'预览目标':'目标'} ${esc(r.target_count??0)} 只 · ${esc(valuationLabel(r))}</span><span class="mw-paper-meta">行情 ${esc(r.quote_time||r.quote_date||'尚无持仓行情')} · 查看成分与变化 ↗</span>${initializationText(r)?`<span class="mw-paper-note">${esc(initializationText(r))}</span>`:''}${paperPreviewTiming(r)?`<span class="mw-paper-note">${esc(paperPreviewTiming(r))}</span>`:''}${r.next_session_preview?`<span class="mw-paper-note">${esc(previewSummary(r,a.snapshot?.clock?.date||String(a.snapshot?.sampled_at||'').slice(0,10)))}</span>`:''}${r.status_note?`<span class="mw-paper-note">${esc(r.status_note)}</span>`:''}</button>`).join(''):accounts.length?empty('没有匹配的账户','试试账户名称、策略、行业或版本，或清空搜索。'):empty('尚未建立连续模拟账户','在“连续模拟账户”创建策略账户后，会自动出现在这里');
    host.scrollTop=oldScroll;if(focusedId)Array.from(host.querySelectorAll('[data-id]')).find(b=>b.dataset.id===focusedId)?.focus({preventScroll:true});
  }
  const portfolioTabs={holdings:'持仓成分',daily_returns:'每日盈亏',next_targets:'次日预览',targets:'当前正式目标',trades:'成交变化',events:'运行记录',history:'账本资产历史'};
  function openPortfolio(a,id){
    if(!id)return;a.portfolioRequest=(a.portfolioRequest||0)+1;a.portfolioPending=null;a.portfolioDetail=null;a.portfolioError='';a.portfolioTab='holdings';
    dialog(a,'连续模拟组合',`<div class="mw-paper-search mw-paper-picker-search"><label>搜索账户<input type="search" data-mw="portfolio-detail-search" value="${esc(a.portfolioDetailSearch||'')}" placeholder="账户名称 / 策略 / 行业 / 版本" aria-label="搜索详情账户" autocomplete="off"></label><button data-act="portfolio-detail-search-clear" ${a.portfolioDetailSearch?'':'disabled'}>清空</button><span data-mw="portfolio-detail-search-count" role="status" aria-live="polite"></span></div><div class="mw-paper-detail-toolbar"><label>查看账户 <select data-mw="portfolio-select" aria-label="查看连续模拟账户">${paperAccounts(a).map(r=>`<option value="${esc(r.id)}" ${String(r.id)===String(id)?'selected':''}>${esc(r.name)}</option>`).join('')}</select></label><span>每5秒读取本地估值</span></div><div data-mw="portfolio-detail-summary"></div><div class="mw-paper-tabs" role="tablist" aria-label="组合详情">${Object.entries(portfolioTabs).map(([key,label])=>`<button data-act="portfolio-tab" data-tab="${key}" role="tab" aria-selected="${key==='holdings'}">${label}</button>`).join('')}</div><div data-mw="portfolio-detail-content" class="mw-paper-detail-content" role="tabpanel"></div>`);
    a.portfolioId=String(id);q(a,'dialog').classList.add('mw-portfolio-dialog');renderPortfolioPicker(a);renderPortfolioDetail(a);loadPortfolioDetail(a);
  }
  async function loadPortfolioDetail(a){
    const id=a.portfolioId;if(!id||!alive(a)||!q(a,'dialog').open||!q(a,'portfolio-detail-content')||a.portfolioPending?.id===id)return;
    const requestId=++a.portfolioRequest;a.portfolioPending={id,requestId};
    try{const data=await request(a,'/portfolios/'+encodeURIComponent(id)+'?defer_history=true');if(!alive(a)||a.portfolioId!==id||a.portfolioRequest!==requestId||!q(a,'dialog').open)return;a.portfolioDetail=data;a.portfolioError='';renderPortfolioDetail(a);}
    catch(error){if(alive(a)&&a.portfolioId===id&&a.portfolioRequest===requestId&&error.name!=='AbortError'){a.portfolioError='详情更新失败，保留上次记录：'+error.message;renderPortfolioDetail(a);}}
    finally{if(a.portfolioPending?.requestId===requestId)a.portfolioPending=null;}
  }
  function portfolioTable(headers,rows){return `<div class="mw-table-scroll"><table class="mw-table"><thead><tr>${headers.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;}
  function portfolioDailyReturns(detail){const rows=list(detail.daily_returns).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));return '<p class="mw-help">按交易日查看；首日相对账户启动资金，盘中值截至实际估值时刻。缺少完整估值或上一交易日收盘基准时保留待核定。</p>'+(rows.length?portfolioTable(['交易日','日盈亏率','日盈亏（元）','当日资产','基准资产','口径 / 状态','估值时刻'],rows.map(r=>`<tr><td>${esc(r.date)}</td><td class="${tone(r.day_return_pct)}">${pct(r.day_return_pct)}</td><td class="${tone(r.day_pnl)}">${money(r.day_pnl)}</td><td>${money(r.nav)}</td><td>${money(r.baseline_nav)}</td><td class="mw-event-message">${esc(r.note||(r.status==='ACCOUNT_INCEPTION_NOT_FULL_DAY'?'相对账户启动；非完整交易日':r.status==='COMPLETE'?'已核验日终':r.status==='INTRADAY'?'盘中参考，非完整交易日':'待核定'))}</td><td>${esc(r.valuation_at||'—')}</td></tr>`)):empty('暂无每日盈亏记录','完整估值与上一交易日基准就绪后显示，未知不按零计算'));}
  function portfolioStock(r){return `<button data-act="portfolio-stock" data-symbol="${esc(symbol(r))}">${esc(r.name||symbol(r))}</button><br><span class="mw-neutral">${esc(symbol(r))}</span>`;}
  function renderPortfolioDetail(a){
    const host=q(a,'portfolio-detail-content');if(!host||!a.portfolioId)return;const detail=a.portfolioDetail,r=detail||paperAccounts(a).find(x=>String(x.id)===a.portfolioId)||{},scroll=host.scrollTop;
    renderPortfolioPicker(a);
    const gaps=list(r.unknown_symbols),stale=list(r.stale_symbols);
    q(a,'portfolio-detail-summary').innerHTML=`<div class="mw-paper-detail-heading"><strong>${esc(r.strategy_name||r.name||'连续模拟策略')}</strong><span>${esc(paperStatus(r))} · ${esc(valuationLabel(r))}</span></div><div class="mw-paper-timing">${rebalanceTiming(r,true)}</div><div class="mw-paper-metrics mw-account-return-metrics">${portfolioMetrics(r)}</div><div class="mw-paper-timing">持仓估值时间／日期：${esc(r.quote_time||r.quote_date||'尚无持仓行情')} · 策略信号日期：${esc(r.signal_date||'尚未产生')}<br>最近策略检查：${esc(r.last_poll_at||'尚未检查')} · 本地估值读取：${esc(r.sampled_at||a.snapshot?.paper_portfolios?.sampled_at||a.snapshot?.sampled_at||'等待更新')}</div>${initializationText(r)?`<div class="mw-paper-note" data-mw="initialization-note">${esc(initializationText(r))}</div>`:''}${paperPreviewTiming(r)?`<div class="mw-paper-note" data-mw="preview-timing">${esc(paperPreviewTiming(r))}</div>`:''}${r.status_note?`<div class="mw-paper-note">${esc(r.status_note)}</div>`:''}${gaps.length||stale.length?`<div class="mw-paper-warning">${gaps.length?(r.valuation_status==='RECONCILIATION_REQUIRED'?'持仓权益待核验：':'缺少有效行情：')+esc(gaps.join('、'))+'。':''}${stale.length?'使用末次行情：'+esc(stale.join('、'))+'。':''}资产与收益请结合行情时点查看。</div>`:''}${a.portfolioError?`<div class="mw-paper-warning" role="status">${esc(a.portfolioError)}</div>`:''}`;
    a.host.querySelectorAll('[data-act="portfolio-tab"]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.tab===a.portfolioTab)));
    if(!detail){host.innerHTML=empty(a.portfolioError?'暂未读取到组合详情':'正在读取持仓与成交记录',a.portfolioError?'等待下次自动刷新':'仅读取本地账户账本与行情缓存');return;}
    if(a.portfolioTab==='holdings'){
      const rows=list(detail.positions);host.innerHTML=rows.length?portfolioTable(['证券','数量 / 成本价','参考价 / 行情状态','参考市值 / 浮动盈亏','当前 / 目标权重','行情时点 / 来源'],rows.map(p=>`<tr><td>${portfolioStock(p)}</td><td>${num(p.quantity,0)}<br>${num(p.cost_price)}</td><td>${num(p.price)}<br><span class="mw-neutral">${esc(quoteStatusLabel(p))}</span></td><td>${money(p.market_value)}<br><span class="${tone(p.unrealized_pnl)}">${money(p.unrealized_pnl)}</span></td><td>${pct(p.weight_pct)}<br>${pct(p.target_weight_pct)}</td><td>${esc(p.source_time||p.source_date||'未知')}<br><span class="mw-neutral">${esc(portfolioQuoteSource(p))}</span></td></tr>`)):empty('当前账户空仓',list(detail.targets).length?(paperPreviewTiming(detail)?'已有目标预览，尚未生成委托；请在“策略目标”查看成分及执行日期':'已有策略目标，请在“策略目标”查看待成交成分及原因'):'策略尚未产生可执行目标，运行状态和原因见上方');
    }else if(a.portfolioTab==='daily_returns'){
      host.innerHTML=portfolioDailyReturns(detail);
    }else if(a.portfolioTab==='next_targets'){
      host.innerHTML=portfolioNextPreview(detail,a.snapshot?.clock?.date||String(a.snapshot?.sampled_at||'').slice(0,10));
    }else if(a.portfolioTab==='targets'){
      const targets=list(detail.targets),orders=list(detail.pending_orders);
      host.innerHTML=(paperPreviewTiming(detail)?`<p class="mw-paper-note">${esc(paperPreviewTiming(detail))}</p>`:'')+(targets.length?portfolioTable(['目标成分','目标权重','当前权重','当前数量','参考价 / 时点','执行情况'],targets.map(p=>`<tr><td>${portfolioStock(p)}</td><td>${pct(p.target_weight_pct)}</td><td>${pct(p.current_weight_pct)}</td><td>${num(p.quantity,0)}</td><td>${num(p.price)}<br><span class="mw-neutral">${esc(p.source_time||p.source_date||'行情时点未知')} · ${esc(quoteStatusLabel(p))}</span></td><td>${esc(({PREVIEW_ONLY:'仅预览，尚未生成委托',PENDING:'待生成委托',UNCHANGED:'无需调整',SUBMITTED:'已提交委托'})[p.plan_status]||'等待策略检查')}<br>${esc(p.execution_reason||'')}</td></tr>`)):empty('暂无策略目标','等待最新信号通过数据与交易条件检查'))+(orders.length?`<h3>待处理委托</h3>${portfolioTable(['证券','方向','委托 / 已成交数量','状态 / 原因'],orders.map(p=>`<tr><td>${portfolioStock(p)}</td><td>${esc(p.side_label||({BUY:'买入',SELL:'卖出',buy:'买入',sell:'卖出'}[p.side])||'待定')}</td><td>${num(p.quantity,0)}<br>${num(p.filled??p.filled_quantity,0)}</td><td class="mw-event-message">${esc(p.status_label||({OPEN:'等待成交',PARTIAL:'部分成交'}[p.status])||'等待执行')}<br>${esc(p.reason_label||p.message||'等待下次策略检查')}</td></tr>`))}`:'');
    }else if(a.portfolioTab==='trades'){
      const rows=list(detail.recent_trades);host.innerHTML=rows.length?portfolioTable(['实际登记时间 / 模式','证券','买卖','数量','模拟成交价','成交额 / 费用'],rows.map(p=>{const initialized=p.execution_model==='AFTER_CLOSE_SIMULATED_INITIALIZATION';return `<tr><td>${esc(p.recorded_at||p.date||p.timestamp||p.created_at||'—')}${initialized?`<br><span class="mw-neutral">盘后按当日收盘价模拟初始化<br>生效日 ${esc(p.effective_date||p.quote_date||'待核对')}</span>`:''}</td><td>${portfolioStock(p)}</td><td>${esc(p.side_label||({BUY:'买入',SELL:'卖出',buy:'买入',sell:'卖出'}[p.side])||'成交')}</td><td>${num(p.quantity,0)}</td><td>${num(p.price)}${initialized?`<br><span class="mw-neutral">收盘价 ${num(p.close_price)}</span>`:''}</td><td>${money(p.value)}<br>费用 ${money(p.cost)}${initialized?`<br>滑点 ${money(p.slippage_cost)}`:''}</td></tr>`;})):empty('尚无模拟成交','信号目标与真实持仓分开记录；未成交不会计入持仓或收益');
    }else if(a.portfolioTab==='events'){
      const rows=list(detail.events);host.innerHTML=rows.length?portfolioTable(['时间','证券','事件','说明 / 原始记录'],rows.map(p=>`<tr><td>${esc(p.date||p.timestamp||'—')}</td><td>${p.symbol?portfolioStock(p):'—'}</td><td>${esc(p.event_label||'账户事件')}</td><td class="mw-event-message">${esc(p.message_label||p.message||p.note||'暂无说明')}<details><summary>展开原始记录</summary><pre>${esc(JSON.stringify(p.raw_event||p,null,2))}</pre></details></td></tr>`)):empty('暂无运行事件','账户检查和成交变化会保留在这里');
    }else{
      const rows=list(detail.history);host.innerHTML=(detail.history_status==='PENDING'?'<p class="mw-paper-note" role="status">正在补全历史估值；先显示原始账本记录，完成后自动刷新。持仓、目标和运行记录已可查看。</p>':detail.history_status==='ERROR'?`<p class="mw-paper-warning" role="status">${esc(detail.history_error||'历史估值暂未完成，稍后自动重试。')} 当前显示原始账本记录。</p>`:'')+`<p class="mw-help" data-mw="portfolio-history-label">${esc(detail.history_label||'账户历史账本资产；当前参考估值另列，不改写历史')} 鼠标悬停或用方向键查看记录。</p><div class="mw-paper-nav-chart" data-mw="portfolio-nav-chart"></div>`+(rows.length?portfolioTable(['记录时间','总资产（元）','账本现金（元）','估值来源'],rows.slice().reverse().map(p=>`<tr><td>${esc(p.date||p.sampled_at||'—')}</td><td>${money(p.nav)}</td><td>${money(p.cash)}</td><td>${p.kind==='reference'?'行情参考 · '+esc(p.source_time||''):p.nav==null?'无法估值':'原始账本'}</td></tr>`)):empty('尚无资产历史记录','账户开始记录后显示实际账本记录'));renderPortfolioHistory(a,rows);
    }
    host.scrollTop=scroll;
  }
  function renderPortfolioHistory(a,rows){
    const host=q(a,'portfolio-nav-chart'),valid=rows.map((r,index)=>({...r,index,value:number(r.nav)})).filter(r=>r.value!==null);if(!host||!valid.length)return;
    const W=850,H=180,L=74,R=18,T=22,B=150,min=Math.min(...valid.map(r=>r.value)),max=Math.max(...valid.map(r=>r.value)),pad=(max-min||max*.005||1)*.15,lo=min-pad,hi=max+pad,x=i=>L+(W-L-R)*(i/Math.max(1,rows.length-1)),y=v=>B-(B-T)*(v-lo)/(hi-lo);
    const chart=svg('svg',{viewBox:`0 0 ${W} ${H}`,role:'img',tabindex:'0','aria-label':'连续模拟账户历史账本资产，方向键逐条查看'}),tip=document.createElement('div');tip.className='mw-paper-nav-tip';let path='',connected=false;
    rows.forEach((r,i)=>{const value=number(r.nav);if(value===null){connected=false;return;}path+=`${connected?'L':'M'}${x(i)},${y(value)} `;connected=true;});
    for(let i=0;i<3;i++){const value=lo+(hi-lo)*i/2;chart.append(svg('line',{x1:L,x2:W-R,y1:y(value),y2:y(value),stroke:'#e5ecee'}),svg('text',{x:L-7,y:y(value)+4,'text-anchor':'end',fill:'#71838b','font-size':10},num(value)));}
    chart.append(svg('path',{d:path,fill:'none',stroke:'#13796b','stroke-width':2}));valid.forEach(r=>{const point=svg('circle',{cx:x(r.index),cy:y(r.value),r:valid.length===1?4:2,fill:'#13796b'});point.append(svg('title',{},`${r.date||r.sampled_at||'记录'} · 资产 ${num(r.nav)}元 · 现金 ${num(r.cash)}元`));chart.append(point);});
    [0,rows.length-1].forEach((i,j)=>chart.append(svg('text',{x:x(i),y:175,'text-anchor':j?'end':'start',fill:'#71838b','font-size':10},String(rows[i]?.date||rows[i]?.sampled_at||'').replace('T',' ').slice(0,16))));
    let index=valid.length-1;const cursor=svg('circle',{cx:x(valid[index].index),cy:y(valid[index].value),r:5,fill:'#fff',stroke:'#13796b','stroke-width':2});chart.append(cursor);
    const show=i=>{index=clamp(i,0,valid.length-1);const row=valid[index];cursor.setAttribute('cx',x(row.index));cursor.setAttribute('cy',y(row.value));tip.textContent=`${row.date||row.sampled_at||'记录'} · ${row.kind==='reference'?'参考估值':'历史账本资产'} ${num(row.nav)}元 · 账本现金 ${num(row.cash)}元${row.source_time?' · 行情截止 '+row.source_time:''}`;};
    chart.addEventListener('pointermove',event=>{const box=chart.getBoundingClientRect(),position=(event.clientX-box.left)/box.width*W;let nearest=0;valid.forEach((r,i)=>{if(Math.abs(x(r.index)-position)<Math.abs(x(valid[nearest].index)-position))nearest=i;});show(nearest);});chart.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();show(index+(event.key==='ArrowRight'?1:-1));}});host.replaceChildren(chart,tip);show(index);
  }
  function renderAux(a){
    const flow=moduleOf(a.snapshot,'industry_flow'),auction=moduleOf(a.snapshot,'auction'),calendar=moduleOf(a.snapshot,'calendar'),clock=a.snapshot?.clock||{},filter=(a.flowFilter||'').toLocaleLowerCase();
    const flows=rowsOf(flow).filter(r=>[r.name,symbol(r)].join(' ').toLocaleLowerCase().includes(filter)).sort((x,y)=>(number(y.net_amount)??-Infinity)-(number(x.net_amount)??-Infinity));
    q(a,'flow').innerHTML=flows.length?`<div class="mw-source">截至 ${esc(flow.source_date||'日期待提供')} · ${esc(flow.source||'来源待核对')} · 净额单位：亿元 · 按用户登记的行业汇总 · 本地覆盖 ${rowsOf(flow).length} 个板块，显示筛选前30项</div><table class="mw-table"><thead><tr><th>名称 / 代码</th><th>净流入</th><th>当日涨跌</th></tr></thead><tbody>${flows.slice(0,30).map(r=>`<tr><td>${esc(r.name||symbol(r))}<br><span class="mw-neutral">${esc(symbol(r))}</span></td><td class="${tone(r.net_amount)}">${number(r.net_amount)===null?'—':num(Number(r.net_amount)/1e8)}</td><td class="${tone(r.pct_change)}">${pct(r.pct_change)}</td></tr>`).join('')}</tbody></table>`:empty('暂无匹配资金记录',unavailable(flow,'启用日终行业资金后读取已发布数据'));
    const ar=selectedRows(a,'auction')[0],auctionLabels={price:'成交价（元）',vol:'成交量（源单位）',volume:'成交量（股）',amount:'成交额（元）',turnover_rate:'换手率（%）',volume_ratio:'量比',pre_close:'昨收（元）'};
    q(a,'auction').innerHTML=isIndex(a)?empty('指数无个股竞价结果','此项仅适用于可用股票接口'):ar?`<div class="mw-source">${esc(a.selected)} · ${esc(ar.source_date||auction.source_date)} · 开盘竞价结果，不是连续报价</div><table class="mw-table"><tbody>${Object.entries(auctionLabels).filter(([key])=>number(ar[key])!==null).map(([key,label])=>`<tr><td>${label}</td><td>${num(ar[key])}</td></tr>`).join('')}</tbody></table>`:empty(auction.selected===false?'未启用开盘竞价':'暂无焦点股竞价结果',unavailable(auction,'交易日通常9:26以后可查；ETF等不适用证券不会调用此接口'));
    const dates=rowsOf(calendar).filter(r=>r.is_open===true||r.is_open===1).map(r=>r.source_date||r.date).filter(Boolean).sort(),next=dates.find(date=>date>clock.date),history=a.snapshot?.history||{},retention=list(a.snapshot?.retention?.pending_dates);
    q(a,'calendar').innerHTML=`<div class="mw-source"><p>今日 ${esc(clock.date||'待核对')} · ${esc(phaseNames[clock.phase]||clock.phase||'未知')}<br>下个交易日 <strong>${esc(next||'日历暂无未来记录')}</strong><br>日历核验：${clock.calendar_verified?'已核验':'待核对'}</p><p>本地观测 ${esc(history.points??0)} 条 · ${esc(history.first_day||'—')} 至 ${esc(history.last_day||'—')}<br>${a.snapshot?.retention?.policy==='PERMANENT'?'分钟数据长期保留，不自动删除；五日只是图表显示窗口。':'正在读取分钟归档策略。'}<br>归档位置：${esc(a.snapshot?.retention?.storage_path||'待读取')}<br>${esc(a.snapshot?.retention?.historical_minute_chart_policy||'分时点线不能替代完整分钟OHLC研究库。')}</p>${retention.slice(0,3).map(r=>`<p>${esc(r.day)} · ${esc(r.reason||r.status)}</p>`).join('')}</div>`;
    q(a,'aux-summary').textContent=`资金 ${flow.source_date||'待采集'} · 下个交易日 ${next||'待核对'}`;
  }
  async function selectStock(a,code){if(!code)return;a.focusChangedLocally=true;a.selected=code;a.offset=0;a.chipsWindow=null;a.chipsContext=null;if(!minuteSupported(a)){a.mode='daily';a.range='60';}else if(a.mode==='minute_k'&&!candlesSupported(a)){a.mode='minute';a.range='all';}a.windowAnchor=null;a.chartCursorKey=null;a.crosshairVisible=false;a.history=null;a.historyKey=null;a.fiveHistory=null;a.fiveHistoryKey=null;a.fiveHistoryRequest=(a.fiveHistoryRequest||0)+1;a.fiveHistoryLoadingKey=null;a.fiveHistoryAttemptKey=null;a.historyRequest++;a.historyLoadingKey=null;a.historyAttemptKey=null;render(a);loadHistory(a);if(a.mode==='five_day')loadFiveHistory(a);await mutate(a,'/settings',{selected_symbol:code});}
  function dialog(a,title,body){a.portfolioId=null;a.portfolioRequest=(a.portfolioRequest||0)+1;q(a,'dialog').classList.remove('mw-portfolio-dialog');q(a,'dialog-title').textContent=title;q(a,'dialog-body').innerHTML=body;const d=q(a,'dialog');if(!d.open)d.showModal();}
  function searchDialog(a){dialog(a,'查询股票 / ETF / 指数',`<form data-form="search"><div class="mw-form-grid"><label class="wide">名称或证券代码<input data-mw="search-query" name="q" type="search" placeholder="例如：平安银行 / 000001.SZ" autocomplete="off" required></label><label>加入分组<input name="group" data-mw="search-group" value="${esc((a.group.startsWith('paper:')?'':a.group)||'我的自选')}" maxlength="40"></label></div><div class="mw-actions"><button class="mw-primary" type="submit">查询本地证券目录</button></div></form><div class="mw-search-results" data-mw="search-results"></div>`);q(a,'search-query').focus();}
  async function search(a){const input=q(a,'search-query');if(!input)return;const query=input.value.trim(),target=q(a,'search-results');if(query.length<1){target.textContent='输入名称或代码';return;}target.textContent='查询本地证券目录…';try{const data=await request(a,'/search?'+new URLSearchParams({q:query}));if(!alive(a)||q(a,'search-query')?.value.trim()!==query||!target.isConnected)return;const rows=list(data.results||data.rows||data.items||data);target.innerHTML=rows.length?rows.slice(0,50).map(r=>`<div class="mw-search-result"><div><strong>${esc(r.name||symbol(r))}</strong><small>${esc(symbol(r))} · ${esc(r.industry||r.type||'证券')}</small></div><button data-act="add-watch" data-symbol="${esc(symbol(r))}" data-name="${esc(r.name||'')}">加入自选</button></div>`).join(''):empty('没有匹配结果',data.reason||'请尝试完整的证券代码');}catch(error){if(target.isConnected)target.textContent=error.message;}}
  function positionDialog(a,code){code=code||a.selected;const entry=list(a.snapshot?.positions).find(r=>symbol(r)===code)||{};dialog(a,'记录虚拟持仓',`<form data-form="position"><div class="mw-form-grid"><label>证券代码<input name="symbol" value="${esc(code)}" placeholder="000001.SZ" required maxlength="20"></label><label>证券名称<input name="name" value="${esc(entry.name||nameFor(a,code))}" maxlength="80"></label><label>持有数量（股 / 份）<input name="quantity" type="number" min="0.000001" max="1000000000" step="any" value="${esc(entry.quantity??'')}" required></label><label>每股成本（元）<input name="cost_price" type="number" min="0" max="1000000" step="any" value="${esc(entry.cost_price??'')}" required></label></div><p class="mw-help">仅保存观察记录。更新同一证券会替换其记录的数量和成本，不会下单或自动扣减现金。</p><div class="mw-actions"><button class="mw-primary" type="submit">保存持仓记录</button></div></form>`);}
  function settingsDialog(a){
    const s=a.snapshot.settings;
    dialog(a,'采集与虚拟组合设置',`<form data-form="settings"><p>启用后在交易时段通过自己的服务商订阅自选与手工持仓。可在<a href="#data">数据与接口</a>查看同步记录。</p><label>刷新间隔（秒）<input name="seconds" type="number" min="60" max="86400" value="${esc(s.seconds||60)}" required></label><label>手工组合现金（元）<input name="cash" type="number" min="0" step=".01" value="${esc(s.cash||0)}" required></label><button type="submit">保存</button></form>`);
  }
  async function interfacesDialog(a){
    dialog(a,'数据接口目录',`<input data-mw="interface-filter" type="search" placeholder="筛选接口名、用途或分类" aria-label="筛选接口目录" style="width:100%"><p class="mw-help" data-mw="interface-info">读取本地接口目录，不调用供应商…</p><div data-mw="interface-list" class="mw-search-results"></div>`);
    try{const data=await request(a,'/interfaces');if(!alive(a)||!q(a,'interface-list'))return;const base=list(data.interfaces),extras=Object.entries(data.market_watch_extensions||{}).filter(([key])=>!base.some(r=>r.api_name===key)).map(([key,value])=>({api_name:key,label:key,category:'观察模块扩展接口',availability:value.status,last_probe:value.last_probe,description:value.publication_note,data_clock:value.data_frequency,allowed_params:[]}));a.interfaces=base.concat(extras);a.interfaceCounts={base:base.length,extensions:extras.length};renderInterfaces(a);}catch(error){if(q(a,'interface-info'))q(a,'interface-info').textContent=error.message;}
  }
  function renderInterfaces(a){
    const filter=q(a,'interface-filter')?.value.toLocaleLowerCase()||'',all=list(a.interfaces),rows=all.filter(r=>[r.api_name,r.label,r.category,r.permission].join(' ').toLocaleLowerCase().includes(filter));
    q(a,'interface-info').textContent=`基础目录 ${a.interfaceCounts?.base??all.length} 项${a.interfaceCounts?.extensions?' + 扩展 '+a.interfaceCounts.extensions+' 项':''} · 匹配 ${rows.length} 项。目录只读，不据此自动发起请求。`;
    q(a,'interface-list').innerHTML=rows.map(r=>`<details class="mw-interface"><summary><b>${esc(r.label||r.api_name)}</b> <span>${esc(r.api_name)}</span></summary><p>${esc(r.category)} · ${esc(r.permission)} · ${esc(r.last_probe?.status||r.availability||'尚未实测')}</p><p>${esc(r.last_probe?.message||r.last_probe?.reason||r.description||'')}</p><p>参数：${esc(list(r.allowed_params).join('、')||'以官方文档为准')}</p><p>数据时钟：${esc(r.data_clock||'未提供')} · 参数校核：${esc(r.parameter_review||'未提供')}</p></details>`).join('');
  }
  async function handleClick(a,event){const button=event.target.closest('[data-act]');if(button&&a.host.contains(button)){const act=button.dataset.act,code=button.dataset.symbol;event.preventDefault();if(act==='macro-jump'){a.host.querySelector('#mw-global-macro')?.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});return;}if(act.startsWith('news-')){await newsAction(a,act,button);return;}if(act==='portfolio-search-clear'){a.portfolioSearch='';q(a,'portfolio-search').value='';renderPortfolio(a);q(a,'portfolio-search').focus();return;}if(act==='portfolio-detail-search-clear'){a.portfolioDetailSearch='';q(a,'portfolio-detail-search').value='';renderPortfolioPicker(a);q(a,'portfolio-detail-search').focus();return;}if(act==='dialog-close'){a.portfolioId=null;q(a,'dialog').close();return;}if(act==='portfolio-jump'){a.portfolioMode='paper';renderPortfolio(a);a.host.querySelector('.mw-portfolio').scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});a.host.querySelector('[data-act=portfolio-mode][data-mode=paper]').focus({preventScroll:true});return;}if(act==='portfolio-mode'){a.portfolioMode=button.dataset.mode;renderPortfolio(a);return;}if(act==='manual-expand'){openManualPortfolio(a);return;}if(act==='portfolio-detail'){openPortfolio(a,button.dataset.id);return;}if(act==='portfolio-tab'){a.portfolioTab=button.dataset.tab;renderPortfolioDetail(a);return;}if(act==='portfolio-stock'){a.portfolioId=null;q(a,'dialog').close();await selectStock(a,code);return;}if(act==='search'){searchDialog(a);return;}if(act==='settings'){settingsDialog(a);return;}if(act==='interfaces'){await interfacesDialog(a);return;}if(act==='position'){if(!isIndex(a,code||a.selected))positionDialog(a,code);return;}if(act==='chips-reset'||act==='chips-focus'){a.chipsWindow=null;a.chipsDefault=act==='chips-reset'?'all':'focus';renderChips(a);return;}if(act==='chart'){changeChartMode(a,button.dataset.mode);return;}if(act==='zoom-in'||act==='zoom-out'){const view=a.chartView;if(view)zoomChart(a,view.count*(act==='zoom-in'?.6:1.7));return;}if(act==='industry'){a.heatMode='stocks';a.heatIndustry=button.dataset.industry;a.heatFilter=button.dataset.industry;q(a,'heat-mode').value='stocks';q(a,'heat-filter').value=a.heatFilter;renderHeat(a);return;}if(act==='heat-reset'){a.heatIndustry=null;a.heatFilter='';q(a,'heat-filter').value='';renderHeat(a);return;}if(act==='select'){await selectStock(a,code);return;}button.disabled=true;try{if(act==='refresh'){await poll(a);}else if(act==='recover-close'){await recoverClose(a);}else if(act==='toggle'){await mutate(a,'/settings',{enabled:!a.snapshot?.settings?.enabled});}else if(act==='remove-watch'){await mutate(a,'/watchlist/'+encodeURIComponent(code),undefined,'DELETE');}else if(act==='remove-position'){await mutate(a,'/positions/'+encodeURIComponent(code),undefined,'DELETE');}else if(act==='add-watch'){const ok=await mutate(a,'/watchlist',{symbol:code,name:button.dataset.name,group:q(a,'search-group')?.value.trim()||'我的自选'});if(ok){q(a,'dialog').close();await selectStock(a,code);}}}finally{if(button.isConnected)button.disabled=false;}return;}const stock=event.target.closest('[data-symbol]');if(stock&&a.host.contains(stock))await selectStock(a,stock.dataset.symbol);}
  function changeChartMode(a,mode){if((!minuteSupported(a)&&mode!=='daily')||(mode==='minute_k'&&!candlesSupported(a)))return;finishChartDrag(a);a.windowAnchor=null;a.chartCursorKey=null;a.crosshairVisible=false;a.mode=mode;a.offset=0;a.range=mode==='daily'?'60':'all';renderChart(a);if(mode==='five_day')loadFiveHistory(a);}
  function handleChange(a,event){const name=event.target.dataset.mw;if(['news-scope','news-kind','news-date'].includes(name)){loadNewsDesk(a,true);}else if(name==='news-source'){a.newsSource=event.target.value;renderNewsList(a);}else if(name==='portfolio-select'){openPortfolio(a,event.target.value);}else if(name==='auto'){a.auto=event.target.checked;if(a.auto&&!document.hidden)poll(a);schedule(a);renderStatus(a);}else if(name==='period'){if(event.target.value==='daily')changeChartMode(a,'daily');else {a.period=Number(event.target.value);changeChartMode(a,'minute_k');}}else if(name==='group'){a.group=event.target.value;renderWatchlist(a);}else if(name==='range'){a.range=event.target.value;a.offset=0;a.windowAnchor=null;if(a.mode==='five_day'&&a.range!=='all'){const rows=chartRows(a),last=rows.findLastIndex(r=>number(r.close??r.price)!==null);if(last>=0)a.offset=rows.length-last-1;}renderChart(a);}else if(name==='heat-source-mode'){a.heatSource=event.target.value;renderHeat(a);}else if(name==='heat-mode'){a.heatMode=event.target.value;renderHeat(a);}}
  function handleInput(a,event){const name=event.target.dataset.mw;if(name==='portfolio-search'){a.portfolioSearch=event.target.value;q(a,'paper-portfolios').scrollTop=0;renderPortfolio(a);}else if(name==='portfolio-detail-search'){a.portfolioDetailSearch=event.target.value;renderPortfolioPicker(a);}else if(name==='news-search'){a.newsSearch=event.target.value;renderNewsList(a);}else if(name==='pan'){const rows=chartRows(a),count=a.range==='all'?rows.length:Math.min(rows.length,Number(a.range));setChartWindow(a,count,Number(event.target.value));}else if(name==='heat-filter'){a.heatIndustry=null;a.heatFilter=event.target.value;renderHeat(a);}else if(name==='flow-filter'){a.flowFilter=event.target.value;renderAux(a);}else if(name==='interface-filter'){renderInterfaces(a);}else if(name==='search-query'){clearTimeout(a.searchTimer);a.searchTimer=setTimeout(()=>search(a),350);}}
  async function handleSubmit(a,event){const form=event.target.closest('[data-form]');if(!form)return;event.preventDefault();if(form.dataset.form==='search'){await search(a);return;}if(form.dataset.form==='ma'){try{a.maPeriods=parseMaPeriods(q(a,'ma-periods').value);q(a,'ma-periods').value=a.maPeriods.join(',');let stored=true;try{localStorage.setItem(MA_KEY,a.maPeriods.join(','));}catch(_){stored=false;}q(a,'ma-status').textContent=stored?'已保存本机 · 不足窗口留空':'已应用；当前环境无法持久保存';q(a,'ma-status').classList.remove('mw-up');renderChart(a);}catch(error){q(a,'ma-status').textContent=error.message;q(a,'ma-status').classList.add('mw-up');}return;}const values=new FormData(form),submit=form.querySelector('[type=submit]');submit.disabled=true;try{let ok=false;if(form.dataset.form==='position'){const quantity=number(values.get('quantity')),cost=number(values.get('cost_price'));if(quantity===null||quantity<=0||cost===null||cost<0)throw Error('请输入有效数量和成本');ok=await mutate(a,'/positions',{symbol:String(values.get('symbol')).trim().toUpperCase(),name:String(values.get('name')).trim(),quantity,cost_price:cost});}else if(form.dataset.form==='settings'){ok=await mutate(a,'/settings',{seconds:Number(values.get('seconds')),cash:Number(values.get('cash'))});}if(ok&&alive(a))q(a,'dialog').close();}catch(error){showError(a,error);}finally{if(submit.isConnected)submit.disabled=false;}}
  window.WorkbenchMarketWatch={panel,mount,unmount,refresh:()=>active?Promise.all([poll(active),loadNews(active,true)]):Promise.resolve(),priceChart:{draw:drawPriceChart,bind:bindPriceGestures,zoom:zoomChart,setWindow:setChartWindow,finishDrag:finishChartDrag,colors:MA_COLORS},analytics:{parseMaPeriods,movingAverages,aggregateMinutes,fiveDaySlots,minuteConnected,cumulativeActivity}};
})();
