#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/App"
RUNTIME="$ROOT/Runtime/bin/node"
DATA="$ROOT/Data"
OWNER="$DATA/Owner"
BUSINESS="$DATA/data"
PIDFILE="$DATA/runtime.pid"
mkdir -p "$DATA" "$BUSINESS"
if [[ ! -x "$RUNTIME" || ! -f "$APP/dist-local/localServer.js" ]]; then
  osascript -e 'display alert "ProjectFlow package incomplete" message "Please extract the full portable package again."'
  exit 1
fi

# Fresh installs join an existing workspace. Owner provisioning is explicit and separate.
if [[ ! -f "$BUSINESS/projectflow.sqlite" || ! -f "$BUSINESS/security.sqlite" ]]; then
  if [[ -e "$BUSINESS/security.sqlite" && ! -e "$BUSINESS/projectflow.sqlite" ]]; then
    osascript -e 'display alert "ProjectFlow data is incomplete" message "Existing data was preserved. Use the recovery workflow; do not delete the Data folder."'
    exit 1
  fi
  BOOTSTRAP=""
  if [[ ! -f "$BUSINESS/projectflow.sqlite" ]]; then
    BOOTSTRAP="$(osascript <<'APPLESCRIPT'
try
  set selectedFolder to choose folder with prompt "Select the synchronised ProjectFlow Bootstrap folder in SharePoint/OneDrive."
  return POSIX path of selectedFolder
on error number -128
  return ""
end try
APPLESCRIPT
)" || exit 0
    [[ -n "$BOOTSTRAP" ]] || exit 0
  else
    for required in "$OWNER/owner-profile.json" "$OWNER/owner-public.pem" "$OWNER/bootstrap-manifest.json"; do
      if [[ ! -f "$required" ]]; then
        osascript -e 'display alert "ProjectFlow bootstrap is incomplete" message "Existing data was preserved. Use the recovery workflow."'
        exit 1
      fi
    done
  fi
  INVITATION="$(osascript <<'APPLESCRIPT'
try
  set selectedFile to choose file with prompt "Select the enrolment invitation supplied by the ProjectFlow Owner."
  return POSIX path of selectedFile
on error number -128
  return ""
end try
APPLESCRIPT
)" || exit 0
  [[ -n "$INVITATION" ]] || exit 0
  INPUT="$(osascript <<'APPLESCRIPT'
try
  set p1 to text returned of (display dialog "Create a local ProjectFlow password (12–256 characters)." default answer "" with hidden answer with title "Join ProjectFlow workspace")
  set p2 to text returned of (display dialog "Confirm your local password." default answer "" with hidden answer with title "Join ProjectFlow workspace")
  if p1 is not p2 then error "Passwords do not match."
  return p1 & (character id 31) & p2
on error number -128
  return ""
end try
APPLESCRIPT
)" || exit 0
  [[ -n "$INPUT" ]] || exit 0
  IFS=$'\x1f' read -r PASSWORD_VALUE CONFIRMATION_VALUE <<< "$INPUT"
  unset INPUT
  if [[ ${#PASSWORD_VALUE} -lt 12 || ${#PASSWORD_VALUE} -gt 256 ]]; then
    unset PASSWORD_VALUE CONFIRMATION_VALUE
    osascript -e 'display alert "Invalid password" message "Use 12–256 characters and try again."'
    exit 1
  fi
  if [[ ! -f "$BUSINESS/projectflow.sqlite" ]]; then
    if ! "$RUNTIME" "$APP/scripts/projectflow-bootstrap.mjs" --source "$BOOTSTRAP" --data-dir "$BUSINESS" >"$DATA/bootstrap.log" 2>&1; then
      unset PASSWORD_VALUE CONFIRMATION_VALUE
      osascript -e 'display alert "Workspace bootstrap failed" message "Review Data/bootstrap.log. Existing data was not overwritten."'
      exit 1
    fi
  fi
  if ! printf '%s\0' "$PASSWORD_VALUE" "$CONFIRMATION_VALUE" |
    "$RUNTIME" -e 'let b=[];process.stdin.on("data",x=>b.push(x)).on("end",()=>{const a=Buffer.concat(b).toString("utf8").split("\0");process.stdout.write(JSON.stringify({password:a[0]||"",confirmation:a[1]||""}))})' |
    "$RUNTIME" "$APP/scripts/projectflow-enrolment.mjs" enrol --bootstrap-dir "$OWNER" --invitation "$INVITATION" --data-dir "$BUSINESS" >"$DATA/enrolment.log" 2>&1; then
    unset PASSWORD_VALUE CONFIRMATION_VALUE
    osascript -e 'display alert "Workspace enrolment failed" message "Review Data/enrolment.log. The bootstrap database remains available for retry."'
    exit 1
  fi
  unset PASSWORD_VALUE CONFIRMATION_VALUE
  osascript -e 'display notification "This device has joined the ProjectFlow workspace." with title "ProjectFlow"'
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
