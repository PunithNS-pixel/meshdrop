import net from "node:net";
import dgram from "node:dgram";
import { networkInterfaces } from "node:os";

const PROTOCOL = "meshdrop-lan-v1";
const MAX_FRAME = 16 * 1024 * 1024;
const DISCOVERY_PORT = 8798;
const MAX_HISTORY = 8 * 1024 * 1024;
const PEER_AGE = 30000;

function readFrame(socket) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0, expected = null;
    function finish(error, bytes) {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
      if (error) reject(error); else resolve(bytes);
    }
    const onError = e => finish(e);
    const onClose = () => finish(new Error("Peer closed before full frame"));
    function onData(chunk) {
      parts.push(chunk);
      total += chunk.length;
      if (expected === null && total >= 4) {
        const header = Buffer.concat(parts, total);
        expected = header.readUInt32BE(0);
        if (expected < 1 || expected > MAX_FRAME) { finish(new Error("Invalid frame length")); return; }
      }
      if (expected !== null && total >= expected + 4) {
        if (total !== expected + 4) { finish(new Error("Unexpected extra frame data")); return; }
        finish(null, Buffer.concat(parts, total).subarray(4));
      }
    }
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}
function writeFrame(socket, raw) {
  if (raw.length < 1 || raw.length > MAX_FRAME) throw new Error("Frame too large");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(raw.length);
  socket.write(Buffer.concat([header, raw]));
}
function broadcastAddresses() {
  const result = new Set(["255.255.255.255"]);
  for (const list of Object.values(networkInterfaces())) for (const item of list ?? []) {
    if (item.internal || item.family !== "IPv4") continue;
    const ip = item.address.split(".").map(Number), mask = item.netmask.split(".").map(Number);
    result.add(ip.map((n,i)=>(n | (255 ^ mask[i]))).join("."));
  }
  return result;
}
export function startAndroidLan({node, room, seal, unseal, snapshot, receive, onChange=()=>{}, port=8799, target="", discovery=true, intervalMs=5000}) {
  if (!Number.isInteger(port)||port<1||port>65535) throw new Error("Invalid Android LAN port");
  if (!/^[a-f0-9]{64}$/.test(node)) throw new Error("Invalid local node identity");
  const peers = new Map(), targets = new Map(), sockets = new Set();
  let closed=false, listening=false, udpReady=false, activeInbound=0, activeOutbound=0;
  let udp;
  const peerIds=()=>[...peers].filter(([,at])=>Date.now()-at<PEER_AGE).map(([id])=>id).sort();
  let previous="";
  function notify() {
    const next=peerIds().join(",");
    if(next!==previous){previous=next;onChange();}
  }
  function addTarget(host, remotePort, manual=false) {
    if(net.isIP(host)!==4||!Number.isInteger(remotePort)||remotePort<1||remotePort>65535||closed)return;
    const key=host+":"+remotePort, existing=targets.get(key);
    if(existing){existing.seen=Date.now();return;}
    if(targets.size<16)targets.set(key,{host,port:remotePort,manual,seen:Date.now(),busy:false});
  }
  if(target) {
    const [host,p="8799",...extra]=target.split(":");
    if(extra.length||net.isIP(host)!==4||!/^\d+$/.test(p)||Number(p)<1||Number(p)>65535)throw new Error("MESH_ANDROID_TARGET must be IPv4[:port]");
    addTarget(host,Number(p),true);
  }
  function packet(withMessages) {
    const result={protocol:PROTOCOL,room,node,port};
    if(withMessages) {
      const messages=[];let bytes=0;
      const items=snapshot().slice().sort((a,b)=>Number(b.kind==="sos")-Number(a.kind==="sos")||b.timestamp-a.timestamp);
      for(const m of items) {
        const n=Buffer.byteLength(JSON.stringify(m))+1;
        if(messages.length===500||bytes+n>MAX_HISTORY)continue;
        messages.push(m);bytes+=n;
      }
      result.messages=messages;
    }
    return result;
  }
  function check(p,withMessages=false) {
    if(!p||p.protocol!==PROTOCOL||p.room!==room||typeof p.node!=="string"||!/^[a-f0-9]{64}$/.test(p.node)||p.node===node
      ||!Number.isInteger(p.port)||p.port<1||p.port>65535||(withMessages&&(!Array.isArray(p.messages)||p.messages.length>500)))
      throw new Error("Invalid LAN peer packet");
    return p;
  }
  function track(socket) {
    sockets.add(socket);
    socket.setTimeout(12000,()=>socket.destroy());
    socket.on("error",()=>{});
    socket.once("close",()=>sockets.delete(socket));
    return socket;
  }
  const server=net.createServer(socket=>{
    if(closed||activeInbound>=4){socket.destroy();return;}
    activeInbound++;track(socket);
    void (async()=>{
      try{
        const p=check(unseal(await readFrame(socket)),true);
        await receive(p.messages);
        writeFrame(socket,seal(packet(true)));
        peers.set(p.node,Date.now());notify();
        const host=socket.remoteAddress?.replace(/^::ffff:/,"");
        if(host)addTarget(host,p.port);
        socket.end();
      }catch{socket.destroy();}finally{activeInbound--;}
    })();
  });
  server.on("error",e=>console.warn("Android LAN listener:",e.message));
  server.listen(port,"0.0.0.0",()=>{listening=true;console.log("Android LAN sync listening on TCP",port);});
  if(discovery){
    udp=dgram.createSocket({type:"udp4",reuseAddr:true});
    udp.on("error",e=>{console.warn("Android LAN discovery:",e.message);udpReady=false;});
    udp.on("message",(raw,info)=>{
      if(raw.length>2048)return;
      try{const p=check(JSON.parse(raw.toString("utf8")));addTarget(info.address,p.port);}catch{}
    });
    udp.bind(DISCOVERY_PORT,"0.0.0.0",()=>{
      try{udp.setBroadcast(true);udpReady=true;}catch(e){console.warn("Android LAN broadcast unavailable:",e.message);}
    });
  }
  function connect(t) {
    t.busy=true;activeOutbound++;
    const socket=track(net.createConnection({host:t.host,port:t.port}));
    let started=false, finished=false;
    const done=()=>{if(finished)return;finished=true;t.busy=false;activeOutbound--;socket.destroy();};
    socket.once("close",()=>{if(!started)done();});
    socket.once("connect",()=>{
      started=true;
      void (async()=>{
        try{
          const reply=readFrame(socket);
          try{writeFrame(socket,seal(packet(true)));}catch(e){socket.destroy();await reply.catch(()=>{});throw e;}
          const p=check(unseal(await reply),true);
          await receive(p.messages);peers.set(p.node,Date.now());notify();
        }catch{}finally{done();}
      })();
    });
  }
  function tick(){
    if(closed||!listening)return;
    const now=Date.now();
    for(const [k,p] of peers)if(now-p>PEER_AGE)peers.delete(k);
    for(const [k,t] of targets)if(!t.manual&&now-t.seen>45000)targets.delete(k);
    notify();
    if(udpReady){
      const raw=Buffer.from(JSON.stringify(packet(false)));
      for(const address of broadcastAddresses())udp.send(raw,DISCOVERY_PORT,address,()=>{});
    }
    for(const t of targets.values())if(!t.busy&&activeOutbound<3)connect(t);
  }
  const timer=setInterval(tick,intervalMs);
  return {peerIds,close(){
    closed=true;clearInterval(timer);
    for(const socket of sockets)socket.destroy();
    try{server.close();}catch{}
    if(udp)try{udp.close();}catch{}
  }};
}
