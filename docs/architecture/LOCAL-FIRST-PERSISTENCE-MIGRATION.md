# Local-first persistence migration

## Purpose

Prepare the existing ProjectFlow application for a local Windows runtime backed by SQLite without changing the GitHub Pages application's persistence engine.

## Current baseline

- The hosted browser application uses Dexie/IndexedDB schema version 5.
- The current schema contains 11 collections: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations.
- All application reads/writes are routed through the storage-neutral \`ProjectFlowDataStore\` contract. The deployed browser build selects the Dexie v5 adapter.
- A SQLite persistence engine now implements the same contract through pure WebAssembly \`sql.js\`; it is not yet selected by the React application.

## Completed increments

### Storage contract and Dexie adapter

- Added the common 11-collection data contract and migrated application modules away from direct Dexie access.
- Kept the live Dexie database name, schema versions, UI and account-directory workflow unchanged.

### SQLite persistence engine

- Added a versioned ProjectFlow SQLite file with ownership and schema-version checks.
- Implemented contract-compatible CRUD, filtering, ordering, transactions, rollback, nested savepoints, collection scope checks, integrity checks, export and collection record counts.
- Persist each committed write as a flushed temporary database snapshot followed by a file replacement.
- CI tests cover close/reopen persistence, record operations, multi-collection commit/rollback, nested rollback and bulk atomicity.
- The \`sql.js\` engine holds the SQLite database in WebAssembly memory and exports the complete database after each committed write. Representative-data memory/performance testing is still required.

### Versioned backup and staged Dexie migration

- Added ProjectFlow backup format v1 with source application version, Dexie schema version, export timestamp, all 11 collection arrays, per-collection counts and a SHA-256 integrity digest.
- The digest detects accidental or unintentional payload changes; it is not a digital signature and does not establish who created the backup.
- Existing complete v3 JSON backup exports remain accepted. They are treated as the current Dexie v5 collection shape and are explicitly reported as legacy because they contain no source application metadata or digest.
- Validation requires all 11 collection arrays. Missing collections are not silently treated as empty.
- Validation checks record IDs and required shape, duplicate IDs, unique project codes/user emails/employee codes/employee emails, supported role and methodology values, employee/allocation numeric values, and project/user/employee references.
- Unknown record properties are preserved. Unknown collection names, unsupported root fields, missing fields, duplicate keys, broken references or unsupported Dexie schema versions block import.
- \`importDexieBackupToStaging\` validates before creating a database, reserves a new staging path exclusively and imports all collections in one SQLite transaction. It verifies per-collection counts and SQLite integrity, then closes the staged database.
- Staging never activates the new database, never overwrites an existing file and never modifies the original Dexie database. Failed imports remove only the newly created staging file.

The Administration backup/restore UI now exports backup v1 and validates either v1 or legacy v3 before applying its existing transactional upsert restore behaviour.

## Deliberately not enabled yet

- The React application remains on Dexie; no local-mode storage switch has been enabled.
- No loopback HTTP API, local session handling, server-side local authentication or API-enforced RBAC has been added yet.
- The public static account-directory JSON workflow is not reused for local credentials and remains a known hosted-MVP security limitation.
- No production relational schema, foreign-key migration, launcher, update package or runtime ZIP is included.
- The staged SQLite database is a migration artifact only; an explicit validation/activation gate remains outstanding.

## Remaining implementation sequence

1. Add the loopback-only local API and a browser HTTP adapter; serve UI and API from the same origin, bind only to \`127.0.0.1\`, validate Host/Origin and use a per-launch local secret with CSRF protection.
2. Separate local account credentials from the static public account JSON. Enforce authentication, workspace/project RBAC and audit rules on the API side before local mode can be enabled.
3. Complete staged migration reporting: per-collection count evidence, relationship checks, SQLite integrity/foreign-key checks, and representative report/metric comparisons against Dexie.
4. Add rollback/activation orchestration that preserves the source database and verified backup, and only switches the active database after explicit user approval.
5. Complete adapter parity, migration, restore, failure/rollback and data-preservation regression tests.
6. Run portable-runtime compatibility, offline and persistence tests on the actual managed Windows work laptop. Stop and request an IT-approved execution path if corporate controls block the runtime.
7. Package only approved, tested incremental local runtime updates. Keep the live SQLite database, backups, credentials and logs outside OneDrive. Only approved immutable shared event files may use the OneDrive-synchronised folder.

## Required adapter semantics

- Equality filters in \`where\` objects are ANDed and use strict equality semantics.
- \`insert\` rejects an existing ID; \`upsert\` inserts or replaces by ID.
- \`update\` returns \`false\` when the ID is missing and never changes the ID.
- \`insertMany\` and \`upsertMany\` are atomic.
- A multi-collection transaction commits all named collections together or rolls all of them back.
- Adapters preserve existing IDs, date strings and additional record properties.

## Release guardrails

- Keep hosted browser/Dexie persistence unchanged until API, identity, migration and compatibility gates pass.
- Do not merge to \`main\`, deploy GitHub Pages or create a local ZIP without explicit approval.
- Do not publish operational data, SQLite files, backups, event files, local credentials or local account directories to GitHub.
- Keep the SQLite database local and outside OneDrive. Application updates must not overwrite the database, backups, logs or user configuration.
- Do not bypass corporate endpoint or execution controls.
