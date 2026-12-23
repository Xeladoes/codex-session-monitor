#!/usr/bin/env bash
# Prepare an isolated, non-sensitive Codex config for a copy used in validation.
# This script never copies formal ~/.codex data, credentials, cookies, or keys.
set -euo pipefail

PROFILE="${1:-${CODEX_MONITOR_COPY_PROFILE:-}}"
if [[ -z "$PROFILE" ]]; then
  echo 'usage: prepare-copy-cc-switch.sh <copy-profile>' >&2
  exit 2
fi

HOST_HOME="${CODEX_MONITOR_HOST_HOME:-${HOME:-}}"
CATALOG="${CODEX_MONITOR_CC_SWITCH_CATALOG:-$HOST_HOME/.codex/cc-switch-model-catalog.json}"
MODEL="${CODEX_MONITOR_COPY_MODEL:-}"

[[ -n "$HOST_HOME" ]] || { echo 'host HOME is unavailable; set CODEX_MONITOR_HOST_HOME' >&2; exit 2; }
[[ -f "$CATALOG" && -r "$CATALOG" ]] || {
  echo "missing readable non-sensitive model catalog: $CATALOG" >&2
  exit 2
}

if [[ -z "$MODEL" ]]; then
  MODEL="$(python3 - "$CATALOG" <<'PY'
import json, sys
path = sys.argv[1]
with open(path, encoding='utf-8') as f:
    data = json.load(f)
models = data.get('models', [])
for item in models:
    if isinstance(item, dict) and isinstance(item.get('slug'), str) and item['slug'].strip():
        print(item['slug'].strip())
        break
else:
    raise SystemExit('no model slug found in model catalog')
PY
)"
fi

# Model slugs are inserted into a TOML basic string. Reject anything that could
# escape the generated non-sensitive config.
[[ "$MODEL" =~ ^[A-Za-z0-9._/@:+-]+$ ]] || {
  echo 'model slug contains unsupported characters; set CODEX_MONITOR_COPY_MODEL explicitly' >&2
  exit 2
}

CODEX_HOME="$PROFILE/home/.codex"
mkdir -p "$CODEX_HOME"
chmod 700 "$PROFILE" "$PROFILE/home" "$CODEX_HOME"

umask 077
TMP="$CODEX_HOME/config.toml.tmp.$$"
cleanup() { rm -f "$TMP"; }
trap cleanup EXIT
cat > "$TMP" <<EOF_CONFIG
# Generated for the Codex Session Monitor isolated copy.
# No formal account data, credentials, cookies, or provider secrets are copied.
model_provider = "custom"
model = "$MODEL"
model_catalog_json = "$CATALOG"

[model_providers.custom]
name = "custom"
base_url = "http://127.0.0.1:15721/v1"
wire_api = "responses"
experimental_bearer_token = "PROXY_MANAGED"
requires_openai_auth = false
EOF_CONFIG
chmod 600 "$TMP"
mv -f "$TMP" "$CODEX_HOME/config.toml"
trap - EXIT

printf 'isolated provider config: %s\nmodel: %s\nmodel catalog (read-only reference): %s\nproxy: http://127.0.0.1:15721/v1\n' \
  "$CODEX_HOME/config.toml" "$MODEL" "$CATALOG"
