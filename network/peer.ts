
import { createLibp2p } from "libp2p";
import { gossipsub } from "@libp2p/gossipsub";
import { createCipheriv, createDecipheriv, scryptSync, randomBytes, createHash, generateKeyPairSync, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { mdns } from "@libp2p/mdns";
import { Server as SocketIOServer } from "socket.io";
import { createServer } from "node:http";
import { tcp } from "@libp2p/tcp";
import { noise } from "@libp2p/noise";
import { yamux } from "@libp2p/yamux";
import { identify } from "@libp2p/identify";
import { multiaddr } from "@multiformats/multiaddr";
import { startAndroidLan } from "./android-lan.mjs";

const targetAddress = process.argv[2];
const protocol = "/meshdrop/chat/1.0.0";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const peer = await createLibp2p({
  addresses: {
    listen: [process.env.MESH_LISTEN ?? "/ip4/0.0.0.0/tcp/0"],
  },
  transports: [tcp()],
  peerDiscovery: process.env.MESH_DISCOVERY === "off" ? [] : [mdns()],
  connectionEncrypters: [noise()],
  streamMuxers: [yamux()],
  services: {
    identify: identify(),
    pubsub: gossipsub(),
  },
});

const secret = process.env.MESH_ROOM_SECRET;
if (secret && secret.length < 16) throw new Error("MESH_ROOM_SECRET must be at least 16 characters");
const roomKey = secret ? scryptSync(secret,"meshdrop-room-v2",32) : undefined;
const topic = "meshdrop/emergency/3/" + (roomKey ? createHash("sha256").update(roomKey).digest("hex").slice(0,32) : "public");
function seal(data: unknown) {
  const raw = Buffer.from(JSON.stringify(data));
  if (!roomKey) return raw;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm",roomKey,iv);
  return Buffer.concat([iv,cipher.update(raw),cipher.final(),cipher.getAuthTag()]);
}
function unseal(data: Uint8Array) {
  const raw = Buffer.from(data);
  if (!roomKey) return JSON.parse(raw.toString());
  const decipher = createDecipheriv("aes-256-gcm",roomKey,raw.subarray(0,12));
  decipher.setAuthTag(raw.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12,-16)),decipher.final()]).toString());
}

const pubsub = peer.services.pubsub;

const bridgePort = Number(
  process.env.MESH_BRIDGE_PORT ?? 8787,
);

const storeDir = process.env.MESH_DATA_DIR ?? `.meshdrop/${bridgePort}`;
mkdirSync(storeDir, { recursive: true, mode: 0o700 });
const identityPath=join(storeDir,"identity.json");
let identity:{signPrivate:string;signPublic:string;boxPrivate:string;boxPublic:string};
try {identity=JSON.parse(readFileSync(identityPath,"utf8"));} catch(e:any) {
 if(e.code!=="ENOENT")throw e;
 const a=generateKeyPairSync("ed25519"),b=generateKeyPairSync("x25519");
 identity={signPrivate:a.privateKey.export({format:"pem",type:"pkcs8"}).toString(),signPublic:a.publicKey.export({format:"pem",type:"spki"}).toString(),boxPrivate:b.privateKey.export({format:"pem",type:"pkcs8"}).toString(),boxPublic:b.publicKey.export({format:"pem",type:"spki"}).toString()};
 writeFileSync(identityPath,JSON.stringify(identity),{mode:0o600,flag:"wx"});
}
const publicIdentity={signPublic:identity.signPublic,boxPublic:identity.boxPublic};
const fingerprint=(key:string)=>createHash("sha256").update(key).digest("hex");
const ownId=fingerprint(identity.signPublic);
function privateKeyFor(other:string, salt:Buffer) {
 return Buffer.from(hkdfSync("sha256",diffieHellman({privateKey:createPrivateKey(identity.boxPrivate),publicKey:createPublicKey(other)}),salt,Buffer.from("meshdrop-private-v1"),32));
}
function encryptDirect(text:string,recipient:{signPublic:string;boxPublic:string}) {
 const iv=randomBytes(12),key=privateKeyFor(recipient.boxPublic,iv),cipher=createCipheriv("aes-256-gcm",key,iv);
 return {recipient:fingerprint(recipient.signPublic),senderKey:identity.boxPublic,recipientKey:recipient.boxPublic,iv:iv.toString("base64"),ciphertext:Buffer.concat([cipher.update(text,"utf8"),cipher.final(),cipher.getAuthTag()]).toString("base64")};
}
function decryptDirect(d:NonNullable<StoredMessage["direct"]>){
 if(d.recipient!==ownId && d.senderKey!==identity.boxPublic)return undefined;
 const iv=Buffer.from(d.iv,"base64"),raw=Buffer.from(d.ciphertext,"base64");
 const key=privateKeyFor(d.recipient===ownId?d.senderKey:d.recipientKey,iv),cipher=createDecipheriv("aes-256-gcm",key,iv);
 cipher.setAuthTag(raw.subarray(-16));return Buffer.concat([cipher.update(raw.subarray(0,-16)),cipher.final()]).toString("utf8");
}
const storePath = join(storeDir, roomKey ? "messages-v3-"+topic.split("/").at(-1)+".bin" : "messages-v3.json");
type StoredMessage = { id: string; sender: string; text: string; timestamp: number; kind?: "sos" | "chat" | "file" | "receipt"; file?: {name:string; data:string}; origin?:string; receiptFor?:string; authorKey?:string; signature?:string; direct?:{recipient:string;senderKey:string;recipientKey:string;iv:string;ciphertext:string}; };
const history = new Map<string, StoredMessage>();
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 500;
function valid(m: any): m is StoredMessage {
  return m && typeof m.id === "string" && m.id.length <= 100 && typeof m.sender === "string" && m.sender.length <= 100 && typeof m.text === "string" && m.text.length <= 8000 && (m.kind !== "file" || (typeof m.file?.name === "string" && m.file.name.length <= 200 && typeof m.file.data === "string" && m.file.data.length <= 174764 && /^[A-Za-z0-9+/]*={0,2}$/.test(m.file.data))) && (m.kind !== "receipt" || (typeof m.receiptFor === "string" && m.receiptFor.length <= 100 && typeof m.origin === "string")) && Number.isFinite(m.timestamp) && m.timestamp > Date.now() - MAX_AGE && m.timestamp < Date.now() + 60000;
}
try { for (const m of unseal(readFileSync(storePath))) if (valid(m) && authentic(m)) history.set(m.id, m); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
function remember(m: StoredMessage) {
  if (history.has(m.id)) return false;
  const previous = new Map(history);
  history.set(m.id, m);
  for (const [id, entry] of history) if (!valid(entry)) history.delete(id);
  while (history.size > MAX_MESSAGES || [...history.values()].reduce((n,x)=>n+(x.file?.data.length??0),0)>8*1024*1024) {
    const victim = [...history.values()].find(x => x.kind !== "sos") ?? history.values().next().value!;
    history.delete(victim.id);
  }
  try {
    writeFileSync(storePath + ".tmp", seal([...history.values()]), { mode: 0o600 });
    renameSync(storePath + ".tmp", storePath);
  } catch (error) { history.clear(); for (const [id, entry] of previous) history.set(id, entry); throw error; }
  return true;
}
function visible(m:StoredMessage){
 if(!m.direct)return m;
 try {const text=decryptDirect(m.direct);return text===undefined?null:{...m,text};}catch{return null;}
}
function emit(m: StoredMessage) { const v=visible(m);if(v)io.emit("mesh",{type:"message",message:v}); }
function signedBytes(m:StoredMessage){const {signature: _signature,...rest}=m;return Buffer.from(JSON.stringify(rest));}
function signMessage(m:StoredMessage){m.authorKey=identity.signPublic;m.signature=sign(null,signedBytes(m),createPrivateKey(identity.signPrivate)).toString("base64");return m;}
function authentic(m:StoredMessage){try{return !!m.authorKey&&!!m.signature&&verify(null,signedBytes(m),createPublicKey(m.authorKey),Buffer.from(m.signature,"base64"));}catch{return false;}}

let syncing = false;
async function syncHistory() {
  if (syncing || pubsub.getPeers(topic).length === 0) return;
  syncing = true;
  try {
    const items = [...history.values()].filter(valid).sort((a,b) => Number(b.kind === "sos") - Number(a.kind === "sos"));
    for (const m of items) { try { await pubsub.publish(topic, seal(m)); } catch { /* retry on next sync */ } }
  } finally { syncing = false; }
}
let androidLan: ReturnType<typeof startAndroidLan> | undefined;
const lanPeers = () => androidLan?.peerIds() ?? [];
const server = createServer((req,res) => {
  res.setHeader("Content-Type","application/json");
  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({peerId:peer.peerId.toString(),peerCount:peer.getPeers().length,stored:history.size,lanPeerCount:lanPeers().length,lanPeers:lanPeers()}));
  } else { res.statusCode=404; res.end(JSON.stringify({error:"Not found"})); }
});
const io = new SocketIOServer(server,{maxHttpBufferSize:262144,cors:{origin:/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/},allowRequest:(req,cb)=>{const origin=req.headers.origin;cb(null,!origin||/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));}});
server.listen(bridgePort,"127.0.0.1");
io.on("connection", socket=>{
  socket.emit("mesh",{type:"status",peerId:peer.peerId.toString(),peerCount:peer.getPeers().length,peers:peer.getPeers().map(p=>p.toString()),lanPeers:lanPeers()});
  socket.emit("mesh",{type:"identity",identity:publicIdentity});
  for(const m of history.values()) if(valid(m)){const v=visible(m);if(v)socket.emit("mesh",{type:"message",message:v});}
  socket.on("publish",async incoming=>{
    try {
      const m:StoredMessage={id:incoming.id,sender:incoming.sender,text:incoming.text,timestamp:incoming.timestamp,kind:incoming.kind==="file"?"file":incoming.kind==="sos"?"sos":"chat",file:incoming.kind==="file"?incoming.file:undefined,origin:peer.peerId.toString()};
      if(incoming.recipient && m.kind==="chat"){m.direct=encryptDirect(m.text,incoming.recipient);m.text="[Private message]";}
      signMessage(m);
      if(!valid(m)){socket.emit("mesh",{type:"error",message:"Invalid message"});return;}
      if(remember(m))emit(m);
      socket.emit("mesh",{type:"stored",id:m.id});
      await syncHistory();
    } catch {socket.emit("mesh",{type:"error",message:"Storage or publication failed"});}
  });
});
peer.addEventListener("peer:discovery",event=>{void peer.dial(event.detail.id).catch(()=>{});});




function broadcastPeerStatus() {
  const payload = JSON.stringify({
    type: "peer-status",
    peerCount: peer.getPeers().length,
    peers: peer.getPeers().map(p=>p.toString()),
    lanPeers: lanPeers(),
  });

  io.emit("mesh",JSON.parse(payload));
}

async function receiveMessage(m: unknown) {
  try {
    if (valid(m) && authentic(m) && remember(m)) {
      emit(m);
      if (m.kind !== "receipt" && (!m.direct || m.direct.recipient===ownId) && m.origin && m.origin !== peer.peerId.toString()) {
        const receipt:StoredMessage = {id:createHash("sha256").update(m.id+":"+peer.peerId.toString()).digest("hex"),sender:peer.peerId.toString(),text:"Peer stored message",timestamp:Date.now(),kind:"receipt",receiptFor:m.id,origin:peer.peerId.toString()};
        signMessage(receipt);
        if (remember(receipt)) { emit(receipt); try { await pubsub.publish(topic,seal(receipt)); } catch {} }
      }
    }
  } catch (error) { console.warn("Invalid message or storage failure", error); }
}
pubsub.addEventListener("message", async (event) => {
  try { await receiveMessage(unseal(event.detail.data.subarray())); }
  catch (error) { console.warn("Invalid network frame", error); }
});
pubsub.subscribe(topic);
if (process.env.MESH_ANDROID_LAN === "on") {
  androidLan = startAndroidLan({
    node: ownId,
    room: topic.split("/").at(-1),
    seal,
    unseal,
    snapshot: () => [...history.values()].filter(valid),
    receive: async (messages: unknown[]) => {
      for (const m of messages) {
        if (!valid(m) || !["chat", "sos", "file", "receipt"].includes(m.kind ?? "") ||
            typeof m.authorKey !== "string" || m.authorKey.length > 512 ||
            typeof m.signature !== "string" || m.signature.length > 128 ||
            Buffer.byteLength(JSON.stringify(m)) > 262144) continue;
        await receiveMessage(m);
      }
    },
    onChange: broadcastPeerStatus,
    port: Number(process.env.MESH_ANDROID_PORT ?? 8799),
    target: process.env.MESH_ANDROID_TARGET ?? "",
    discovery: process.env.MESH_ANDROID_DISCOVERY !== "off",
  });
}
const syncTimer = setInterval(() => void syncHistory(), 15000);

console.log("Subscribed to topic:", topic);

//const message = `Emergency test from ${peer.peerId.toString()}`;

/*const publishTestMessage = async () => {
  const message =
    `Emergency test from ${peer.peerId.toString()}`;

  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      await pubsub.publish(
        topic,
        new TextEncoder().encode(message)
      );

      console.log("Broadcast sent:", message);
      return;
    } catch (error) {
      console.log(
        `Broadcast attempt ${attempt}/10 failed; retrying...`
      );

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  console.error("Broadcast failed after 10 attempts.");
};

setTimeout(() => {
  void publishTestMessage();
}, 5000);*/

// Register the receiver before accepting connections.
await peer.handle(protocol, async (stream, connection) => {
  console.log(
    "Message channel opened with:",
    connection.remotePeer.toString(),
  );

  stream.addEventListener("message", (event) => {
    const message = decoder.decode(event.data.subarray());
    console.log("\nReceived message:", message);
  });

  stream.addEventListener("close", () => {
    console.log("Message channel closed.");
  });
});


peer.addEventListener("peer:connect", (event) => {
  console.log("Connected to peer:", event.detail.toString());

  broadcastPeerStatus();
});

peer.addEventListener("peer:disconnect", (event) => {
  console.log("Disconnected from peer:", event.detail.toString());

  broadcastPeerStatus();
});


console.log("\nMESHDROP peer started");
console.log("Peer ID:", peer.peerId.toString());

for (const address of peer.getMultiaddrs()) {
  const value = address.toString();

  const fullAddress = value.includes("/p2p/")
    ? value
    : `${value}/p2p/${peer.peerId.toString()}`;

  console.log("Listening:", fullAddress);
}

if (targetAddress) {
  try {
    const connection = await peer.dial(multiaddr(targetAddress));

    console.log(
      "Successfully connected to:",
      connection.remotePeer.toString(),
    );

    const stream = await peer.dialProtocol(
      connection.remotePeer,
      protocol,
    );

    const message =
      `Hello from MESHDROP peer ${peer.peerId.toString()}`;

    stream.addEventListener("message", (event) => {
      console.log(
        "Reply received:",
        decoder.decode(event.data.subarray()),
      );
    });

    stream.send(encoder.encode(message));
    await stream.close();

    console.log("Message sent:", message);
  } catch (error) {
    console.error("Connection or messaging failed:", error);
  }
}

process.on("SIGINT", async () => {
  clearInterval(syncTimer);
  androidLan?.close();
  io.close();
  server.close();
  await peer.stop();
  process.exit(0);
});
