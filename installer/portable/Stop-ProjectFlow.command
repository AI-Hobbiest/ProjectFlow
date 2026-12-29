#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/App"
PIDFILE="$ROOT/Data/runtime.pid"
[[ -f "$PIDFILE" ]] || exit 0
PID="$(cat "$PIDFILE")"
if [[ "$PID" =~ ^[0-9]+$ ]] && ps -p "$PID" -o command= | grep -Fq "$APP/dist-local/localServer.js"; then
  kill -TERM "$PID"
  for _ in {1..30}; do
    kill -0 "$PID" 2>/dev/null || break
    sleep 1
  done
  if kill -0 "$PID" 2>/dev/null; then echo 'ProjectFlow is still running.' >&2; exit 1; fi
fi
rm -f "$PIDFILE"
