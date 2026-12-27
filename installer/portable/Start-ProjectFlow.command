#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/App"
RUNTIME="$ROOT/Runtime/bin/node"
DATA="$ROOT/Data"
OWNER="$DATA/Owner"
BUSINESS="$DATA/data"
PIDFILE="$DATA/runtime.pid"
mkdir -p "$OWNER" "$BUSINESS"
if [[ ! -x "$RUNTIME" || ! -f "$APP/dist-local/localServer.js" ]]; then
  osascript -e 'display alert "ProjectFlow package incomplete" message "Please extract the full portable package again."'
  exit 1
fi
if [[ ! -f "$OWNER/owner-private.pem" ]]; then
  "$RUNTIME" "$APP/scripts/projectflow-owner.mjs" keygen --key-dir "$OWNER"
fi
if [[ ! -f "$BUSINESS/security.sqlite" || ! -f "$OWNER/owner-profile.json" ]]; then
  HAS_PROFILE=false
  [[ -f "$OWNER/owner-profile.json" ]] && HAS_PROFILE=true
  INPUT="$(osascript - "$HAS_PROFILE" <<'APPLESCRIPT'
on run argv
  set hasProfile to item 1 of argv
  set userName to ""
  set displayName to ""
  set emailAddress to ""
  if hasProfile is "false" then
    set r to display dialog "Choose your ProjectFlow Owner username." default answer "" with title "ProjectFlow Owner Setup"
    set userName to text returned of r
    set r to display dialog "Enter your display name." default answer "" with title "ProjectFlow Owner Setup"
    set displayName to text returned of r
    set r to display dialog "Enter your email address." default answer "" with title "ProjectFlow Owner Setup"
    set emailAddress to text returned of r
  end if
  set r to display dialog "Create a local ProjectFlow password (12–256 characters)." default answer "" with hidden answer with title "ProjectFlow Owner Setup"
  set passwordValue to text returned of r
  set r to display dialog "Confirm your ProjectFlow password." default answer "" with hidden answer with title "ProjectFlow Owner Setup"
  set confirmationValue to text returned of r
  set separator to character id 31
  return userName & separator & displayName & separator & emailAddress & separator & passwordValue & separator & confirmationValue
end run
APPLESCRIPT
)" || exit 0
  IFS=$'\x1f' read -r USERNAME DISPLAY_NAME EMAIL_ADDRESS PASSWORD_VALUE CONFIRMATION_VALUE <<< "$INPUT"
  unset INPUT
  if ! printf '%s\\0' "$USERNAME" "$DISPLAY_NAME" "$EMAIL_ADDRESS" "$PASSWORD_VALUE" "$CONFIRMATION_VALUE" |
    "$RUNTIME" -e 'let b=[];process.stdin.on("data",x=>b.push(x)).on("end",()=>{const a=Buffer.concat(b).toString("utf8").split("\\0");process.stdout.write(JSON.stringify(Object.fromEntries(["username","displayName","email","password","confirmation"].map((k,i)=>[k,a[i]||""]))))})' |
    "$RUNTIME" "$APP/scripts/projectflow-owner.mjs" provision --key-dir "$OWNER" --data-dir "$BUSINESS" --input-stdin >"$DATA/setup.log" 2>&1; then
    "$RUNTIME" "$APP/scripts/projectflow-owner.mjs" provision --key-dir "$OWNER" --data-dir "$BUSINESS" --input-stdin >"$DATA/setup.log" 2>&1; then
    unset PASSWORD_VALUE CONFIRMATION_VALUE
    osascript -e 'display alert "ProjectFlow Owner setup failed" message "Review Data/setup.log and retry."'
    exit 1
  fi
  unset PASSWORD_VALUE CONFIRMATION_VALUE USERNAME DISPLAY_NAME EMAIL_ADDRESS
fi
if [[ -f "$PIDFILE" ]]; then
  OLD="$(cat "$PIDFILE" || true)"
  if [[ "$OLD" =~ ^[0-9]+$ ]] && ps -p "$OLD" -o command= | grep -Fq "$APP/dist-local/localServer.js"; then
    open http://127.0.0.1:4173/
    exit 0
  fi
  rm -f "$PIDFILE"
fi
cd "$APP"
export PROJECTFLOW_HOME="$DATA"
SHELL_COMMAND="cd $(printf '%q' "$APP"); export PROJECTFLOW_HOME=$(printf '%q' "$DATA"); echo \$\$ > $(printf '%q' "$PIDFILE"); exec $(printf '%q' "$RUNTIME") $(printf '%q' "$APP/dist-local/localServer.js")"
osascript - "$SHELL_COMMAND" <<'APPLESCRIPT'
on run argv
  tell application "Terminal"
    activate
    do script (item 1 of argv)
  end tell
end run
APPLESCRIPT
for _ in {1..60}; do
  if curl -fsS http://127.0.0.1:4173/ >/dev/null 2>&1; then open http://127.0.0.1:4173/; exit 0; fi
  sleep 1
done
osascript -e 'display alert "ProjectFlow did not start" message "Check the ProjectFlow Terminal window for details."'
exit 1
