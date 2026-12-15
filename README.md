# MESHDROP

Delay-tolerant local P2P messaging prototype. Not a validated emergency service.

## Run

Use Node.js 22.15+ (or a newer compatible LTS) and npm. On each laptop:

```sh
npm install
npm run peer
```

In another terminal in the same checkout:

```sh
npm run dev
```

Open the localhost URL printed by Vite. Each laptop runs its own backend and UI; use the same LAN or a device hotspot, with Internet disconnected if desired. Allow TCP and local multicast through the firewall. Peer connections use libp2p TCP, Noise and GossipSub. Automatic discovery uses libp2p mDNS; if blocked, pass a printed LAN multiaddress to `npm run peer -- /ip4/ADDRESS/tcp/PORT/p2p/ID`. No fixed central server is used. No radio-level mesh or Wi-Fi Direct is implemented.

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

History is plaintext in public mode, bounded to 500 messages, with a 24-hour forwarding window and SOS-first periodic replay (15 seconds). Local storage acknowledgement is not remote delivery confirmation. Browser pending messages are in memory only until acknowledged. GossipSub replay is best-effort; no guarantee across permanent partitions. Peer identity is not persistent across restarts. Do not expose the loopback bridge or trust unknown peers. The UI connects through Socket.IO. Noise protects transport links; private chat uses separately exchanged application contact keys.

## Remaining work

Security review of signed receipts and recipient-specific encryption; large/chunked file transfer; full network visualization and performance evaluation; native mobile app and voice/video; real multi-device and failure testing.

No build, lint, or physical network tests have been executed in the editing environment.

## Phase II additions

For a private room, generate a strong random secret with `openssl rand -hex 32` and enter the same secret privately on each participating device before starting its backend: `MESH_ROOM_SECRET='YOUR_SHARED_SECRET' npm run peer`. Do not publish the secret or use the literal placeholder. Room messages and room history use AES-256-GCM; room members can read broadcast messages; signed messages use separate application identities. Public mode remains available. All relaying peers must share the room secret. Restarting with a different secret selects a different history file.

Use the file selector to send files/images up to 128 KiB; attachments are downloaded rather than executed or automatically opened. The cache is bounded by message count and attachment bytes. The sidebar lists actual direct connections, not a complete network map. A remote storage report is a best-effort protocol message, not proof that a human saw an alert. Test attachments by comparing SHA-256 hashes before/after download; test wrong-secret isolation and restart recovery. These additions have not been runtime verified.

## Private chat (experimental)
Copy the public contact card on device B and paste it into device A's recipient field, after verifying the card in person. Send normal chat to encrypt it for B. Clear the field for broadcast; SOS and files remain room broadcasts. The sender and recipient can decrypt private text; relays retain ciphertext. Static X25519 keys do not provide forward secrecy. The app identity is persisted locally, but libp2p identity is separate. Never share identity.json. Signed protocol v3 uses separate history files; old history is not migrated.

## Installation note
Run npm install rather than npm ci on this revision because the dependency lockfile needs regeneration for mDNS and Socket.IO. Node 22.15+ may not meet all dependency engine requirements; use Node 24 LTS if available. Run npm run build and npm run lint before the demo. The new networking and security code is not runtime tested.

## Release candidate validation

See [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) for developer-reported local test evidence, current release gates and scope. Run `node scripts/benchmark.mjs 8787 8789 20` with two connected local test peers. The benchmark writes real messages; use disposable storage. New release-branch changes require runtime validation before tagging.
