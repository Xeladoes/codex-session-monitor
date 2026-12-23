#!/usr/bin/env bash
# 功能：启动最新版 Codex 的隔离复制版并打开仅绑定 127.0.0.1 的 CDP。
# 使用：CODEX_MONITOR_CDP_PORT=19229 runtime/launch-copy.sh [额外 Electron 参数]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="${CODEX_MONITOR_COPY_STAGE:-$ROOT/staging/26.1212.42035-copy}"
PROFILE="${CODEX_MONITOR_COPY_PROFILE:-$STAGE/profile}"
PORT="${CODEX_MONITOR_CDP_PORT:-19229}"
BIN="$STAGE/ChatGPT"
[[ -x "$BIN" ]] || { echo "missing copied client executable: $BIN" >&2; exit 2; }
[[ -f "$STAGE/resources/app.asar" && -f "$STAGE/resources/webview.asar" ]] || { echo "missing copied Codex resources" >&2; exit 2; }
mkdir -p "$PROFILE"
chmod 700 "$PROFILE"
HOST_HOME="${HOME:-}"
export HOME="$PROFILE/home"
export CODEX_HOME="$HOME/.codex"
mkdir -p "$HOME" "$CODEX_HOME"
chmod 700 "$HOME" "$CODEX_HOME"
CODEX_MONITOR_HOST_HOME="$HOST_HOME" \
  CODEX_MONITOR_COPY_PROFILE="$PROFILE" \
  bash "$ROOT/runtime/prepare-copy-cc-switch.sh" "$PROFILE"
exec "$BIN" --user-data-dir="$PROFILE/user-data" --remote-debugging-address=127.0.0.1 --remote-debugging-port="$PORT" --no-first-run "$@"
