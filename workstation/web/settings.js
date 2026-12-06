"use strict";
(() => {
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const api=(path,options)=>window.WorkbenchRequests.request(path,options);
  const check=(name,label,on,disabled=false)=>`<label class="settings-option"><input type="checkbox" name="${name}" ${on?'checked':''} ${disabled?'disabled':''}><span>${label}</span></label>`;
  const states={NOT_STARTED:'本次后台尚未收到桌面启动请求',RUNNING:'正在逐个启动',COMPLETED:'启动检查完成',DISABLED:'已关闭自动启动',CANCELLED:'后台停止，启动检查已取消',FAILED:'启动检查失败',STARTED:'已启动',ALREADY_RUNNING:'已在运行',BLOCKED:'需要处理'};
  function results(startup){return `<p>${esc(states[startup.status]||startup.status)}${startup.at?' · '+esc(startup.at.replace('T',' ').slice(0,19)):''}</p>${startup.message?`<p>${esc(startup.message)}</p>`:''}${startup.accounts?.length?`<div class="table-wrap"><table class="data-table"><thead><tr><th>账户</th><th>启动状态</th><th>说明</th></tr></thead><tbody>${startup.accounts.map(row=>`<tr><td>${esc(row.name)}</td><td>${esc(states[row.status]||row.status)}</td><td>${esc(window.WorkbenchLabels?.message?.(row.message)||row.message)}</td></tr>`).join('')}</tbody></table></div>`:''}`;}
  async function panel(){
    const data=await api('/api/workbench/settings');
    let desktop=null,error='';try{desktop=await window.AlphaDesktop?.preferences();}catch(e){error=e.message;}
    return `<div class="heading"><div><h1>设置</h1><p class="subtitle">管理桌面启动、模拟账户与通知。</p></div></div><section class="panel"><div class="panel-head"><h2>启动与运行</h2></div><div class="panel-body"><form id="application-settings-form">
      ${check('launch_at_login','开机自动启动（登录 Windows 后打开工作台）',desktop?.launch_at_login,!desktop||desktop.demo)}
      ${check('show_startup_animation','显示启动动画',desktop?.show_startup_animation??true,!desktop)}
      ${check('auto_start_paper','软件启动后，自动启动所有未删除的连续模拟账户',data.settings.auto_start_paper)}
      ${check('allow_python_strategies','允许运行我信任的本地 Python 策略（以当前 Windows 用户权限运行）',data.settings.allow_python_strategies)}<p class="small muted">包括此前手动暂停的账户；已删除账户不会恢复。启动监测后，仍由各策略的时段、数据和成交规则决定是否交易。关闭此项只影响下次启动，当前账户请在连续模拟账户中暂停。</p>
      ${check('notifications','显示桌面运行通知',desktop?.notifications??true,!desktop)}
      ${!desktop?`<p class="notice">${esc(error||'开机启动、动画和桌面通知需在桌面软件中设置。')}</p>`:''}
      <button class="button primary" type="submit">保存设置</button><p id="settings-feedback" role="status"></p></form></div></section>
      <section class="panel"><div class="panel-head"><h2>本次账户自动启动结果</h2><button class="button compact" type="button" id="settings-startup-refresh">刷新结果</button></div><div class="panel-body" id="settings-startup-result">${results(data.startup)}</div></section>`;
  }
  document.addEventListener('submit',async event=>{
    if(event.target.id!=='application-settings-form')return;event.preventDefault();
    const form=event.target,button=form.querySelector('[type=submit]'),feedback=document.getElementById('settings-feedback');button.disabled=true;
    try{
      // Each service persists and confirms its own effective state; never claim OS startup from a checkbox alone.
      if(window.AlphaDesktop)await window.AlphaDesktop.savePreferences(Object.fromEntries(['launch_at_login','show_startup_animation','notifications'].map(key=>[key,form.elements[key].checked])));
      await api('/api/workbench/settings',{method:'POST',body:JSON.stringify({auto_start_paper:form.elements.auto_start_paper.checked,allow_python_strategies:form.elements.allow_python_strategies.checked})});
      feedback.textContent='设置已保存。启动选项将在下次打开软件时生效。';
    }catch(error){feedback.textContent='保存未全部完成，请刷新核对各项实际设置：'+error.message;}finally{button.disabled=false;}
  });
  document.addEventListener('click',async event=>{if(!event.target.closest('#settings-startup-refresh'))return;const target=document.getElementById('settings-startup-result');try{target.innerHTML=results((await api('/api/workbench/settings')).startup);}catch(e){target.textContent=e.message;}});
  window.WorkbenchSettings={panel};
})();


