# ProjectFlow Portable Runtime Pilot

This is an isolated technical proof-of-concept. It is **not** the full ProjectFlow product and does not replace the existing Dexie/IndexedDB application storage.

## What it tests

- Bundled Node.js runtime on Windows x64 (Node 24 line).
- Local HTTP server bound only to 127.0.0.1.
- Local browser UI with no CDN or remote assets.
- SQLite through the pure WebAssembly `sql.js` adapter (no native Node add-on).
- File-backed persistence across server stop/start.
- User data stored separately from versioned application files.

## Run from source

Requires Node.js 24.x for development only:

```powershell
npm install
npm test
npm start
```

Open http://127.0.0.1:4179.

## Test the packaged ZIP

1. Extract the ZIP to a user-writable folder (a path containing spaces is recommended).
2. Double-click `Start-ProjectFlow.bat`.
3. Add two or three test records.
4. Close the launcher window to stop the pilot.
5. Start it again and verify the records remain.
6. Delete a record and restart again.
7. Disconnect external internet access and repeat the core checks.
8. Confirm the database exists at `%LOCALAPPDATA%\\ProjectFlow\\RuntimePilot\\data\\pilot.sqlite`.

The database is deliberately outside the extracted application folder so replacing the application folder does not overwrite pilot data. This test package contains no populated user database.

The package is a runtime compatibility pilot, not approval to migrate real ProjectFlow data. Do not use real project or personal data. No claim is made that corporate endpoint controls will permit execution; that must be tested by the user and, where required, approved by IT.

## Limitations

- Windows x64 package only for this first pilot.
- This pilot uses a small demonstration data model.
- No production identity, multi-user authentication or ProjectFlow RBAC is implemented here.
- No existing Dexie data migration is included.
- Work-laptop compatibility is unverified until the user runs it.
