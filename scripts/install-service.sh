#!/usr/bin/env bash
# Install the RUTERS bridge as a systemd service so it survives VM restarts.
# Safe by default: refuses to run without config.local.json, prints the unit
# it will write, and only enables/starts with explicit --enable.
#
#   bash scripts/install-service.sh            # write unit only
#   bash scripts/install-service.sh --enable   # write + enable + start
#   bash scripts/install-service.sh --user     # user service instead of system
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENABLE=0; USER_MODE=0
for a in "$@"; do
  case "$a" in
    --enable) ENABLE=1 ;;
    --user) USER_MODE=1 ;;
    *) echo "unknown arg: $a" >&2; exit 2 ;;
  esac
done

if [ ! -f "$ROOT/config.local.json" ] && [ -z "${RUTERS_BOT_TOKEN:-}" ]; then
  echo "REFUSING: $ROOT/config.local.json not found and RUTERS_BOT_TOKEN unset." >&2
  echo "Copy bridge/config.example.json to config.local.json and fill botToken/botUsername/adminIds first." >&2
  exit 1
fi
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "node not found in PATH" >&2; exit 1; }

UNIT_NAME="ruters-bridge.service"
if [ "$USER_MODE" = 1 ]; then
  UNIT_DIR="$HOME/.config/systemd/user"; SYSTEMCTL="systemctl --user"; WANTED="default.target"
else
  UNIT_DIR="/etc/systemd/system"; SYSTEMCTL="systemctl"; WANTED="default.target"
fi

UNIT_CONTENT="[Unit]
Description=RUTERS Telegram bridge (one Muse account)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT
ExecStart=$NODE_BIN $ROOT/bridge/bridge.js
Restart=always
RestartSec=5
StartLimitIntervalSec=300
StartLimitBurst=20
TimeoutStopSec=15
KillMode=control-group
# State, inbox and outbox live under $ROOT (persistent home), never /tmp.
# No secrets in this unit: botToken comes from config.local.json (0600) or env file.
EnvironmentFile=-$ROOT/.env

[Install]
WantedBy=$WANTED
"

echo "Unit target: $UNIT_DIR/$UNIT_NAME"
echo "----- unit -----"
printf '%s' "$UNIT_CONTENT"
echo "----------------"

mkdir -p "$UNIT_DIR"
printf '%s' "$UNIT_CONTENT" > "$UNIT_DIR/$UNIT_NAME"
chmod 600 "$ROOT/config.local.json" 2>/dev/null || true
$SYSTEMCTL daemon-reload || true

if [ "$ENABLE" = 1 ]; then
  $SYSTEMCTL enable "$UNIT_NAME"
  $SYSTEMCTL restart "$UNIT_NAME"
  $SYSTEMCTL --no-pager status "$UNIT_NAME" || true
  echo "Enabled. Verify recovery after a real VM restart before trusting it."
else
  echo "Unit written but NOT enabled. Re-run with --enable when config is ready."
fi
