// Public desktop protocol: https://learn.chatgpt.com/docs/reference/commands
// Prefills a new chat. Never claims a submitted thread or completed strategy.
const path=require('node:path');

function codexDraftUrl(record, project){
  if(!record||path.resolve(record.project_path||'').toLowerCase()!==path.resolve(project).toLowerCase()||
      typeof record.prompt!=='string'||!record.prompt.trim())throw Error('Codex 任务项目或草稿无效');
  const url='codex://new?path='+encodeURIComponent(path.resolve(project))+'&prompt='+encodeURIComponent(record.prompt);
  if(url.length>8000)throw Error('Codex 草稿过长，请重新保存任务');
  return url;
}

function createCodexHandoff({project,request,openExternal}){
  return async function openCodex(value){
    if(!value||Object.keys(value).length!==1||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id))throw Error('无效的 Codex 交接记录');
    const record=await request('/api/workbench/codex/desktop-handoff/'+value.id);
    const allowed=record.config?.mode==='bugfix'?path.join(path.dirname(project),'development','workstation'):project;
    const url=codexDraftUrl(record,allowed);
    try{await openExternal(url);}
    catch(_){throw Error('无法打开 Codex 桌面软件。请确认已安装并可打开 Codex，或复制开发要求后手动新建会话。');}
    return {status:'OPEN_REQUESTED',id:value.id};
  };
}
function createCodexDeliveryOpener({request,openExternal}){
  return async function openCodexDelivery(value){
    if(!value||Object.keys(value).length!==1||typeof value.id!=='string'||!/^[a-f0-9]{32}$/.test(value.id))throw Error('无效的开发交付编号');
    const record=await request('/api/workbench/codex/deliveries/'+value.id);
    if(typeof record.thread_id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(record.thread_id))throw Error('这份交付尚未记录 Codex 会话，请按任务名称查找');
    await openExternal('codex://threads/'+record.thread_id);
    return {status:'OPEN_REQUESTED',id:value.id};
  };
}
module.exports={createCodexHandoff,codexDraftUrl,createCodexDeliveryOpener};

