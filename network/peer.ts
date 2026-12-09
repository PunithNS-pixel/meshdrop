
import { createLibp2p } from "libp2p";
import { gossipsub } from "@libp2p/gossipsub";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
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

const topic = "meshdrop/emergency/1.0.0";

const pubsub = peer.services.pubsub;

const bridgePort = Number(
  process.env.MESH_BRIDGE_PORT ?? 8787,
);

const storeDir = process.env.MESH_DATA_DIR ?? `.meshdrop/${bridgePort}`;
mkdirSync(storeDir, { recursive: true, mode: 0o700 });
const storePath = join(storeDir, "messages.json");
type StoredMessage = { id: string; sender: string; text: string; timestamp: number; kind?: "sos" | "chat"; };
const history = new Map<string, StoredMessage>();
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 500;
function valid(m: any): m is StoredMessage {
  return m && typeof m.id === "string" && m.id.length <= 100 && typeof m.sender === "string" && m.sender.length <= 100 && typeof m.text === "string" && m.text.length <= 8000 && Number.isFinite(m.timestamp) && m.timestamp > Date.now() - MAX_AGE && m.timestamp < Date.now() + 60000;
}
try { for (const m of JSON.parse(readFileSync(storePath, "utf8"))) if (valid(m)) history.set(m.id, m); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
function remember(m: StoredMessage) {
  if (history.has(m.id)) return false;
  history.set(m.id, m);
  for (const [id, entry] of history) if (!valid(entry)) history.delete(id);
  while (history.size > MAX_MESSAGES) {
    const victim = [...history.values()].find(x => x.kind !== "sos") ?? history.values().next().value!;
    history.delete(victim.id);
  }
  writeFileSync(storePath + ".tmp", JSON.stringify([...history.values()]), { mode: 0o600 });
  renameSync(storePath + ".tmp", storePath);
  return true;
}
function emit(m: StoredMessage) { for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(JSON.stringify({type:"message",message:m})); }
let syncing = false;
async function syncHistory() {
  if (syncing || pubsub.getPeers(topic).length === 0) return;
  syncing = true;
  try {
    const items = [...history.values()].filter(valid).sort((a,b) => Number(b.kind === "sos") - Number(a.kind === "sos"));
    for (const m of items) { try { await pubsub.publish(topic, encoder.encode(JSON.stringify(m))); } catch { /* retry on next sync */ } }
  } finally { syncing = false; }
}
const wss = new WebSocketServer({
  maxPayload: 65536,
  host: "127.0.0.1",
  port: bridgePort,
});


function broadcastPeerStatus() {
  const payload = JSON.stringify({
    type: "peer-status",
    peerCount: peer.getPeers().length,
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
      kind: incoming.kind === "sos" || (typeof incoming.text === "string" && incoming.text.startsWith("🚨")) ? "sos" : "chat",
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

pubsub.addEventListener("message", (event) => {
  try {
    const m = JSON.parse(decoder.decode(event.detail.data.subarray()));
    if (valid(m) && remember(m)) emit(m);
  } catch (error) { console.warn("Invalid message or storage failure", error); }
});
pubsub.subscribe(topic);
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
  for (const c of wss.clients) c.terminate();
  wss.close();
  await peer.stop();
  process.exit(0);
});
