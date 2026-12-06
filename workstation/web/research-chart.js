(()=>{
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2}); const empty=t=>'<p class="empty">'+esc(t)+'</p>';const at=v=>String(v??'');
function chart(rows) {
    const values=rows.map((r,i)=>({i,date:r.date || r.trade_date,value:r.nav ?? r.total_value ?? r.normalized_nav}));
    const valid=values.filter(r=>r.value!=null&&Number.isFinite(Number(r.value)));if(valid.length<2)return empty("有效净值点不足，暂不绘制曲线。");
    const numbers=valid.map(r=>Number(r.value));const low=Math.min(...numbers),high=Math.max(...numbers),span=high-low || 1;
    const x=i=>15+i/Math.max(1,values.length-1)*870;const y=v=>172-(Number(v)-low)/span*152;
    // Unknown NAV produces a path break, never a zero price or a fabricated line.
    let path="",connected=false;values.forEach(r=>{if(r.value==null||!Number.isFinite(Number(r.value))){connected=false;return;}path+=(connected?"L":"M")+x(r.i).toFixed(2)+" "+y(r.value).toFixed(2)+" ";connected=true;});
    return `<svg class="chart" role="img" aria-label="账本净值曲线，未知净值处断开" viewBox="0 0 900 190" preserveAspectRatio="none"><path d="M15 20H885 M15 96H885 M15 172H885" stroke="#e9efed" fill="none"/><path d="${path}" stroke="#16836c" stroke-width="2.3" fill="none" vector-effect="non-scaling-stroke"/></svg><div class="chart-labels"><span>${esc(at(valid[0].date).slice(0,10))} · ${esc(fmt(valid[0].value))}</span><span>区间最低 ${esc(fmt(low))} / 最高 ${esc(fmt(high))}</span><span>${esc(at(valid[valid.length-1].date).slice(0,10))} · ${esc(fmt(valid[valid.length-1].value))}</span></div>`;
  }
window.researchNetAssetChart=chart;
})();
