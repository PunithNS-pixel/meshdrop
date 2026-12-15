import { io } from "socket.io-client";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

const [a="8787", b="8789", countArg="20"] = process.argv.slice(2);
const count=Number(countArg);
if (![a,b].every(p=>/^\d+$/.test(p)&&Number(p)>0&&Number(p)<=65535)||a===b||!Number.isInteger(count)||count<1||count>100) throw new Error("Usage: node scripts/benchmark.mjs 8787 8789 20");
const sockets=[a,b].map(p=>io("http://127.0.0.1:"+p,{transports:["polling"],autoConnect:false,reconnection:false}));
function wait(socket, predicate, timeout=20000) {
  return new Promise(resolve=>{
    const handler=event=>{if(predicate(event)) finish(true);};
    const timer=setTimeout(()=>finish(false),timeout);
    function finish(ok){clearTimeout(timer);socket.off("mesh",handler);resolve(ok);}
    socket.on("mesh",handler);
  });
}
function connect(socket) {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("Bridge connection timed out")),10000);
    socket.once("connect",()=>{clearTimeout(timer);resolve();});
    socket.once("connect_error",e=>{clearTimeout(timer);reject(e);});
    socket.connect();
  });
}
try {
  await Promise.all(sockets.map(connect));
  const health=await Promise.all([a,b].map(async p=>{const r=await fetch("http://127.0.0.1:"+p+"/health");if(!r.ok)throw new Error("Health check failed");return r.json();}));
  if(health.some(h=>h.peerCount<1)||health[0].peerId===health[1].peerId) throw new Error("Start two distinct connected peers first.");
  const samples=[];
  let stored=0;
  for(let i=0;i<count;i++){
    const id=randomUUID(), start=performance.now();
    const ack=wait(sockets[0],e=>e.type==="stored"&&e.id===id);
    const received=wait(sockets[1],e=>e.type==="message"&&e.message?.id===id).then(ok=>{if(ok)samples.push(performance.now()-start);return ok;});
    sockets[0].emit("publish",{id,sender:"MeshDrop benchmark",text:"Benchmark "+id,timestamp:Date.now(),kind:"chat"});
    const [saved,delivered]=await Promise.all([ack,received]);
    if(saved)stored++;
    console.log(i+1,saved?"stored":"not acknowledged",delivered?"delivered":"timeout");
  }
  samples.sort((x,y)=>x-y);
  const percentile=p=>samples.length?Number(samples[Math.ceil(samples.length*p)-1].toFixed(2)):null;
  console.log(JSON.stringify({attempted:count,localAcknowledged:stored,delivered:samples.length,deliveryPercent:100*samples.length/count,p50Ms:percentile(.5),p95Ms:percentile(.95),timeoutMs:20000},null,2));
  if(stored!==count||samples.length!==count)process.exitCode=1;
} finally {sockets.forEach(s=>s.disconnect());}
