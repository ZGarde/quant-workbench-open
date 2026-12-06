/* Self-contained report UI. All labels and cells are inserted as text. */
(() => {
  'use strict';
  const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
  const L=window.WorkbenchLabels;
  const display=(value,key='')=>L?L.value(value,key):value===null||value===undefined||value===''?'未知 / 缺失':typeof value==='object'?JSON.stringify(value):String(value);
  const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
  const labels={status:'结果状态',as_of:'结果日期',source:'数据来源',classification:'行业分类',unit:'资金单位',unit_note:'资金口径',window_sessions:'观察交易日',window_start:'窗口起点',missing_cells:'缺失数据格数',sector_count:'行业数量',data_status:'数据资格',daily:'逐日回测',holdings:'持仓明细',trades:'交易记录',events:'运行事件',targets:'目标持仓',rankings:'行业资金排名',top_edges:'关系强度',checks:'审计检查'};
  const label=key=>L?L.label(key):labels[key]||key;
  function table(host,data){
    const section=el('section',undefined,'card');section.append(el('h2',label(data.name)));
    const tools=el('div',undefined,'toolbar'),search=el('input');search.placeholder='搜索本表任意列';search.setAttribute('aria-label',label(data.name)+' 搜索');
    const size=el('select');[25,50,100,250].forEach(n=>{const o=el('option',String(n)+' 行 / 页');o.value=n;size.append(o);});
    const prev=el('button','上一页'),next=el('button','下一页'),info=el('span',undefined,'muted');tools.append(search,size,prev,next,info);section.append(tools);
    if(data.truncated)section.append(el('p',`原产物共 ${data.total_rows} 行；此离线视图展示前 ${data.rows.length} 行。完整数据见任务 CSV 文件。`,'muted'));
    const scroll=el('div',undefined,'table-scroll'),grid=el('table'),head=el('thead'),body=el('tbody'),row=el('tr');let key=null,direction=1,page=0;
    data.columns.forEach(c=>{const th=el('th',label(c));th.dataset.rawField=c;th.style.minWidth='130px';th.tabIndex=0;const sort=()=>{direction=key===c?-direction:1;key=c;page=0;draw();};th.onclick=sort;th.onkeydown=e=>{if(e.key==='Enter')sort();};row.append(th);});head.append(row);grid.append(head,body);scroll.append(grid);section.append(scroll);host.append(section);
    function draw(){const query=search.value.toLocaleLowerCase(),count=Number(size.value);let rows=data.rows.filter(r=>!query||data.columns.some(c=>(display(r[c],c)+' '+String(r[c]??'')).toLocaleLowerCase().includes(query)));
      if(key)rows=rows.slice().sort((a,b)=>{const x=a[key],y=b[key];if(x===null||x===undefined||x==='')return 1;if(y===null||y===undefined||y==='')return -1;return direction*(finite(x)&&finite(y)?Number(x)-Number(y):display(x).localeCompare(display(y),'zh-CN',{numeric:true}));});
      page=Math.max(0,Math.min(page,Math.ceil(rows.length/count)-1));body.replaceChildren();rows.slice(page*count,(page+1)*count).forEach(r=>{const tr=el('tr');data.columns.forEach(c=>tr.append(el('td',display(r[c],c))));body.append(tr);});
      info.textContent=`筛选 ${rows.length} / ${data.rows.length} 行 · 第 ${page+1} / ${Math.max(1,Math.ceil(rows.length/count))} 页`;prev.disabled=page===0;next.disabled=(page+1)*count>=rows.length;
    }
    search.oninput=()=>{page=0;draw();};size.onchange=()=>{page=0;draw();};prev.onclick=()=>{page--;draw();};next.onclick=()=>{page++;draw();};draw();
  }
  const NS='http://www.w3.org/2000/svg';
  const svgEl=(tag,attrs,text)=>{const n=document.createElementNS(NS,tag);Object.entries(attrs||{}).forEach(([k,v])=>n.setAttribute(k,v));if(text!==undefined)n.textContent=text;return n;};
  function seriesChart(host,data){
    const numeric=/^(nav|net_value|benchmark_nav|benchmark_csi300_nav|strategy_nav|portfolio_return|return_net|net_return|gross_return|benchmark_return|cumulative_return_after_cost|annualized_return_after_cost|drawdown|max_drawdown|score|net_amount_window|explained_variance_ratio|loading|ic_mean|rank_ic_mean|mean_ic|sharpe|weight|coefficient|r2_mean)$/;
    const comparisonKeys=['nav','benchmark_nav','benchmark_csi300_nav'],comparisonValue='__small_capital_nav_comparison';
    const seriesLabel=(key,table)=>key==='benchmark_csi300_nav'?'沪深300净值':table.columns.includes('benchmark_csi300_nav')&&key==='benchmark_nav'?'中证500净值':key==='nav'&&table.columns.includes('benchmark_csi300_nav')?'策略净值':label(key);
    const candidates=data.tables.filter(t=>t.rows.length&&t.columns.some(c=>numeric.test(c)));if(!candidates.length)return;
    const section=el('section',undefined,'card'),tableSelect=el('select'),groupSelect=el('select'),select=el('select'),chart=svgEl('svg',{viewBox:'0 0 1000 340',role:'img','aria-label':'结果数据图表'}),tooltip=el('div','将鼠标移到数据点查看原始值','chart-tooltip');let groupKey=null;
    candidates.forEach((t,i)=>{const o=el('option',label(t.name));o.value=i;tableSelect.append(o);});tableSelect.setAttribute('aria-label','图表数据表');select.setAttribute('aria-label','图表指标');
    groupSelect.setAttribute('aria-label','图表模型或策略');const controls=el('div',undefined,'toolbar');controls.append(tableSelect,groupSelect,select);section.append(el('h2','结果图表'),controls,chart,tooltip);host.append(section);
    function changeTable(){select.replaceChildren();groupSelect.replaceChildren();const table=candidates[Number(tableSelect.value)];if(comparisonKeys.every(c=>table.columns.includes(c))){const o=el('option','策略与双基准净值');o.value=comparisonValue;select.append(o);}table.columns.filter(c=>numeric.test(c)).forEach(c=>{const o=el('option',seriesLabel(c,table));o.value=c;select.append(o);});groupKey=table.columns.includes('date')?['model','alpha','arm'].find(c=>table.columns.includes(c)):null;groupSelect.hidden=!groupKey;if(groupKey)[...new Set(table.rows.map(r=>display(r[groupKey])))].forEach(c=>{const o=el('option',display(c,groupKey));o.value=c;groupSelect.append(o);});draw();}
    function draw(){chart.replaceChildren();const table=candidates[Number(tableSelect.value)],keys=select.value===comparisonValue?comparisonKeys:[select.value],rows=groupKey?table.rows.filter(r=>display(r[groupKey])===groupSelect.value):table.rows,values=keys.flatMap(key=>rows.filter(r=>finite(r[key])).map(r=>Number(r[key])));if(!values.length){tooltip.textContent='该指标没有有效值；没有用零替代缺失值。';return;}tooltip.textContent='将鼠标移到数据点查看原始值';
      const low=Math.min(...values),high=Math.max(...values),span=high-low||1,x=i=>60+i*900/Math.max(1,rows.length-1),y=v=>285-(Number(v)-low)/span*245;
      for(let i=0;i<5;i++){const v=low+i*span/4,yy=y(v);chart.append(svgEl('line',{x1:60,x2:970,y1:yy,y2:yy,stroke:'#344861'}),svgEl('text',{x:2,y:yy+4,fill:'#b5c4d8','font-size':11},v.toLocaleString(undefined,{maximumFractionDigits:4})));}
      keys.forEach((key,seriesIndex)=>{const color=['#53c9ee','#f4c873','#bca5f5'][seriesIndex];if(keys.length>1)chart.append(svgEl('text',{x:60+seriesIndex*240,y:20,fill:color,'font-size':13},seriesLabel(key,table)));
        let path='';rows.forEach((r,i)=>{if(!finite(r[key])){path+=' ';return;}const previous=i>0&&finite(rows[i-1][key]);path+=`${previous?'L':'M'}${x(i)},${y(r[key])} `;});chart.append(svgEl('path',{d:path,fill:'none',stroke:color,'stroke-width':2}));
        rows.forEach((r,i)=>{if(!finite(r[key]))return;const dot=svgEl('circle',{cx:x(i),cy:y(r[key]),r:rows.length<100?4:2,fill:color});dot.onpointerenter=()=>{tooltip.textContent=`${display(r.date||r.sector_name||r.factor_id||r.factor||r.component||r.model||r.name||i+1)} · ${seriesLabel(key,table)}：${display(r[key],key)}`;};chart.append(dot);});
      });
      [0,Math.floor((rows.length-1)/2),rows.length-1].forEach(i=>chart.append(svgEl('text',{x:x(i),y:315,fill:'#b5c4d8','font-size':12,'text-anchor':'middle'},display(rows[i]?.date||rows[i]?.sector_name||rows[i]?.component||i+1))));
    }select.onchange=draw;groupSelect.onchange=draw;tableSelect.onchange=changeTable;changeTable();
  }
  function relations(host,edges){
    if(!edges.length)return;const section=el('section',undefined,'card'),select=el('select'),graph=svgEl('svg',{viewBox:'0 0 1000 620',role:'img','aria-label':'多维行业证券关系图'}),tip=el('div','点击不同关系层查看；悬停节点或边查看实际权重。','muted');
    ['全部',...new Set(edges.map(e=>e.layer).filter(Boolean))].forEach(c=>{const o=el('option',label(c));o.value=c;select.append(o);});section.append(el('h2','关系图 · 最强关联'),select,tip,graph);host.append(section);
    function draw(){graph.replaceChildren();const chosen=edges.filter(e=>select.value==='全部'||e.layer===select.value).slice(0,60),nodes=[...new Set(chosen.flatMap(e=>[e.source,e.target]))],names=new Map();chosen.forEach(e=>{names.set(e.source,e.source_name||e.source);names.set(e.target,e.target_name||e.target);});const positions=new Map(nodes.map((n,i)=>[n,[500+390*Math.cos(i*2*Math.PI/nodes.length),310+255*Math.sin(i*2*Math.PI/nodes.length)]]));
      chosen.forEach(e=>{const a=positions.get(e.source),b=positions.get(e.target),line=svgEl('line',{x1:a[0],y1:a[1],x2:b[0],y2:b[1],stroke:Number(e.weight)<0?'#ff9b89':'#62bfe6','stroke-opacity':.45,'stroke-width':Math.min(6,1+Math.abs(Number(e.weight)||0)*3)});line.append(svgEl('title',{},`${names.get(e.source)} → ${names.get(e.target)} · ${display(e.layer,'layer')} · ${e.weight}`));graph.append(line);});
      nodes.forEach(n=>{const [x,y]=positions.get(n),dot=svgEl('circle',{cx:x,cy:y,r:6,fill:'#a8dca0'});dot.append(svgEl('title',{},`${names.get(n)} (${n})`));graph.append(dot,svgEl('text',{x:x+8,y:y+4,fill:'#dfeaf5','font-size':10},String(names.get(n))));});
    }select.onchange=draw;draw();
  }
  function render(data){document.getElementById('identity').textContent=`${L?L.kind(data.identity.kind):'研究结果'} · 本次实际输出；任务编号与原始字段见技术证据`;
    const technical=el('details',undefined,'card technical-evidence');technical.id='technical-evidence';technical.append(el('summary','技术证据：原始字段、状态代码与任务编号（保持原文）'));const raw=el('pre');technical.append(raw);technical.addEventListener('toggle',()=>{if(technical.open&&!raw.textContent)raw.textContent=JSON.stringify(data,null,2);});document.body.append(technical);
    const noStrategyPerformance=data.summary.status==='STRATEGY_NOT_READY_NO_SETTLEMENT'||Boolean(data.summary['summary.no_strategy_performance_reason']);
    if(noStrategyPerformance){const notice=el('section',undefined,'card');notice.id='performance-unavailable';notice.append(el('h2','本次未产生策略绩效'),el('p','没有合格结算，策略收益、波动率和回撤保持未知。纯现金余额仅用于账本核对，不能视为合格策略的收益曲线。'),el('p',display(data.summary['summary.no_strategy_performance_reason']||data.summary.status,'reason'),'muted'));document.getElementById('summary').before(notice);}
    const summary=document.getElementById('summary');Object.entries(data.summary).forEach(([key,value])=>{const card=el('div',undefined,'metric');card.append(el('span',label(key)),el('b',display(value,key)));summary.append(card);});
    const visual=document.getElementById('visual');if(data.identity.kind==='radar'&&data.chart&&window.WorkbenchRadar){const section=el('section',undefined,'card');visual.append(section);window.WorkbenchRadar.render(section,data);}else if(data.identity.kind==='relations'&&window.WorkbenchRelationsExplorer&&data.relations_explorer){summary.before(visual);window.WorkbenchRelationsExplorer.render(visual,data.relations_explorer);}else if(data.identity.kind==='relations')relations(visual,data.top_edges);else if(!noStrategyPerformance)seriesChart(visual,data);
    data.tables.forEach(t=>table(document.getElementById('tables'),t));if(!data.tables.length)document.getElementById('tables').append(el('p','本任务没有表格产物；状态与资格依据显示在上方。','muted'));
  }
  window.WorkbenchOperationReport={render};
})();
