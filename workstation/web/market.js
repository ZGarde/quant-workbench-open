/* Desktop market pages share the original candlestick engine and research components. */
(() => {
  'use strict';
  const modules=window.DesktopModules ||= {};
  const prefix='/static/original-market/';
  const scripts=new Map();
  const escape=v=>String(v??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
  const num=v=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:4}):'—';
  const css=(name)=>{
    if(document.querySelector('link[data-market-style="'+name+'"]')) return;
    const tag=document.createElement('link');
    tag.rel='stylesheet';tag.href=prefix+name+'.css';tag.dataset.marketStyle=name;document.head.append(tag);
  };
  async function load(...names) {
    for(const name of names) {
      if(!scripts.has(name)) scripts.set(name,new Promise((resolve,reject)=>{
        const tag=document.createElement('script');tag.src=prefix+name+'.js';
        tag.onload=resolve;tag.onerror=()=>{scripts.delete(name);reject(Error('未能加载 '+name));};
        document.head.append(tag);
      }));
      await scripts.get(name);
    }
  }
  modules.watch=async ctx=>{
    css('market_watch');css('market_macro');await load('market_macro','market_watch');
    if(!ctx.active())return;
    const view=window.WorkbenchMarketWatch;
    ctx.host.innerHTML=view.panel();
    view.mount(ctx.host.querySelector('#market-watch'));
    return ()=>view.unmount();
  };
  modules['index-options']=async ctx=>{
    ['market_watch','index_options','index_option_profile','commodity_price_chart'].forEach(css);
    await load('market_watch','index_option_exposure','index_option_history','index_option_profile','index_option_scenario','index_option_terms','index_option_realized','listed_options','index_options');
    if(!ctx.active())return;
    window.WorkbenchIndexOptionRequest=(path)=>ctx.api(path);
    const view=window.WorkbenchIndexOptions;
    ctx.host.innerHTML=view.panel();
    await view.mount();
    return ()=>view.unmount();
  };
  modules.commodities=async ctx=>{
    ['commodities','commodity_price_chart','market_watch'].forEach(css);
    await load('market_watch','commodity_price_chart','commodity_company_compare','commodity_research','commodities');
    if(!ctx.active())return;
    const view=window.WorkbenchCommodities;
    ctx.host.innerHTML=view.panel();
    await view.mount();
    return ()=>view.unmount();
  };
  modules.radar=async ctx=>{
    await load('radar_chart');if(!ctx.active())return;
    const host=ctx.host;
    host.innerHTML='<section class="panel"><h1>资金流雷达</h1><form class="market-filters"><label>窗口交易日 <input name="window" type="number" min="1" max="250" value="20" required></label><label>截至日期 <input name="end" type="date"></label><button>查询资金流</button></form><p data-status role="status"></p><div data-chart></div><div data-ranking></div></section>';
    let seq=0;
    const form=host.querySelector('form');
    async function run(){
      const id=++seq;
      const status=host.querySelector('[data-status]');status.textContent='正在读取资金流水…';
      try{
        const data=await ctx.api('/api/workbench/radar?'+new URLSearchParams(new FormData(form)));
        if(!ctx.active()||id!==seq)return;
        const series=data.chart.series;
        status.textContent=data.as_of?'截至 '+data.as_of+' · '+data.chart.dates.length+' 个实收交易日 · '+series.length+' 个行业 · 未分类 '+data.unclassified+' 条。':'请在数据与接口同步资金流和行业分类。';
        window.WorkbenchRadar.render(host.querySelector('[data-chart]'),data);
        host.querySelector('[data-ranking]').innerHTML=series.length?'<h2>行业资金流排名</h2><table><thead><tr><th>行业</th><th>窗口净流入（元）</th><th>有数据天数</th><th>个股记录</th></tr></thead><tbody>'+series.map(s=>'<tr><td>'+escape(s.name)+'</td><td>'+num(s.total)+'</td><td>'+s.days+'</td><td>'+s.count+'</td></tr>').join('')+'</tbody></table>':'';
      }catch(e){if(ctx.active()&&id===seq)status.textContent=e.message;}
    }
    form.onsubmit=e=>{e.preventDefault();run();};await run();
  };
})();
