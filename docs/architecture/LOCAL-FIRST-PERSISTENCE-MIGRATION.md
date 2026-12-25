# ProjectFlow SQLite Persistence and Multi-Device Synchronisation

## 1. Deployment and data ownership

ProjectFlow has two operating modes.

### GitHub Pages development / acceptance mode

- The hosted app creates a persistent browser-private database using OPFS.
- Each browser profile/device owns a separate database. This is not a central database and must not be described as multi-device storage.
- The hosted environment uses a browser sync manager to exchange encrypted delta packages with an approved directory hub.
- GitHub Pages is a static host; it does not host the user's SQLite database or credentials.

### Shared local PC mode

- A Node local runtime owns the business SQLite database at %LOCALAPPDATA%/ProjectFlow/data/projectflow.sqlite on Windows.
- The private local credential database is at %LOCALAPPDATA%/ProjectFlow/data/security.sqlite.
- Browsers on the same PC use the authenticated loopback API at 127.0.0.1:4173. They do not open independent SQLite files.
- The local Node service owns the two-minute synchronisation scheduler. It continues while the local runtime process remains running; it is not installed as a Windows service in this increment.
- The local database directory is deliberately outside OneDrive and SharePoint.

### Multi-device exchange hub

- A folder already synchronised locally by OneDrive/SharePoint is selected by entering its local File Explorer path in Administration → Data & Sync.
- The folder is an immutable exchange hub for encrypted event packages, signed acknowledgements and package metadata.
- It is never the active SQLite database location.
- A local file write is not proof that OneDrive has uploaded the file, nor that another PC has applied the change. Peer acknowledgements and subsequent sync cycles provide that evidence.
- Routine two-minute sync exchanges only queued events, tombstones, acknowledgements and conflict/rejection receipts. An initial snapshot occurs only when a device joins or during controlled recovery.

## 2. Business and security data boundary

The business SQLite database stores all 11 business collections:
- projects
- lifecycle
- milestones
- workItems
- risks
- governance
- audit
- users
- memberships
- employees
- resourceAllocations

It also stores the schema ledger, sync outbox, receipts, per-record revisions/tombstones, conflicts, trusted signing keys and sync metadata.

Local password credentials are separate from the syncable business collections. The local Node runtime stores Owner credentials in security.sqlite and non-owner installation credentials in the local business SQLite credential table. Password hashes, salts and iteration counts are never included in event packages, invitations or ordinary business backups.

Private device signing keys are encrypted and stored locally. The shared hub receives public device invitations and encrypted sync packages, never private keys or the shared secrets used to derive the encryption keys.

The Owner private key is an offline ownership proof. To establish the same Owner profile on a second PC, the Owner securely transfers owner-private.pem, owner-public.pem and the signed owner-profile.json to the second PC's local Owner folder using a separately secured offline transfer. These files must never be stored in GitHub, OneDrive, SharePoint, email or the ProjectFlow sync hub. Each PC provisions its own local password hash for the same immutable Owner user ID.

## 3. Common storage contract

src/data/storageContracts.ts defines the shared business collection, local credential and sync journal contracts.

src/data/projectFlowRuntime.ts exposes the active provider to React modules. In hosted mode the provider is browser SQLite. When the local loopback health route responds with the expected local-only marker, the app selects LocalApiProjectFlowStore instead. That adapter routes reads through the local API and submits single or batched writes through authenticated transactions.

The local API binds exclusively to IPv4 loopback, checks request origin/host, uses session cookies and CSRF validation, and derives the active role from the signed-in account's actual assignments. The server does not trust client-side Update buttons or project IDs. Each transaction operation is checked against server-side role and project scope before any database mutation is committed.

## 4. SQLite schema and migration engine

src/data/sqliteMigrations.ts is the shared platform-neutral schema runner.

- application_id identifies a ProjectFlow database.
- user_version tracks the schema version.
- A migration ledger records migration version, key, checksum and applied timestamp.
- Migrations apply transactionally. A failed migration rolls back; unsupported newer schemas are rejected without modification.
- Integrity and required-table checks run before a database becomes active.
- Schema v3 adds the credential table and migration ledger.
- Schema v4 adds projectflow_sync_change_queue and insert/update/delete triggers that record changed entity IDs in the same SQLite transaction as the business change.

Both storage adapters read the change queue and build outbox events only for changed records. The only full business-record pass is the one-time baseline capture when the device joins sync.

## 5. Storage adapters and performance limitations

### Browser SQLite

src/data/browserSqliteProjectFlowStore.ts uses SQL.js / WebAssembly and creates or opens ProjectFlow.sqlite automatically in browser OPFS.

- No file picker or database terminology is exposed on GitHub Pages.
- The startup screen validates the schema and database integrity and migrates existing Dexie v5 records transactionally if required.
- The source Dexie database remains intact as a rollback source.
- OPFS is private to that browser profile/device and is subject to browser storage quota and user-cleared site data.
- SQL.js currently exports the local database image when persisting a committed transaction. This is local persistence, not a network upload. Network sync packages still contain deltas only.
- This hosted mode is for development and acceptance tests, not extensive multi-user production use.

### Node / local SQLite

server/storage/sqliteProjectFlowStore.ts owns the local SQL.js database and persists committed changes using a temporary file, flush and replacement. The local API and service share this exact store instance.

- This is not yet a native SQLite driver doing in-place page-level disk updates. Each successful transaction currently exports the SQL.js database image for atomic persistence.
- This design is functionally durable for the intended personal/small-team initial rollout, but is not the final large-database performance design.
- Before a large, high-write workload, replace the Node SQL.js adapter with a native SQLite driver and move business writes to native SQLite transactions. This should be a separate migration with parity, crash-recovery and backup testing.
- Do not put the active SQLite file in OneDrive/SharePoint.

## 6. First-run setup and legacy migration

### Hosted browser

1. Automatically open or create the origin-private browser database.
2. Apply supported schema migrations and run PRAGMA integrity_check.
3. If the SQLite business store is empty, validate a versioned backup from Dexie v5 and import all 11 collections in one transaction.
4. Verify per-collection counts and database integrity before activating the SQLite provider.
5. Leave the original Dexie database intact as the rollback source.
6. Import the public legacy account directory only as a one-time migration source where local credential records are absent.

### Local PC

1. Install Node.js 22 LTS and obtain the ProjectFlow repository/runtime package.
2. Generate the Owner keypair once on the first PC using npm run local:owner:keygen.
3. Run npm run local:owner:provision with the local data directory. This provisions the sole Administrator identity, the Owner credential and a signed Owner profile.
4. On a second PC, securely copy the three Owner identity files using offline protected transfer, then run the provision command on that PC. The same Owner user ID is reused but that PC gets its own password hash.
5. Start npm run local. The Node runtime opens the local database, checks integrity, and serves the React app from 127.0.0.1:4173.
6. Sign in and configure the local sync hub under Administration → Data & Sync. The local path is entered from File Explorer; there is no native Windows directory-picker or installer wizard in this increment.
7. Export and exchange device invitations between installations. Trust is explicit; a device is not accepted merely because its files appear in the shared folder.

The Node runtime does not store the shared sync secret or device-key unlock secret in the saved local configuration or shared folder. On restart, the secrets are requested through a hidden terminal prompt, or can be supplied in process environment variables. If not supplied in a non-interactive session, the local application opens without automatic sync rather than persisting secrets insecurely.

## 7. Authentication and RBAC

- The immutable Owner is the only Administrator. HTTP-based Administrator creation and ownership transfer are disabled.
- Other workspace roles are assigned to application users through Owner-controlled User Management.
- Project roles remain project-specific assignments. A user may hold multiple roles and must select the active role; server authorization uses that current role and exact project membership.
- Local sign-in uses PBKDF2-SHA-256 with a random per-user salt and a high iteration count.
- The local loopback API accepts writes only with a valid same-origin session and CSRF token.
- Every mutation is validated server-side against the active role, project assignment, collection operation and existing record scope.
- Team Members and other assigned-work roles cannot edit records outside their permitted scope.
- User profiles and role assignments are syncable business data. Local password hashes and credentials are not.
- A user whose profile arrives by sync must be enrolled with a local password separately on each installation.

## 8. Sync journal and coordinator

- Each device has a stable ID, signing key and sequence counter.
- First-time identity capture generates the initial baseline snapshot.
- Schema v4 triggers queue only changed entity IDs for later sync capture.
- Per-record revisions, tombstones, receipts and conflicts are stored in SQLite.
- Incoming event packages are applied atomically with receipts/conflicts. Event signatures and actor role/project permissions are checked before changes are accepted.
- Identical initial records (for example, the same Owner profile already provisioned on both PCs) are recognised as idempotent bootstrap duplicates. Divergent or unjournalled edits still become conflicts.
- Device signing invitations are explicit public-key trust actions. Private keys and wrapping secrets remain on each installation.
- The Node service runs the common coordinator every two minutes while the runtime process is active.
- Last attempt, last successful cycle, active run, pending event counts and last error are persisted. The UI distinguishes offline, pending, delayed and overdue sync states.
- A successful local folder operation does not prove cloud upload or peer application. Verify peer acknowledgements before assuming another installation has received a change.

## 9. Operational limits and remaining release gates

The current implementation includes the shared local API, local Node background scheduler, Owner bootstrap, device invitation exchange, local sync setup/status UI, atomic server-side business writes, transaction-level delta capture and CI checks for both browser and Node bundles.

The following still require explicit validation or future work:
1. Run a real two-PC end-to-end test using OneDrive/SharePoint: first bootstrap, trusted-device exchange, create/update/delete, offline/reconnect, duplicate package/replay, conflict handling, interrupted writes, lost acknowledgements and recovery from backup.
2. Device revocation currently updates the local installation's trusted-device list. To fully stop a device across a multi-PC workspace, revoke that device on every remaining trusted installation. A signed hub-wide revocation broadcast is a future protocol enhancement.
3. Key rotation and Owner-key recovery require a separately tested recovery/rotation procedure. Do not change a hub secret in place; use a new hub ID and empty hub folder, then re-enrol trusted devices.
4. The local runtime is a Node process launched from a terminal, not a Windows service or signed installer. A service wrapper/installer and automatic runtime startup are separate packaging work.
5. A native Windows folder picker is not implemented; the current UI asks the user to paste the locally synced folder path copied from File Explorer.
6. For larger workloads, replace whole-image SQL.js persistence with native Node SQLite transactions and, for high-volume browser use, an OPFS-native SQLite VFS/worker.
7. Complete an explicit restore drill on a second installation before retiring the Dexie rollback source or old account JSON.

## 10. Release safeguards

- Do not delete or modify source Dexie data during migration.
- Do not publish database files, business records, backups, sync packages, passwords, Owner private keys or device private keys to GitHub.
- Do not place the live SQLite file inside OneDrive/SharePoint. Only immutable encrypted packages and acknowledgements use the shared folder.
- Do not treat a local sync success as peer confirmation; check acknowledgement state.
- Preserve existing RBAC assignments and all business collections through upgrades.
- Keep the production browser deployment and the local Node runtime as separate operating modes; the hosted browser database is not the central local database.

### Device signing-key storage

A device signing private key is encrypted with a PBKDF2-derived AES-GCM wrapping key using a secret supplied separately by the installation administrator. Only ciphertext, salt, IV, KDF work factor and public key are stored in the local-only projectflow_local_device_keys SQLite table. The wrapping secret is not persisted in SQLite or the shared sync hub.
