#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$HERE/macOS/ProjectFlow-Setup.pkg"
if [[ ! -f "$PKG" ]]; then
  osascript -e 'display alert "ProjectFlow installer missing" message "The macOS installer was not found in this package."'
  exit 1
fi
open "$PKG"
