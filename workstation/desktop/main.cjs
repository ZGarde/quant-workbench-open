'use strict';
const {app,BrowserWindow,ipcMain,shell,dialog,Notification}=require('electron');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createPreferences}=require('./preferences.cjs');
const {createCodexHandoff,createCodexDeliveryOpener}=require('./codex_handoff.cjs');
const demo=process.argv.includes('--demo');
const profileRoot=process.env.LOCALAPPDATA || app.getPath('appData');
const state=path.resolve(demo?(process.env.QUANT_WORKBENCH_DEMO_STATE || path.join(profileRoot,'QuantWorkbenchDemo')):(process.env.QUANT_WORKBENCH_STATE || path.join(profileRoot,'QuantWorkbenchDesktop')));
const uiDir=demo?state+'-ui':path.join(state,'desktop');
app.setPath('userData',uiDir);
app.setAppUserModelId('QuantWorkbenchDesktop');
const singleton=app.requestSingleInstanceLock();
if(!singleton) app.quit();
let main,splash,child,base,ready,prefs,closing=false;
function local(url){try{return base && new URL(url).origin===base;}catch{return false;}}
async function request(route){
  const res=await fetch(base+route);
  if(!res.ok)throw Error('本机请求失败 '+res.status);
  return res.json();
}
async function startBackend(){
  const root=app.isPackaged?path.join(process.resourcesPath,'workstation'):path.dirname(__dirname);
  const bundled=path.join(process.resourcesPath,'python','python.exe');
  const python=fs.existsSync(bundled)?bundled:(process.env.QUANT_WORKBENCH_PYTHON||'python');
  const instance=randomUUID().replaceAll('-','');
  ready=path.join(uiDir,'ready-'+instance+'.json');
  const log=fs.openSync(path.join(uiDir,'backend.log'),'a');
  try{
    child=spawn(python,['-X','utf8','-B',path.join(root,'run_desktop.py'),'--state',state,'--ready-file',ready,'--instance',instance,...(demo?['--demo']:[])],
      {cwd:root,stdio:['ignore',log,log],windowsHide:true,env:{...process.env,PYTHONNOUSERSITE:'1',PYTHONUTF8:'1'}});
  }finally{fs.closeSync(log);}
  let failure;
  child.on('error',e=>{failure=e.message;});
  child.on('exit',(code)=>{failure='后台进程退出 '+code;if(main&&!closing)dialog.showErrorBox('工作台后台已退出',failure+'。请重新启动工作台。');});
  const until=Date.now()+90000;
  while(Date.now()<until){
    if(failure)throw Error(failure);
    try{
      const record=JSON.parse(fs.readFileSync(ready,'utf8'));
      if(record.instance===instance && /^http:\/\/127\.0\.0\.1:\d+$/.test(record.base_url)){
        base=record.base_url;
        const health=await request('/api/workbench/status');
        if(health.instance===instance)return;
      }
    }catch{}
    await new Promise(r=>setTimeout(r,200));
  }
  throw Error('工作台未能连接后台。日志位于 '+path.join(uiDir,'backend.log'));
}
function native(name,handler){
  ipcMain.handle(name,(event,value)=>{
    if(!main||event.sender!==main.webContents||!local(event.senderFrame?.url))throw Error('窗口已关闭');
    return handler(value);
  });
}
function publicLink(value){
  try {
    const url=new URL(value);
    return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;
  } catch{return null;}
}
function openReference(url){
  const target=publicLink(url);
  if(target)shell.openExternal(target).catch(()=>{});
}
function guard(win){
  win.webContents.on('will-navigate',(event,url)=>{if(!local(url)){event.preventDefault();openReference(url);}});
  win.webContents.setWindowOpenHandler(({url})=>{
    if(local(url)){
      const childWindow=new BrowserWindow({width:1050,height:800,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      guard(childWindow);childWindow.loadURL(url);
    }
    if(!local(url))openReference(url);
    return {action:'deny'};
  });
}
if(singleton){
  app.on('second-instance',()=>{if(main){if(main.isMinimized())main.restore();main.focus();}});
  app.whenReady().then(async()=>{
    fs.mkdirSync(uiDir,{recursive:true});
    prefs=createPreferences({app,file:path.join(uiDir,'preferences.json'),appPath:__dirname});
    if(prefs.get().show_startup_animation){
      splash=new BrowserWindow({width:520,height:340,frame:false,show:true,resizable:false,webPreferences:{sandbox:true}});
      await splash.loadFile(path.join(__dirname,'splash.html'));
    }
    await startBackend();
    native('preferences',()=>({...prefs.get(),demo}));
    native('savePreferences',v=>{
      if(demo){v={...v};delete v.launch_at_login;}
      return prefs.update(v);
    });
    native('openDemo',()=>{
      if(demo)return;
      const args=app.isPackaged?['--demo']:[app.getAppPath(),'--demo'];
      const preview=spawn(process.execPath,args,{detached:true,stdio:'ignore',windowsHide:true});
      preview.unref();
    });
    native('openCodex',createCodexHandoff({project:path.join(state,'strategies'),request,openExternal:url=>shell.openExternal(url)}));
    native('openCodexDelivery',createCodexDeliveryOpener({request,openExternal:url=>shell.openExternal(url)}));
    native('notify',text=>{if(prefs.get().notifications && Notification.isSupported()) new Notification({title:'Alpha 本地量化工作台',body:String(text).slice(0,250)}).show();});
    main=new BrowserWindow({width:1480,height:950,minWidth:840,minHeight:560,show:false,autoHideMenuBar:true,title:'Alpha 本地量化工作台',
      webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
    guard(main);
    main.once('ready-to-show',()=>{main.show();if(splash&&!splash.isDestroyed())splash.destroy();});
    await main.loadURL(base+'/');
  }).catch(error=>{dialog.showErrorBox('工作台启动失败',error.message);app.quit();});
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',()=>{closing=true;if(child&&!child.killed)child.kill();if(ready)fs.rmSync(ready,{force:true});});
}



