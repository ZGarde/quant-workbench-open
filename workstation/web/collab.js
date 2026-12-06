'use strict';
(() => {
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const arr=v=>Array.isArray(v)?v:[];
  const box=(title,body)=>`<section class="panel"><div class="panel-head"><h2>${esc(title)}</h2></div><div class="panel-body">${body}</div></section>`;
  const input=(name,title,value,type='text',extra='')=>`<label>${esc(title)}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
  const options=rows=>rows.map(([v,n,disabled])=>`<option value="${esc(v)}" ${disabled?"disabled":""}>${esc(n)}</option>`).join('');
  const select=(name,title,rows)=>`<label>${esc(title)}<select name="${name}">${options(rows)}</select></label>`;
  const form=(kind,body,label='运行新任务')=>`<form data-operation="${kind}"><div class="form-grid">${body}</div><button class="button primary" type="submit">${esc(label)}</button><div class="op-form-status" role="status"></div></form>`;
let codexHandoff=null, resultSelection=0, codexOptions={}, library=[];
const api=(path,data)=>window.WorkbenchRequests.request('/api/workbench/'+path,data===undefined?{}:{method:'POST',body:JSON.stringify(data)});
const strategyOptions=()=>library.map(x=>[x.id,x.name]);
  function codexControls(){
    const f=document.querySelector('form[data-operation="codex_strategy"]');if(!f)return;
    const mode=f.elements.mode.value,universe=f.elements.universe_mode.value;
    for(const [name,visible] of Object.entries({source_strategy_id:mode==='existing_strategy',universe_mode:mode==='new_strategy',industry:mode==='new_strategy'&&universe==='industry',symbols:mode==='new_strategy'&&universe==='custom_symbols',bug_module:mode==='bugfix'})){
      const control=f.elements[name];if(!control)continue;control.disabled=!visible;control.required=visible;control.closest('label').hidden=!visible;
    }
    f.querySelector('[type="submit"]').textContent='在 Codex 当前项目新建会话';
    f.querySelector('[data-codex-help]').textContent=mode==='bugfix'?'把复现步骤、实际现象和期望结果写清楚。要求会带入 Codex 当前项目的新会话，你可以在那里继续讨论、检查修改和验证结果。':mode==='existing_strategy'?'仅本模式参考所选策略的股票池与输入；要求会带入 Codex 新会话，修改结果应另存为新策略。':'新策略独立选择股票池，不要求改造旧策略。股票池和行业来自本机已接入的证券目录，不是历史时点成员；历史回测仍需校验成员和数据覆盖。';
    f.elements.instructions.placeholder=mode==='bugfix'?'例如：在五日分时缩放后出现遮挡；写出操作步骤、期望效果和需要保留的行为。':'写出选股逻辑、因子窗口、组合规则、调仓频率和验证要求；不需要以旧策略为基础。';
  }
  const codexDraftKey='workbench-codex-desktop-draft-v1';
  function saveCodexDraft(f){try{const draft={};for(const control of Array.from(f.elements))if(control.name)draft[control.name]=control.value;sessionStorage.setItem(codexDraftKey,JSON.stringify(draft));}catch(_){}}
  function applyCodexDraft(config){const f=document.querySelector('form[data-operation="codex_strategy"]');if(!f||!config)return;for(const [name,value] of Object.entries(config)){const control=f.elements[name];if(control)control.value=Array.isArray(value)?value.join(', '):value??'';}codexControls();}
  function restoreCodexDraft(){try{applyCodexDraft(JSON.parse(sessionStorage.getItem(codexDraftKey)||'null'));}catch(_){}}
  function safeCodexURL(value){try{const url=new URL(value);return url.protocol==='codex:'&&url.hostname==='new'&&!url.username&&!url.password?url.href:null;}catch(_){return null;}}
  function renderCodexHandoff(record,message='开发要求已保存；等待你在 Codex 新会话点击发送。'){
    const target=document.getElementById('op-codex-handoff');if(!target)return;codexHandoff=record;
    const url=safeCodexURL(record.url);
    target.innerHTML=box('Codex 会话交接',`<p><strong>${esc(record.title)}</strong> · ${esc(record.created_at)}</p><p class="notice" data-codex-open-status role="status">${esc(message)}</p><p>项目：${esc(record.project_path)}。打开草稿不等于已发送，也不代表开发完成；发送后的讨论、代码修改和运行结果请在 Codex 会话中查看。</p><div class="actions">${window.AlphaDesktop?.openCodex?'<button type="button" class="button primary" data-codex-reopen>再次打开 Codex 草稿</button>':url?`<a class="button primary" href="${esc(url)}">打开 Codex 新会话草稿</a>`:'<span>自动打开链接不可用，请复制要求后在 Codex 当前项目新建会话。</span>'}<button type="button" class="button compact" data-codex-copy>复制带项目说明的开发要求</button><button type="button" class="button compact" data-codex-restore>恢复要求到上方表单</button></div><details><summary>查看发送内容与本地保存位置</summary><p class="mono">${esc(record.request_path)}</p><pre class="code">${esc(record.prompt)}</pre></details>`);
  }
  async function openCodexHandoff(record){
    if(!window.AlphaDesktop?.openCodex)return false;
    await window.AlphaDesktop.openCodex({id:record.id});
    return true;
  }
  async function loadCodexHandoff(){const target=document.getElementById('op-codex-handoff'),selection=resultSelection;if(!target)return;try{const record=await api('codex/desktop-handoff');if(target.isConnected&&selection===resultSelection&&record)renderCodexHandoff(record,'上次保存的开发要求。会话中的发送与完成状态请在 Codex 查看。');}catch(error){if(target.isConnected&&selection===resultSelection)target.textContent='上次会话交接暂时无法读取：'+error.message;}}
function formHTML(){ let html=''; const category='codex';
      if(category==='codex')html=box('Codex 协作 · 新策略开发与 Bug 排查',form('codex_strategy',
        select('mode','协作任务',[['new_strategy','从零开发独立策略'],['existing_strategy','参考已有策略开发'],['bugfix','排查并修复 Bug']])+
        input('title','任务 / 策略名称（可留空）','','text','maxlength="150"')+
        select('source_strategy_id','参考策略（仅此模式继承其股票池）',strategyOptions())+
        select('universe_mode','新策略股票池',[['from_prompt','在开发要求中用中文说明'],['custom_symbols','自定义沪深股票池'],['all_shsz',`本机已接入沪深股票 · ${codexOptions.all_shsz_count||0} 只`],['industry','按本地基本信息行业选择']])+
        select('industry','行业（当前基本信息分类）',arr(codexOptions.industries).map(r=>[r.name,`${r.name} · ${r.count} 只`]))+
        `<label class="wide">股票代码<textarea name="symbols" rows="2" placeholder="600000.SH, 000001.SZ；用逗号或空格分隔"></textarea></label>`+
        select('bug_module','问题所在模块',arr(codexOptions.bug_modules).map(r=>[r.id,r.name]))+
        `<p class="section-note wide" data-codex-help></p><label class="wide">开发要求 / 问题描述<textarea name="instructions" rows="8" required maxlength="12000"></textarea></label>`,'在 Codex 当前项目新建会话')+
        `<p class="notice">点击后将要求带入 Codex 软件当前项目的新会话草稿。请在 Codex 中点击发送，之后在那里讨论方案、查看代码修改和测试结果。仅打开草稿不会调用模型；这里也不会把打开会话显示成“开发完成”。</p>`)+`<div id="op-codex-handoff"></div>`;
return html; }
  window.DesktopModules.codex=async ctx=>{
    codexOptions=await api('codex/options');library=codexOptions.strategies;
    if(!ctx.active())return;
    const host=ctx.host;
    host.innerHTML='<div class="heading"><div><h1>Codex 协作</h1><p class="subtitle">写下策略规则，开发工具可在本机项目中编写代码、回测并登记交付。</p></div></div>'+formHTML()+window.WorkbenchCodexDeliveries.panel();
    if(!codexOptions.all_shsz_count){
      const intro=document.createElement('p');intro.className='notice';
      intro.append('本机还没有沪深股票数据。你可以先写策略，回测前请');
      const link=document.createElement('a');link.href='#data';link.textContent='连接自己的数据服务商或导入 CSV';intro.append(link,'。');
      if(window.AlphaDesktop?.openDemo){
        const tryDemo=document.createElement('button');tryDemo.type='button';tryDemo.className='button compact';
        tryDemo.textContent='在独立示例工作区试用';
        tryDemo.onclick=()=>window.AlphaDesktop.openDemo().catch(e=>ctx.notify(e.message));
        intro.append(' ',tryDemo);
      }
      host.querySelector('.heading').after(intro);
    }
    window.WorkbenchCodexDeliveries.mount(host.querySelector('#codex-deliveries'));
    const setup=document.createElement('details');
    const setupTitle=document.createElement('summary');setupTitle.textContent='在其他开发工具中连接本机工作台（MCP）';
    const configView=document.createElement('pre');configView.className='code';
    setup.append(setupTitle,configView);host.append(setup);
    setup.ontoggle=async()=>{if(setup.open&&!configView.textContent){try{configView.textContent=JSON.stringify(await api('codex/mcp-config'),null,2);}catch(e){configView.textContent=e.message;}}};
    restoreCodexDraft();codexControls();loadCodexHandoff();
    const f=host.querySelector('form'), status=f.querySelector('.op-form-status');
    const platform=document.createElement('label');platform.textContent='协作平台';
    const selectPlatform=document.createElement('select');selectPlatform.add(new Option('Codex 桌面','codex'));selectPlatform.add(new Option('其他开发工具 · 复制要求','other'));
    platform.append(selectPlatform);f.querySelector('.form-grid').prepend(platform);
    function update(){codexControls();if(selectPlatform.value==='other')f.querySelector('[type=submit]').textContent='生成开发要求并复制';}
    f.onchange=()=>{saveCodexDraft(f);update();};
    f.oninput=()=>saveCodexDraft(f);
    f.onsubmit=async event=>{
      event.preventDefault();const button=f.querySelector('[type=submit]');button.disabled=true;
      try{
        const data=Object.fromEntries(new FormData(f));
        if(!data.title?.trim())data.title=data.instructions.trim().split(/\r?\n/)[0].slice(0,50);
        if(data.symbols)data.symbols=data.symbols.split(/[,，\s]+/).filter(Boolean);
        const record=await api('codex/desktop-handoff',data);
        let message='开发要求已保存。可打开 Codex 草稿，或复制要求到其他开发工具。';
        if(selectPlatform.value==='other'){
          try{await navigator.clipboard.writeText(record.project_path+'\n'+record.prompt);message='已复制项目和要求，可粘贴到你的开发工具。';}catch{message='开发要求已保存，请展开交接内容手动复制。';}
        }else if(window.AlphaDesktop?.openCodex){
          try{await openCodexHandoff(record);message='已请求打开 Codex，请在草稿中点击发送。';}
          catch(e){message='要求已保存，可复制到开发工具。'+e.message;}
        }
        status.textContent=message;renderCodexHandoff(record,message);
      }catch(e){status.textContent=e.message;}finally{button.disabled=false;}
    };
    host.addEventListener('click',async e=>{
      const b=e.target.closest('button');if(!b||!codexHandoff)return;
      try{
        if(b.hasAttribute('data-codex-reopen'))await openCodexHandoff(codexHandoff);
        if(b.hasAttribute('data-codex-copy')){await navigator.clipboard.writeText(codexHandoff.project_path+'\n'+codexHandoff.prompt);b.textContent='已复制项目路径与要求';}
        if(b.hasAttribute('data-codex-restore')){applyCodexDraft(codexHandoff.config);update();}
      }catch(error){ctx.notify(error.message);}
    });
    return ()=>window.WorkbenchCodexDeliveries.unmount();
  };
})();






