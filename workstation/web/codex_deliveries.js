/* Saved development receipts. A completed chat is not automatically a runnable strategy. */
'use strict';
(() => {
  const base='/api/workbench/codex/deliveries';
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const arr=value=>Array.isArray(value)?value:[];
  const api=(path,options)=>window.WorkbenchRequests.request(path,options);
  const codeLabels={ready:'代码已交付',partial:'部分代码已交付',blocked:'代码验收受阻',not_run:'代码尚未验收'};
  const backtestLabels={passed:'回测验收通过（见报告范围）',blocked:'回测受阻',not_run:'尚未运行回测',partial:'回测仅覆盖部分范围'};
  const integrationLabels={not_registered:'尚未接入回测策略库',registered_unavailable:'已登记回测策略，暂不可运行',available:'已接入回测策略库',unknown:'回测策略库状态暂无法核验'};
  let current=null,latest=null,pending=null,pendingKind=null,timer=null;

  function panel(){return `<section class="panel codex-deliveries-panel" id="codex-deliveries" aria-labelledby="codex-deliveries-heading"><div class="panel-head"><h2 id="codex-deliveries-heading">新策略与开发交付</h2><button type="button" class="button compact" data-delivery-refresh>刷新交付</button></div><div class="panel-body"><p class="section-note">Codex 完成交付登记后，这里会显示新代码、报告和仍需处理的问题，顶部会提示未读交付。页面每 5 秒读取本地记录。回测入口以“软件接入”状态为准；连续模拟还需独立的模拟适配器和账户资格。</p><p data-delivery-feedback role="status">正在读取开发交付…</p><div data-delivery-list></div><details class="codex-delivery-help"><summary>以后怎样让 Codex 把完成结果带回这里？</summary><p>在本页发起的开发要求会附带交付登记说明。请让开发会话完成代码与验证后登记交付，明确报告位置、测试范围和未完成事项。工作台读取登记结果后显示提醒；它不会仅凭会话结束就宣称策略已可运行。</p></details></div></section>`;}

  function alive(state){return Boolean(state&&current===state&&state.host.isConnected);}
  function feedback(message,state=current){if(alive(state)){const target=state.host.querySelector('[data-delivery-feedback]');if(target.textContent!==message)target.textContent=message;}}
  let previousUnread=null;
  function updateBadge(data,error){
    const badge=document.getElementById('codex-delivery-badge');if(!badge)return;
    if(error){badge.title='开发交付暂时无法读取；点击进入后可重试。';return;}
    const unread=Math.max(0,Math.trunc(Number(data.unread_count)||0));
    if(previousUnread!==null && unread>previousUnread)window.AlphaDesktop?.notify?.('收到 '+(unread-previousUnread)+' 条新的开发交付').catch(()=>{});
    previousUnread=unread;
    badge.textContent=unread?`开发交付 · ${unread} 条未读`:'开发交付';
    badge.classList.toggle('has-unread',unread>0);
    badge.setAttribute('aria-label',unread?`查看开发交付，${unread} 条未读`:'查看开发交付');
    badge.title=unread?'有新的代码、报告或交付状态，请查看验收范围。':'查看代码、报告、回测验收与软件接入状态';
  }
  function artifactCard(delivery,artifact,index){
    const expected=`${base}/${encodeURIComponent(delivery.id)}/artifacts/${index}`;
    const valid=artifact.valid===true&&artifact.url===expected;
    const label=artifact.label||({report:'研究报告',source:'策略代码',code:'策略代码',manual:'使用说明',tests:'验证记录'}[artifact.kind])||'交付文件';
    return `<div class="codex-delivery-artifact">${valid?`<a class="button compact" target="_blank" rel="noopener" href="${esc(expected)}">${esc(label)} ↗</a>`:`<span class="codex-delivery-file-unavailable">${esc(label)} · 暂不可打开</span>`}${!valid?`<small>${esc(artifact.warning||'文件缺失、内容已变更或交付链接未通过核验，请重新登记后查看。')}</small>`:''}</div>`;
  }
  function card(delivery){
    const id=String(delivery.id||''),validation=delivery.validation||{},integration=delivery.integration||{};
    const artifacts=arr(delivery.artifacts),blockers=arr(delivery.blockers),warnings=arr(delivery.warnings);
    const canOpenThread=Boolean(window.AlphaDesktop?.openCodexDelivery&&delivery.thread_id);
    const isStrategy=Boolean(delivery.strategy_id);
    return `<article class="codex-delivery-card ${delivery.read?'':'is-unread'}" data-delivery-id="${esc(id)}"><div class="codex-delivery-title"><h3>${esc(delivery.title||'未命名开发交付')}</h3>${delivery.read?'<span class="codex-delivery-read">已读</span>':'<span class="codex-delivery-unread">新交付</span>'}</div><p class="small muted">登记时间：${esc(String(delivery.created_at||'未记录').replace('T',' '))}</p>${delivery.summary?`<p class="codex-delivery-summary">${esc(delivery.summary)}</p>`:''}<dl class="codex-delivery-status"><div><dt>代码与文件</dt><dd>${esc(codeLabels[validation.code_status]||'状态待核验')}${delivery.artifacts_valid===false?' · 文件核验未通过':''}</dd></div><div><dt>回测验证</dt><dd>${esc(backtestLabels[validation.backtest_status]||'状态待核验')}</dd></div><div><dt>软件接入</dt><dd>${isStrategy?esc(integrationLabels[integration.status]||integration.label||'状态待核验'):'研发 / 修复交付'}</dd></div></dl>${delivery.readiness?.label?`<p class="codex-delivery-readiness"><strong>${esc(delivery.readiness.label)}</strong>${delivery.readiness.description?`<span>${esc(delivery.readiness.description)}</span>`:''}</p>`:''}${isStrategy&&integration.status==='not_registered'?'<p class="section-note">交付保存在下面的代码和报告中，尚未加入软件的策略选择列表。还需接入对应回测与模拟适配器；分钟策略不能直接当作旧版日线策略运行。</p>':''}${blockers.length?`<div class="codex-delivery-blockers"><strong>尚需完成</strong><ul>${blockers.map(item=>`<li>${esc(typeof item==='string'?item:item.message||item.description||'请查看交付报告')}</li>`).join('')}</ul></div>`:''}${warnings.length?`<p class="codex-delivery-warning">交付核验提醒：${warnings.map(item=>esc(typeof item==='string'?item:item.message||'交付文件需要重新核验')).join('；')}</p>`:''}<div class="codex-delivery-artifacts">${artifacts.map((artifact,index)=>artifactCard(delivery,artifact,index)).join('')||'<p class="section-note">没有登记可打开的文件。</p>'}</div><div class="actions codex-delivery-actions">${canOpenThread?`<button type="button" class="button compact" data-delivery-action="thread" data-delivery-id="${esc(id)}">继续对应 Codex 会话</button>`:''}${isStrategy&&integration.status==='available'?'<a class="button compact" href="#backtests">前往策略回测</a>':''}<button type="button" class="button compact" data-delivery-action="copy" data-delivery-id="${esc(id)}">复制代码与报告位置</button>${!delivery.read?`<button type="button" class="button compact" data-delivery-action="read" data-delivery-id="${esc(id)}">标为已读</button>`:''}</div><details data-delivery-detail="${esc(id)}"><summary>交付位置与技术标识（便于其他 AI 接续）</summary><dl class="codex-delivery-paths"><dt>交付编号</dt><dd>${esc(id)}</dd>${isStrategy?`<dt>策略编号</dt><dd>${esc(delivery.strategy_id)}</dd>`:''}${delivery.thread_id?`<dt>Codex 会话编号</dt><dd>${esc(delivery.thread_id)}</dd>`:''}${artifacts.map(artifact=>`<dt>${esc(artifact.label||artifact.kind||'交付文件')}</dt><dd>${esc(artifact.absolute_path||artifact.path||'未记录')}</dd>`).join('')}</dl></details></article>`;
  }
  function render(state,data){
    if(!alive(state))return;
    const signature=JSON.stringify(data.deliveries);
    if(state.signature!==signature){
      const opened=new Set(Array.from(state.host.querySelectorAll('[data-delivery-detail]')).filter(node=>node.open).map(node=>node.dataset.deliveryDetail));
      const focused=document.activeElement;
      const focusAction=state.host.contains(focused)?focused?.dataset?.deliveryAction:null,focusId=focused?.dataset?.deliveryId;
      state.host.querySelector('[data-delivery-list]').innerHTML=data.deliveries.map(card).join('')||'<p class="notice">尚未收到新的开发交付。打开 Codex 会话并不等于开发完成；会话完成代码、验证与交付登记后会出现在这里。</p>';
      state.host.querySelectorAll('[data-delivery-detail]').forEach(node=>{node.open=opened.has(node.dataset.deliveryDetail);});
      if(focusAction)Array.from(state.host.querySelectorAll('[data-delivery-action]')).find(node=>node.dataset.deliveryAction===focusAction&&node.dataset.deliveryId===focusId)?.focus();
      state.signature=signature;
    }
    feedback(`已读取 ${data.deliveries.length} 项交付${data.unread_count?'，'+data.unread_count+' 项未读':''}。状态以登记的验证范围和当前策略库为准。`,state);
  }
  function validate(data){
    if(!data||!Array.isArray(data.deliveries)||data.deliveries.some(item=>!item||typeof item.id!=='string'))throw Error('交付记录格式不完整');
    return data;
  }
  async function refresh(){
    const full=alive(current);
    if(pending){
      const needsFull=full&&pendingKind==='summary',result=await pending;
      return needsFull&&alive(current)?refresh():result;
    }
    pendingKind=full?'full':'summary';
    pending=(async()=>{
      try{
        // The full inbox validates report files on its first read. Badge counts
        // stay on the normal short request lane and never trigger that scan.
        const data=await api(base+(full?'':'/summary'),{ttl:0,...(full?{timeout:90000}:{})});
        if(full){validate(data);latest=data;render(current,data);}
        else if(!data||!Number.isInteger(data.unread_count)||data.unread_count<0||!Number.isInteger(data.total_count)||data.total_count<0)throw Error('交付数量格式不完整');
        updateBadge(data);return data;
      }
      catch(error){updateBadge(null,error);feedback('开发交付暂时无法读取，保留已显示内容：'+error.message);return null;}
      finally{pending=null;pendingKind=null;}
    })();
    return pending;
  }
  function schedule(){clearTimeout(timer);timer=setTimeout(async()=>{if(document.visibilityState!=='hidden')await refresh();schedule();},5000);}
  function unmount(){if(!current)return;current.host.removeEventListener('click',current.click);current=null;}
  function mount(host=document.getElementById('codex-deliveries')){
    if(current?.host===host)return;
    unmount();if(!host)return;
    const state=current={host,signature:null};
    state.click=async event=>{
      const button=event.target.closest('[data-delivery-action], [data-delivery-refresh]');if(!button||!host.contains(button))return;
      if(button.hasAttribute('data-delivery-refresh')){button.disabled=true;feedback('正在刷新开发交付…',state);await refresh();button.disabled=false;return;}
      const delivery=latest?.deliveries.find(item=>item.id===button.dataset.deliveryId);if(!delivery)return;
      button.disabled=true;
      try{
        const action=button.dataset.deliveryAction;
        if(action==='read'){
          await api(`${base}/${encodeURIComponent(delivery.id)}/read`,{method:'POST',body:'{}'});
          // Finish any older read before fetching the acknowledgement; it must not restore unread state.
          if(pending)await pending;
          await refresh();
        }else if(action==='thread'){
          if(!window.AlphaDesktop?.openCodexDelivery)throw Error('请在桌面软件中打开对应 Codex 会话');
          await window.AlphaDesktop.openCodexDelivery({id:delivery.id});feedback('已请求打开对应 Codex 会话。',state);
        }else if(action==='copy'){
          const text=[delivery.title,`交付编号：${delivery.id}`,delivery.strategy_id?`策略编号：${delivery.strategy_id}`:'',delivery.thread_id?`Codex 会话：${delivery.thread_id}`:'',...arr(delivery.artifacts).map(item=>`${item.label||item.kind||'交付文件'}：${item.absolute_path||item.path||'未记录'}`)].filter(Boolean).join('\n');
          await navigator.clipboard.writeText(text);feedback('已复制代码、报告位置与交付编号。',state);
        }
      }catch(error){feedback('操作未完成：'+error.message,state);}
      finally{button.disabled=false;}
    };
    host.addEventListener('click',state.click);if(latest)render(state,latest);refresh();
  }
  document.addEventListener('click',event=>{if(event.target.closest('#codex-delivery-badge'))window.location.hash='codex';});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='hidden')refresh();});
  window.WorkbenchCodexDeliveries={panel,mount,unmount,refresh};
  refresh();schedule();
})();

