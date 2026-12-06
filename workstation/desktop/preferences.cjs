const fs=require('node:fs'),path=require('node:path');
const defaults={show_startup_animation:true,notifications:true};
function readPreferences(file){
  let saved={};try{saved=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  return Object.fromEntries(Object.entries(defaults).map(([key,value])=>[key,typeof saved[key]==='boolean'?saved[key]:value]));
}
function createPreferences({app,file,executable=process.execPath,appPath}){
  // Electron's Windows login-item API requires quoting paths with spaces.
  const loginArgs=app.isPackaged?[]:[`"${appPath}"`];
  const loginOptions={path:executable,args:loginArgs};
  function get(){
    const login=app.getLoginItemSettings(loginOptions),item=login.launchItems?.find(row=>row.name==='QuantWorkbenchDesktop');
    return {...readPreferences(file),launch_at_login:login.openAtLogin===true&&(!Array.isArray(login.launchItems)||item?.enabled===true)};
  }
  function update(values){
    if(!values||Object.entries(values).some(([key,value])=>!['show_startup_animation','notifications','launch_at_login'].includes(key)||typeof value!=='boolean'))throw Error('设置格式无效');
    const previous=get();
    const loginChanged='launch_at_login' in values&&values.launch_at_login!==previous.launch_at_login;
    if(loginChanged){
      app.setLoginItemSettings({...loginOptions,openAtLogin:values.launch_at_login,name:'QuantWorkbenchDesktop'});
      if(get().launch_at_login!==values.launch_at_login)throw Error('Windows 未确认自动启动设置已生效，请检查系统启动应用设置。');
    }
    const next={...previous,...values};delete next.launch_at_login;
    try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(next,null,2));fs.renameSync(file+'.tmp',file);}
    catch(error){if(loginChanged)app.setLoginItemSettings({...loginOptions,openAtLogin:previous.launch_at_login,name:'QuantWorkbenchDesktop'});throw error;}
    return get();
  }
  return {get,update};
}
module.exports={readPreferences,createPreferences};

