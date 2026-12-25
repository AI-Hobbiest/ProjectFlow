# ProjectFlow SQLite Persistence and Migration Engine

## 1. Authority and deployment model

SQLite is the persistent data repository for every ProjectFlow installation. Each installation owns its own SQLite file:

- **GitHub Pages browser installation:** the user selects a local `.sqlite` file through the File System Access API. GitHub Pages serves static application assets only; it is not a writable shared database server.
- **Local / work-laptop installation:** the runtime uses its own SQLite database file in the ProjectFlow data directory, outside OneDrive/SharePoint.

The two databases are not the same file and must never be opened concurrently from a synchronised OneDrive path.

**Multi-device consistency** is provided by the file-based synchronisation protocol. OneDrive/SharePoint is an immutable encrypted package-exchange hub, not a live database file. ProjectFlow exchanges event packages and acknowledgements on a two-minute best-effort schedule while the app or Sync Manager process is running, with a manual package workflow as fallback.

## 2. Data boundary

The SQLite database owns:
- All 11 business collections: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations.
- Schema version and migration ledger.
- Sync outbox, receipts, per-record revision/tombstone state, conflict records, trusted-device records and sync metadata.
- Device-local login credential hashes and local cryptographic secrets, which are excluded from business sync packages and normal project backups.

JSON is not a runtime database or account directory. It is permitted only for transient serialization/interchange (for example, an encrypted sync package payload or an explicit legacy import). A JSON payload column inside SQLite is still stored and transacted as part of SQLite; it is not a separate JSON data store. The current business collection adapter preserves full domain objects in `projectflow_entities.payload_json`; a future relational-column migration may improve queryability, but no module is allowed to persist outside SQLite.

## 3. Common application contract

`src/data/storageContracts.ts` defines the shared contract:
- CRUD/list/filter/ordering methods for the 11 collections.
- Atomic multi-collection transactions.
- A device-local credential contract.
- A browser/local common sync-journal contract.

`src/data/projectFlowRuntime.ts` supplies the application's active provider. UI modules use `projectFlowStore` and `projectRepository`, not Dexie or Node SQLite directly. The active provider is selected only after a SQLite database is opened and validated. The app fails closed if no database has been selected.

## 4. SQLite schema and migration engine

`src/data/sqliteMigrations.ts` is the shared, platform-neutral schema runner.

- `application_id` identifies a ProjectFlow SQLite database.
- `user_version` tracks the schema version.
- A migration ledger records migration version, key, checksum and applied timestamp.
- New and supported legacy v1/v2 databases migrate additively to schema v3.
- A database from a newer schema version is rejected without modification.
- Each migration is applied in a transaction. Failure rolls the migration back.
- Integrity and required-table checks run before a database is activated.

Schema v3 adds the migration ledger and local credential table. Credentials use PBKDF2-SHA-256 with per-account salt and iteration count; the credential table is outside the syncable collection inventory.

## 5. Storage adapters

### Browser SQLite
`src/data/browserSqliteProjectFlowStore.ts` uses SQL.js / WebAssembly and a user-selected local SQLite file via the File System Access API.

- Database bytes are loaded from the selected file and exported back after committed transactions.
- The adapter implements the same collection, credential and sync-journal contracts as the local store.
- Failed transactions roll back. If the file persistence step fails after a commit, the in-memory database is restored to the last persisted snapshot or closed if recovery is not possible.
- No business data is stored in IndexedDB or localStorage as the primary repository.
- Browsers without the required file-access APIs do not silently fall back to Dexie; the manual package workflow is the intended compatibility route.
- The user must reselect/authorise the SQLite file in a new browser session. Persisted file-handle convenience is not yet implemented.

### Local SQLite
`server/storage/sqliteProjectFlowStore.ts` provides the Node/local adapter with the same business, credential and sync contracts. It persists using a temporary file, flush and replacement, and exposes integrity checks, export, close/reopen and record counts.

Both adapters use the same SQLite schema migration runner.

## 6. First-run migration and rollback

The SQLite startup gate:
1. Requires the user to open or create a SQLite file.
2. Applies schema migrations and runs `PRAGMA integrity_check`.
3. If the SQLite business store is empty, creates a versioned backup from the existing Dexie v5 database, validates it, and imports all 11 collections in one SQLite transaction.
4. Verifies per-collection record counts and database integrity before activating the SQLite provider.
5. Leaves the original Dexie database intact as a rollback source.

Legacy account import is an explicit one-time file selection. It validates the old account directory, migrates existing workspace role assignments without replacing assigned roles, and stores password hashes only in SQLite's local credential table. An existing SQLite credential is never overwritten by an older import. New empty databases can bootstrap the first Administrator directly into SQLite.

The public `projectflow-accounts.json` is no longer fetched by the sign-in path or used for live user/role changes. It remains in the repository temporarily as a migration source for installations that have not yet imported it; it can be removed once all active installations have completed migration.

The user and local credential are now imported atomically per account. Repeating a migration is idempotent with respect to existing credentials. The import report records created/updated profiles, imported/preserved credentials and inactive accounts.

## 7. Authentication and RBAC

- Sign-in reads a local credential from the selected SQLite database and verifies PBKDF2-SHA-256.
- Session storage contains only the username and user ID; session restoration revalidates both credential and active user profile in SQLite.
- Workspace user profiles, workspace roles and project memberships are stored in the syncable SQLite business collections.
- Password hashes and salts are in the local-only credential table and are not synchronised.
- User Management creates/updates profiles and roles in SQLite. It supports explicit local login enrolment per installation for users whose profile arrived through sync.
- New devices require authorised local credential enrolment; passwords are not copied through OneDrive.

## 8. Sync journal

Both SQLite adapters implement the shared sync-journal API.

- First-time sync identity capture snapshots existing records into the outbox.
- Every subsequent business collection write/transaction captures changed records and tombstones in the same SQLite transaction as the business data.
- Per-device sequences and per-record revisions are maintained in SQLite.
- Receipts provide idempotency/replay detection.
- Incoming event application compares base revisions; stale/conflicting changes are retained as conflicts rather than silently overwritten.
- Trusted devices and revocation state are persisted in SQLite.
- Credentials are not part of the 11 collections and cannot enter the sync outbox.

The encrypted package codec and 120-second scheduler already exist in `src/sync`. The sync journal is a low-level persistence foundation, not yet a fully activated hub workflow.

## 9. Still required before SQLite migration is considered complete

1. **Atomic package application:** apply all events from one encrypted package, its receipts and conflicts in one SQLite transaction in both adapters.
2. **Hub file adapter:** immutable package publication/discovery, acknowledgements and conflict/rejection files in the locally synchronised SharePoint/OneDrive folder; manual upload/download mode.
3. **Key lifecycle:** device enrolment, trusted signer key import, protected local private-key storage, hub encryption-key distribution, rotation, recovery and revocation. No real data should sync before this is completed.
4. **Sync coordinator:** connect SQLite outbox, encrypted package codec, folder hub and 120-second scheduler. Verify package signatures and actor authority before applying events.
5. **Local runtime selection:** wire the local UI/runtime to the same storage contract and Node SQLite adapter without moving the database into OneDrive.
6. **Data-model validation:** validate record relationships, migration parity and representative reports/metrics against the original Dexie backup.
7. **Operational tests:** two-installation sync, replay, offline behavior, conflict resolution, interrupted writes, lost acknowledgements, backup/restore, browser file permissions and Windows work-laptop restart/recovery.
8. **Retire legacy Dexie and JSON assets:** after all installations have successfully migrated and verified, remove Dexie from the active runtime/dependencies and delete the public account JSON. Do not remove the one-time importer before migration is complete.

## 10. Release safeguards

- This workstream is isolated on `feature/sqlite-migration-engine`.
- No production merge or GitHub Pages deployment is performed by this branch.
- Do not delete or modify source Dexie data during migration.
- Do not publish database files, business records, backups, sync packages, credentials or private keys to GitHub.
- Do not place the live SQLite file inside OneDrive/SharePoint. Only immutable encrypted packages and acknowledgement files use the shared sync folder.
- Do not claim multi-device sync, secure device enrolment or migration completion until the remaining gates above pass.


### Device signing-key storage

The device signing private key is encrypted with a PBKDF2-derived AES-GCM wrapping key using a secret supplied separately by the installation administrator. Only ciphertext, salt, IV, KDF work factor and public key are stored in the local-only `projectflow_local_device_keys` SQLite table. This table is not included in sync snapshots, packages or backups intended for other devices. The wrapping secret is not persisted in SQLite or in the SharePoint/OneDrive hub. The same secret also derives the hub package-encryption key using a separate domain-separated salt.
