import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {createCipheriv,createDecipheriv,randomBytes,scryptSync} from "node:crypto";
import {startAndroidLan} from "../network/android-lan.mjs";

async function freePort(){
  const s=net.createServer();
  await new Promise((resolve,reject)=>{s.once("error",reject);s.listen(0,"127.0.0.1",resolve);});
  const port=s.address().port;
  await new Promise(resolve=>s.close(resolve));
  return port;
}
async function until(check, timeout=6000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,40));}
  assert.ok(check(),"Timed out waiting for peer synchronization");
}
function protection(secret){
  const key=scryptSync(secret,"meshdrop-room-v2",32);
  return {
    seal(p){const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",key,iv);return Buffer.concat([iv,c.update(JSON.stringify(p)),c.final(),c.getAuthTag()]);},
    unseal(raw){const c=createDecipheriv("aes-256-gcm",key,raw.subarray(0,12));c.setAuthTag(raw.subarray(-16));return JSON.parse(Buffer.concat([c.update(raw.subarray(12,-16)),c.final()]).toString());}
  };
}
function node(id, port, messages, target="", secret="test-room-32-character-secret"){
  return startAndroidLan({
    node:id.repeat(64),room:"test",...protection(secret),
    snapshot:()=>[...messages.values()],
    receive:items=>{for(const m of items)if(!messages.has(m.id))messages.set(m.id,m);},
    port,target,discovery:false,intervalMs:75
  });
}
const msg=id=>({id,kind:"chat",timestamp:Date.now(),text:id});
test("two LAN nodes synchronize in both directions, reconnect and deduplicate",async()=>{
  const pa=await freePort(),pb=await freePort();
  assert.notEqual(pa,pb);
  const a=new Map([["one",msg("one")]]),b=new Map([["two",msg("two")]]);
  let A,B;
  try{
    B=node("b",pb,b);A=node("a",pa,a,"127.0.0.1:"+pb);
    await until(()=>a.has("two")&&b.has("one")&&A.peerIds().length===1&&B.peerIds().length===1);
    B.close();B=undefined;
    a.set("offline",msg("offline"));
    await new Promise(r=>setTimeout(r,200));
    B=node("b",pb,b);
    await until(()=>b.has("offline"));
    await new Promise(r=>setTimeout(r,200));
    assert.equal(a.size,3);assert.equal(b.size,3);
  }finally{A?.close();B?.close();}
});
test("a peer using the wrong room key cannot synchronize",async()=>{
  const pa=await freePort(),pb=await freePort();
  assert.notEqual(pa,pb);
  const a=new Map([["one",msg("one")]]),b=new Map();
  let A,B;
  try{
    B=node("b",pb,b,"","wrong-room-secret-1234567890");
    A=node("a",pa,a,"127.0.0.1:"+pb);
    await new Promise(r=>setTimeout(r,700));
    assert.equal(b.size,0);assert.equal(A.peerIds().length,0);
  }finally{A?.close();B?.close();}
});
