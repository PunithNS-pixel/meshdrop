
export type MeshMessage = {
  id: string;
  sender: string;
  text: string;
  timestamp: number;
  kind?: "chat" | "sos" | "file" | "receipt";
  file?: {name:string;data:string};
  origin?:string;
  receiptFor?:string;
};

export type MessageListener = (message: MeshMessage) => void;

export type NetworkStatus =
  | "connecting"
  | "connected"
  | "disconnected";

export type StatusListener = (status: NetworkStatus) => void;
export type PeerCountListener = (count: number) => void;

const listeners = new Set<MessageListener>();
const statusListeners = new Set<StatusListener>();
const peerCountListeners = new Set<PeerCountListener>();

const peerListListeners = new Set<(peers:string[])=>void>();
let currentPeers:string[]=[];
export function subscribeToPeers(listener:(peers:string[])=>void){peerListListeners.add(listener);listener(currentPeers);return ()=>{peerListListeners.delete(listener);};}
const pendingMessages = new Map<string, MeshMessage>();
const receiptListeners = new Set<(id:string)=>void>();
export function subscribeToStored(listener:(id:string)=>void) { receiptListeners.add(listener); return ()=>{receiptListeners.delete(listener);}; }
const seenMessageIds = new Set<string>();

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

let currentStatus: NetworkStatus = "disconnected";
let currentPeerCount = 0;
let shouldReconnect = true;

function setNetworkStatus(status: NetworkStatus) {
  currentStatus = status;

  for (const listener of statusListeners) {
    listener(status);
  }
}

function setPeerCount(count: number) {
  currentPeerCount = count;

  for (const listener of peerCountListeners) {
    listener(count);
  }
}

function notifyListeners(message: MeshMessage) {
  if (seenMessageIds.has(message.id)) return;

  seenMessageIds.add(message.id);

  for (const listener of listeners) {
    listener(message);
  }

  // Prevent unlimited memory growth.
  if (seenMessageIds.size > 2000) {
    const oldestIds = seenMessageIds.values();

    for (let i = 0; i < 500; i++) {
      const next = oldestIds.next();
      if (next.done) break;
      seenMessageIds.delete(next.value);
    }
  }
}

function sendToBridge(message: MeshMessage) {
  pendingMessages.set(message.id,message);
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    connectToBridge();
    return;
  }

  socket.send(JSON.stringify({
    type: "publish",
    message,
  }));
}

function connectToBridge() {
  if (
    typeof window === "undefined" ||
    !shouldReconnect ||
    (socket &&
      (socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING))
  ) {
    return;
  }

  setNetworkStatus("connecting");

  const params = new URLSearchParams(window.location.search);
  const requestedPort = params.get("bridge");
  const bridgePort = requestedPort && /^\d{1,5}$/.test(requestedPort) && Number(requestedPort)>0 && Number(requestedPort)<=65535 ? requestedPort : "8787";

  const connection = new WebSocket(
    `ws://127.0.0.1:${bridgePort}`,
  );

  socket = connection;

  // IMPORTANT: Update the UI when the bridge connection succeeds.
  connection.addEventListener("open", () => {
    if (socket !== connection) return;

    console.info("Connected to MESHDROP network bridge.");

    setNetworkStatus("connected");

    // Send messages that were queued while disconnected.
    for (const message of pendingMessages.values()) connection.send(JSON.stringify({type:"publish",message}));
  });

  // Receive peer count and chat messages.
  connection.addEventListener("message", (event) => {
    try {
      const payload: unknown = JSON.parse(String(event.data));

      if (typeof payload !== "object" || payload === null) {
        return;
      }

      const data = payload as {
        type?: string;
        id?: string;
        peerCount?: number;
        peers?: string[];
        message?: MeshMessage;
      };

      if(Array.isArray(data.peers)){currentPeers=data.peers.filter(x=>typeof x==="string");for(const fn of peerListListeners)fn(currentPeers);}
      if(data.type==="stored" && typeof data.id==="string") { pendingMessages.delete(data.id); for(const listener of receiptListeners) listener(data.id); }
      if (
        typeof data.peerCount === "number" &&
        Number.isFinite(data.peerCount)
      ) {
        setPeerCount(data.peerCount);
      }

      if (
        data.type === "message" &&
        data.message &&
        typeof data.message.id === "string" &&
        typeof data.message.sender === "string" &&
        typeof data.message.text === "string" &&
        typeof data.message.timestamp === "number"
      ) {
        notifyListeners(data.message);
      }
    } catch (error) {
      console.error("Invalid bridge message:", error);
    }
  });

  // Handle bridge disconnection and reconnect.
  connection.addEventListener("close", () => {
    if (socket !== connection) return;

    socket = null;

    setNetworkStatus("disconnected");
    setPeerCount(0);
    currentPeers=[];for(const fn of peerListListeners)fn(currentPeers);

    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
    }

    if (shouldReconnect) {
      reconnectTimer = setTimeout(connectToBridge, 2000);
    }
  });

  connection.addEventListener("error", (error) => {
    console.error("MESHDROP bridge connection error:", error);
  });
}

export function subscribeToMessages(
  listener: MessageListener,
): () => void {
  listeners.add(listener);
  connectToBridge();

  return () => {
    listeners.delete(listener);
  };
}

export function subscribeToNetworkStatus(
  listener: StatusListener,
): () => void {
  statusListeners.add(listener);
  listener(currentStatus);
  connectToBridge();

  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeToPeerCount(
  listener: PeerCountListener,
): () => void {
  peerCountListeners.add(listener);
  listener(currentPeerCount);
  connectToBridge();

  return () => {
    peerCountListeners.delete(listener);
  };
}

export function publishLocalMessage(
  sender: string,
  text: string,
  file?: {name:string;data:string},
): MeshMessage {
  const message: MeshMessage = {
    id: crypto.randomUUID(),
    sender,
    text,
    timestamp: Date.now(),
    kind: file ? "file" : text.startsWith("🚨") ? "sos" : "chat",
    file,
  };

  // Display immediately and publish through the bridge.
  notifyListeners(message);
  sendToBridge(message);

  return message;
}

export function disconnectFromBridge() {
  shouldReconnect = false;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }

  socket?.close();
  socket = null;

  setNetworkStatus("disconnected");
  setPeerCount(0);
}
