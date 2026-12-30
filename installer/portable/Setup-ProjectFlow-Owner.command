#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/App"
NODE="$ROOT/Runtime/bin/node"
DATA="$ROOT/Data"
OWNER="$DATA/Owner"
BUSINESS="$DATA/data"
if [[ -e "$BUSINESS/projectflow.sqlite" || -e "$BUSINESS/security.sqlite" ]]; then
  osascript -e 'display alert "Owner setup is already initialised" message "This operation will not overwrite existing ProjectFlow data."'
  exit 1
fi
mkdir -p "$OWNER" "$BUSINESS"
if [[ ! -f "$OWNER/owner-private.pem" ]]; then
  "$NODE" "$APP/scripts/projectflow-owner.mjs" keygen --key-dir "$OWNER"
fi
cd "$APP"
"$NODE" "$APP/scripts/projectflow-owner.mjs" provision --key-dir "$OWNER" --data-dir "$BUSINESS"
open "$ROOT/Start-ProjectFlow.command"
