import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
const root=resolve("dist");
const types={".html":"text/html; charset=utf-8",".js":"text/javascript; charset=utf-8",".css":"text/css; charset=utf-8",".svg":"image/svg+xml",".png":"image/png",".json":"application/json",".webmanifest":"application/manifest+json",".ico":"image/x-icon"};
createServer(async(req,res)=>{
  try {
    if(req.method!=="GET"&&req.method!=="HEAD"){res.writeHead(405).end();return;}
    const path=decodeURIComponent(new URL(req.url,"http://127.0.0.1").pathname);
    const file=resolve(root,"."+ (path==="/" ? "/index.html":path));
    if(!file.startsWith(root+sep)){res.writeHead(403).end();return;}
    const data=await readFile(file);
    res.writeHead(200,{"Content-Type":types[extname(file)]||"application/octet-stream","X-Content-Type-Options":"nosniff","Cache-Control":"no-cache"});
    res.end(req.method==="HEAD"?undefined:data);
  } catch {res.writeHead(404).end("Not found");}
}).listen(5173,"127.0.0.1",()=>console.log("MeshDrop UI: http://127.0.0.1:5173/"));
