
import { useEffect, useState } from "react";
import {
  publishLocalMessage,
  subscribeToMessages,
  subscribeToStored,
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
  const [draft, setDraft] = useState("");
  const [networkStatus, setNetworkStatus] =
    useState<NetworkStatus>("disconnected");
  const [peerCount, setPeerCount] = useState(0);

  useEffect(() => {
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
      unsubscribeStored();
      unsubscribeMessages();
      unsubscribeStatus();
      unsubscribePeerCount();
    };
  }, []);

  function sendMessage(emergency = false) {
    const text = draft.trim();

    if (!text) return;

    const message = publishLocalMessage(
      DEVICE_NAME,
      emergency ? `🚨 EMERGENCY: ${text}` : text,
    );

    setOutgoing(previous => ({...previous,[message.id]:previous[message.id] ?? false}));
    setDraft("");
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
              messages.map((message) => {
                const emergency = message.text.startsWith("🚨");

                return (
                  <article className="message" key={message.id}>
                    <div className="message-meta">
                      <strong>{message.sender}</strong>
                      {message.id in outgoing && <small>{outgoing[message.id] ? "Saved on local peer · remote receipt unconfirmed" : "Awaiting local storage"}</small>}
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
