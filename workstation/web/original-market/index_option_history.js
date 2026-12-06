/* Historical CFFEX option OHLC uses the same candle, volume and crosshair renderer as futures. */
(() => {
  'use strict';
  const fmt = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:3});
  const number = v => Number.isFinite(v) ? fmt.format(v) : '—';
  const escape = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const pattern = /^(IO|MO|HO)\d{2}(?:0[1-9]|1[0-2])-[CP]-[1-9]\d*(?:\.\d+)?$/;
  const iso = /^\d{4}-\d\d-\d\d$/;
  const phases = {daily:'日K', weekly:'周K', monthly:'月K'};
  const maKey = 'llm-alpha.index-option-chart.ma.v1';
  const statuses = {not_listed:'当日未挂牌', not_published:'交易所未发布', not_archived:'存档未覆盖', unavailable:'取数失败'};
  const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());

  function validCandle(r) {
    return r.status==='ok' && r.has_ohlc!==false && Number.isFinite(r.volume) && r.volume>0 &&
      [r.open,r.high,r.low,r.close].every(p=>Number.isFinite(p) && p>=0) &&
      r.high>=Math.max(r.open,r.close) && r.low<=Math.min(r.open,r.close) && r.high>=r.low;
  }
  function rowNote(row) {
    if (row.status!=='ok') return statuses[row.status] || '缺少记录';
    if (row.volume===0) return '零成交';
    return validCandle(row) ? '有成交' : '缺少可核实的量价';
  }
  function periodKey(date, phase) {
    if (phase==='monthly') return date.slice(0,7);
    const d=new Date(date+'T00:00:00Z');
    d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
    return d.toISOString().slice(0,10);
  }
  function aggregate(rows, phase) {
    if (phase==='daily') return rows.filter(r=>r.status!=='not_listed').map(r=>{
      const candle=validCandle(r);
      return {date:r.date,displayDate:r.date,open:candle?r.open:null,high:candle?r.high:null,low:candle?r.low:null,
        close:candle?r.close:null,volume:r.volume,settlement:r.settlement,open_interest:r.open_interest,note:rowNote(r)};
    });
    const groups=new Map();
    for (const row of rows) {
      const key=periodKey(row.date,phase);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    const result=[];
    for (const group of groups.values()) {
      const observed=group.filter(r=>r.status==='ok');
      const holes=group.some(r=>!['ok','not_listed'].includes(r.status) || (r.status==='ok' && r.volume!==0 && !validCandle(r)));
      if (!observed.length && !holes) continue;
      const candles=group.filter(validCandle), first=candles[0], last=candles.at(-1);
      const volume=observed.length && observed.every(r=>Number.isFinite(r.volume)) && !holes ? observed.reduce((v,r)=>v+r.volume,0) : null;
      result.push({
        date:group.at(-1).date,displayDate:group[0].date+' 至 '+group.at(-1).date,
        open:holes?null:first?.open??null,close:holes?null:last?.close??null,
        high:!holes && candles.length ? Math.max(...candles.map(r=>r.high)) : null,
        low:!holes && candles.length ? Math.min(...candles.map(r=>r.low)) : null,
        volume,settlement:observed.at(-1)?.settlement,open_interest:observed.at(-1)?.open_interest,
        note:holes?'记录不齐，本段K线留空':candles.length?'区间内 '+candles.length+' 个成交日':'零成交'
      });
    }
    return result;
  }
  function updateAverages(a) {
    const shared=window.WorkbenchMarketWatch;
    const legend=a.host.querySelector('[data-h-legend]'), status=a.host.querySelector('[data-h-ma-status]');
    legend.replaceChildren();
    if (!shared?.analytics?.movingAverages || !shared?.priceChart?.colors) {
      a.averages=[];status.textContent='均线组件尚未就绪。';return;
    }
    const history=[...a.maContext,...a.plotRows];
    a.averages=shared.analytics.movingAverages(history,a.maPeriods).map(series=>({
      period:series.period,values:series.values.slice(a.maContext.length)
    }));
    const missing=[];
    a.averages.forEach((series,i)=>{
      const label=document.createElement('span');
      label.dataset.hMaPeriod=String(series.period);
      label.textContent='━ MA'+series.period;
      label.style.color=shared.priceChart.colors[i];
      legend.append(label);
      if (!series.values.some(Number.isFinite)) missing.push('MA'+series.period);
    });
    status.textContent=(missing.length?missing.join('、')+' 样本不足。':'')+
      '按连续'+phases[a.phase]+'收盘价计算，窗口不足或含缺口时留空。'+
      (a.maContext.length?'均线已计入查询起点前的行情。':'');
  }
  function renderChart(a) {
    const find=k=>a.host.querySelector('[data-mw="'+k+'"]');
    const rows=a.plotRows;
    const withPrice=rows.filter(r=>Number.isFinite(r.close));
    find('chart-source').textContent=phases[a.phase]+' · 中金所日行情';
    find('range').value=a.range;
    if (!withPrice.length || !window.WorkbenchMarketWatch?.priceChart) {
      a.chartView=null;a.lastChartKey=null;
      a.host.querySelectorAll('[data-h-zoom]').forEach(b=>{b.disabled=true;});
      find('chart').textContent=withPrice.length?'价格图表组件尚未就绪。':'该区间没有可绘制的成交K线。';
      find('chart-tip').textContent='';find('range-label').textContent='';
      find('pan').max='0';find('pan').value='0';find('pan').disabled=true;return;
    }
    const label=phases[a.phase];
    window.WorkbenchMarketWatch.priceChart.draw(a,{rows,actual:withPrice,mod:{units:{volume:'手'}},five:false,lineMode:false,
      averages:a.averages,baseline:withPrice[0].close,baselineLabel:'首根收盘',priceText:number,
      width:Math.max(280,Math.min(1000,find('chart').clientWidth || 720)),
      detail:(r,time,averages,i)=>[r.displayDate,label,r.note,'开 '+number(r.open),'高 '+number(r.high),'低 '+number(r.low),
        '收 '+number(r.close)+' 点','量 '+number(r.volume)+' 手','结算 '+number(r.settlement),'持仓 '+number(r.open_interest)+' 手',
        ...averages.map(series=>'MA'+series.period+' '+number(series.values[i]))].join(' · ')
    });
    a.host.querySelector('[data-h-zoom=in]').disabled=a.chartView.count<=Math.min(5,rows.length);
    a.host.querySelector('[data-h-zoom=out]').disabled=a.chartView.count===rows.length;
    find('pan').disabled=Number(find('pan').max)===0;
    find('chart').querySelector('svg')?.setAttribute('aria-label',a.selected+' '+label+'和成交量，使用左右方向键选择记录');
  }

  function marketSources(packet) {
    const entries=[...(Array.isArray(packet.source_urls)?packet.source_urls:[]),
      ...packet.rows.filter(r=>r.status==='ok' && r.source_url).reverse().map(r=>r.source_url)];
    const urls=[...new Set(entries.filter(x=>typeof x==='string' && /^https?:\/\//i.test(x)))];
    return urls.length ? `<details class="io-history-sources"><summary>行情来源 · 中金所日行情</summary>
      <ul>${urls.map(url=>`<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(url)}</a></li>`).join('')}</ul></details>` : '<p>行情来源 · 中金所日行情</p>';
  }
  function marketTable(rows) {
    return `<details class="io-history-records"><summary>每日原始记录（${rows.length} 条）</summary>
      <div class="io-legs-scroll"><table><thead><tr>${['日期','开','高','低','收','结算','成交（手）','持仓（手）','数据状态'].map(h=>'<th scope="col">'+h+'</th>').join('')}</tr></thead>
      <tbody>${[...rows].reverse().map(r=>`<tr><th scope="row">${escape(r.date)}</th>${['open','high','low','close','settlement','volume','open_interest'].map(k=>'<td>'+number(r[k])+'</td>').join('')}<td>${rowNote(r)}</td></tr>`).join('')}</tbody></table></div></details>`;
  }

  function mount(host, options={}) {
    const symbol=options.symbol || options.contract?.symbol;
    const match=pattern.exec(symbol||'');
    if (!host || !match) return;
    const day=options.endDate || options.chain?.trade_date || today();
    const box=document.createElement('details');
    box.className='io-profile io-history';
    box.innerHTML=`<summary>${escape(symbol)} 历史K线</summary><div class="io-history-body">
      <form class="io-controls" data-h-query><label>截至日期 <input type="date" name="end" value="${escape(day)}" max="${today()}" required></label>
      <label>查询范围 <select name="period"><option value="1m">近 1 个月</option><option value="3m">近 3 个月</option><option value="all">合约全期</option></select></label>
      <button class="button compact" type="submit">查询</button></form>
      <p data-h-status role="status"></p><div data-h-chart hidden><div class="io-history-tools">
      <div class="io-views" aria-label="K线周期">${Object.entries(phases).map(([key,label])=>`<button type="button" data-h-phase="${key}" aria-pressed="${key==='daily'}">${label}</button>`).join('')}</div>
      <label>图内区间 <select data-mw="range"><option value="all">全部</option><option value="20">最近 20 根</option><option value="60">最近 60 根</option></select></label>
      <button type="button" class="button compact" data-h-zoom="in" aria-label="放大图表">＋</button>
      <button type="button" class="button compact" data-h-zoom="out" aria-label="缩小图表">－</button></div>
      <div class="io-ma-legend" data-h-legend aria-label="均线图例"></div><small class="io-ma-note" data-h-ma-status></small>
      <details class="io-ma-settings"><summary>设置均线周期</summary><form data-h-ma>
        <label>周期 <input name="periods" aria-label="均线周期" maxlength="30" size="14"></label>
        <button class="button compact" type="submit">应用</button><span role="status"></span></form></details>
      <div class="cf-price-tip" data-mw="chart-tip"></div><div class="cf-price-plot" data-mw="chart"></div>
      <div class="cf-price-pan"><label>平移 <input type="range" data-mw="pan" min="0" max="0" value="0"></label><span data-mw="range-label"></span></div>
      <small data-mw="chart-source"></small><p data-h-method class="io-help"></p></div><div data-h-records></div></div>`;
    host.replaceChildren(box);
    const form=box.querySelector('[data-h-query]'), status=box.querySelector('[data-h-status]');
    const chart=box.querySelector('[data-h-chart]'), records=box.querySelector('[data-h-records]');
    const a={host:box,selected:symbol,mode:'daily',phase:'daily',range:'all',offset:0,plotRows:[],maContext:[],maPeriods:[5,10,20],averages:[]};
    let packet=null, serial=0, loaded=false;
    const engine=window.WorkbenchMarketWatch?.priceChart;
    const parseMa=window.WorkbenchMarketWatch?.analytics?.parseMaPeriods;
    const maForm=box.querySelector('[data-h-ma]');
    try {
      const saved=localStorage.getItem(maKey);
      if(saved && parseMa)a.maPeriods=parseMa(saved);
    } catch {}
    maForm.elements.periods.value=a.maPeriods.join(',');
    maForm.addEventListener('submit',e=>{
      e.preventDefault();
      const note=maForm.querySelector('[role=status]');
      if(!parseMa){note.textContent='均线组件尚未就绪。';return;}
      try {a.maPeriods=parseMa(maForm.elements.periods.value);}
      catch(error){note.textContent=error.message;return;}
      maForm.elements.periods.value=a.maPeriods.join(',');
      try {localStorage.setItem(maKey,maForm.elements.periods.value);} catch {}
      note.textContent='已应用';updateAverages(a);renderChart(a);
    });
    a.redrawPlot=()=>renderChart(a);
    engine?.bind(a,(element,event,handler,opts)=>element.addEventListener(event,handler,opts));
    function replot() {
      a.plotRows=aggregate(packet?.rows || [],a.phase);
      a.maContext=aggregate(packet?.ma_context_rows || [],a.phase);
      // A window starting midweek or midmonth already contains that period's candle.
      if(a.phase!=='daily' && a.plotRows.length) {
        const firstBucket=periodKey(a.plotRows[0].date,a.phase);
        a.maContext=a.maContext.filter(row=>periodKey(row.date,a.phase)<firstBucket);
      }
      updateAverages(a);
      a.lastChartKey=null;a.windowAnchor=null;a.chartCursorKey=null;a.offset=0;a.crosshairVisible=false;a.range='all';
      box.querySelector('[data-h-method]').textContent=a.phase==='daily' ?
        '成交量单位为手。零成交或缺少完整四价的日期在图中留空，可在每日原始记录查看结算价。' :
        '按所查区间内的交易日汇总，首尾周期可能只含部分交易日。区间内缺少可核实行情时，该周期K线留空。';
      box.querySelectorAll('[data-h-phase]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.hPhase===a.phase)));
      renderChart(a);
    }
    async function load() {
      const end=form.elements.end.value, period=form.elements.period.value;
      const version=++serial;
      packet=null;chart.hidden=true;records.replaceChildren();
      if (!form.reportValidity()) {status.textContent='请填写有效的截至日期。';loaded=false;return;}
      loaded=true;
      status.textContent='正在读取 '+symbol+' 的历史日行情…';
      const params=new URLSearchParams({symbol,end_date:end,period,ma_context:'1'});
      try {
        const data=await window.WorkbenchIndexOptionRequest('/api/workbench/index-options/'+match[1]+'/history?'+params,{timeout:180000});
        if (version!==serial || !box.isConnected) return;
        if (data.symbol!==symbol || data.product!==match[1] || data.end_date!==end || (data.period && data.period!==period) ||
          !Array.isArray(data.rows) || data.rows.some((r,i,all)=>!iso.test(r.date) || r.date>end || (i>0 && all[i-1].date>=r.date))) {
          throw Error('历史记录与合约、截至日期或范围不一致');
        }
        const prefix=data.ma_context_rows;
        const start=[data.start_date,data.rows[0]?.date,end].filter(Boolean).sort()[0];
        if (prefix!=null && (!Array.isArray(prefix) || prefix.some((r,i)=>
          !r || !iso.test(r.date) || r.date>=start || (i>0 && prefix[i-1].date>=r.date)))) {
          throw Error('均线参考行情与查询起点不一致');
        }
        packet=data;
        const bars=data.rows.filter(validCandle).length;
        const listed=data.rows.filter(r=>r.status==='ok');
        const noTrades=listed.filter(r=>r.volume===0).length;
        status.textContent=[symbol,'查询截至 '+end,'查询区间 '+(data.start_date||'—')+' 至 '+(data.effective_end_date||end),
          listed.length ? '挂牌记录 '+listed[0].date+' 至 '+listed.at(-1).date : '未取得挂牌记录',
          bars+' 根成交日K',noTrades+' 日零成交',
          data.complete===false?'历史覆盖不完整':'',data.message].filter(Boolean).join(' · ');
        chart.hidden=!data.rows.length;
        records.innerHTML=marketTable(data.rows)+marketSources(data);
        if (!chart.hidden) replot();
        loaded=data.status!=='unavailable';
      } catch (error) {
        if (version!==serial || !box.isConnected) return;
        status.textContent='历史行情读取失败。'+error.message+'。可重新查询。';loaded=false;
      }
    }
    box.addEventListener('toggle',()=>{if(box.open && !loaded)load();});
    form.addEventListener('submit',e=>{e.preventDefault();load();});
    form.elements.period.addEventListener('change',load);
    form.elements.end.addEventListener('change',load);
    box.addEventListener('click',e=>{
      const zoom=e.target.closest('[data-h-zoom]')?.dataset.hZoom;
      if(zoom && a.chartView) {engine.zoom(a,a.chartView.count*(zoom==='in'?.6:1.7));return;}
      const phase=e.target.closest('[data-h-phase]')?.dataset.hPhase;
      if (!phase || !packet) return;
      a.phase=phase;replot();
    });
    box.querySelector('[data-mw=range]').addEventListener('change',e=>{
      a.range=e.target.value;a.offset=0;a.windowAnchor=null;renderChart(a);
    });
    box.querySelector('[data-mw=pan]').addEventListener('input',e=>{
      if (a.chartView) engine.setWindow(a,a.chartView.count,Number(e.target.value));
    });
    if(options.open) box.open=true;
  }
  window.WorkbenchOptionHistory={mount};
})();
