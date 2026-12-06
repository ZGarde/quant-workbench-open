/* Shared read-only request lane. Live/task endpoints have no response TTL. */
'use strict';
window.WorkbenchRequests = (() => {
  const inflight=new Map(), cache=new Map(), revisions=new Map();let epoch=0;
  const registry=/^\/api\/workbench\/(catalog|strategies|library|factor-library|factor-versions|rotation-capabilities|research-actions|data-sources\/quantdata\/catalog)$/;
  // A caller cannot accidentally turn a live account, quote or job into a cached value.
  const live=/^\/api\/(?:paper(?:\/|\?|$)|backtests(?:\/|\?|$)|workbench\/(?:tasks|operations|market-watch|monitoring|market-observation|readiness|paper-strategies|paper|rotation-current|rotation-runs|rotation-shadow|alerts|shared-daily|data-repair-status)(?:\/|\?|$))/;
  function invalidate(){epoch++;cache.clear();}
  function request(path,options={}){
    const method=(options.method||'GET').toUpperCase(),get=method==='GET';
    if(!get)invalidate();
    const generation=epoch,key=generation+':'+path,ttl=live.test(path)?0:(options.ttl??(registry.test(path)?30000:0));
    if(get&&!options.force){const hit=cache.get(path);if(hit&&hit.epoch===generation&&Date.now()-hit.at<ttl)return Promise.resolve(hit.value);if(inflight.has(key))return inflight.get(key);}
    const revision=(revisions.get(path)||0)+1;revisions.set(path,revision);
    const work=Promise.resolve().then(async()=>{
      // The registered strategy list can take about 100s on a cold local store.
      // Keep the original request alive so a real queued backtest is not reported as a timeout.
      const catalogOrBacktest=registry.test(path)||(!get&&/^\/api\/(?:workbench\/)?backtests$/.test(path));
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),options.timeout||(catalogOrBacktest?120000:30000));
      try{
        const {ttl:unusedTTL,force:unusedForce,timeout:unusedTimeout,...init}=options;
        const response=await fetch(path,{...init,headers:{'Content-Type':'application/json',...(options.headers||{})},signal:controller.signal});
        const body=await response.json().catch(()=>({error:'HTTP '+response.status}));
        if(!response.ok){const error=body.error||body.detail||'HTTP '+response.status;throw Error(typeof error==='string'?error:JSON.stringify(error));}
        if(get&&ttl>0&&epoch===generation&&revisions.get(path)===revision)cache.set(path,{value:body,at:Date.now(),epoch:generation});
        return body;
      }catch(error){if(error.name==='AbortError')throw Error('请求超时；后台任务可能仍在运行，请刷新状态，不要重复提交。');throw error;}
      finally{clearTimeout(timer);if(inflight.get(key)===work)inflight.delete(key);if(!get)invalidate();}
    });
    if(get)inflight.set(key,work);return work;
  }
  document.addEventListener('workbench-operation-finished',invalidate);
  return {request,invalidate,metadata(path){const hit=cache.get(path);return hit&&hit.epoch===epoch?{readAt:hit.at}:null;},get epoch(){return epoch;}};
})();
