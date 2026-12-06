'use strict';
(() => {
  const modules = window.DesktopModules;
  const links = [
    ['backtests','策略与回测','▥'], ['watch','实时盯盘','◉'], ['commodities','商品期货产业链','⌖'],
    ['index-options','期权行情','∿'], ['radar','资金流雷达','◎'], ['paper','连续模拟账户','▣'],
    ['account-comparison','账户走势对比','∿'], ['data','数据与接口','▧'], ['codex','Codex 协作','⌁'],
    ['reports','报告中心','▱'], ['learning','代码学习','⌥'], ['settings','设置','⚙']
  ];
  const el = id => document.getElementById(id);
  let current, revision=0, dispose, learner;
  const api = (path, opts={}) => window.WorkbenchRequests.request(path,opts);
  function notify(text) {
    const item = document.createElement('div');
    item.className = 'notice';
    item.textContent = String(text);
    el('notifications').append(item);
    setTimeout(()=>item.remove(),5000);
  }
  modules.settings = async ctx => {
    const html=await window.WorkbenchSettings.panel();
    if(ctx.active()) ctx.host.innerHTML=html;
  };
  modules.learning = async ctx => {
    learner ||= (await import('./learning.js')).page;
    if(!ctx.active()) return;
    ctx.host.innerHTML=learner.panel();
    learner.mount();
    return ()=>learner.unmount();
  };
  window.WorkbenchActions = {async mountLearningStrategySource(host){
    const result=await api('/api/research/strategies');
    const rows=Array.isArray(result)?result:(result.strategies||result.items||[]);
    const select=document.createElement('select');
    select.setAttribute('aria-label','选择策略');
    const pre=document.createElement('pre');
    pre.className='code';
    for(const row of rows) select.add(new Option(row.name||row.id,row.id));
    const update=async ()=>{
      const row=rows.find(r=>r.id===select.value);
      if(!row){pre.textContent='当前尚无策略。';return;}
      const result=await api('/api/workbench/learning/strategy/'+encodeURIComponent(row.id));
      pre.textContent=result.content;
    };
    select.onchange=()=>update().catch(e=>pre.textContent=e.message);
    host.replaceChildren(select,pre);
    await update();
  }};
  async function refresh() {
    let last='codex';
    try{last=localStorage.getItem('alpha.lastDesktopModule')||last;}catch{}
    const name=location.hash.slice(1).split('?')[0]||last;
    const entry=links.find(x=>x[0]===name)||links[0];
    const version=++revision;
    if(dispose) {dispose();dispose=null;}
    current=entry[0];
    try{localStorage.setItem("alpha.lastDesktopModule",current);}catch{}
    const host=document.createElement('div');host.className='module-body';
    el('main').replaceChildren(host);
    el('navigation').replaceChildren(...links.map(([id,title,icon])=>{
      const link=document.createElement('a');
      link.className='nav-link'+(id===current?' active':'');
      link.href='#'+id;
      if(id===current) link.setAttribute('aria-current','page');
      const mark=document.createElement('span');mark.className='nav-icon';mark.setAttribute('aria-hidden','true');mark.textContent=icon;
      const text=document.createElement('span');text.textContent=title;link.append(mark,text);return link;
    }));
    el('page-label').textContent=entry[1];
    host.textContent='正在读取'+entry[1]+'…';
    const ctx={host,api,notify,refresh,active:()=>revision===version};
    try{
      if(typeof modules[current]!=='function') throw Error('模块入口未安装');
      const cleanup=await modules[current](ctx);
      if(ctx.active()){
        if(typeof cleanup==='function')dispose=cleanup;
        el('last-refresh').textContent=new Date().toLocaleTimeString();
      } else if(typeof cleanup==='function' && current!==entry[0])cleanup();
    }catch(error){if(ctx.active())host.textContent=entry[1]+'读取失败：'+error.message;}
  }
  async function tasks(id){
    const data=await api('/api/workbench/tasks?summary=true');
    const d=el('detail-dialog'),body=el('detail-body');
    body.replaceChildren();
    if(id){
      const pre=document.createElement('pre');pre.className='code';
      pre.textContent=JSON.stringify(await api('/api/research/reports/'+encodeURIComponent(id)),null,2);
      body.append(pre);
    } else {
      for(const row of data.tasks){
        const p=document.createElement('p');const b=document.createElement('button');b.type='button';b.className='button';b.textContent=row.title;
        b.onclick=()=>tasks(row.id).catch(e=>notify(e.message));p.append(b,document.createTextNode(' · 已完成'));body.append(p);
      }
      if(!body.childElementCount)body.textContent='还没有保存的回测。';
    }
    el('detail-title').textContent=id?'运行记录':'工作台任务';
    if(!d.open)d.showModal();
  }
  async function status(){
    try{
      const [service,jobs]=await Promise.all([api('/api/workbench/status'),api('/api/workbench/tasks?summary=true')]);
      const chip=document.querySelector('.local-chip');
      if(service.demo){chip.textContent='示例工作区 · 全部为合成行情';document.title='Alpha 工作台 · 合成行情示例';}
      el('connection-label').textContent='本地服务已连接';el('connection-dot').className='status-dot online';
      el('task-monitor').textContent='任务 '+jobs.tasks.length;
    }catch{el('connection-label').textContent='本地服务连接中断';el('connection-dot').className='status-dot';}
    el('server-clock').textContent=new Date().toLocaleTimeString();
  }
  document.addEventListener('click',e=>{const item=e.target.closest('[data-task]');if(item)tasks(item.dataset.task).catch(x=>notify(x.message));});
  el('refresh').onclick=refresh;
  el('close-detail').onclick=()=>el('detail-dialog').close();
  el('task-monitor').onclick=()=>tasks().catch(e=>notify(e.message));
  window.addEventListener('hashchange',refresh);
  refresh();status();setInterval(status,15000);
})();


