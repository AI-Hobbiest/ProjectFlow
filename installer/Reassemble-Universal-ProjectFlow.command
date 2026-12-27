#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MANIFEST="$HERE/parts-manifest.json"
OUTPUT="$HERE/ProjectFlow-Universal-Setup.zip"
python3 - "$MANIFEST" "$HERE" "$OUTPUT" <<'PY'
import hashlib, json, pathlib, sys
manifest_path, folder, output = map(pathlib.Path, sys.argv[1:])
manifest = json.loads(manifest_path.read_text())
if manifest.get("format") != "projectflow-universal-parts" or not manifest.get("parts"):
    raise SystemExit("Invalid universal package parts manifest.")
digest = hashlib.sha256()
with output.open("wb") as target:
    for part in manifest["parts"]:
        path = folder / part["file"]
        data = path.read_bytes()
        if len(data) != part["bytes"] or hashlib.sha256(data).hexdigest() != part["sha256"]:
            raise SystemExit(f"Part verification failed: {path.name}")
        target.write(data)
        digest.update(data)
if digest.hexdigest() != manifest["archiveSha256"]:
    output.unlink(missing_ok=True)
    raise SystemExit("Reassembled archive checksum mismatch.")
print(f"Verified ProjectFlow universal setup archive: {output}")
PY
