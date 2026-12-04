#!/usr/bin/env bash
# Verify that the shell-layer extraction of safe_mode from /data/options.json
# behaves the same way run.sh does — in particular, that `safe_mode: false`
# survives jq's `//` operator trap (it would substitute the default on both
# null AND false).

set -euo pipefail

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Mirror the exact extraction block from run.sh. Keep this in sync!
extract_safe_mode() {
  local options_file=$1
  local raw
  raw=$(jq -r '.safe_mode' "$options_file")
  case "$raw" in
    true|false) echo "$raw" ;;
    *)          echo "true" ;;
  esac
}

pass=0
fail=0

check() {
  local label=$1 json=$2 expected=$3
  local file=$TMP/options.json
  printf '%s' "$json" > "$file"
  local actual
  actual=$(extract_safe_mode "$file")
  if [ "$actual" = "$expected" ]; then
    echo "  ok   $label"
    pass=$((pass + 1))
  else
    echo "  FAIL $label  expected=$expected actual=$actual  input=$json"
    fail=$((fail + 1))
  fi
}

check "safe_mode: true"           '{"safe_mode": true}'           "true"
check "safe_mode: false"          '{"safe_mode": false}'          "false"
check "safe_mode: missing"        '{}'                            "true"
check "safe_mode: null"           '{"safe_mode": null}'           "true"
check "safe_mode: \"garbage\""    '{"safe_mode": "garbage"}'      "true"
check "safe_mode: 0 (number)"     '{"safe_mode": 0}'              "true"
check "safe_mode: 1 (number)"     '{"safe_mode": 1}'              "true"
check "additional keys present"   '{"api_token":"x","safe_mode":false,"port":8787}' "false"

echo
echo "options-parse: $pass passed, $fail failed"
[ "$fail" -eq 0 ] || exit 1
