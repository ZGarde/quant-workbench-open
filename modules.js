"use strict";
(() => {
  const host=document.getElementById("open-modules");
  if (!host) return;
  const tabs={backtests:"策略与回测",collaboration:"AI 策略协作",watch:"实时盯盘",commodities:"商品期货产业链",options:"期权行情",radar:"资金流雷达",paper:"连续模拟账户",compare:"账户走势对比",data:"数据与接口",reports:"报告中心",learn:"代码学习",settings:"设置"};
  const h=(tag,text,cls)=>{ const el=document.createElement(tag); if(text!=null) el.textContent=text; if(cls) el.className=cls; return el; };
  const action=(text,fn)=>{const el=h("button",text,"action secondary");el.type="button";el.onclick=fn;return el;};
  const link=(text,url)=>{const a=h("a",text);a.href=url;return a;};
  const costKey="quant-open-default-fees-v1";
  function defaultCosts() {
    try {return PreviewEngine.validateCosts(JSON.parse(localStorage.getItem(costKey)||"{}"));}
    catch {return {...PreviewEngine.defaultCosts};}
  }
  let latest=null;
  window.OpenDesk={
    activeMarket:()=>window.MarketDesk?.activeMarket()||null,defaultCosts,
    currentRun:()=>window.PreviewApp?.getSelectedRun?.()||latest,
    saveRun(record){latest=record;window.dispatchEvent(new Event("report-saved"));}
  };
  const nav=h("nav",null,"desk-nav"); nav.setAttribute("aria-label","工作台模块");
  const tray=h("div",null,"desk-nav-inner");
  for(const [id,title] of Object.entries(tabs)){
    const a=link(title,"#"+id);a.dataset.tab=id;tray.append(a);
  }
  nav.append(tray);document.querySelector("header").after(nav);
  const title=document.querySelector("main .page-title"),workspace=document.querySelector("main .workspace");
  function download(name,contents,type) {
    const encoded=typeof contents==="string"?contents:JSON.stringify(contents,null,2);
    const url=URL.createObjectURL(new Blob([encoded],{type:type||"application/json;charset=utf-8"}));
    const a=link("",url);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }
  function code(text){return h("pre",text,"desk-code");}
  function settings(el){
    const form=h("form",null,"desk-form");
    const labels={commissionBps:"双边佣金（基点）",minCommission:"单笔最低佣金（元）",stampBps:"卖出印花税（基点）",transferBps:"双边过户费（基点）",slippageBps:"单边不利滑点（基点）"};
    const defaults=defaultCosts(),status=h("p");
    for(const [k,label] of Object.entries(labels)){
      const l=h("label",label),input=h("input");input.type="number";input.name=k;input.required=true;input.min=0;input.step="any";input.value=defaults[k];l.append(input);form.append(l);
    }
    const submit=h("button","保存并用于策略草稿","action primary");submit.type="submit";form.append(submit);
    form.onsubmit=event=>{
      event.preventDefault();
      try {
        const val=PreviewEngine.validateCosts(Object.fromEntries(Array.from(new FormData(form),([k,v])=>[k,Number(v)])));
        localStorage.setItem(costKey,JSON.stringify(val));window.dispatchEvent(new Event("default-costs-changed"));status.textContent="已保存。以前的回测和已建账户使用各自保存的费用。";
      } catch(e){status.textContent=e.message;}
    };
    el.append(h("p","新策略默认使用以下费用。1 基点 = 万分之一。每次运行会保存实际使用的费用。"),form,status);
  }
  function learn(el){
    el.append(h("p","从一笔成交往回读。先看策略怎样排列股票，再看引擎怎样用下一交易日的开盘价生成委托。"));
    const files=[["行情与排名","strategy-kit.js","rank() 只读取信号日及之前的收盘价。"],["成交与费用","engine.js","run() 先卖后买，成交价包含滑点，费用从现金扣除。"],["中文规则","parser.js","parse() 把支持的中文表述转换成可核对的字段。"],["模拟账户","paper.js","账户在创建日之后接收新行情，保存已观察到的成交。"]];
    for(const [name,file,note] of files){
      const d=h("details"),s=h("summary",name);const content=h("div");content.append(h("p",note),link("打开 "+file,file));d.append(s,content);el.append(d);
      d.ontoggle=async()=>{
        if(!d.open||content.querySelector("pre")||location.protocol==="file:")return;
        try {const r=await fetch(file);if(r.ok)content.append(code(await r.text()));}catch{}
      };
    }
  }
  function collaboration(el){
    el.append(h("p","描述买卖想法，核对规则，再让引擎记下每一笔成交。Codex 可以直接打开本项目；其他助手可以读取同一份任务或连接本地 MCP。"));
    const a=action("填写想法并创建策略",()=>{location.hash="backtests";setTimeout(()=>document.getElementById("idea").focus(),0);});
    const rule={cash:100000,lookback:20,topN:3,intervalWeeks:1,rule:{score:{metric:"volatilityPct",days:20},direction:"asc",filters:[{indicator:{metric:"maGapPct",days:20},op:">",value:0}]}};
    const b=action("试用低波动策略",()=>{window.PreviewApp.loadProposal(rule);location.hash="backtests";});
    const bar=h("div",null,"desk-actions");bar.append(a,b);el.append(bar,h("h3","读取助手交付的策略"));
    const status=h("p");status.setAttribute("role","status");
    el.append(h("p","若助手已更新本目录的 strategy-proposal.json，可直接取回。本地文件模式请在策略页选择 JSON 文件。"),
      action("读取项目提案",async()=>{
        try{
          if(location.protocol==="file:") throw Error("请在「策略与回测」选择「导入规则提案」。");
          const r=await fetch("strategy-proposal.json",{cache:"no-store"});if(!r.ok)throw Error("项目尚无可读取的提案。");
          const proposal=PreviewRules.validate(await r.json());window.PreviewApp.loadProposal(proposal);location.hash="backtests";
        }catch(e){status.textContent=e.message;}
      }),status,h("h3","连接其他 AI 助手"),
      h("p","在支持 MCP 的客户端添加 stdio 服务，命令选择 Node 程序，唯一参数选择本目录的 agent.cjs 绝对路径。连接后可检查策略和费用、在本地运行回测，并在报告中心看到实际运行记录。"),
      link("查看协作说明","AGENTS.md"));
  }
  function reportCard(el,item,label){
    const r=item.result, d=h("details");d.append(h("summary",label+"　"+r.dates[0]+" 至 "+r.dates.at(-1)));
    d.append(h("p","数据："+(item.sourceLabel||item.market?.label||"合成演示")+"　总收益 "+r.returnPct.toFixed(2)+"%　回撤 "+r.maxDrawdownPct.toFixed(2)+"%　成交 "+r.trades.length+" 笔　费用 "+r.fees.toFixed(2)+" 元"));
    const display={strategy:item.config,costs:item.costs,...(item.evidence?{evidence:item.evidence}:{})};
    d.append(code(JSON.stringify(display,null,2)));
    const buttons=h("div",null,"desk-actions");
    buttons.append(action("下载完整报告",()=>download("report-"+(item.id||"local")+".json",item)),
      action("下载逐笔成交 CSV",()=>{
        const cols=["date","signalDate","symbol","side","qty","open","price","commission","transfer","stamp","slippage","fee","reason"];
        const quote=v=>{let s=String(v??"");if(/^[=+@\-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
        const rows=[cols,...r.trades.map(t=>cols.map(k=>t[k]))];download("trades.csv","\ufeff"+rows.map(row=>row.map(quote).join(",")).join("\r\n"),"text/csv;charset=utf-8");
      }));
    d.append(buttons);el.append(d);
  }
  async function reports(el){
    const runs=window.PreviewApp?.getRuns?.()||[];
    el.append(h("h3","浏览器中保存的回测"));
    if (!runs.length) el.append(h("p","还没有已保存的回测。"),link("运行第一个策略","#backtests"));
    [...runs].reverse().forEach((r,i)=>reportCard(el,r,"版本 "+(runs.length-i)));
    if(location.protocol!=="http:" || location.hostname!=="127.0.0.1") return;
    el.append(h("h3","AI 助手在本机执行的回测"));
    try {
      const resp=await fetch("/api/runs",{cache:"no-store"});if(!resp.ok)throw Error();
      const list=await resp.json();
      if(!list.length)el.append(h("p","尚无助手运行记录。"));
      for (const id of list){
        const btn=action("查看 "+id,async()=>{
          try {const response=await fetch("/api/runs/"+id);if(!response.ok)throw Error();const item=await response.json();const area=h("div");btn.replaceWith(area);reportCard(area,item,"已执行 "+id);area.querySelector("details").open=true;}
          catch {btn.textContent="读取失败，点击重试";}
        });el.append(btn);
      }
    } catch {el.append(h("p","通过本地启动器打开后可以读取本机助手运行的回测。"));}
  }
  function show(){
    let tab=location.hash.slice(1);
    if(!Object.hasOwn(tabs,tab))tab="backtests";
    for(const a of tray.children){if(a.dataset.tab===tab)a.setAttribute("aria-current","page");else a.removeAttribute("aria-current");}
    const home=tab==="backtests";title.hidden=!home;workspace.hidden=!home;host.hidden=home;host.replaceChildren();
    if(home){window.dispatchEvent(new Event("resize"));return;}
    const section=h("section",null,"desk-module panel");section.append(h("h1",tabs[tab]));const body=h("div");section.append(body);host.append(section);
    try {
      let job;
      if(["watch","options","radar","commodities","data"].includes(tab))job=window.MarketDesk.render(body,tab);
      if(["paper","compare"].includes(tab))job=window.PaperDesk.render(body,tab);
      if(tab==="settings")settings(body);
      if(tab==="learn")learn(body);
      if(tab==="collaboration")collaboration(body);
      if(tab==="reports")job=reports(body);
      if(job?.catch)job.catch(err=>body.append(h("p",err.message)));
    }catch(err){body.append(h("p",err.message));}
  }
  window.addEventListener("hashchange",show);window.addEventListener("DOMContentLoaded",show);
})();
