/* All source text stays in this browser. A local feed is read by its listed filename. */
(() => {
  'use strict';
  const core=globalThis.PublicMarket, key='qw-open.markets.v1';
  const localFeeds=location.protocol==='http:' && location.hostname==='127.0.0.1';
  const imported={}, samples={}, status={};
  const labels={stocks:'股票日线',ticks:'盘中报价',commodities:'产业链报价',options:'期权合约链'};
  let saved={}, epoch=0, watching=false, pending=false, mounted=null, tab='', feedFiles=[], feedError='', pollStatus='';
  let watchMode='', watchFilter='', chosenDate='', chosenChain='', optTerms='', settle=null, sizes=new Map();
  const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
  const format=n=>number.format(n);
  function time(s){return new Date(s).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});}
  function el(tag,text='',cls=''){const x=document.createElement(tag);if(text!=='')x.textContent=text;if(cls)x.className=cls;return x;}
  function button(text,action){const x=el('button',text,'md-button');x.type='button';x.addEventListener('click',action);return x;}
  function para(host,text){host.append(el('p',text,'md-note'));}
  function selection(pairs,value,onChange,label){
    const field=el('label',label,'md-field'),select=el('select');
    for (const [val,text] of pairs) {const option=el('option',text);option.value=val;select.append(option);}
    select.value=value;select.addEventListener('change',()=>onChange(select.value));field.append(select);return field;
  }
  function table(host,head,rows) {
    const wrap=el('div','','md-scroll'), grid=el('table'), thead=el('thead'), tr=el('tr');
    for(const c of head)tr.append(el('th',c));thead.append(tr);grid.append(thead);
    const body=el('tbody');for(const row of rows){const line=el('tr');for (const cell of row) {
      const td=el('td');if(cell instanceof Node)td.append(cell);else td.textContent=cell;line.append(td);
    }body.append(line);}grid.append(body);wrap.append(grid);host.append(wrap);
    if(!rows.length)para(host,'这个范围内没有数据。');
  }
  function dataset(kind){return imported[kind] || sample(kind);}
  function sample(kind) {
    if(samples[kind])return samples[kind];
    const s=core.schemas[kind];
    const rows={ticks:[
      ['2025-07-23T14:30:00+08:00','SIM-01',13.65,13.57],['2025-07-23T14:31:00+08:00','SIM-01',13.67,13.57],
      ['2025-07-23T14:30:00+08:00','SIM-02',19.68,19.50]],
      commodities:[['2025-07-22','黑色冶金','上游','SIM-ORE','矿石到岸',86.2,'美元/吨'],['2025-07-23','黑色冶金','上游','SIM-ORE','矿石到岸',87.3,'美元/吨'],
      ['2025-07-22','黑色冶金','中游','SIM-HRC','钢材远月合约',4930,'元/吨'],['2025-07-23','黑色冶金','中游','SIM-HRC','钢材远月合约',5040,'元/吨'],
      ['2025-07-22','黑色冶金','下游','SIM-PLATE','汽车板现货',4050,'元/吨'],['2025-07-23','黑色冶金','下游','SIM-PLATE','汽车板现货',4100,'元/吨']],
      options:[['2025-07-23','SIM-INDEX','SIM-C-4000','2025-09-19','C',4000,85.2,4038,100],['2025-07-23','SIM-INDEX','SIM-P-4000','2025-09-19','P',4000,47.2,4038,100],
      ['2025-07-23','SIM-INDEX','SIM-C-4100','2025-09-19','C',4100,27.2,4038,100],['2025-07-23','SIM-INDEX','SIM-P-4100','2025-09-19','P',4100,89.2,4038,100]]};
    if(kind==='stocks'){
      const r=[
        ['2025-07-21','SIM-01',13.47,13.58,'样例·材料',93142],['2025-07-21','SIM-02',19.59,19.55,'样例·制造',223641],['2025-07-21','SIM-03',20.83,20.90,'样例·消费',226883],
        ['2025-07-22','SIM-01',13.62,13.57,'样例·材料',-404616],['2025-07-22','SIM-02',19.52,19.50,'样例·制造',379930],['2025-07-22','SIM-03',21.04,20.99,'样例·消费',1220423],
        ['2025-07-23','SIM-01',13.56,13.69,'样例·材料',-805893],['2025-07-23','SIM-02',19.50,19.71,'样例·制造',283910],['2025-07-23','SIM-03',21.07,21.12,'样例·消费',74934]];
      samples[kind]=core.parse([[...s,'sector','net_flow'],...r].map(x=>x.join(',')).join('\n'),'demo:合成日线与资金流快照');
    }else samples[kind]=core.parse([s,...rows[kind]].map(x=>x.join(',')).join('\n'),'demo:合成'+labels[kind]);
    return samples[kind];
  }
  function load() {
    try{
      const contents=JSON.parse(localStorage.getItem(key) || '{}');
      for(const k of Object.keys(labels)){
        const record=contents?.[k];if(!record)continue;
        const data=core.parse(record.text,record.source);
        if(k===data.kind){saved[k]=record;imported[k]=data;}
      }
    }catch{pollStatus='部分本地数据未恢复，可在数据与接口重新导入。';}
  }
  load();
  function update(kind){
    if(kind==='stocks')window.dispatchEvent(new Event('market-changed'));
    if(mounted?.isConnected && (kind==='stocks'||tab==='data'||tab==='watch'||tab===kind || (kind==='commodities'&&tab==='commodities'))) draw();
  }
  function accept(data,text,modifiedAt=''){
    if(imported[data.kind]?.source===data.source && saved[data.kind]?.text===text) return;
    const next={...saved,[data.kind]:{source:data.source,text,modifiedAt}};
    // Never tell the user an import succeeded if quota denied the commit.
    try {localStorage.setItem(key,JSON.stringify(next));}
    catch{throw Error('浏览器存储不足或不可用，未替换现有数据。请缩小 CSV 或释放此站点存储空间。');}
    saved=next;imported[data.kind]=data;status[data.kind]='已载入 '+data.rows.length+' 行';epoch++;
    if(data.kind==='options'){sizes.clear();settle=null;}
    update(data.kind);
  }
  function reset(kind){
    const next={...saved};delete next[kind];
    try{localStorage.setItem(key,JSON.stringify(next));}catch{return tell('浏览器无法保存切换。');}
    saved=next;delete imported[kind];delete status[kind];epoch++;update(kind);
  }
  function tell(msg){pollStatus=msg;if(mounted?.isConnected)draw();}
  function rootSection(title,ds){
    const h=el('section','','market-pane');h.setAttribute('aria-label',title);
    if(ds){
      const example=ds.source.startsWith('demo:') || ds.rows.every(r=>r.symbol.startsWith('SIM-'));
      para(h,(example?'合成样例':'已载入')+' · '+ds.label+' · '+ds.rows.length+' 条记录');
      if(ds.source.startsWith('feed:') && (feedError||status[ds.kind]))para(h,feedError || status[ds.kind]);
    }
    return h;
  }
  function link(text,path){const a=el('a',text);a.href=path;a.download='';return a;}
  function specificHelp(kind){
    return {stocks:'价格单位元，最多两位小数。每个交易日须含同一组证券，仅录入已收盘的完整日线；按日期自动排序。可选 sector 行业、net_flow 当日净流入（元）。',
      ticks:'time 使用带时区的时间，如 2025-07-23T14:30:00+08:00。last 为最新价，previous_close 为昨收。',
      commodities:'chain 为产业链，stage 为上游、中游或下游等环节。close 为当期价格，unit 为报价单位，各环节按自身单位对比。',
      options:'type 为 C 或 P。premium 与 strike、spot 使用同一标的报价单位，multiplier 为每单位报价对应的合约金额乘数。'}[kind];
  }
  async function upload(file){
    if(!file)return; const token=++epoch;
    try{
      if(file.size>core.maxLength)throw Error('文件超过 2 MB，请缩小日期或股票范围。');
      const content=await file.text();if(epoch!==token)return;
      const data=core.parse(content,'upload:'+file.name);accept(data,content);
      tell('已导入 '+file.name+'，共 '+data.rows.length+' 条。');
    }catch(e){tell(e.message);}
  }
  function dataPane(){
    const p=rootSection('数据与接口');
    const input=el('input');input.type='file';input.accept='.csv,text/csv';input.setAttribute('aria-label','导入 UTF-8 行情 CSV');
    input.addEventListener('change',()=>upload(input.files[0]));p.append(input);
    para(p,'按 CSV 表头自动识别类型。每种类型保留一个当前数据源，导入同名完整文件可追加新交易日。股票日线导入后供策略与回测、模拟账户使用。');
    for (const kind of Object.keys(labels)){
      const block=el('details','','md-details'), summary=el('summary',labels[kind]+' · '+(imported[kind]?.label || '合成样例'));
      block.append(summary,el('code',core.schemas[kind].join(',')));para(block,specificHelp(kind));block.append(link('下载合成 CSV 样例','examples/'+kind+'.csv'));
      if(kind==='stocks'){block.append(document.createTextNode(' · '),link('下载同名后续样例（延长十天）','examples/stock-append/stocks.csv'));}
      if(imported[kind]){
        if(status[kind])para(block,status[kind]);block.append(button('切回内置样例',()=>reset(kind)));
      }
      p.append(block);
    }
    p.append(el('h3','本机 feed 目录'));
    if(localFeeds){
      para(p,'将 UTF-8 CSV 放入独立软件的 feeds 文件夹，选择文件后每 15 秒检查一次更新。行情时间由供数文件决定。');
      p.append(button('检查可用文件',()=>refreshFeeds(true)));
      for(const f of feedFiles)p.append(button('接入 '+f.name,()=>pickFeed(f.name)));
      if(feedError)para(p,feedError);
    }else para(p,'此页面支持手工导入和更新 CSV。通过本机启动器打开工作台后，可订阅 feeds 文件夹。');
    if(pollStatus){const msg=el('p',pollStatus,'md-note');msg.setAttribute('role','status');p.append(msg);}return p;
  }
  function dated(p,ds){
    const dates=[...new Set(ds.rows.map(r=>r.date))];
    const date=dates.includes(chosenDate)?chosenDate:dates[dates.length-1];
    p.append(selection(dates.slice().reverse().map(d=>[d,d]),date,d=>{chosenDate=d;draw();},'行情日'));
    return date;
  }
  function watchPane(){
    const mode=watchMode || (imported.ticks?'ticks':imported.stocks?'stocks':'ticks'),ds=dataset(mode);
    const p=rootSection('实时盯盘',ds);
    p.append(selection([['ticks','盘中快照'],['stocks','收盘日线']],mode,v=>{watchMode=v;draw();},'报价类型'));
    const filter=el('input');filter.type='search';filter.placeholder='筛选代码';filter.value=watchFilter;filter.setAttribute('aria-label','筛选代码');
    const apply=()=>{watchFilter=filter.value.trim();draw();};filter.addEventListener('change',apply);p.append(filter);
    let rows;
    if(mode==='ticks'){
      const latest=new Map();for(const r of ds.rows)latest.set(r.symbol,r);
      rows=[...latest.values()].sort((a,b)=>b.time.localeCompare(a.time)).map(r=>[r.symbol,format(r.last),format(r.previous_close),format((r.last/r.previous_close-1)*100)+'%',time(r.time)]);
    }else{
      const m=ds.market,n=m.dates.length-1;
      rows=m.symbols.map((s,i)=>[s,format(m.bars[n][i].close/100),n?format(m.bars[n-1][i].close/100):'—',n?format((m.bars[n][i].close/m.bars[n-1][i].close-1)*100)+'%':'—',m.dates[n]]);
    }
    para(p,(ds.source.startsWith('feed:')?'自动检查本机 feed，每 15 秒一次。':'静态行情快照。')+' 时间列为北京时间或交易日。');
    table(p,['代码','报价','前收','涨跌幅','行情时间'],rows.filter(r=>r[0].toLowerCase().includes(watchFilter.toLowerCase())));return p;
  }
  function radarPane(){
    const ds=dataset('stocks'),p=rootSection('资金流雷达',ds),date=dated(p,ds);
    const f=core.flows(ds.rows,date);
    para(p,'净流入取自 net_flow 字段。'+date+' 覆盖 '+f.known+' / '+f.count+' 个标的；缺少资金流的记录不参与合计。');
    table(p,['行业','当日净流入（元）'],f.groups.map(([sector,value])=>[sector,format(value)]));return p;
  }
  function commoditiesPane(){
    const ds=dataset('commodities'),p=rootSection('商品期货产业链',ds),date=dated(p,ds);
    const chains=[...new Set(ds.rows.filter(r=>r.date===date).map(r=>r.chain))];
    const chain=chains.includes(chosenChain)?chosenChain:chains[0];
    p.append(selection(chains.map(c=>[c,c]),chain,v=>{chosenChain=v;draw();},'产业链'));
    const previous=new Map(),current=[];
    for(const r of ds.rows)if(r.chain===chain && r.date<=date){
      const key=JSON.stringify([r.stage,r.symbol]);if(r.date===date)current.push({r,prev:previous.get(key)});else previous.set(key,r);
    }
    const rank=x=>({'上游':0,'中游':1,'下游':2}[x]??3);
    current.sort((a,b)=>rank(a.r.stage)-rank(b.r.stage)||a.r.symbol.localeCompare(b.r.symbol));
    para(p,'各环节与该标的上一期可用报价比较。');
    table(p,['环节','品种 / 合约','报价','单位','较上期','比较日期'],current.map(({r,prev})=>[r.stage,r.name+' · '+r.symbol,format(r.close),r.unit,prev?format((r.close/prev.close-1)*100)+'%':'—',prev?.date||'—']));return p;
  }
  function optionsPane(){
    const ds=dataset('options'),p=rootSection('期权行情',ds),date=dated(p,ds);
    const rows=ds.rows.filter(r=>r.date===date), group=r=>JSON.stringify([r.underlying,r.expiry]);
    const terms=[...new Set(rows.map(group))], chosen=terms.includes(optTerms)?optTerms:terms[0];
    const contracts=rows.filter(r=>group(r)===chosen).sort((a,b)=>a.strike-b.strike||a.type.localeCompare(b.type));
    p.append(selection(terms.map(k=>[k,JSON.parse(k).join(' · ')]),chosen,v=>{optTerms=v;settle=null;draw();},'标的与到期日'));
    const calc=el('output','','md-output'), settleInput=el('input'),inputs=[];
    function updatePayoff(){try{
      const legs=inputs.map(({row,input})=>({row,quantity:input.value===''?0:input.valueAsNumber}));
      calc.textContent='到期净损益：'+format(core.payoff(legs,settleInput.valueAsNumber))+' 元';
    }catch(e){calc.textContent=e.message;}}
    const quotes=contracts.map(r=>{
      const id=JSON.stringify([ds.source,date,group(r),r.symbol]),q=el('input');q.type='number';q.min='-10000';q.max='10000';q.step='1';q.value=sizes.get(id)??'0';q.setAttribute('aria-label',r.symbol+' 合约数量');
      inputs.push({row:r,input:q});q.addEventListener('input',()=>{sizes.set(id,q.value);updatePayoff();});
      return [r.symbol,r.type==='C'?'看涨':'看跌',format(r.strike),format(r.premium),format(r.spot),format(r.multiplier),q];
    });
    table(p,['合约','方向','行权价','权利金','标的现价','乘数','手数'],quotes);
    para(p,'输入正手数买入、负手数卖出。组合以当日权利金建仓，按同一到期结算价计算内在价值，未计手续费、滑点和保证金。');
    const lab=el('label','到期结算价','md-field');settleInput.type='number';settleInput.min='0';settleInput.step='any';settleInput.value=settle??contracts[0].spot;
    settleInput.addEventListener('input',()=>{settle=settleInput.value;updatePayoff();});lab.append(settleInput);p.append(lab,calc);updatePayoff();return p;
  }
  function draw(){
    if(!mounted?.isConnected)return;
    const fn={data:dataPane,watch:watchPane,commodities:commoditiesPane,options:optionsPane,radar:radarPane}[tab];
    if(fn)mounted.replaceChildren(fn());
  }
  async function request(path){
    const res=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(8000)});if(!res.ok)throw Error('HTTP '+res.status);return res;
  }
  async function pickFeed(name){
    const token=++epoch;
    try{const res=await request('/api/feeds/'+encodeURIComponent(name));const text=await res.text();if(token!==epoch)return;
      const data=core.parse(text,'feed:'+name);accept(data,text,feedFiles.find(f=>f.name===name)?.modifiedAt || '');tell('已接入 '+name);
    }catch(e){if(epoch===token)tell('接入失败：'+e.message);}
  }
  async function refreshFeeds(manual=false){
    if(pending || !localFeeds)return;
    pending=true;
    let changed=false;
    try{
      const result=await (await request('/api/feeds')).json();
      if(!Array.isArray(result.files))throw Error('无效的文件清单');
      const files=result.files.filter(f=>typeof f?.name==='string' && typeof f.modifiedAt==='string');
      changed=JSON.stringify(feedFiles)!==JSON.stringify(files)||Boolean(feedError);
      feedFiles=files;feedError='';
      for(const [kind,r] of Object.entries({...saved})){
        if(!r.source.startsWith('feed:'))continue;
        try{
          const name=r.source.slice(5),f=files.find(item=>item.name===name);
          if(!f)throw Error('文件已移出 feeds');
          if(r.modifiedAt!==f.modifiedAt){
            const text=await (await request('/api/feeds/'+encodeURIComponent(name))).text();if(saved[kind]!==r)continue;
            const data=core.parse(text,r.source);if(data.kind!==kind)throw Error('文件类型已改变');
            if(text!==r.text)accept(data,text,f.modifiedAt);
            else r.modifiedAt=f.modifiedAt;
          }
          status[kind]='最近检查 '+time(Date.now());
        }catch(err){status[kind]='更新失败，保留上次行情：'+err.message;}
      }
      if(manual)pollStatus=files.length?'已发现 '+files.length+' 个 CSV。':'目录中尚无 CSV。';
    }catch(e){feedError='无法读取本机 feed，保留原行情：'+e.message;changed=true;}
    finally{pending=false;if(mounted?.isConnected && ((tab==='data'&&(manual||changed))||tab==='watch'&&saved[watchMode||'ticks']?.source.startsWith('feed:')))draw();}
  }
  window.MarketDesk={
    activeMarket:()=>imported.stocks?.market || null,
    render(host,id){
      if(tab!==id){chosenDate='';optTerms='';settle=null;}
      mounted=host;tab=id;draw();
      if(id==='data' && !watching){watching=true;refreshFeeds();}
    }
  };
  if(localFeeds)setInterval(()=>{if(!document.hidden && Object.values(saved).some(r=>r.source.startsWith('feed:')))refreshFeeds();},15000);
})();
