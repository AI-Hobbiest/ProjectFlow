#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PATCH="${1:-$ROOT/Patch}"
APP="$ROOT/App"
DATA="$ROOT/Data"
NODE="$ROOT/Runtime/bin/node"
if [[ ! -f "$PATCH/patch-manifest.json" ]]; then
  osascript -e 'display alert "ProjectFlow patch missing" message "Extract the platform patch into the Patch folder and retry."'
  exit 1
fi
"$ROOT/Stop-ProjectFlow.command"
export PROJECTFLOW_HOME="$DATA"
"$NODE" "$APP/scripts/apply-projectflow-patch.mjs" "$PATCH" "$APP"
osascript -e 'display notification "Application files updated. Data and Runtime were preserved." with title "ProjectFlow"'
open "$ROOT/Start-ProjectFlow.command"
