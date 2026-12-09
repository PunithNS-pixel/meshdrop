
import { createLibp2p } from "libp2p";
import { gossipsub } from "@libp2p/gossipsub";
import { WebSocketServer, WebSocket } from "ws";
import { createCipheriv, createDecipheriv, scryptSync, randomBytes, createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { tcp } from "@libp2p/tcp";
import { noise } from "@libp2p/noise";
import { yamux } from "@libp2p/yamux";
import { identify } from "@libp2p/identify";
import { multiaddr } from "@multiformats/multiaddr";

const targetAddress = process.argv[2];
const protocol = "/meshdrop/chat/1.0.0";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const peer = await createLibp2p({
  addresses: {
    listen: [process.env.MESH_LISTEN ?? "/ip4/0.0.0.0/tcp/0"],
  },
  transports: [tcp()],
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
const topic = "meshdrop/emergency/2/" + (roomKey ? createHash("sha256").update(roomKey).digest("hex").slice(0,32) : "public");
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
const storePath = join(storeDir, roomKey ? "messages-"+topic.split("/").at(-1)+".bin" : "messages.json");
type StoredMessage = { id: string; sender: string; text: string; timestamp: number; kind?: "sos" | "chat" | "file" | "receipt"; file?: {name:string; data:string}; origin?:string; receiptFor?:string; };
const history = new Map<string, StoredMessage>();
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 500;
function valid(m: any): m is StoredMessage {
  return m && typeof m.id === "string" && m.id.length <= 100 && typeof m.sender === "string" && m.sender.length <= 100 && typeof m.text === "string" && m.text.length <= 8000 && (m.kind !== "file" || (typeof m.file?.name === "string" && m.file.name.length <= 200 && typeof m.file.data === "string" && m.file.data.length <= 174764 && /^[A-Za-z0-9+/]*={0,2}$/.test(m.file.data))) && (m.kind !== "receipt" || (typeof m.receiptFor === "string" && m.receiptFor.length <= 100 && typeof m.origin === "string")) && Number.isFinite(m.timestamp) && m.timestamp > Date.now() - MAX_AGE && m.timestamp < Date.now() + 60000;
}
try { for (const m of unseal(readFileSync(storePath))) if (valid(m)) history.set(m.id, m); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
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
function emit(m: StoredMessage) { for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({type:"message",message:m})); }
let syncing = false;
async function syncHistory() {
  if (syncing || pubsub.getPeers(topic).length === 0) return;
  syncing = true;
  try {
    const items = [...history.values()].filter(valid).sort((a,b) => Number(b.kind === "sos") - Number(a.kind === "sos"));
    for (const m of items) { try { await pubsub.publish(topic, seal(m)); } catch { /* retry on next sync */ } }
  } finally { syncing = false; }
}
const server = createServer((req,res) => {
  res.setHeader("Content-Type","application/json");
  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({peerId:peer.peerId.toString(),peerCount:peer.getPeers().length,stored:history.size}));
  } else { res.statusCode=404; res.end(JSON.stringify({error:"Not found"})); }
});
const wss = new WebSocketServer({ server, maxPayload:262144, verifyClient: ({origin}) => {
  if (!origin) return true;
  try { const u = new URL(origin); return ["localhost","127.0.0.1","[::1]"].includes(u.hostname) && ["http:","https:"].includes(u.protocol); } catch { return false; }
}});
server.listen(bridgePort,"127.0.0.1");



function broadcastPeerStatus() {
  const payload = JSON.stringify({
    type: "peer-status",
    peerCount: peer.getPeers().length,
    peers: peer.getPeers().map(p=>p.toString()),
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}


wss.on("connection", (socket) => {
  console.log("Browser connected to MESHDROP bridge.");

  socket.send(
    JSON.stringify({
      type: "status",
      status: "connected",
      peerId: peer.peerId.toString(),
      peerCount: peer.getPeers().length,
    }),
  );


  
for (const m of history.values()) if (valid(m)) socket.send(JSON.stringify({type:"message",message:m}));
socket.on("message", async (raw) => {
  try {
    const payload = JSON.parse(raw.toString());

    if (payload.type !== "publish" || !payload.message) {
      console.warn("Ignoring invalid bridge payload.");
      return;
    }

    const incoming = payload.message;

    const message = {
      id: incoming.id ?? randomUUID(),
      sender: incoming.sender,
      text: incoming.text,
      timestamp: incoming.timestamp ?? Date.now(),
      kind: incoming.kind === "file" ? "file" : incoming.kind === "sos" || (typeof incoming.text === "string" && incoming.text.startsWith("🚨")) ? "sos" : "chat",
      file: incoming.kind === "file" ? incoming.file : undefined,
      origin: peer.peerId.toString(),
    } as StoredMessage;
    if (!valid(message)) return;
    if (remember(message)) emit(message);
    socket.send(JSON.stringify({type:"stored",id:message.id}));
    await syncHistory();
  } catch (error) {
    console.error("WebSocket publish failed:", error);
  }
});
});

wss.on("listening", () => {
  console.log(
  `Browser bridge listening on ws://127.0.0.1:${bridgePort}`,
);
});

pubsub.addEventListener("message", async (event) => {
  try {
    const m = unseal(event.detail.data.subarray());
    if (valid(m) && remember(m)) {
      emit(m);
      if (m.kind !== "receipt" && m.origin && m.origin !== peer.peerId.toString()) {
        const receipt:StoredMessage = {id:createHash("sha256").update(m.id+":"+peer.peerId.toString()).digest("hex"),sender:peer.peerId.toString(),text:"Peer stored message",timestamp:Date.now(),kind:"receipt",receiptFor:m.id,origin:peer.peerId.toString()};
        if (remember(receipt)) { emit(receipt); try { await pubsub.publish(topic,seal(receipt)); } catch {} }
      }
    }
  } catch (error) { console.warn("Invalid message or storage failure", error); }
});
pubsub.subscribe(topic);
// Local multicast discovery fallback (application-specific UDP, not mDNS).
const discovery = process.env.MESH_DISCOVERY === "off" ? null : createSocket({type:"udp4",reuseAddr:true});
const group = "239.255.77.77";
const discoveryPort = 47777;
const dialing = new Set<string>();
function announce() {
  const addresses = peer.getMultiaddrs().map(a=>a.toString()).filter(a=>a.startsWith("/ip4/") && !a.startsWith("/ip4/127.") && !a.startsWith("/ip4/0.0.0.0/"));
  if (addresses.length) discovery?.send(JSON.stringify({app:"meshdrop-discovery-v1",addresses}),discoveryPort,group,()=>{});
}
discovery?.on("error",e=>console.warn("Discovery:",e.message));
discovery?.on("message",async (raw,remote)=>{
  if(raw.length>4096) return;
  try {
    const data=JSON.parse(raw.toString());
    if(data.app!=="meshdrop-discovery-v1" || !Array.isArray(data.addresses)) return;
    for(const address of data.addresses.slice(0,8)){
      if(typeof address!=="string" || !address.startsWith("/ip4/"+remote.address+"/tcp/")) continue;
      const id=address.split("/p2p/")[1];
      if(!id || id===peer.peerId.toString() || peer.getPeers().some(p=>p.toString()===id) || dialing.has(id)) continue;
      dialing.add(id);
      try { await peer.dial(multiaddr(address),{signal:AbortSignal.timeout(5000)}); } catch {} finally { dialing.delete(id); }
    }
  } catch {}
});
discovery?.bind(discoveryPort,()=>{try { discovery.addMembership(group); discovery.setMulticastTTL(1); announce(); } catch(e){console.warn("Multicast unavailable",e);} });
const discoveryTimer=setInterval(announce,5000);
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
  clearInterval(discoveryTimer);
  try { discovery?.close(); } catch {}
  server.close();
  for (const c of wss.clients) c.terminate();
  wss.close();
  await peer.stop();
  process.exit(0);
});
