/* A declarative strategy reads observations available at the signal close. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.StrategyKit = api;
})(globalThis, function () {
  "use strict";
  const metricNames = {returnPct:"区间涨跌幅", maGapPct:"相对均线偏离", volatilityPct:"日收益波动率"};
  function object(value, keys) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) {
      throw Error("规则对象需要字段 " + keys.join("、"));
    }
  }
  function metric(spec) {
    object(spec, ["metric","days"]);
    if (!Object.hasOwn(metricNames,spec.metric) || !Number.isInteger(spec.days) || spec.days < 2 || spec.days > 120) {
      throw Error("指标支持 returnPct、maGapPct、volatilityPct，窗口为 2 至 120 个交易日。");
    }
    return {metric:spec.metric,days:spec.days};
  }
  function validate(rule) {
    object(rule,["score","direction","filters"]);
    const score=metric(rule.score);
    if (!["asc","desc"].includes(rule.direction) || !Array.isArray(rule.filters) || rule.filters.length > 8)
      throw Error("排序方向为 asc 或 desc，最多 8 个筛选条件。");
    const filters=rule.filters.map(f=>{
      object(f,["indicator","op","value"]);
      if (![">",">=","<","<="].includes(f.op) || !Number.isFinite(f.value)) throw Error("无效的筛选条件。");
      return {indicator:metric(f.indicator),op:f.op,value:f.value};
    });
    return {score,direction:rule.direction,filters};
  }
  function observation(market,at,stock,spec) {
    const n=spec.days, first=at-n+(spec.metric==="maGapPct"?1:0);
    if (first<0) return null;
    const close=t=>market.bars[t][stock].close;
    if (spec.metric==="returnPct") return (close(at)/close(first)-1)*100;
    if (spec.metric==="maGapPct") {
      let sum=0;
      for(let t=first;t<=at;t++) sum+=close(t);
      return (close(at)/(sum/n)-1)*100;
    }
    let mean=0, m2=0;
    for(let t=first+1;t<=at;t++) {
      const change=100*(close(t)/close(t-1)-1);
      const diff=change-mean;
      mean+=diff/(t-first);
      m2+=diff*(change-mean);
    }
    return Math.sqrt(Math.max(0,m2/(n-1)));
  }
  const compare={">":(a,b)=>a>b,">=":(a,b)=>a>=b,"<":(a,b)=>a<b,"<=":(a,b)=>a<=b};
  function rank(rule,market,at) {
    const scores=[];
    market.symbols.forEach((symbol,i)=>{
      const value=observation(market,at,i,rule.score);
      if (value===null || !rule.filters.every(f=>{
        const x=observation(market,at,i,f.indicator);
        return x!==null && compare[f.op](x,f.value);
      })) return;
      scores.push({i,value});
    });
    scores.sort((a,b)=>(rule.direction==="asc"?a.value-b.value:b.value-a.value) || a.i-b.i);
    return scores.map(row=>row.i);
  }
  function describe(rule) {
    const name=s=>s.days+" 日"+metricNames[s.metric];
    return [name(rule.score)+(rule.direction==="asc"?"从低到高":"从高到低"),...rule.filters.map(f=>name(f.indicator)+" "+f.op+" "+f.value+"%")].join("，");
  }
  return Object.freeze({validate,rank,describe});
});
