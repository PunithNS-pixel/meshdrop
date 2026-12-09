# MESHDROP

Delay-tolerant local P2P messaging prototype. Not a validated emergency service.

## Run

Use Node.js 22.15+ (or a newer compatible LTS) and npm. On each laptop:

```sh
npm ci
npm run peer
```

In another terminal in the same checkout:

```sh
npm run dev
```

Open the localhost URL printed by Vite. Each laptop runs its own backend and UI; use the same LAN or a device hotspot, with Internet disconnected if desired. Allow TCP and local multicast through the firewall. Peer connections use libp2p TCP, Noise and GossipSub. Automatic discovery uses application-specific UDP multicast (not mDNS); if blocked, pass a printed LAN multiaddress to `npm run peer -- /ip4/ADDRESS/tcp/PORT/p2p/ID`. No fixed central server is used. No radio-level mesh or Wi-Fi Direct is implemented.

## Same-machine test

Start a second peer in another terminal:
```sh
MESH_BRIDGE_PORT=8788 npm run peer -- FIRST_PEER_MULTIADDRESS
```
Replace FIRST_PEER_MULTIADDRESS with the actual printed address. Open the Vite URL with `?bridge=8788` in a second tab. Use distinct bridge ports and storage directories for each peer. For controlled topology set MESH_DISCOVERY=off and manually dial only adjacent peers. On Windows PowerShell use $env:MESH_BRIDGE_PORT="8788" before running npm.

## Acceptance checks (manual, not yet executed)

- npm run build; npm run lint.
- GET http://127.0.0.1:8787/health reports actual connected peers and stored count.
- Send chat and SOS between two peers. Confirm actual receipt at the other UI.
- Start A, send while isolated, restart A, connect B, verify retained message reaches B once.
- Start A-B-C with discovery disabled and adjacent manual links; confirm A and C have no direct link and messages cross B.
- Disconnect the Internet but preserve local links, repeat.
- Stop B and check no claims of remote delivery; reconnect and verify eventual receipt.

History is plaintext in public mode, bounded to 500 messages, with a 24-hour forwarding window and SOS-first periodic replay (15 seconds). Local storage acknowledgement is not remote delivery confirmation. Browser pending messages are in memory only until acknowledged. GossipSub replay is best-effort; no guarantee across permanent partitions. Peer identity is not persistent across restarts. Do not expose the loopback bridge or trust unknown peers. Local multicast, Noise transport encryption, and health API do not constitute authenticated application-level E2EE, mDNS, or Socket.IO.

## Remaining work

Exact mDNS and Socket.IO integration; authenticated recipient-specific messaging and independently verifiable delivery receipts; recipient-specific end-to-end encryption and key management; large/chunked file transfer; full network visualization and performance evaluation; native mobile app and voice/video; real multi-device and failure testing.

No build, lint, or physical network tests have been executed in the editing environment.

## Phase II additions

For a private room, generate a strong random secret with `openssl rand -hex 32` and enter the same secret privately on each participating device before starting its backend: `MESH_ROOM_SECRET='YOUR_SHARED_SECRET' npm run peer`. Do not publish the secret or use the literal placeholder. Room messages and room history use AES-256-GCM; any room member can read or forge room messages, so this is not recipient-specific E2EE or independently authenticated receipts. Public mode remains available. All relaying peers must share the room secret. Restarting with a different secret selects a different history file.

Use the file selector to send files/images up to 128 KiB; attachments are downloaded rather than executed or automatically opened. The cache is bounded by message count and attachment bytes. The sidebar lists actual direct connections, not a complete network map. A remote storage report is a best-effort protocol message, not proof that a human saw an alert. Test attachments by comparing SHA-256 hashes before/after download; test wrong-secret isolation and restart recovery. These additions have not been runtime verified.
