"use strict";
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const root = __dirname;
const assets = new Set(("index.html modules.js modules.css market.js market-ui.js market.css paper.js paper-ui.js paper.css engine.js parser.js preview.js preview.css strategy-kit.js strategy-proposal.json AGENTS.md README.md").split(" "));
const mime = {".html":"text/html",".js":"application/javascript",".css":"text/css",".json":"application/json",".csv":"text/csv",".md":"text/plain"};
const allowedName = name => /^[\p{L}\p{N} _.-]{1,96}\.csv$/iu.test(name);
async function safeFile(dir,name,maxBytes) {
  const file=path.join(root,dir,name);
  const real=await fs.realpath(file);
  if (real.toLowerCase()!==file.toLowerCase()) throw Error("unavailable");
  const stat=await fs.stat(real);
  if (!stat.isFile() || stat.size>maxBytes) throw Error("unavailable");
  return fs.readFile(real);
}
function createServer({paper=require("./paper-service.cjs").createPaperService({root})}={}) {
  const server=http.createServer(async (req,res)=>{
    const send=(status,body,type="application/json")=>{
      res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      res.end(req.method==="HEAD"?undefined:body);
    };
    try {
      if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host||"")) return send(403,'{}');
      const url=decodeURIComponent(new URL(req.url,"http://127.0.0.1").pathname);
      if (url==="/api/paper/accounts" && req.method==="POST"){
        if(req.headers.origin!=="http://"+req.headers.host || req.headers["content-type"]?.split(";")[0].trim()!=="application/json")return send(403,'{}');
        const parts=[];let len=0;
        for await(const chunk of req){len+=chunk.length;if(len>32768)return send(413,'{}');parts.push(chunk);}
        try{return send(201,JSON.stringify(await paper.open(JSON.parse(Buffer.concat(parts).toString("utf8")))));}
        catch(e){return send(400,JSON.stringify({error:e.code?"无法读取本地账户或行情文件":e.message}));}
      }
      if (req.method!=="GET" && req.method!=="HEAD") return send(405,'{}');
      if (url==="/api/paper/accounts")return send(200,JSON.stringify(await paper.list()));
      if (url==="/api/context") return send(200,JSON.stringify({product:"quant-workbench-open",projectPath:root,pid:process.pid}));
      if (url==="/api/runs") {
        let names=[];
        try {names=await fs.readdir(path.join(root,".local","runs"),{withFileTypes:true});}catch(e){if(e.code!=="ENOENT")throw e;}
        const recent=await Promise.all(names.filter(e=>e.isFile()&&/^[a-f0-9-]{36}\.json$/.test(e.name)).map(async e=>({name:e.name,mtime:(await fs.stat(path.join(root,".local","runs",e.name))).mtimeMs})));
        return send(200,JSON.stringify(recent.sort((a,b)=>b.mtime-a.mtime).map(e=>e.name.slice(0,-5))));
      }
      const runId=/^\/api\/runs\/([a-f0-9-]{36})$/.exec(url);
      if(runId)return send(200,await safeFile(".local/runs",runId[1]+".json",64*1024*1024));
      if (url==="/api/feeds") {
        const dir=path.join(root,"feeds");
        let entries=[];
        try {
          if ((await fs.realpath(dir)).toLowerCase()!==dir.toLowerCase()) return send(404,'{}');
          entries=await fs.readdir(dir,{withFileTypes:true});
        } catch(e) { if(e.code!=="ENOENT") throw e; }
        const files=await Promise.all(entries.filter(e=>e.isFile() && allowedName(e.name)).map(async e=>{
          const stat=await fs.stat(path.join(dir,e.name));
          return {name:e.name,modifiedAt:stat.mtime.toISOString()};
        }));
        files.sort((a,b)=>a.name.localeCompare(b.name));
        return send(200,JSON.stringify({updatedAt:new Date().toISOString(),files}));
      }
      if (url.startsWith("/api/feeds/") && allowedName(url.slice(11))) return send(200,await safeFile("feeds",url.slice(11),12*1024*1024),mime[".csv"]);
      if (url==="/examples/stock-append/stocks.csv")return send(200,await safeFile("examples/stock-append","stocks.csv",12*1024*1024),mime[".csv"]);
      if (url.startsWith("/examples/") && /^[a-z0-9_-]+\.(csv|json)$/i.test(url.slice(10)))
        return send(200,await safeFile("examples",url.slice(10),12*1024*1024),mime[path.extname(url)]);
      const file=url==="/"? "index.html" : url.slice(1);
      if (!assets.has(file)) return send(404,'{}');
      send(200,await safeFile("",file,4*1024*1024),mime[path.extname(file)]);
    } catch { send(404,'{"error":"资源不可用"}'); }
  });
  server.on("listening",()=>paper.start());
  server.on("close",()=>paper.close());
  return server;
}
function launch() {
  const port=Number(process.env.QUANT_OPEN_PORT||18961);
  if (!Number.isInteger(port) || port<1024 || port>65535) throw Error("QUANT_OPEN_PORT 应为 1024 至 65535 的整数");
  const server=createServer();
  server.on("error",e=>{console.error(e.code==="EADDRINUSE"?"独立端口已被使用，可通过 QUANT_OPEN_PORT 更改端口。":e.message);process.exitCode=1;});
  server.listen(port,"127.0.0.1",()=>console.log("策略工作台  http://127.0.0.1:"+port+"/"));
}
module.exports={createServer};
if (require.main===module) launch();
