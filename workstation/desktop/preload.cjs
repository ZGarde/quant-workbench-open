'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('AlphaDesktop',{
  openDemo:()=>ipcRenderer.invoke('openDemo'),
  preferences:()=>ipcRenderer.invoke('preferences'),
  savePreferences:values=>ipcRenderer.invoke('savePreferences',values),
  openCodex:record=>ipcRenderer.invoke('openCodex',record),
  openCodexDelivery:record=>ipcRenderer.invoke('openCodexDelivery',record),
  notify:value=>ipcRenderer.invoke('notify',value)
});

