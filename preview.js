"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const rules = globalThis.PreviewRules;
  const engine = globalThis.PreviewEngine;
  if (!rules || !engine) {
    $("feedback").textContent = "试玩文件未加载完整。请将页面与同目录的 JS 文件放在一起，再重新打开。";
    $("run").disabled = $("parse").disabled = true;
    return;
  }
  const example = $("idea").value;
  const money = new Intl.NumberFormat("zh-CN", {maximumFractionDigits:2,minimumFractionDigits:2});
  const integer = new Intl.NumberFormat("zh-CN",{maximumFractionDigits:0});
  const pct = value => value.toFixed(2) + "%";
  const fields = {cash:"初始资金",lookback:"回看交易日",topN:"持股只数",intervalWeeks:"调仓间隔（周）"};
  const colors = ["#165c46","#b27636","#667d91"];
  const versions = [];
  const storeKey = "quant-workbench-open.runs.v1";
  const costLabels = {commissionBps:"双边佣金（万分之）",minCommission:"单笔最低佣金（元）",transferBps:"双边过户费（万分之）",stampBps:"卖出印花税（万分之）",slippageBps:"滑点（万分之）"};
  const inputs = Array.from(document.querySelectorAll("[data-cost]"));
  let selected = 0, draft = null, draftFrom = "", editBase = rules.defaults, skips = false;
  let sample = {config:rules.defaults, costs:engine.defaultCosts, market:null, sourceLabel:"合成演示行情", result:engine.run(rules.defaults)};
  const active = () => versions[selected] || sample;
  const currentMarket = () => window.OpenDesk?.activeMarket?.() ?? null;
  const demo = engine.makeMarket();
  const sourceName = market => market ? (market.label || "导入行情") : "合成演示行情";
  const same = (a,b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  function readCosts() {
    const values = Object.fromEntries(inputs.map(el => [el.dataset.cost,el.valueAsNumber]));
    return engine.validateCosts(values);
  }
  function setCosts(values) {
    for (const el of inputs) el.value = values[el.dataset.cost];
  }
  function setRange(range,market=currentMarket()) {
    const data=market || demo;
    for (const key of ["start","end"]) {
      const input=$("date-"+key);
      input.min=data.dates[0]; input.max=data.dates.at(-1); input.value=range[key];
    }
  }
  function getRange() {return {start:$("date-start").value,end:$("date-end").value};}
  function setRunButton() {
    $("run").textContent = "运行并保存 V" + (versions.length+1);
    $("run").disabled = !draft || inputs.some(el => el.value === "" || !el.validity.valid);
  }
  function persist() {
    const sources = [];
    const runs = versions.map(({config,costs,range,market,id,createdAt,engineVersion})=>{
      let source = -1;
      if (market) {
        source = sources.findIndex(old => same(old,market));
        if (source < 0) source = sources.push(market) - 1;
      }
      return {config,costs,range,source,id,createdAt,engineVersion};
    });
    localStorage.setItem(storeKey,JSON.stringify({sources,runs}));
  }
  function node(tag,text,className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function notice(id, text, error=false) {
    $(id).textContent = text;
    $(id).classList.toggle("error",error);
  }
  function showDraft(config, source) {
    draft = config; draftFrom = source;
    if (config) editBase = config;
    const box = $("summary");
    box.replaceChildren();
    if (config) {
      const dl = node("dl");
      for (const [label,value] of [
        ["本金", integer.format(config.cash)+" 元"],
        ["股票池",sourceName(currentMarket())+" · "+(currentMarket()?.symbols.length ?? 8)+" 只"],
        ["选股",(config.rule ? globalThis.StrategyKit.describe(config.rule) : "按过去 "+config.lookback+" 个交易日的涨幅排序")+"，前 "+config.topN+" 只各分配本金净值的 1/"+config.topN],
        ["调仓","每 "+config.intervalWeeks+" 周，上一交易周收盘信号，下一周首次开盘执行"]
      ]) dl.append(node("dt",label),node("dd",value));
      box.append(dl);
    }
    setRunButton();
  }
  function parseIdea() {
    try {
      showDraft(rules.parse($("idea").value,editBase),"input");
      notice("feedback","已读成以下规则。请核对后运行。");
    } catch(error) {
      showDraft(null,"");
      notice("feedback",error.message,true);
    }
  }
  function save() {
    if (!draft) return;
    const config = draft;
    try {
      const costs = readCosts(), market = currentMarket(), range=getRange();
      const prior = versions.findIndex(v=>same(v.config,config) && same(v.costs,costs) && same(v.market,market) && same(v.range,range));
      if (prior >= 0) {
        selected = prior; render();
        notice("feedback","与 V"+(prior+1)+" 的规则、费用和行情相同，已显示该结果。");
        window.dispatchEvent(new Event("run-selected"));
        return;
      }
      const result = engine.run(config,costs,market,range);
      const id = globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
      const record = {id,version:versions.length+1,createdAt:new Date().toISOString(),engineVersion:"1.0",config,costs,range,
        market:market ? JSON.parse(JSON.stringify(market)) : null, sourceLabel:sourceName(market),result};
      versions.push(record);
      selected = versions.length-1;
      let message = "本机已完成 V"+(selected+1)+" 回测。";
      try { persist(); }
      catch { message += "浏览器存储不可用或已满，此版本仅保留至当前页面关闭。"; }
      window.OpenDesk?.saveRun?.(record);
      render();
      showDraft(config,draftFrom);
      notice("feedback",message);
    } catch(error) { notice("feedback",error.message,true); }
  }
  const formatCost = value => money.format(value);
  function tableRow(values, heading=false) {
    const row = node("tr");
    for (const text of values) row.append(node(heading?"th":"td",text));
    return row;
  }
  function renderLedger() {
    const r = active().result;
    const entries = skips ? r.skips : r.trades;
    $("tab-trades").textContent = "已成交 "+r.trades.length;
    $("tab-skips").textContent = "未执行 "+r.skips.length;
    $("tab-trades").setAttribute("aria-pressed",String(!skips));
    $("tab-skips").setAttribute("aria-pressed",String(skips));
    $("ledger-head").replaceChildren(tableRow(skips?["日期","股票","原因"]:["成交日","信号日","股票","方向","股数","开盘价","成交价","佣金","过户费","印花税","滑点影响（元）","成交原因"],true));
    const tbody = $("ledger");
    tbody.replaceChildren();
    for (const t of entries) {
      const row = tableRow(skips ? [t.date,t.symbol,t.reason] : [t.date,t.signalDate,t.symbol,t.side==="BUY"?"买入":"卖出",integer.format(t.qty),formatCost(t.open),formatCost(t.price),formatCost(t.commission),formatCost(t.transfer),formatCost(t.stamp),formatCost(t.slippage),t.reason]);
      row.lastChild.className = "reason";
      if (!skips) row.children[3].className = t.side==="BUY"?"buy":"sell";
      tbody.append(row);
    }
    if (!entries.length) {
      const row = tableRow([skips?"本次回测没有未执行记录。":"这组条件下没有成交。"]);
      row.firstChild.colSpan = skips?3:12; tbody.append(row);
    }
  }
  function comparable(a,b) {
    return a.config.cash === b.config.cash && same(a.market,b.market) && same(a.result.dates,b.result.dates);
  }
  function comparison() {
    const current = active(), base = versions[0];
    const compare = selected>0 && Boolean(base);
    $("compare").hidden = !compare;
    if (!compare) return;
    const changes = Object.keys(fields).filter(k=>current.config[k]!==base.config[k])
      .map(k=>fields[k]+" "+base.config[k]+" → "+current.config[k]);
    if (!same(current.config.rule,base.config.rule)) changes.push("自定义选股规则已变更");
    for (const [k,label] of Object.entries(costLabels)) if (current.costs[k] !== base.costs[k]) changes.push(label+" "+base.costs[k]+" → "+current.costs[k]);
    if (!same(current.market,base.market)) changes.push("行情快照不同，收益覆盖可能不同");
    if (!same(current.range,base.range)) changes.push("回测区间 "+base.range.start+" 至 "+base.range.end+" → "+current.range.start+" 至 "+current.range.end);
    const matched=comparable(current,base);
    $("diff").textContent = "相对 V1，"+changes.join("，")+"。"+(matched?"":"以下为各版本的独立结果，逐笔对比需要相同本金、行情快照和实际回测日期。");
    $("compare-rows").replaceChildren(...[0,selected].map(i=>{
      const v = versions[i].result;
      return tableRow(["V"+(i+1),pct(v.returnPct),pct(v.maxDrawdownPct),v.trades.length,formatCost(v.turnover),formatCost(v.fees)]);
    }));
    $("fills-summary").parentElement.hidden=!matched;
    if (!matched) return;
    const pairs = new Map();
    [base.result.trades,current.result.trades].forEach((trades,index)=>{
      for (const t of trades) {
        const key=[t.date,t.symbol,t.side].join("/");
        if (!pairs.has(key)) pairs.set(key,{date:t.date,symbol:t.symbol,side:t.side,qty:[0,0]});
        pairs.get(key).qty[index]+=t.qty;
      }
    });
    const changed=[...pairs.values()].filter(t=>t.qty[0]!==t.qty[1]).sort((a,b)=>a.date.localeCompare(b.date)||a.symbol.localeCompare(b.symbol));
    const feeDiff=current.result.fees-base.result.fees;
    $("fills-summary").textContent="费用"+(feeDiff>=0?"增加 ":"减少 ")+formatCost(Math.abs(feeDiff))+" 元 · 查看 "+changed.length+" 项成交差异";
    $("qty-heading").textContent="V"+(selected+1)+" 股数";
    $("changed-fills").replaceChildren(...changed.map(t=>tableRow([t.date,t.symbol,t.side==="BUY"?"买入":"卖出",integer.format(t.qty[0]),integer.format(t.qty[1])])));
  }
  function series() {
    const v=active(), lines=[{label:versions.length?"V"+(selected+1):"示例策略",data:v.result.nav,color:colors[0]}];
    if (selected>0 && comparable(versions[0],v)) lines.push({label:"V1",data:versions[0].result.nav,color:colors[1]});
    lines.push({label:"股票池等权基准",data:v.result.benchmark,color:colors[2],dashed:true});
    return lines;
  }
  function chart() {
    const canvas=$("chart"), ctx=canvas.getContext("2d");
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!w || !h || !ctx) return;
    const ratio=window.devicePixelRatio || 1;
    canvas.width=Math.round(w*ratio); canvas.height=Math.round(h*ratio); ctx.scale(ratio,ratio);
    const lines=series();
    const values=lines.flatMap(line=>line.data);
    const lo=values.reduce((a,b)=>Math.min(a,b),Infinity), hi=values.reduce((a,b)=>Math.max(a,b),-Infinity);
    const padding=Math.max((hi-lo)*0.06,1), bottom=lo-padding, top=hi+padding;
    const left=w<540?52:64, right=w-4;
    const toY=v=>8+(top-v)/(top-bottom)*(h-20);
    ctx.font="11px system-ui"; ctx.textAlign="right";
    for (let i=0;i<5;i++) {
      const v=bottom+(top-bottom)*i/4,y=toY(v);
      ctx.strokeStyle="#e3e8df"; ctx.beginPath(); ctx.moveTo(left,y); ctx.lineTo(right,y); ctx.stroke();
      ctx.fillStyle="#51645b"; ctx.fillText((v/10000).toFixed(2)+"万",left-5,y+4);
    }
    for (const line of [...lines].reverse()) {
      ctx.strokeStyle=line.color; ctx.lineWidth=line.color===colors[0]?2.5:1.5; ctx.setLineDash(line.dashed?[5,4]:[]);
      ctx.beginPath();
      line.data.forEach((v,i)=>{const x=left+(right-left)*i/Math.max(1,line.data.length-1); if (!i) ctx.moveTo(x,toY(v)); else ctx.lineTo(x,toY(v));});
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  function render() {
    const current = active().result;
    $("version").replaceChildren();
    if (versions.length) versions.forEach((_,i)=>$("version").add(new Option("V"+(i+1),String(i),false,selected===i)));
    else $("version").add(new Option("示例预览","0"));
    $("version").disabled = versions.length<2;
    $("variant").hidden = versions.length===0;
    $("source-label").textContent = "待运行行情 · "+sourceName(currentMarket());
    $("report-state").textContent = (versions.length?"已运行 · ":"预览 · ")+active().sourceLabel;
    const cost = active().costs;
    $("result-inputs").textContent = [active().sourceLabel,active().market ? "使用导入日线，缺少的日期不会补价。" : "8 只合成股票，周一至周五均作为交易日，未剔除节假日。",
      "按所选区间第一个行情日收盘以现金建账，区间前的行情仅用于指标预热。",
      "每笔双边佣金万分之 "+cost.commissionBps+"，最低 "+cost.minCommission+" 元；过户费万分之 "+cost.transferBps+"，卖出印花税万分之 "+cost.stampBps+"；单边滑点万分之 "+cost.slippageBps+"。",
      "本次滑点价差合计 "+formatCost(current.slippage)+" 元，已计入成交价。"].join(" ");
    $("metrics").replaceChildren(...[
      ["总收益率",pct(current.returnPct)],["最大回撤",pct(current.maxDrawdownPct)],
      ["期末资产（元）",formatCost(current.nav.at(-1))],["交易费用（元）",formatCost(current.fees)]
    ].map(([label,value])=>{const el=node("div");el.append(node("div",label,"metric-label"),node("div",value,"metric-value"));return el;}));
    $("legend").replaceChildren(...series().map(line=>{const n=node("span",line.label,line.dashed?"bench":"");n.style.setProperty("--ink",line.color);return n;}));
    $("range").replaceChildren(node("span",current.dates[0]),node("span",current.dates.length+" 个行情日"),node("span",current.dates.at(-1)));
    $("chart").setAttribute("aria-label","资产净值（元）。当前策略期末 "+formatCost(current.nav.at(-1))+" 元，等权基准期末 "+formatCost(current.benchmark.at(-1))+" 元。");
    comparison(); renderLedger(); chart();
  }
  function handoff() {
    const idea = $("idea").value.trim();
    if (!idea) throw Error("请先填写要带给 Codex 的策略想法。");
    return ["请在独立工作台目录按 AGENTS.md 处理我的策略想法。", "当前规则为 "+JSON.stringify(editBase)+"。","回测费用将在工作台中指定："+JSON.stringify(readCosts())+"。", "用户原话：",idea,"请将可表达的策略写入本目录的 strategy-proposal.json，并简述买入、卖出和信号时间。如果需要扩充策略接口，请说明原因。等待我导入并运行回测。"].join("\n");
  }
  async function folder() {
    if (location.protocol!=="file:") {
      if (["localhost","127.0.0.1","[::1]"].includes(location.hostname)) {
        try {
          const response = await fetch("/api/context",{cache:"no-store"});
          if (response.ok) {
            const value = await response.json();
            if (typeof value.projectPath === "string" && value.projectPath) return value.projectPath;
          }
        } catch { /* Static hosts can only hand off the user's copied prompt. */ }
      }
      throw Error("此页面没有本机项目目录。请使用“复制任务”，并在助手中选择下载后的工作台文件夹。");
    }
    let path=decodeURIComponent(new URL(".",location.href).pathname).replace(/\/$/,"");
    if (/^\/[A-Z]:\//i.test(path)) path=path.slice(1);
    if (location.hostname) path="//"+location.hostname+path;
    return path;
  }
  $("codex").onclick=async()=>{
    try {
      const link=new URL("codex://new");
      link.searchParams.set("path",await folder()); link.searchParams.set("prompt",handoff());
      if(link.href.length>7000) throw Error("任务较长，请使用“复制任务”带入试玩项目。");
      const a=node("a"); a.href=link.href; a.click();
      notice("handoff-info","已请求打开 Codex。请在新草稿中点击发送；未弹出时可复制任务到此试玩目录。");
    } catch(error) { notice("handoff-info",error.message,true); }
  };
  $("copy").onclick=async()=>{
    let task;
    try { task=handoff(); await navigator.clipboard.writeText(task); $("copy-fallback").hidden=true; notice("handoff-info","任务已复制，请粘贴到此试玩目录的 AI 会话。"); }
    catch(error) {
      if (!task) { notice("handoff-info",error.message,true); return; }
      $("copy-fallback").value=task; $("copy-fallback").hidden=false; $("copy-fallback").select();
      notice("handoff-info","请复制已选中的任务文字。");
    }
  };
  $("import").onclick=()=>$("json").click();
  function loadProposal(input) {
    const obj=rules.validate(input);
    $("idea").value=obj.rule ? ("使用自定义规则："+globalThis.StrategyKit.describe(obj.rule)) : ("用"+obj.cash+"元，每"+obj.intervalWeeks+"周选过去"+obj.lookback+"个交易日涨幅最高的"+obj.topN+"只股票，按下一交易日开盘买入。");
    showDraft(obj,"file");
    notice("feedback","提案已读入，请核对规则、费用和当前行情。");
  }
  $("json").onchange=async()=>{
    const file=$("json").files[0]; if (!file) return;
    try {
      if (file.size>16384) throw Error("规则提案应为小于 16 KB 的 JSON 文件。");
      loadProposal(JSON.parse((await file.text()).replace(/^\uFEFF/,"")));
      notice("handoff-info","已读入 "+file.name+"。核对上方规则后运行。");
    } catch(error) { showDraft(null,""); notice("feedback","提案未能读入，请重选文件或重新读取草稿。",true); notice("handoff-info","导入失败："+error.message,true); }
    $("json").value="";
  };
  $("parse").onclick=parseIdea; $("run").onclick=save;
  $("idea").oninput=()=>{showDraft(null,"");notice("feedback","草稿已修改，请重新读成规则。");};
  $("example").onclick=()=>{$("idea").value=example;editBase=rules.defaults;parseIdea();};
  $("variant").onclick=()=>{$("idea").value="每两周调仓，其他条件不变。";parseIdea();};
  function selectVersion(idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= versions.length) return;
    selected=idx;
    render();
    const version=versions[selected];
    setCosts(version.costs); loadProposal(version.config);
    setRange(same(version.market,currentMarket()) ? version.range : engine.defaultRange(currentMarket()));
    notice("feedback","已选 V"+(selected+1)+"。再次运行将使用页面的当前行情。");
    window.dispatchEvent(new Event("run-selected"));
  }
  $("version").onchange=()=>selectVersion(Number($("version").value));
  $("tab-trades").onclick=()=>{skips=false;renderLedger();};
  $("tab-skips").onclick=()=>{skips=true;renderLedger();};
  let restoreError="";
  try {
    const saved=JSON.parse(localStorage.getItem(storeKey)||"null");
    if(saved) {
      for(const record of saved.runs) {
        const market=record.source===-1 ? null : saved.sources[record.source];
        if (market === undefined || record.engineVersion !== "1.0") throw Error("保存的行情或引擎版本不可用。");
        const config=rules.validate(record.config), costs=engine.validateCosts(record.costs);
        const range=record.range || engine.defaultRange(market);
        const result=engine.run(config,costs,market,range);
        versions.push({id:record.id,createdAt:record.createdAt,engineVersion:record.engineVersion,version:versions.length+1,config,costs,range,market,result,sourceLabel:sourceName(market)});
      }
    }
  } catch { restoreError="部分本机回测版本无法恢复。"; }
  selected=Math.max(0,versions.length-1);
  $("assumptions").textContent=engine.assumptions.join(" ");
  window.PreviewApp = Object.freeze({getDraft:()=>draft,getCosts:readCosts,loadProposal,
    getRuns:()=>versions.slice(),getSelectedRun:()=>versions[selected] || null,selectVersion});
  function refreshMarket() {
    setRange(engine.defaultRange(currentMarket()));
    if (!versions.length) {
      const market=currentMarket();
      sample={config:rules.defaults,costs:engine.defaultCosts,market,sourceLabel:sourceName(market),result:engine.run(rules.defaults,engine.defaultCosts,market)};
    }
    render(); showDraft(draft,draftFrom);
  }
  for(const el of inputs) el.addEventListener("input",setRunButton);
  window.addEventListener("market-changed",refreshMarket);
  window.addEventListener("default-costs-changed",()=>{setCosts(window.OpenDesk?.defaultCosts?.() ?? engine.defaultCosts);setRunButton();});
  if (versions.length) selectVersion(selected);
  else {
    setCosts(window.OpenDesk?.defaultCosts?.() ?? engine.defaultCosts);
    showDraft(rules.parse(example),"input"); refreshMarket();
  }
  if (restoreError) notice("feedback",restoreError,true);
  window.addEventListener("resize",chart);
})();
