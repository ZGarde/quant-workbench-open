'use strict';
(function providerUI() {
  const datasets = {daily:'股票日线',minutes:'历史一分钟线',trade_calendar:'交易日历',auction:'开盘集合竞价',chips:'每日筹码分布',indices:'指数日线',securities:'证券目录与行业',quotes:'实时分钟报价',flow:'主力资金流',futures:'商品期货日线',options:'期权合约日线',corporate_actions:'分红送转实施记录'};
  const vendors = {'000666':'000666 · 自动选择线路','000666-domestic':'000666 · 优先境内 MCP','000666-history':'000666 · 优先境外历史 MCP',tushare:'Tushare Pro',quantdata:'QuantData',custom:'自定义 Tushare 兼容接口'};
  const hints = {minutes:'stk_mins 逐代码按 21 个自然日分段。东八区原始交易时间，成交量按股、成交额按元。接入分钟数据需有相应权限；CSV 可用标准模板或 ts_code/trade_time/vol 的 Tushare 格式。',trade_calendar:'用交易所代码指定市场，留空读取上海 SSE。包含休市日与上一个交易日。',auction:'stk_auction 记录开盘集合竞价的成交价、成交股数与金额（元）。',chips:'cyq_chips 按成本价保存持仓占比（%），按周分段下载。',corporate_actions:'按除权除息日筛选已实施事件。每股税前现金、送转比例和实际到账日均来自数据源；如适用，请补齐每股面值证据。',daily:'仅导入未复权原始日线。标准 CSV 成交量按股、成交额按元；也识别 Tushare 原始 ts_code/trade_date/vol 表头及手、千元单位。复权因子、涨跌停价及全天停牌标记可选。单日行情覆盖时，缺失的旧字段同时清空。',indices:'指数代码示例 000300.SH。用作回测和账户走势基准。',securities:'证券简称与当前行业分类。留空代码可获取全部当前上市股票，历史行业成员请另行核对。',quotes:'每个代码请求 rt_min 的 1MIN 报价。时间取自交易所数据，成交量为该分钟股数，成交额为元。',flow:'moneyflow_dc 的主力净流入额保存为元。请一并同步证券目录，以便按行业汇总。',futures:'填写带交易所后缀的具体合约。CSV 可补充产业链、上中下游、报价单位。',options:'同步 opt_basic 合约条款及 opt_daily 日线。先下载标的同期行情可填充 spot，用于隐含波动率分析。'};
  const escape = value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const section = (title,inner)=>`<section class="panel"><div class="panel-head"><h2>${escape(title)}</h2></div><div class="panel-body">${inner}</div></section>`;
  const options = map=>Object.entries(map).map(([value,label])=>`<option value="${escape(value)}">${escape(label)}</option>`).join('');
  const date = value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
  const table = (titles,rows)=>`<div class="provider-table"><table><thead><tr>${titles.map(x=>`<th>${escape(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(x=>`<td>${escape(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const forms = (name,body)=>`<form data-provider="${name}">${body}<p class="provider-status" role="status"></p></form>`;
  function quotaMarkup(q) {
    if(!q.configured)return '<p>先保存自己的数据服务商和 Token，再查看当前账户的额度。</p>';
    const a=q.account;
    const number=v=>v==null?'未提供':Number(v).toLocaleString('zh-CN',{maximumFractionDigits:3});
    const routes={abroad:'境外',domestic:'境内',native:'原生'};
    const states={active:'已启用',limited:'已限额',stopped:'已停用',invalid:'凭据失效',unknown:'未知'};
    const body=a?table(['官方账户状态','官方今日已用','查询时剩余','本机估算可用','每日总上限','单接口日上限'],[[states[a.status],number(a.usedToday),number(a.remainingToday),number(q.local_remaining),number(a.quota.daily),number(a.quota.perInterfaceDaily)]])+
      `<p>官方查询时间 ${escape(q.at)}。境外单次计费系数 ${escape(number(a.abroad.charge))}。实际余额以供应商账单为准；其他设备的调用会占用同一账户额度。</p>`:
      `<p>${q.supported?'点击下方按钮向 000666 官方账户接口查询。发起数据请求前也会核查并缓存额度。':'此服务商未接入账户余额接口。页面只显示这台电脑的请求次数，官方额度请到服务商账户查看。'}</p>`;
    const byApi=Object.fromEntries(q.usage.map(v=>[v.api,q.usage.filter(k=>k.api===v.api).reduce((s,x)=>s+x.attempts,0)]));
    const usage=q.usage.length?table(['数据接口','线路','请求次数','有数据','空回包','失败','结果未确认','本机推算接口剩余'],q.usage.map(v=>[v.api,routes[v.route],v.attempts,v.successes,v.empty,v.errors,v.uncertain,a?.quota.perInterfaceDaily==null?'—':number(Math.max(0,a.quota.perInterfaceDaily-byApi[v.api]))])):'<p>今日尚无本机行情请求记录。</p>';
    return body+(q.supported?'<button class="button" data-refresh-quota type="button">查询官方余额</button>':'')+`<h3>本机请求 · ${escape(q.day)}</h3>`+usage;
}
  async function render(ctx){
    const [status,quota]=await Promise.all([ctx.api('/api/provider/status'),ctx.api('/api/provider/quota')]);
    if (!ctx.active()) return;
    const {host}=ctx;
    const p=status.profile;
    const sub=status.subscription;
    host.innerHTML=`<div class="provider-page">
    ${section('数据服务商',forms('config',`<p>选择你已开通的数据服务，保存自己的 Token 后测试连接。</p><div class="form-grid"><label>服务商<select name="kind">${options(vendors)}</select></label><label>API 地址<input name="endpoint" type="url" spellcheck="false" required></label><label>Token<input name="token" type="password" autocomplete="new-password" placeholder="${p.configured?'当前已保存，留空沿用':'粘贴个人 Token'}"></label></div><div class="actions"><button class="button primary" type="submit">保存连接</button><button class="button" type="button" data-action="probe">测试已保存的连接</button><button class="button" type="button" data-action="clear">清除已保存的 Token</button></div><small>${escape(p.storage)}。服务类型和接口权限由你的套餐决定。</small>`))}
    ${section('账户额度与调用记录',`<div data-quota>${quotaMarkup(quota)}</div>`)}
    ${section('行情同步',forms('sync',`<div class="form-grid"><label>数据类别<select name="dataset">${options(datasets)}</select></label><label>证券或合约代码<input name="symbols" placeholder="600000.SH, 000001.SZ"></label><label>开始日期<input type="date" name="start" value="${date(new Date(Date.now()-2*365*86400000))}"></label><label>结束日期<input type="date" name="end" value="${date(new Date())}"></label></div><p data-feed-hint></p><label class="provider-check"><input name="strict_fields" type="checkbox">一并请求停复牌、涨跌停价和复权因子</label><button class="button primary" type="submit">同步到本机</button>`))}
    ${section('全市场历史日线',forms('bulk',`<div class="form-grid"><label>开始日期<input name="start" type="date" value="${date(new Date(Date.now()-2*365*86400000))}" required></label><label>结束日期<input name="end" type="date" value="${date(new Date())}" required></label></div><p>用自己的额度请求交易日历，再按开市日逐日下载全市场原始日线。两个交易年约有 500 个开市日；跨任务复用本机已完成的历史分区，实际请求取决于缺少的交易日。空回包不会计入完成；分区行数以数据商回包为准，未核对历史全市场成分。此模式只获取基础行情。</p><p data-bulk-state role="status"></p><div class="actions"><button class="button primary" data-bulk="start" type="submit">开始新下载</button><button class="button" data-bulk="pause" type="button">暂停</button><button class="button" data-bulk="resume" type="button">继续上次下载</button></div>`))}
    ${section('实时行情订阅',forms('subscription',`<div class="form-grid"><label>订阅代码<input name="symbols" placeholder="600000.SH, 000001.SZ" value="${escape(sub.symbols.join(', '))}"></label><label>刷新间隔（秒）<input type="number" name="seconds" min="60" max="86400" value="${sub.seconds}"></label></div><label class="provider-check"><input name="enabled" type="checkbox" ${sub.enabled?'checked':''}>在本机服务运行时订阅</label><p>北京时间周一至周五盘中按设定间隔获取，含工作日休市日。每轮按代码调用接口，使用自己的额度。</p><div class="actions"><button class="button" type="submit">保存订阅</button><small>${escape(sub.last_status)}</small></div>`))}
    ${section('导入自己的 CSV',forms('import',`<div class="form-grid"><label>数据类别<select name="dataset">${options(datasets)}</select></label><label>UTF-8 CSV 文件<input name="file" type="file" accept=".csv,text/csv" required></label></div><p data-csv-fields></p><p data-csv-hint></p><div class="actions"><button class="button primary" type="submit">导入文件</button><button type="button" data-action="template" class="button">下载空白模板</button></div>`))}
    ${section('本地数据覆盖',table(['类别','记录数','首条','末条'],Object.entries(status.coverage).map(([k,v])=>[datasets[k],v.rows,k==='securities'?'—':v.first??'—',k==='securities'?'—':v.last??'—'])))}
    ${section('最近同步与导入',status.history.length?table(['时间','类别','来源','记录数'],status.history.map(v=>[v.finished.replace('T',' '),datasets[v.kind],v.source,v.rows])):'<p>完成同步或导入后，这里会显示结果。</p>')}
    </div>`;
    const form=n=>host.querySelector(`[data-provider="${n}"]`);
    const config=form('config'),sync=form('sync'),importer=form('import');
    config.elements.kind.value=p.kind;
    function serviceChanged(){
      const kind=config.elements.kind.value;
      config.elements.endpoint.value=kind===p.kind?p.endpoint:status.presets[kind];
      config.elements.endpoint.readOnly=kind!=='custom';
      config.elements.token.value='';
      config.elements.token.placeholder=p.configured&&kind===p.kind?'当前已保存，留空沿用':'粘贴个人 Token';
    }
    serviceChanged();
    config.elements.kind.onchange=serviceChanged;
    function selectFeed(){
      const key=sync.elements.dataset.value;
      sync.querySelector('[data-feed-hint]').textContent=hints[key];
      for(const name of ['start','end']) sync.elements[name].closest('label').hidden=['quotes','securities'].includes(key);
      sync.elements.strict_fields.closest('label').hidden=key!=='daily';
      sync.elements.symbols.required=!['securities','trade_calendar'].includes(key);
    }
    sync.elements.dataset.onchange=selectFeed;
    selectFeed();
    function csvFields(){
      const key=importer.elements.dataset.value;
      importer.querySelector('[data-csv-fields]').textContent='必填列　'+status.required[key].join('、');
      importer.querySelector('[data-csv-hint]').textContent=hints[key];
    }
    importer.elements.dataset.onchange=csvFields;
    csvFields();
    importer.querySelector('[data-action="template"]').onclick=()=>{
      const key=importer.elements.dataset.value;
      const url=URL.createObjectURL(new Blob(['\uFEFF'+status.columns[key].join(',')+'\r\n'],{type:'text/csv;charset=utf-8'}));
      const a=document.createElement('a');a.href=url;a.download=key+'-template.csv';a.click();
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    };
    const post=(path,data)=>ctx.api('/api/provider/'+path,{method:'POST',body:JSON.stringify(data),timeout:600000});
    const quotaBox=host.querySelector('[data-quota]');
    quotaBox.onclick=async e=>{
      const b=e.target.closest('[data-refresh-quota]');if(!b)return;
      b.disabled=true;
      try{const value=await post('quota',{});if(ctx.active())quotaBox.innerHTML=quotaMarkup(value);}
      catch(error){if(ctx.active())ctx.notify(error.message);}
      finally{b.disabled=false;}
    };
    async function run(f,fn,refresh=true) {
      const out=f.querySelector('.provider-status'),buttons=[...f.querySelectorAll('button')];
      if(buttons.some(b=>b.disabled))return;
      buttons.forEach(b=>b.disabled=true);out.textContent='正在处理…';
      try {
        const msg=await fn();
        if(ctx.active()){out.textContent=msg;ctx.notify(msg);if(refresh)await ctx.refresh();}
      } catch(e){if(ctx.active())out.textContent=e.message;}
      finally{buttons.forEach(b=>b.disabled=false);}
    }
    config.onsubmit=e=>{e.preventDefault();run(config,async()=>{
      await post('config',{kind:config.elements.kind.value,endpoint:config.elements.endpoint.value,token:config.elements.token.value});
      config.elements.token.value='';return '数据服务配置已保存。';
    });};
    config.querySelector('[data-action="probe"]').onclick=()=>run(config,async()=>{
      const result=await post('probe',{});return `已连通交易日历接口，返回 ${result.rows} 条记录。`;
    },false);
    config.querySelector('[data-action="clear"]').onclick=()=>run(config,async()=>{
      await post('config',{kind:p.kind,endpoint:p.endpoint,clear:true});return '已清除凭据。';
    });
    sync.onsubmit=e=>{e.preventDefault();run(sync,async()=>{
      const f=sync.elements;
      const result=await post('sync',{dataset:f.dataset.value,symbols:f.symbols.value,start:f.start.value,end:f.end.value,strict_fields:f.strict_fields.checked});
      return `收到 ${result.rows} 条${datasets[result.dataset]}，新增 ${result.inserted}，更新 ${result.updated}，相同 ${result.unchanged}。${result.notice||''}`;
    });};
    importer.onsubmit=e=>{e.preventDefault();run(importer,async()=>{
      const file=importer.elements.file.files[0];
      if(file.size>64*1024*1024)throw Error('请按年份拆分为每个 64 MiB 以内的文件。');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const result=await post('import',{dataset:importer.elements.dataset.value,text});
      return `已导入 ${result.rows} 条${datasets[result.dataset]}，新增 ${result.inserted}，更新 ${result.updated}，相同 ${result.unchanged}。${result.notice||''}`;
    });};
    const scheduler=form('subscription');
    scheduler.onsubmit=e=>{e.preventDefault();run(scheduler,async()=>{
      const r=await post('subscription',{symbols:scheduler.elements.symbols.value,seconds:Number(scheduler.elements.seconds.value),enabled:scheduler.elements.enabled.checked});
      return r.enabled?'已开启实时行情订阅。':'已关闭实时行情订阅。';
    });};
    const bulkForm=form('bulk');
    const progress=bulkForm.querySelector('[data-bulk-state]');
    let timer;
    function show(r) {
      const state={idle:'尚无任务',running:'下载中',pausing:'等待本次请求后暂停',paused:'已暂停',failed:'下载中断',complete:'已完成'};
      progress.textContent=r.stage==='idle'?state.idle:`${state[r.stage]}　${r.start} 至 ${r.end} · ${r.done}/${r.total} 个开市日 · 累计 ${r.received} 条 · 本机复用 ${r.reused||0} 天 · ${r.message}`;
      for(const [name,visible] of Object.entries({start:!['running','pausing'].includes(r.stage),pause:r.stage==='running',resume:['paused','failed'].includes(r.stage)}))
        bulkForm.querySelector(`[data-bulk="${name}"]`).hidden=!visible;
      if(timer)clearTimeout(timer);
      if(['running','pausing'].includes(r.stage)&&ctx.active())timer=setTimeout(read,3000);
    }
    async function read() {try{const r=await ctx.api('/api/provider/bulk');if(ctx.active())show(r);}
      catch(e){if(ctx.active()){progress.textContent=e.message;timer=setTimeout(read,6000);}}}
    async function action(name) {
      const f=bulkForm.elements;
      await run(bulkForm,async()=>{const r=await post('bulk',{action:name,start:f.start.value,end:f.end.value});
        if(ctx.active())show(r);
        return name==='pause'?'下载已暂停。':name==='resume'?'继续上次进度。':'已开始全市场历史日线下载。';},false);
    }
    bulkForm.onsubmit=e=>{e.preventDefault();action('start');};
    for(const name of ['pause','resume'])bulkForm.querySelector(`[data-bulk="${name}"]`).onclick=()=>action(name);
    await read();
    return ()=>clearTimeout(timer);
  }
  window.DesktopModules.data=render;
})();
