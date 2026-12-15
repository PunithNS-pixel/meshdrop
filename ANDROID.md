# MeshDrop Android preview

This preview runs the existing signed libp2p peer locally on Android using Termux and serves the built UI on loopback. It is not a native APK, and no laptop backend is required after installation. Node 24, package installation and Android network compatibility must be verified on a real device. No background delivery guarantee.

## Prepare on Mac or Windows
Check out feat/android-local-peer, run npm ci and npm run build. Archive the dist directory as meshdrop-ui.tar.gz (Mac: tar -czf meshdrop-ui.tar.gz dist). Copy the archive to the phone Downloads folder using USB or another trusted transfer.

## On Android
Install Termux from its official distribution (https://github.com/termux/termux-app#installation). Open it and run:

    pkg update
    pkg install git nodejs-lts npm
    node -v
    git clone -b feat/android-local-peer https://github.com/PunithNS-pixel/meshdrop.git
    cd meshdrop
    npm ci --omit=dev
    termux-setup-storage
    tar -xzf ~/storage/downloads/meshdrop-ui.tar.gz

If the repo is private, authenticate using a supported Git method; do not put tokens in commands or logs. If npm fails on native Android dependencies, record the error; the Android port is not validated.

Start a desktop peer on the same Wi-Fi and copy its current LAN multiaddress (not 127.0.0.1). Then on the phone run:

    bash scripts/android-start.sh /ip4/DESKTOP_LAN_IP/tcp/PORT/p2p/PEER_ID

Replace the placeholders. Automatic mDNS is off by default because Android multicast behavior varies; optional MESH_DISCOVERY=on can be tested. Set the same room secret privately on each device if using a protected room. Use a unique listen port if needed.

Open http://127.0.0.1:5173/?bridge=8787 in Chrome on the phone. Use Chrome Add to Home screen / Install app if offered. Keep Termux running; Android may suspend or terminate the process. The launcher binds the UI and bridge to loopback only. The P2P transport listens on the LAN. No Wi-Fi Direct or Bluetooth transport is implemented.

## Acceptance gates
- Phone Node version and production dependency installation succeed.
- Phone peer starts and health endpoint is accessible on phone at http://127.0.0.1:8787/health.
- Phone and desktop each report a connection; exchange public and private messages and small files, verify receipt and private isolation.
- Disconnect WAN while preserving Wi-Fi; repeat.
- Restart phone peer using same data directory and verify history and identity.
- Verify screen-off behavior, battery impact, Android home-screen installation and reconnect behavior.
- Never share the phone's private identity or room secret.

Future native APK: embed a compatible runtime or port the signed protocol to an Android-native peer with a foreground service and explicit permissions; build and test on real devices. This preview does not provide that APK.
