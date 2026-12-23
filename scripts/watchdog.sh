#!/usr/bin/env bash
# Watchdog: second line of defence if systemd does not revive the bridge
# after a VM replacement. Intended to be run periodically by a Muse
# cron/hook (runtime-managed, restored after restart) or plain cron.
# It only checks heartbeat freshness and (re)starts the service/process;
# it never touches Telegram and needs no token.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HEARTBEAT="$ROOT/state/heartbeat.json"
MAX_AGE_SEC="${RUTERS_HEARTBEAT_MAX_AGE:-180}"

age=999999
if [ -f "$HEARTBEAT" ]; then
  now=$(date +%s)
  mtime=$(stat -c %Y "$HEARTBEAT" 2>/dev/null || stat -f %m "$HEARTBEAT" 2>/dev/null || echo 0)
  age=$((now - mtime))
fi

if [ "$age" -le "$MAX_AGE_SEC" ]; then
  echo "ok: heartbeat ${age}s old"
  exit 0
fi

echo "stale heartbeat (${age}s > ${MAX_AGE_SEC}s); attempting restart" >&2
if systemctl --user list-unit-files ruters-bridge.service >/dev/null 2>&1; then
  systemctl --user restart ruters-bridge.service && echo "restarted via systemd --user" && exit 0
fi
if systemctl list-unit-files ruters-bridge.service >/dev/null 2>&1; then
  systemctl restart ruters-bridge.service && echo "restarted via systemd" && exit 0
fi
# Last resort: start directly, detached, logging to state/ (persistent).
# Guard against double-start: bridge dedupe + Telegram offset make a second
# poller harmful (409 conflict), so only start if no bridge process exists.
if pgrep -f "ruters/bridge/bridge.js" >/dev/null 2>&1; then
  echo "bridge process exists but heartbeat stale; not starting a second copy" >&2
  exit 1
fi
mkdir -p "$ROOT/state"
nohup node "$ROOT/bridge/bridge.js" >>"$ROOT/state/bridge.log" 2>&1 &
echo "started bridge directly, pid $!"
