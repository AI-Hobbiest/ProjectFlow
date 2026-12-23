# Local-first persistence migration

## Purpose

Prepare the existing ProjectFlow application for a local Windows runtime backed by SQLite without changing the GitHub Pages application's persistence engine.

## Current baseline

- The hosted browser application uses Dexie/IndexedDB schema version 5.
- The schema contains 11 collections: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations.
- All application reads/writes are routed through the storage-neutral `ProjectFlowDataStore` contract. The deployed browser build continues to select the Dexie v5 adapter.
- A SQLite business-data engine implements the same contract through pure WebAssembly `sql.js`; it is not yet selected by the React application.
- A separate private SQLite credential database and loopback API/authentication foundation are being developed on a stacked draft branch. Neither is wired into the deployed or browser application.

## Completed increments

### Storage contract and Dexie adapter

- Added the common 11-collection data contract and migrated application modules away from direct Dexie access.
- Kept the live Dexie database name, schema versions, UI and account-directory workflow unchanged.

### SQLite persistence engine

- Added a versioned ProjectFlow SQLite file with ownership and schema-version checks.
- Implemented contract-compatible CRUD, filtering, ordering, transactions, rollback, nested savepoints, collection-scope enforcement, integrity checks, export and per-collection counts.
- Persist each committed write as a flushed temporary database snapshot followed by a file replacement.
- Tests cover close/reopen persistence, record operations, multi-collection commit/rollback, nested rollback and bulk atomicity.
- The `sql.js` engine holds the database in WebAssembly memory and exports a full snapshot after commits. Representative-data memory/performance validation remains required.

### Versioned backup and staged Dexie migration

- Added ProjectFlow backup format v1 with source application version, Dexie schema version, export timestamp, all 11 collection arrays, per-collection counts and a SHA-256 integrity digest.
- The digest detects accidental payload changes; it is not a digital signature or proof of origin.
- Existing complete v3 JSON backup files remain accepted as the current Dexie v5 collection shape and are reported as legacy.
- Validation requires all 11 collection arrays and checks record IDs/shapes, duplicate IDs, unique project/user/employee keys, supported roles and methodologies, numeric values, and project/user/employee references.
- Unknown record properties are preserved. Unsupported collections/root fields, missing arrays, duplicate keys, broken references or unsupported Dexie schema versions block import.
- The staging importer reserves a new SQLite path exclusively, imports all collections transactionally, compares counts, checks SQLite integrity and closes the staging database.
- Staging does not activate the new database, overwrite an existing file or modify the original Dexie database.

Administration backup/restore exports backup v1 and validates either v1 or legacy v3 before applying the existing transactional upsert restore behavior.

### Loopback API and single-Owner identity foundation (draft branch)

- Added a Node API starter that binds only to IPv4 `127.0.0.1`; it does not bind to a LAN or wildcard interface.
- Each request checks the loopback peer, exact Host, Origin and Fetch Metadata. POST requests require a same-origin Origin, and no CORS access is granted.
- Added a local runtime lock file that prevents a second process from opening the same runtime data. Stale locks are not removed automatically; the operator must verify the recorded process before manual recovery.
- Removed self-service first-run Administrator setup. There is no setup token and no HTTP endpoint to create an Administrator.
- Added an explicit offline Owner utility: the Owner personally generates an Ed25519 keypair, verifies key possession during provisioning, and creates their single Owner account. The public-key fingerprint and immutable owner user ID are stored in the private credential database.
- The Owner ID is the only identity allowed to hold the Administrator capability. Normal account-management operations cannot assign Administrator to other users or deactivate, delete, demote or transfer the Owner.
- At startup, the API verifies the Owner record is present/active and refuses to start if another user record contains Administrator.
- Local passwords use PBKDF2-SHA-256 with 600,000 iterations and a fresh 16-byte salt. Digest comparison is constant-time; unknown usernames follow a dummy KDF path; sign-in attempts are rate-limited.
- Local credentials are stored in a separate SQLite file and excluded from ProjectFlow business-data backups/exports.
- Sessions are in-memory, expire after eight hours and use an HttpOnly/SameSite=Strict cookie plus a per-session CSRF token. Runtime restart invalidates sessions.
- Authenticated collection GET routes apply server-side read-permission and project-membership filtering. Client-supplied roles must be assigned to the authenticated user; UI preview state is not accepted as authority.
- Tests cover owner provisioning persistence, non-transferable ownership, sole-Administrator enforcement, password hashing, runtime lock, Host/Origin rejection, disabled HTTP setup, authentication, CSRF, role escalation and project scope.

## Deliberately not enabled yet

- The deployed Pages app and React UI remain on Dexie and the existing hosted account-directory workflow. No local-mode storage or authentication switch is enabled.
- The new API does not yet serve the React build and is not connected to the login screen.
- Collection endpoints are read-only in this increment. Create/update/delete, multi-collection mutation transactions, Owner-only local user management and mutation audit controls remain outstanding.
- The hosted public static account-directory JSON remains a known MVP security limitation; it is not reused for local credentials.
- No launcher, update package, runtime ZIP or business-database activation is included. The staged SQLite database remains a migration artifact until the validation/activation gate passes.

## Remaining implementation sequence

1. Complete authenticated mutation endpoints, collection-specific authorization, Owner-only user/role/membership management, input validation, audit writes and multi-collection transaction support.
2. Add a storage-neutral browser HTTP adapter and local authentication adapter. Keep the hosted build on Dexie and serve UI/API from one origin only in local mode.
3. Complete staged migration reporting: per-collection counts, relationships, SQLite integrity checks and representative report/metric comparisons against Dexie.
4. Add explicit activation/rollback orchestration that preserves the source database and verified backup.
5. Complete adapter parity, migration, restore, failure/rollback and data-preservation tests.
6. Run offline and compatibility tests on the actual managed Windows work laptop. If corporate controls block runtime execution, stop and use an IT-approved path.
7. Package only approved, tested incremental local-runtime updates. Keep the SQLite business database, credential database, backups, private owner key and logs local and outside OneDrive. Only approved immutable shared event files may use the OneDrive-synchronised folder.

## Required adapter semantics

- Equality filters in `where` objects are ANDed and use strict equality semantics.
- `insert` rejects an existing ID; `upsert` inserts or replaces by ID.
- `update` returns `false` when the ID is missing and never changes the ID.
- `insertMany` and `upsertMany` are atomic.
- A multi-collection transaction commits all named collections together or rolls all of them back.
- Adapters preserve IDs, date strings and additional record properties.

## Release guardrails

- Keep hosted browser/Dexie persistence unchanged until API, identity, migration and compatibility gates pass.
- Do not merge to `main`, deploy GitHub Pages or create a local ZIP without explicit approval.
- Do not publish operational data, SQLite files, backups, event files, credentials, owner private keys or local account directories to GitHub.
- Keep local databases and backups outside OneDrive. Application updates must not overwrite databases, backups, logs or user configuration.
- Do not bypass corporate endpoint or execution controls.
