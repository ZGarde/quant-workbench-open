"use strict";
(() => {
  const modules = window.DesktopModules ||= {};
  const base = "/api/research/";
  const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const fmt = v => v == null ? "—" : Number(v).toLocaleString("zh-CN",{maximumFractionDigits:2});
  const pct = v => v == null ? "—" : fmt(v*100)+"%";
  const post = (ctx,route,data) => ctx.api(base+route,{method:"POST",body:JSON.stringify(data),timeout:600000});
  const panel = (title,body) => `<section class="panel"><div class="panel-head"><h2>${esc(title)}</h2></div><div class="panel-body">${body}</div></section>`;
  const header = (title,text) => `<div class="page-heading"><div><h1>${esc(title)}</h1><p class="subtitle">${esc(text)}</p></div></div>`;
  const minor = msg => `<p class="notice">${esc(msg)}</p>`;
  const formValues = f => Object.fromEntries(new FormData(f));
  const number = (k,l,v,min,max,step) => `<label>${l}<input name="${k}" type="number" min="${min}" max="${max}" step="${step}" value="${v}"></label>`;
  const button = (text,type="button") => `<button class="button primary" type="${type}">${esc(text)}</button>`;
  const option = (v,l) => `<option value="${esc(v)}">${esc(l)}</option>`;
  const table = (head,rows) => rows.length ? '<div class="table-wrap"><table class="data-table"><thead><tr>'+head.map(v=>`<th>${esc(v)}</th>`).join("")+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(cell=>`<td>${esc(cell??"—")}</td>`).join("")+'</tr>').join("")+"</tbody></table></div>" : '<p class="empty">暂无记录</p>';
  const localTime = v => v ? new Date(v).toLocaleString("zh-CN") : "—";
  const hint = err => minor(err.message || err);
  const fillType = {BUY:"买入",SELL:"卖出"};
  const statusNames = {active:"监测中",paused:"暂停",attention:"需要处理",deleted:"已删除"};

  function configForm(rules,coverage,paper) {
    const picks = rules.filter(r=>!r.error).map(r=>option(r.id,r.name+(r.timeframe==="minute"?" · 分钟":" · 日线"))).join("");
    const dates = paper
      ? '<label>账户名称<input name="name" placeholder="例如：我的趋势账户" maxlength="100"></label><label>运行方式<select name="paper_mode"><option value="observed_open">开盘时段观测（09:30–09:35）</option><option value="daily_replay">新增日线收盘后模拟</option></select></label>'
      : `<label>开始日期<input name="start" type="date" value="${esc(coverage.first)}" required></label><label>结束日期<input name="end" type="date" value="${esc(coverage.last)}" required></label>`;
    return `<form class="research-run"><div class="form-grid"><label>策略<select name="strategy_id" required>${picks}</select></label>${dates}
      ${number("initial_cash","初始本金（元）",100000,1,1e12,.01)}
      <label>成交口径<select name="execution_mode"><option value="ohlc">日线简化模拟</option><option value="strict">严格模拟（需涨跌停与停牌数据）</option></select></label></div>
      <details class="research-costs"><summary>佣金、滑点与交易费用</summary><div class="form-grid">
      ${number("commission_bps","佣金（万分之）",3,0,500,.01)}${number("minimum_commission","每笔最低佣金（元）",5,0,10000,.01)}
      ${number("slippage_bps","单边滑点（万分之）",5,0,499,.01)}${number("stamp_bps","卖出印花税（万分之，留空按历史费率）","",0,500,.01)}
      ${number("transfer_bps","过户费（万分之，留空按历史费率）","",0,500,.01)}
      ${number("daily_participation_pct","成交额参与上限（%）",.5,.000001,100,.000001)}</div></details>
      <p class="small muted">沪深主板，收盘选股、次日开盘模拟、100 股整手、T+1。日线简化模式使用原始价格，缺少涨跌停、分红送转或停牌资料会影响结果。</p>
      <div class="actions">${button(paper?"创建模拟账户":"运行回测","submit")}<a class="button" href="#codex">用自然语言开发策略</a></div><div role="status" class="research-feedback"></div></form>`;
  }

  function metrics(items) {
    return '<div class="metric-grid paper-account-metrics">'+items.map(([l,v])=>`<div class="metric"><div class="metric-label">${esc(l)}</div><div class="metric-value">${esc(v)}</div></div>`).join("")+"</div>";
  }

  function result(row) {
    const s = row.summary || {}, daily = row.daily || [], trades = row.trades || [], hold = row.holdings || [];
    const dates=[...new Set(daily.map(r=>r.date))].reverse();
    return `<article class="research-result"><div class="panel-head"><h2>${esc(row.name)}</h2><small>${esc(s.first_session||row.start)} 至 ${esc(s.last_session||row.end||row.start)}</small></div>
      ${metrics([["期末净值（元）",fmt(s.end_nav)],["区间收益",pct(s.net_return??s.return_net)],["最大回撤",pct(s.max_drawdown)],["累计费用（元）",fmt(s.cost_cny)],["模拟成交",fmt(s.trade_count)]])}
      ${row.error?minor(row.error):""}${minor(row.assumptions||"")}
      ${row.paper_mode?panel("账户监测",minor((({observed_open:"交易时段观测 · 仅使用窗口内的新鲜报价；错过不补单。",daily_replay:"日线收盘后回放 · 开盘成交价是历史模拟。",observed_minute:"实时分钟观测 · 错过的时点不补成交。",minute_replay:"新增分钟历史回放 · 成交均为回放模拟。"})[row.paper_mode])+(row.monitor_note||""))+
        table(["观测时间","开盘模拟成交","当时估值"],(row.open_receipts||[]).map(p=>[localTime(p.captured_at),p.fills.length,fmt(p.mark.nav)]))+
        table(["观测时间","证券","方向","股数","观测参考价","模拟价"],(row.open_receipts||[]).flatMap(p=>p.fills.map(t=>[localTime(p.captured_at),t.symbol,fillType[t.side],t.quantity,fmt(t.raw_reference),fmt(t.price)])))):""}
      ${panel("账户净值",window.researchNetAssetChart(daily))}
      ${panel("每日持仓与模拟成交",`<label>交易日 <select data-day>${dates.map(d=>option(d,d)).join("")}</select></label><div data-details></div>`)}
      ${panel("年度表现",table(["年度","收益","交易日","路径完整"],(row.annual||[]).map(a=>[a.year,pct(a.path_qualified?a.return_net:null),a.sessions,a.path_qualified?"是":"否"])))}
      <details class="research-provenance"><summary>成交、拦截事件与复现信息</summary>
      ${table(["决策日期","模拟成交日期","证券","方向","股数","模拟价格","费用"],trades.map(t=>[t.signal_asof||t.decision_date,t.fill_asof||t.date,t.symbol,fillType[t.side],t.quantity,fmt(t.price),fmt(t.cost)]))}
      ${table(["日期","证券","执行事件","原因"],(row.events||[]).map(e=>[e.date,e.symbol,e.event,e.reason]))}
      <pre>${esc(JSON.stringify({strategy:row.strategy,config:row.config,strategy_sha256:row.strategy_sha256,code_sha256:row.code_sha256,data_sha256:row.data_sha256},null,2))}</pre></details></article>`;
  }
  function mountResult(host,row) {
    host.innerHTML=result(row);
    const picker=host.querySelector("[data-day]"), target=host.querySelector("[data-details]");
    function details() {
      const d=picker.value, nav=row.daily.find(r=>r.date===d);
      const ranked=(row.attribution||[]).filter(x=>x.date===d&&x.pnl!=null).sort((a,b)=>b.pnl-a.pnl);
      const ranking=(label,items)=>'<div><h3>'+label+'</h3>'+table(["证券","当日净贡献（元）"],items.map(x=>[x.symbol,fmt(x.pnl)]))+'</div>';
      target.innerHTML=(nav?metrics([["现金",fmt(nav.cash)],["股票仓位",pct(nav.stock_exposure)],["当日收益",pct(nav.return_net)]]):"")+
        '<div class="research-ranks">'+ranking('当日盈利',ranked.filter(r=>r.pnl>0))+ranking('当日亏损',ranked.filter(r=>r.pnl<0).reverse())+'</div>'+
        table(["持仓证券","持股数","收盘价","持仓市值","组合权重"],row.holdings.filter(h=>h.date===d).map(h=>[h.symbol,h.shares,fmt(h.raw_close),fmt(h.investment_value),pct(h.weight)]))+
        table(["方向","证券","股数","成交价","佣金","印花税","过户费"],row.trades.filter(t=>t.date===d).map(t=>[fillType[t.side],t.symbol,t.quantity,fmt(t.price),fmt(t.fees.commission),fmt(t.fees.stamp_tax),fmt(t.fees.transfer_fee)]));
    }
    picker.onchange=details;details();
  }

  async function setup(ctx,paper) {
    const [rules,coverage,papers]=await Promise.all([ctx.api(base+"strategies"),ctx.api(base+"coverage"),paper?ctx.api(base+"paper?include_deleted=true"):[]]);
    if(!ctx.active())return;
    const title=paper?"连续模拟账户":"策略与回测";
    ctx.host.innerHTML=header(title,paper?"创建账户后固定策略和费用。可选择在开盘时段记录模拟成交，或按新增日线进行收盘后回放。":"选择策略、回测区间和成交费用，查看本地交易明细与净值曲线。")+
      (paper?panel("账户目录",'<div data-papers></div>'):"")+
      panel(paper?"新建账户":"运行策略",(!coverage.rows&&!coverage.minutes?.rows?minor("尚无日线。请在「数据与接口」连接服务商或导入自己的数据。"):"")+configForm(rules,coverage,paper))+
      '<div data-result></div>';
    const f=ctx.host.querySelector("form.research-run"),feedback=f.querySelector(".research-feedback"), output=ctx.host.querySelector("[data-result]");
    if(paper){
      const pick=f.elements.strategy_id;
      const mode=()=>{
        const minute=rules.find(r=>r.id===pick.value)?.timeframe==="minute",target=f.elements.paper_mode;
        target.innerHTML=(minute?[["observed_minute","实时分钟观测（错过不补成交）"],["minute_replay","新增分钟历史回放"]]:
                                 [["observed_open","开盘时段观测（09:30–09:35）"],["daily_replay","新增日线收盘后模拟"]]).map(([v,l])=>option(v,l)).join("");
        f.elements.daily_participation_pct.closest("label").firstChild.nodeValue=minute?"每分钟成交量参与上限（%）":"成交额参与上限（%）";
        if(minute)f.querySelector(".small.muted").textContent="实时模式只在软件运行时记录刚完成的分钟线，迟到补数仅用于选择了历史回放的账户。";
      };pick.onchange=mode;mode();
    }else{
      const pick=f.elements.strategy_id;
      const dates=()=>{
        const rule=rules.find(r=>r.id===pick.value),minute=rule?.timeframe==="minute",cover=minute?coverage.minutes:coverage;
        f.elements.start.value=cover?.first||"";f.elements.end.value=cover?.last||"";
        f.elements.daily_participation_pct.closest("label").firstChild.nodeValue=minute?"每分钟成交量参与上限（%）":"成交额参与上限（%）";
        f.querySelector(".small.muted").textContent=minute?"收盘后的分钟数据才进入策略。使用后续连续分钟的高低价、已观察成交量和费用模拟，遵守沪深主板 T+1。":"沪深主板，收盘选股、次日开盘模拟、100 股整手、T+1。日线简化模式以原始日线成交，数据缺口会影响结果。";
      };pick.onchange=dates;dates();
    }
    let selected=null;
    async function directory(items) {
      const el=ctx.host.querySelector("[data-papers]");
      if(!items.length){el.innerHTML=minor("尚未创建模拟账户。");return;}
      el.innerHTML='<div class="actions"><select aria-label="模拟账户">'+items.map(a=>option(a.id,a.name+" · "+(statusNames[a.status]||a.status))).join("")+'</select><button class="button" data-open>查看账本</button><button class="button" data-sync>立即检查行情</button><button class="button" data-pause>暂停 / 恢复</button><button class="button" data-delete>移至回收站 / 还原</button></div><div data-error role="status"></div>';
      const pick=el.querySelector("select");
      if(selected&&items.some(r=>r.id===selected))pick.value=selected;
      async function action(kind) {
        const id=pick.value;selected=id;
        try{
          let row;
          if(kind==="sync")row=await post(ctx,"paper/"+id+"/sync",{});
          else if(kind==="trash"){const current=await ctx.api(base+"paper/"+id);row=await post(ctx,"paper/"+id+"/status",{status:current.status==="deleted"?"paused":"deleted"});}
          else if(kind==="pause"){const current=await ctx.api(base+"paper/"+id);row=await post(ctx,"paper/"+id+"/status",{status:current.status==="paused"?"active":"paused"});}
          else row=await ctx.api(base+"paper/"+id);
          if(!ctx.active())return;
          pick.selectedOptions[0].textContent=row.name+" · "+(statusNames[row.status]||row.status);
          el.querySelector("[data-pause]").disabled=el.querySelector("[data-sync]").disabled=row.status==="deleted";
          mountResult(output,row);
        }catch(e){el.querySelector("[data-error]").innerHTML=hint(e);}
      }
      el.querySelector("[data-open]").onclick=()=>action("open");
      pick.onchange=()=>action("open");
      el.querySelector("[data-sync]").onclick=()=>action("sync");
      el.querySelector("[data-pause]").onclick=()=>action("pause");
      el.querySelector("[data-delete]").onclick=()=>action("trash");
      await action("open");
    }
    if(paper)await directory(papers);
    f.onsubmit=async e=>{
      e.preventDefault();f.querySelector('[type="submit"]').disabled=true;feedback.textContent=paper?"正在创建账户…":"正在计算回测…";
      try{const data=await post(ctx,paper?"paper":"backtests",formValues(f));if(!ctx.active())return;
        feedback.textContent=paper?"已创建账户":"报告已保存至报告中心";
        if(paper){selected=data.id;await directory(await ctx.api(base+"paper?include_deleted=true"));}else mountResult(output,data);
      }catch(e){feedback.innerHTML=hint(e);}finally{f.querySelector('[type="submit"]').disabled=false;}
    };
  }
  modules.backtests=ctx=>setup(ctx,false);
  modules.paper=ctx=>setup(ctx,true);

  modules.reports=async ctx=>{
    const [items,library]=await Promise.all(["reports","library"].map(k=>ctx.api(base+k)));
    if(!ctx.active())return;
    const link=(text,attr,blank=false)=>`<a class="button" ${attr} ${blank?'target="_blank" rel="noopener"':''}>${text}</a>`;
    const libraryLinks=rows=>rows.length?rows.map(r=>{
      const href=base+"library/"+r.kind+"/"+encodeURIComponent(r.id)+(r.index!=null?"?index="+r.index:"");
      return `<div class="research-doc-row"><a href="${esc(href)}" target="_blank" rel="noopener">${esc(r.title)}</a><small>${r.kind==="note"?"研究笔记":"开发交付"} · ${esc(localTime(r.created_at))}</small></div>`;
    }).join(""):minor("尚无独立研究笔记或已登记的开发报告。");
    ctx.host.innerHTML=header("报告中心","查看本机回测与研究资料，可在独立窗口打开报告或导出到本地。")+
      panel("已归档回测",items.length?`<div class="actions"><select aria-label="报告">${items.map(r=>option(r.id,r.name+" · "+localTime(r.created_at))).join("")}</select>${link("新窗口打开","data-open-report",true)}${link("保存离线 HTML","data-save-report")}${link("下载逐笔 CSV","data-trades")}${link("下载完整 JSON","data-download")}</div>`:minor("暂无回测报告，完成一次回测后会在这里显示。"))+
      panel("研究资料",'<div data-library>'+libraryLinks(library)+'</div><details class="research-costs"><summary>新建研究笔记</summary><form data-note><div class="form-grid"><label>标题<input name="title" maxlength="160" required></label><label class="wide">内容<textarea name="text" rows="5" required></textarea></label></div><button type="submit" class="button primary">保存笔记</button><p role="status"></p></form></details>')+
      '<div data-result></div>';
    const note=ctx.host.querySelector("[data-note]");
    note.onsubmit=async e=>{e.preventDefault();const btn=note.querySelector("button"),feedback=note.querySelector('[role="status"]');btn.disabled=true;
      try{await post(ctx,"notes",formValues(note));const docs=await ctx.api(base+"library");if(!ctx.active())return;
        ctx.host.querySelector("[data-library]").innerHTML=libraryLinks(docs);note.reset();feedback.textContent="笔记已保存";
      }catch(err){feedback.textContent=err.message;}finally{btn.disabled=false;}};
    if(!items.length)return;
    const picker=ctx.host.querySelector("select"),dest=ctx.host.querySelector("[data-result]");
    async function read(){const chosen=picker.value,url=base+"reports/"+chosen;
      for(const [selector,suffix] of [["[data-download]","/download"],["[data-trades]","/trades.csv"],["[data-save-report]","/html?download=true"],["[data-open-report]","/html"]])ctx.host.querySelector(selector).href=url+suffix;
      try{const row=await ctx.api(url);if(ctx.active()&&picker.value===chosen)mountResult(dest,row);}catch(e){dest.innerHTML=hint(e);}}
    picker.onchange=read;await read();
  };

  modules["account-comparison"]=async ctx=>{
    const [accounts,reports,indices]=await Promise.all(["paper","reports","indices"].map(k=>ctx.api(base+k)));
    if(!ctx.active())return;
    const choices=[...accounts.map(a=>["paper/"+a.id,a.name+" · 模拟"]),...reports.map(a=>["backtest/"+a.id,a.name+" · "+localTime(a.created_at)]),...indices.map(s=>["index/"+s,s+" · 指数"])];
    const selKey="alpha-public-compare";
    let saved=[];try{saved=JSON.parse(localStorage.getItem(selKey)||"[]");}catch(_){}
    if(!saved.length)saved=choices.slice(0,2).map(r=>r[0]);
    ctx.host.innerHTML=header("账户走势对比","按共同交易日比较模拟账户、历史回测与已导入指数。")+
      panel("比较对象",choices.length?`<div class="research-picks">${choices.map(([k,l])=>`<label><input type="checkbox" value="${esc(k)}" ${saved.includes(k)?"checked":""}>${esc(l)}</label>`).join("")}</div><div class="form-grid"><label>起始日期<input type="date" data-start></label><label>结束日期<input type="date" data-end></label><label>年份<select data-year><option value="">全部年份</option></select></label><label>比较口径<select data-mode><option value="interval">共同起始日归零</option><option value="cumulative">各账户自成立累计</option></select></label></div>`:minor("创建模拟账户、运行一次回测或导入指数日线即可开始对比。"))+
      '<div data-summary></div><div data-chart class="research-compare"></div><div data-day-summary></div><div data-readings></div>';
    if(!choices.length)return;
    const root=ctx.host, start=root.querySelector("[data-start]"),end=root.querySelector("[data-end]"),year=root.querySelector("[data-year]"),mode=root.querySelector("[data-mode]");
    const colors=["#235e7e","#af551d","#376c46","#86509c","#a43a53","#267e80","#786719"];
    let lines=[],rev=0;
    function draw(){
      const chart=root.querySelector("[data-chart]"),summary=root.querySelector("[data-summary]"),details=root.querySelector("[data-readings]");
      const data=lines.map((line,i)=>({...line,color:colors[i%colors.length],unit:"%",points:line.points.map(p=>({date:p.date,value:mode.value==="interval"?p.value:(p.value!=null&&(line.initial_cash||line.points.find(x=>x.value>0)?.value)>0?(p.value/(line.initial_cash||line.points.find(x=>x.value>0).value)-1)*100:null)}))}));
      if(!data.length||!start.value||!end.value||end.value<start.value){window.disposeResearchComparison?.(chart);summary.innerHTML=minor("请选择比较对象及有效日期区间。");details.innerHTML="";root.querySelector("[data-day-summary]").innerHTML="";return;}
      const plotted=window.researchComparisonPlot(chart,data,start.value,end.value,mode.value);
      summary.innerHTML='<div class="research-legend">'+data.map(d=>`<span><i style="background:${d.color}"></i>${esc(d.name)}</span>`).join("")+'</div>'+minor(plotted.base?"共同起始日 "+plotted.base:mode.value==="interval"?"所选日期没有共同有效净值。":"累计模式，账户从初始本金计算，指数从其首个可用收盘价计算。");
      const dayHost=root.querySelector("[data-day-summary]");
      const ds=plotted.rows.map(r=>new Date(r.day*86400000).toISOString().slice(0,10)).reverse();
      if(ds.length){
        dayHost.innerHTML=panel("每日账户明细",'<label>交易日 <select data-comp-date>'+ds.map(d=>option(d,d)).join("")+'</select></label><div data-account-details></div>');
        const picker=dayHost.querySelector("select"),detail=dayHost.querySelector("[data-account-details]");
        const refreshDay=async()=>{
          const day=picker.value,parts=await ctx.api(base+"comparison/day?ids="+encodeURIComponent(lines.map(l=>l.key).join(","))+"&day="+day);
          if(!ctx.active()||!picker.isConnected||day!==picker.value)return;
          detail.innerHTML=parts.map(item=>{
            const winners=item.attribution.filter(r=>r.pnl>0).sort((a,b)=>b.pnl-a.pnl);
            const losers=item.attribution.filter(r=>r.pnl<0).sort((a,b)=>a.pnl-b.pnl);
            return '<h3>'+esc(item.name)+'</h3>'+metrics([["当日收益",pct(item.day.return_net)],["净值",fmt(item.day.nav)],["现金",fmt(item.day.cash)],["持仓只数",fmt(item.day.positions)]])+
              '<div class="research-ranks"><div><h4>当日盈利</h4>'+table(["证券","净贡献（元）"],winners.map(r=>[r.symbol,fmt(r.pnl)]))+'</div><div><h4>当日亏损</h4>'+table(["证券","净贡献（元）"],losers.map(r=>[r.symbol,fmt(r.pnl)]))+'</div></div>'+
              table(["方向","证券","股数","模拟价","费用"],item.trades.map(t=>[fillType[t.side],t.symbol,t.quantity,fmt(t.price),fmt(t.cost)]));
          }).join("")||minor("当日没有所选账户的账本记录。");
        };
        picker.onchange=()=>refreshDay().catch(e=>detail.innerHTML=hint(e));picker.onchange();
      }else dayHost.innerHTML="";
      details.innerHTML=panel("逐日读数",table(["交易日",...data.map(d=>d.name)],plotted.rows.slice().reverse().map(r=>[new Date(r.day*86400000).toISOString().slice(0,10),...data.map((_,i)=>r["line"+i]==null?"—":fmt(r["line"+i])+"%")])));
    }
    async function select(){
      const seq=++rev, ids=[...root.querySelectorAll(".research-picks input:checked")].map(el=>el.value);
      try{localStorage.setItem(selKey,JSON.stringify(ids));}catch(_){}
      const data=await ctx.api(base+"comparison?ids="+encodeURIComponent(ids.join(",")));if(!ctx.active()||seq!==rev)return;lines=data;
      const dates=[...new Set(lines.flatMap(l=>l.points.map(p=>p.date)))].sort();
      start.value=dates[0]||"";end.value=dates.at(-1)||"";
      year.innerHTML='<option value="">全部年份</option>'+[...new Set(dates.map(d=>d.slice(0,4)))].map(y=>option(y,y)).join("");
      year.onchange=()=>{const relevant=dates.filter(d=>d.startsWith(year.value));start.value=relevant[0]||"";end.value=relevant.at(-1)||"";draw();};
      draw();
    }
    root.querySelectorAll(".research-picks input").forEach(el=>el.onchange=()=>select().catch(e=>ctx.notify(e.message)));
    start.onchange=end.onchange=mode.onchange=draw;
    await select();
  };
})();
