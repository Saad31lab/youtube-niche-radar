#!/bin/bash
# Double-click to start the Niche Radar dashboard (macOS).
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org and double-click this file again."
  read -r -p "Press Enter to close." _; exit 1
fi
MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 22 ]; then
  echo "Node.js $(node --version) is too old. Install version 22 or newer from https://nodejs.org."
  read -r -p "Press Enter to close." _; exit 1
fi
if curl -s -m 2 http://localhost:4747/api/niches >/dev/null 2>&1; then
  echo "Niche Radar is already running."; open "http://localhost:4747"; exit 0
fi
( sleep 1.5; open "http://localhost:4747" ) &
echo "Niche Radar is running at http://localhost:4747 — keep this window open. Close it to stop the tool."
node research/ui/server.mjs
