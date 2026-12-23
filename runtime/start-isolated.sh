#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGE="${CODEX_MONITOR_COPY_STAGE:-$ROOT/staging/26.1212.42035-copy}"
PROFILE="${CODEX_MONITOR_COPY_PROFILE:-$STAGE/profile}"
PORT="${CODEX_MONITOR_CDP_PORT:-19229}"
LOG_DIR="${CODEX_MONITOR_RUNTIME_LOG_DIR:-$PROFILE}"
mkdir -p "$LOG_DIR"
chmod 700 "$LOG_DIR"
node "$ROOT/runtime/agent.mjs" \
  --port "$PORT" \
  --adapter "$ROOT/runtime/adapter-26.1212.42035.js" \
  --bundle "$ROOT/dist/codex-session-monitor.js" \
  --log "$LOG_DIR/monitor-agent.jsonl" &
AGENT_PID=$!
cleanup() { kill "$AGENT_PID" 2>/dev/null || true; wait "$AGENT_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
sleep 1
CODEX_MONITOR_CDP_PORT="$PORT" \
CODEX_MONITOR_COPY_STAGE="$STAGE" \
CODEX_MONITOR_COPY_PROFILE="$PROFILE" \
"$ROOT/runtime/launch-copy.sh"
