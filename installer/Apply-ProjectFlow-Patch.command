#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="/Applications/ProjectFlow.app/Contents"
NODE="$ROOT/Resources/Runtime/bin/node"
ENGINE="$ROOT/Resources/App/scripts/apply-projectflow-patch.mjs"
if [[ ! -x "$NODE" || ! -f "$ENGINE" ]]; then
  osascript -e 'display alert "ProjectFlow patch unavailable" message "Install the latest universal setup package before applying this patch."'
  exit 1
fi
if /usr/bin/curl -fsS http://127.0.0.1:4173/ >/dev/null 2>&1; then
  osascript -e 'display alert "Close ProjectFlow first" message "Stop the ProjectFlow local runtime before applying this update, then run this patch again."'
  exit 1
fi
"$NODE" "$ENGINE" "$HERE" "$ROOT"
osascript -e 'display notification "ProjectFlow update completed." with title "ProjectFlow"'
open -a ProjectFlow
