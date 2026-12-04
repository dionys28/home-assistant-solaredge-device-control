#!/usr/bin/with-contenv sh
# Read add-on options from /data/options.json (populated by the HA Supervisor
# from the add-on config UI) and hand them to the Node server as env vars.
# Nothing is echoed to the log — in particular, no credentials or tokens.

set -eu

OPTIONS=/data/options.json

SOLAREDGE_USERNAME=$(jq -r '.solaredge_username // ""' "$OPTIONS")
SOLAREDGE_PASSWORD=$(jq -r '.solaredge_password // ""' "$OPTIONS")
SOLAREDGE_SITE_ID=$(jq -r '.solaredge_site_id // ""' "$OPTIONS")
SOLAREDGE_DEVICE_ID=$(jq -r '.solaredge_device_id // ""' "$OPTIONS")
API_TOKEN=$(jq -r '.api_token // ""' "$OPTIONS")
PORT=$(jq -r '.port // 8787' "$OPTIONS")
LOG_LEVEL=$(jq -r '.log_level // "info"' "$OPTIONS")

# IMPORTANT: Do NOT use `jq -r '.safe_mode // true'` — jq's `//` operator
# substitutes the default on both `null` AND `false`, so a user-set
# `safe_mode: false` would be silently rewritten to `true`. Extract the raw
# value and then whitelist exactly two valid strings; anything else
# (missing key, string "null", typo, future schema change) falls back to
# `true` so the write-protection fails safe.
SAFE_MODE_RAW=$(jq -r '.safe_mode' "$OPTIONS")
case "$SAFE_MODE_RAW" in
  true|false) SAFE_MODE="$SAFE_MODE_RAW" ;;
  *)          SAFE_MODE="true" ;;
esac

export SOLAREDGE_USERNAME SOLAREDGE_PASSWORD SOLAREDGE_SITE_ID SOLAREDGE_DEVICE_ID
export API_TOKEN PORT SAFE_MODE LOG_LEVEL
export HOST=0.0.0.0

echo "[run] starting solaredge-control on :$PORT (site=$SOLAREDGE_SITE_ID, safeMode=$SAFE_MODE, safeModeRaw=$SAFE_MODE_RAW)"

cd /app
exec node src/server.js
