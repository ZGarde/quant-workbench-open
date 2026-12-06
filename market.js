(function(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PublicMarket = api;
})(globalThis, function() {
  'use strict';
  const schemas = {
    stocks: ['date','symbol','open','close'],
    ticks: ['time','symbol','last','previous_close'],
    commodities: ['date','chain','stage','symbol','name','close','unit'],
    options: ['date','underlying','symbol','expiry','type','strike','premium','spot','multiplier']
  };
  const extras = {stocks:['sector','net_flow'],ticks:[],commodities:[],options:[]};
  const maxLength = 2_000_000;
  function csv(text) {
    if (typeof text !== 'string' || !text.length || text.length > maxLength) throw Error('请选择 2 MB 以内的 UTF-8 CSV。');
    text = text.replace(/^\uFEFF/u,'').replace(/\r\n?/g,'\n');
    if (text.includes('\uFFFD') || text.includes('\u0000')) throw Error('文件编码无效，请另存为 UTF-8 CSV。');
    let field = '', line = [], lines = [], quoted = false, ended = false;
    function endLine() {
      line.push(field.trim());
      if (line.length !== 1 || line[0] !== '') lines.push(line);
      if (lines.length > 30001) throw Error('单个文件最多支持 30,000 行行情。');
      line = []; field = ''; ended = false;
    }
    for (let i=0;i<text.length;i++) {
      const c=text[i];
      if (quoted) {
        if (c === '"' && text[i+1] === '"') { field += '"'; i++; }
        else if (c === '"') { quoted = false; ended = true; }
        else field += c;
      } else if (c === '\n') endLine();
      else if (c === ',') { line.push(field.trim()); field = ''; ended = false; }
      else if (c === '"' && !field && !ended) quoted = true;
      else if (c === '"' || ended) throw Error('CSV 引号位置无效。');
      else field += c;
    }
    if (quoted) throw Error('CSV 引号未闭合。');
    endLine();
    if (lines.length < 2) throw Error('CSV 至少需要表头和一行数据。');
    return lines;
  }
  function validDate(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s+'T00:00:00Z')) &&
      new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
  }
  function decimal(s, key, min, max) {
    if (!/^-?\d+(\.\d{1,8})?$/.test(s) || !Number.isFinite(Number(s)) || Number(s)<min || Number(s)>max)
      throw Error(key+' 数值不合规。');
    return Number(s);
  }
  function cents(s,key) {
    if (!/^\d+(\.\d{1,2})?$/.test(s)) throw Error(key+' 须以元表示，最多两位小数。');
    return Math.round(decimal(s,key,0.01,1000000)*100);
  }
  function fixedText(s, key) {
    if (!s || s.length>80 || /[\u0000-\u001f]/.test(s)) throw Error(key+' 不能为空、含控制符或超过 80 字。');
    return s;
  }
  function version(text) {
    let h=2166136261;
    for (let i=0;i<text.length;i++) h=Math.imul(h^text.charCodeAt(i),16777619);
    return (h>>>0).toString(16).padStart(8,'0');
  }
  function parse(text, source='upload:行情.csv') {
    const [head,...lines]=csv(text);
    if (new Set(head).size!==head.length) throw Error('表头不允许重名。');
    const kind=Object.keys(schemas).find(k=>schemas[k].every(key=>head.includes(key)) &&
      head.every(key=>schemas[k].includes(key) || extras[k].includes(key)));
    if (!kind) throw Error('表头与四种导入格式均不匹配，请下载对应模板。');
    const rows=[], keys=new Set(), optionContracts=new Map(), commodityContracts=new Map(), spotByDay=new Map();
    for (const [i,line] of lines.entries()) {
      try {
        if (head.length!==line.length) throw Error('列数与表头不符。');
        const r=Object.fromEntries(head.map((k,j)=>[k,line[j]]));
        for(const k of schemas[kind]) fixedText(r[k],k);
        if(r.date && !validDate(r.date)) throw Error('日期无效。');
        if(kind==='ticks') {
          if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(r.time) ||
              !validDate(r.time.slice(0,10)) || !Number.isFinite(Date.parse(r.time))) throw Error('time 须为带时区的 ISO 时间。');
          r.time=new Date(r.time).toISOString();
          for(const k of ['last','previous_close']) r[k]=decimal(r[k],k,0.00000001,1e9);
        } else if (kind==='stocks') {
          r.open=cents(r.open,'open'); r.close=cents(r.close,'close');
          r.net_flow=(r.net_flow || '')==='' ? null : decimal(r.net_flow,'net_flow',-1e15,1e15);
          r.sector=r.sector ? fixedText(r.sector,'sector') : '';
        } else if (kind==='commodities') {
          r.close=decimal(r.close,'close',0.00000001,1e9);
          const identity=JSON.stringify([r.chain,r.stage,r.symbol]);
          if (commodityContracts.has(identity) && commodityContracts.get(identity)!==r.unit) throw Error('同一产业链环节的报价单位发生变化。');
          commodityContracts.set(identity,r.unit);
        } else {
          r.type=r.type.toUpperCase();
          if (!['C','P'].includes(r.type)) throw Error('type 须为 C 或 P。');
          if (!validDate(r.expiry) || r.expiry<r.date) throw Error('到期日无效或早于报价日期。');
          for (const k of ['strike','spot','premium']) r[k]=decimal(r[k],k,k==='premium'?0:0.00000001,1e9);
          r.multiplier=decimal(r.multiplier,'multiplier',1,1e7);
          if(!Number.isInteger(r.multiplier)) throw Error('合约乘数须为正整数。');
          const terms=JSON.stringify([r.underlying,r.expiry,r.type,r.strike,r.multiplier]);
          if(optionContracts.has(r.symbol) && optionContracts.get(r.symbol)!==terms) throw Error('同一合约的条款不一致。');
          optionContracts.set(r.symbol,terms);
          const spotKey=JSON.stringify([r.date,r.underlying]);
          if(spotByDay.has(spotKey) && spotByDay.get(spotKey)!==r.spot) throw Error('同日同标的的现价不一致。');
          spotByDay.set(spotKey,r.spot);
        }
        const key=JSON.stringify([r.date || r.time,r.symbol,...(kind==='commodities'?[r.chain,r.stage]:[])]);
        if(keys.has(key)) throw Error('同一时点的标的重复。');
        keys.add(key); rows.push(r);
      } catch(error) { throw Error('第 '+(i+2)+' 行：'+error.message); }
    }
    rows.sort((a,b)=>(a.date || a.time).localeCompare(b.date || b.time) || a.symbol.localeCompare(b.symbol));
    const label=String(source).slice(String(source).indexOf(':')+1);
    const dataset={kind,rows,source,label,version:version(text)};
    if(kind==='stocks') {
      const symbols=[...new Set(rows.map(r=>r.symbol))].sort(), dates=[...new Set(rows.map(r=>r.date))];
      if(symbols.length*dates.length!==rows.length) throw Error('股票日线存在缺口。请为每个日期提供同一组标的，无法自动补价。');
      const byDate=new Map();
      for(const r of rows) { if(!byDate.has(r.date)) byDate.set(r.date,new Map()); byDate.get(r.date).set(r.symbol,r); }
      const bars=dates.map(d=>symbols.map(s=>{const {open,close}=byDate.get(d).get(s);return {open,close};}));
      dataset.market={dates,symbols,bars,label,sourceId:JSON.stringify([source,symbols]),version:dataset.version};
    }
    return dataset;
  }
  function flows(rows,date) {
    const groups=new Map(); let count=0,known=0;
    for(const r of rows) if(r.date===date) {
      count++;
      if(r.net_flow===null || !Number.isFinite(r.net_flow)) continue;
      known++;
      const sector=r.sector || '未分类';
      groups.set(sector,(groups.get(sector) || 0)+r.net_flow);
    }
    return {count,known,groups:[...groups.entries()].sort((a,b)=>b[1]-a[1])};
  }
  function payoff(legs,settle) {
    if (!Number.isFinite(settle)||settle<0||settle>1e9) throw Error('到期结算价须在 0 至 10 亿之间。');
    let result=0;
    const first=legs[0]?.row;
    for(const {row,quantity} of legs) {
      if(row.underlying!==first.underlying || row.expiry!==first.expiry || row.date!==first.date) throw Error('组合须采用同一报价日、标的和到期日。');
      if(!Number.isInteger(quantity) || Math.abs(quantity)>10000) throw Error('合约数量须为 -10000 至 10000 的整数。');
      const intrinsic=Math.max(0,row.type==='C'?settle-row.strike:row.strike-settle);
      result+=(intrinsic-row.premium)*row.multiplier*quantity;
    }
    return result;
  }
  return {schemas,extras,maxLength,parse,flows,payoff};
});
