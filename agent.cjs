"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const {createHash,randomUUID}=require("node:crypto");
const readline=require("node:readline");
const rules=require("./parser.js");
const engine=require("./engine.js");
const data=require("./market.js");
const root=__dirname, runsDir=path.join(root,".local","runs");
const digest=x=>createHash("sha256").update(x).digest("hex");
const schema=(properties,required=[])=>({type:"object",properties,required,additionalProperties:false});
const tools=[
  {name:"get_strategy_guide",description:"Read the local strategy and fee schema with an executable example.",inputSchema:schema({})},
  {name:"check_strategy",description:"Validate and explain a strategy and its actual transaction cost settings.",inputSchema:schema({strategy:{type:"object"},costs:{type:"object"}},["strategy"])},
  {name:"run_backtest",description:"Run the local research engine and save a verifiable report. Optional stock CSV basename must exist in feeds/.",inputSchema:schema({strategy:{type:"object"},costs:{type:"object"},feed:{type:"string"},range:schema({start:{type:"string"},end:{type:"string"}},["start","end"])},["strategy"])}
];
async function perform(name,args={},dir=runsDir) {
  if (!tools.some(t=>t.name===name)) throw Error("未知工具");
  if (!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tools.find(t=>t.name===name).inputSchema.properties,k)))throw Error("未知输入参数");
  if(name==="get_strategy_guide")return {guide:await fs.readFile(path.join(root,"AGENTS.md"),"utf8"),example:JSON.parse(await fs.readFile(path.join(root,"examples","low-volatility.json"),"utf8")),defaultCosts:engine.defaultCosts};
  const config=rules.validate(args.strategy),costs=engine.validateCosts(args.costs===undefined?{}:args.costs);
  if(name==="check_strategy")return {config,costs,status:"VALIDATED"};
  let market=engine.makeMarket(),sourceLabel="合成演示",sourceHash=digest(JSON.stringify(market));
  if(Object.hasOwn(args,"feed")){
    if(typeof args.feed!=="string"||!/^[\p{L}\p{N} _.-]{1,96}\.csv$/iu.test(args.feed))throw Error("请提供 feeds 目录中的 CSV 文件名");
    const file=path.join(root,"feeds",args.feed);
    if((await fs.realpath(file)).toLowerCase()!==file.toLowerCase()||(await fs.stat(file)).size>12*1024*1024)throw Error("无法读取此数据文件");
    const raw=await fs.readFile(file), parsed=data.parse(raw.toString("utf8"),"feed:"+args.feed);
    if(parsed.kind!=="stocks")throw Error("回测需要股票日线 CSV");
    market=parsed.market;sourceLabel=args.feed;sourceHash=digest(raw);
  }
  const range=args.range??engine.defaultRange(market);
  const result=engine.run(config,costs,market,range),id=randomUUID(),createdAt=new Date().toISOString();
  const files=await Promise.all(["engine.js","strategy-kit.js","market.js","parser.js"].map(f=>fs.readFile(path.join(root,f))));
  const evidence={sourceSha256:sourceHash,engineSha256:digest(Buffer.concat(files)),resultSha256:digest(JSON.stringify(result))};
  const record={id,createdAt,config,costs,range,sourceLabel,result,evidence};
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,id+".json");
  await fs.writeFile(file+".tmp",JSON.stringify(record),{encoding:"utf8",flag:"wx"});await fs.rename(file+".tmp",file);
  return {status:"COMPLETED",id,createdAt,sourceLabel,start:result.dates[0],end:result.dates.at(-1),returnPct:result.returnPct,maxDrawdownPct:result.maxDrawdownPct,fees:result.fees,trades:result.trades.length,evidence,report:"报告中心 → AI 助手在本机执行的回测"};
}
async function handle(msg) {
  if(!msg||!Object.hasOwn(msg,"id"))return;
  const response={id:msg.id,jsonrpc:"2.0"};
  if(msg.method==="initialize"){
    const supported=["2024-11-05","2025-03-26","2025-06-18","2025-11-25"];
    response.result={protocolVersion:supported.includes(msg.params?.protocolVersion)?msg.params.protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"quant-workbench-open",version:"0.1.0"}};
  }else if(msg.method==="tools/list")response.result={tools};
  else if(msg.method==="ping")response.result={};
  else if(msg.method==="tools/call"){
    try {const result=await perform(msg.params.name,msg.params.arguments);response.result={content:[{type:"text",text:JSON.stringify(result)}]};}
    catch(e){response.result={isError:true,content:[{type:"text",text:e.message}]};}
  }else response.error={code:-32601,message:"Method not found"};
  return response;
}
async function main(){
  if(process.argv[2]==="--run"){
    if(!process.argv[3])throw Error("node agent.cjs --run strategy-proposal.json [costs.json] [feed.csv]");
    const read=async f=>JSON.parse((await fs.readFile(f,"utf8")).replace(/^\uFEFF/,""));
    const args={strategy:await read(process.argv[3])};
    if(process.argv[4])args.costs=await read(process.argv[4]);
    if(process.argv[5])args.feed=process.argv[5];
    console.log(JSON.stringify(await perform("run_backtest",args),null,2));return;
  }
  for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
    let result;
    try{result=await handle(JSON.parse(line));}
    catch{result={id:null,jsonrpc:"2.0",error:{code:-32700,message:"Parse error"}};}
    if(result)console.log(JSON.stringify(result));
  }
}
module.exports={perform,handle};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
