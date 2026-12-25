#!/usr/bin/env bash
set -euo pipefail

# Wait for Jarvis OS local server before launching fullscreen Wayland shell
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4170/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

exec labwc -s "chromium --kiosk --no-first-run --disable-infobars http://127.0.0.1:4170"
