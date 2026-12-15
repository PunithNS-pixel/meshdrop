
import { useEffect, useState } from "react";
import {
  publishLocalMessage,
  subscribeToMessages,
  subscribeToStored,
  subscribeToPeers,
  subscribeToLanPeers,
  subscribeToIdentity,
  type PublicIdentity,
  subscribeToNetworkStatus,
  subscribeToPeerCount,
  type MeshMessage,
  type NetworkStatus,
} from "./mesh";
import "./App.css";

const DEVICE_NAME = `Peer-${Math.random().toString(36).slice(2, 6)}`;

function statusLabel(status: NetworkStatus) {
  switch (status) {
    case "connected":
      return "Bridge connected";
    case "connecting":
      return "Connecting...";
    default:
      return "Bridge offline";
  }
}

export default function App() {
  const [messages, setMessages] = useState<MeshMessage[]>([]);
  const [outgoing, setOutgoing] = useState<Record<string,boolean>>({});
  const [peers,setPeers]=useState<string[]>([]);
  const [lanPeers,setLanPeers]=useState<string[]>([]);
  const [fileError,setFileError]=useState("");
  const [identity,setIdentity]=useState<PublicIdentity>();
  const [contact,setContact]=useState("");
  const [draft, setDraft] = useState("");
  const [networkStatus, setNetworkStatus] =
    useState<NetworkStatus>("disconnected");
  const [peerCount, setPeerCount] = useState(0);

  useEffect(() => {
    const unsubscribeIdentity=subscribeToIdentity(setIdentity);
    const unsubscribePeers=subscribeToPeers(setPeers);
    const unsubscribeLanPeers=subscribeToLanPeers(setLanPeers);
    const unsubscribeStored = subscribeToStored(id => setOutgoing(previous => ({...previous,[id]:true})));
    const unsubscribeMessages = subscribeToMessages((message) => {
      setMessages((previous) => {
        if (previous.some((item) => item.id === message.id)) {
          return previous;
        }

        return [...previous, message];
      });
    });

    const unsubscribeStatus =
      subscribeToNetworkStatus(setNetworkStatus);

    const unsubscribePeerCount =
      subscribeToPeerCount(setPeerCount);

    return () => {
      unsubscribeIdentity();
      unsubscribePeers();
      unsubscribeLanPeers();
      unsubscribeStored();
      unsubscribeMessages();
      unsubscribeStatus();
      unsubscribePeerCount();
    };
  }, []);

  function sendMessage(emergency = false) {
    const text = draft.trim();

    if (!text) return;

    let recipient:PublicIdentity|undefined;
    if(contact.trim()&&!emergency){try{recipient=JSON.parse(contact);if(!recipient?.signPublic||!recipient?.boxPublic)throw Error();}catch{setFileError("Invalid contact card");return;}}
    const message = publishLocalMessage(
      DEVICE_NAME,
      emergency ? `🚨 EMERGENCY: ${text}` : text,
      undefined,recipient,
    );

    setOutgoing(previous => ({...previous,[message.id]:previous[message.id] ?? false}));
    setDraft("");
  }

  async function sendFile(file:File) {
    setFileError("");
    if(file.size>131072){setFileError("Maximum attachment size is 128 KiB.");return;}
    try {
      const bytes=new Uint8Array(await file.arrayBuffer());
      let binary=""; for(const b of bytes) binary+=String.fromCharCode(b);
      const message=publishLocalMessage(DEVICE_NAME,"Attachment: "+file.name.slice(0,200),{name:file.name.slice(0,200),data:btoa(binary)});
      setOutgoing(previous=>({...previous,[message.id]:previous[message.id]??false}));
    } catch {setFileError("Could not read file.");}
  }
  function download(file:{name:string;data:string}){
    try {const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([bytes],{type:"application/octet-stream"}));const a=document.createElement("a");a.href=url;a.download=file.name.replace(/[/\\]/g,"_");a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);} catch {setFileError("Invalid attachment.");}
  }
  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">M</div>
          <div>
            <h1>MESHDROP</h1>
            <p>Disaster-resilient messaging</p>
          </div>
        </div>

        <div
          className="network-pill"
          title="Browser-to-bridge connection status"
        >
          <span className={`status-dot ${networkStatus}`} />
          {statusLabel(networkStatus)}
        </div>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <p className="eyebrow">YOUR DEVICE</p>

          <div className="device-card">
            <div className="avatar">M</div>
            <div>
              <strong>{DEVICE_NAME}</strong>
              <p>This browser session</p>
            </div>
          </div>

          <p className="eyebrow section-label">NETWORK</p>

          <div className="network-info">
            <span className={`status-dot ${networkStatus}`} />
            <div>
              <strong>{statusLabel(networkStatus)}</strong>
              <p>
                {networkStatus === "connected"
                  ? "Browser is connected to the local bridge."
                  : networkStatus === "connecting"
                    ? "Connecting to the local messaging bridge."
                    : "Cannot currently reach the local bridge."}
              </p>
            </div>
          </div>

          <div className="network-info">
            <span className="status-dot connected" />
            <div>
              <strong>Connected peers: {peerCount}</strong>
              <p>
                Number of libp2p peers connected to this device.
              </p>
            </div>
          </div>

          <div className="network-info"><div><strong>Direct links</strong><div aria-label="Local network topology">This device {peers.map(p=><div key={p} title={p}>↳ {p.slice(0,14)}…</div>)}</div></div></div>
          <div className="network-info"><div><strong>Android LAN peers: {lanPeers.length}</strong><p>Peers with a successful recent sync (last 30 seconds).</p>{lanPeers.map(p=><div key={p} title={p}>↳ {p.slice(0,12)}…</div>)}</div></div>
          <div><strong>Private chat</strong><p>Exchange contact cards in person or over a trusted channel.</p><button disabled={!identity} onClick={()=>{if(identity)void navigator.clipboard.writeText(JSON.stringify(identity)).catch(()=>setFileError("Clipboard unavailable"));}}>Copy my contact card</button><textarea aria-label="Recipient contact card" placeholder="Paste recipient card (empty = broadcast)" value={contact} onChange={e=>setContact(e.target.value)}/></div>
          <div className="sidebar-note">
            <strong>Prototype status</strong>
            <p>
              MESHDROP is under development. Do not rely on it
              for real emergency communications.
            </p>
          </div>
        </aside>

        <section className="chat-panel">
          <header className="chat-header">
            <div className="avatar">✳</div>
            <div>
              <h2>Emergency channel</h2>
              <p>MESHDROP network conversation</p>
            </div>
          </header>

          <div className="messages">
            {messages.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">⌁</div>
                <h2>Your channel is ready</h2>
                <p>
                  Send a test message. Keep the bridge and at
                  least one subscribed peer running to test
                  network delivery.
                </p>
              </div>
            ) : (
              messages.filter(m=>m.kind!=="receipt").map((message) => {
                const emergency = message.text.startsWith("🚨");

                return (
                  <article className="message" key={message.id}>
                    <div className="message-meta">
                      <strong>{message.sender}</strong>
                      {message.id in outgoing && <small>{outgoing[message.id] ? (messages.some(m=>m.kind==="receipt"&&m.receiptFor===message.id) ? "Remote peer reports stored" : "Saved locally · remote receipt unconfirmed") : "Awaiting local storage"}</small>}
                      <time>
                        {new Date(
                          message.timestamp
                        ).toLocaleTimeString()}
                      </time>
                    </div>

                    <div
                      className={
                        emergency
                          ? "message-bubble emergency"
                          : "message-bubble"
                      }
                    >
                      {message.text}
                      {message.kind==="file" && message.file && <button type="button" onClick={()=>download(message.file!)}>Save attachment</button>}
                    </div>
                  </article>
                );
              })
            )}
          </div>

          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              sendMessage();
            }}
          >
            <input
              maxLength={7900}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Write a message..."
              aria-label="Message"
            />

            <button className="send-button" type="submit">
              Send ↗
            </button>

            <button
              className="emergency-button"
              type="button"
              onClick={() => sendMessage(true)}
              title="Send an emergency test message"
            >
              🚨 Alert
            </button>
          </form>

          <label>Share file (up to 128 KiB) <input type="file" onChange={e=>{const file=e.target.files?.[0];if(file)void sendFile(file);e.target.value="";}}/></label>
          {fileError && <p role="alert">{fileError}</p>}
          <footer className="chat-footer">
            {networkStatus === "connected"
              ? "Connected to the local bridge. End-to-end peer delivery must be verified separately."
              : "Messages may appear locally, but network delivery is not currently confirmed."}
          </footer>
        </section>
      </section>
    </main>
  );
}
