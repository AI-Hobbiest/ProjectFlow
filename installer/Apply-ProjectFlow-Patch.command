#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="/Applications/ProjectFlow.app/Contents"
NODE="$ROOT/Resources/Runtime/bin/node"
ENGINE="$ROOT/Resources/App/scripts/apply-projectflow-patch.mjs"
DATA="$HOME/Library/Application Support/ProjectFlow"
PIDFILE="$DATA/runtime.pid"
if [[ ! -x "$NODE" || ! -f "$ENGINE" ]]; then
  osascript -e 'display alert "ProjectFlow patch unavailable" message "Install the latest universal setup package before applying this patch."'
  exit 1
fi
if [[ -f "$PIDFILE" ]]; then
  PID="$(cat "$PIDFILE")"
  if [[ "$PID" =~ ^[0-9]+$ ]] && /bin/ps -p "$PID" -o command= | /usr/bin/grep -Fq "$ROOT/Resources/App/dist-local/localServer.js"; then
    /bin/kill -TERM "$PID"
    for _ in {1..30}; do
      if ! /bin/kill -0 "$PID" 2>/dev/null; then break; fi
      sleep 1
    done
    if /bin/kill -0 "$PID" 2>/dev/null; then
      osascript -e 'display alert "ProjectFlow is still stopping" message "The update was not applied. Close ProjectFlow and retry."'
      exit 1
    fi
  fi
  rm -f "$PIDFILE"
fi
if /usr/bin/curl -fsS http://127.0.0.1:4173/ >/dev/null 2>&1; then
  osascript -e 'display alert "ProjectFlow is still running" message "The local runtime could not be stopped safely. Close it and retry this update."'
  exit 1
fi
"$NODE" "$ENGINE" "$HERE" "$ROOT"
osascript -e 'display notification "ProjectFlow update completed." with title "ProjectFlow"'
open -a ProjectFlow
