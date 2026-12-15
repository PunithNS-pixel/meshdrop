#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export MESH_BRIDGE_PORT=8787
export MESH_DATA_DIR="${MESH_DATA_DIR:-$HOME/.meshdrop-android}"
# Android multicast discovery may be blocked; use an explicit LAN address.
export MESH_DISCOVERY="${MESH_DISCOVERY:-off}"
export MESH_LISTEN="${MESH_LISTEN:-/ip4/0.0.0.0/tcp/9001}"
if [ ! -f dist/index.html ]; then
  echo "Missing built UI. Build on a desktop and copy dist/ as documented."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "Run npm ci --omit=dev first, then install tsx as documented."
  exit 1
fi
node scripts/local-ui.mjs &
ui=$!
trap 'kill "$ui" 2>/dev/null || true' EXIT
echo "Open http://127.0.0.1:5173/?bridge=8787 on this phone"
npm run peer -- "$@"
