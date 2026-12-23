# Local-first persistence migration

## Purpose

Prepare the existing ProjectFlow application for a local Windows runtime backed by SQLite without changing the live GitHub Pages application's persistence behavior.

## Current baseline

- The browser application uses Dexie/IndexedDB with schema version 5.
- The current schema has 11 collections: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations.
- Application reads and writes now use the storage-neutral contract in \`src/data/storageContracts.ts\`; the live browser build selects the Dexie v5 adapter.
- The local SQLite engine is implemented behind the same contract, but it is not connected to the React application or a local HTTP API yet.

## Completed increment: storage contract and Dexie adapter

The \`src/data/storageContracts.ts\` module defines the storage-neutral contract and canonical collection inventory. \`FlowRecord\` is defined in the domain layer and re-exported from the existing Dexie module for backward compatibility.

The \`src/data/dexieProjectFlowStore.ts\` module implements the contract over the existing Dexie v5 tables. The main workspace, Employee/Resource Management, User/Role Management, Phase One delivery modules, backup/restore and sample-project seeding now use this adapter instead of directly accessing Dexie.

The following remain unchanged in the hosted browser application:
- The active Dexie database name and schema versions.
- Project CRUD and its existing repository implementation.
- Authentication, account-directory behavior and UI.
- GitHub Pages build and deployment behavior.

## Current increment: SQLite persistence engine

The \`server/storage/sqliteProjectFlowStore.ts\` module implements the same 11-collection \`ProjectFlowDataStore\` contract using SQLite through the pure WebAssembly \`sql.js\` engine.

- Records are stored as JSON payloads in a namespaced SQLite table keyed by collection and record ID. This preserves existing IDs, ISO date strings and additional domain properties without prematurely flattening every entity into a new relational schema.
- Schema ownership is identified by a ProjectFlow SQLite application ID and a monotonically versioned SQLite \`user_version\`.
- All writes use SQLite transactions. Multi-collection transactions commit or roll back as one unit, and transaction scope is enforced.
- Committed database snapshots are written to a temporary file, flushed, and renamed over the local database file. If persistence fails after a commit, the adapter reloads the last saved database before returning the error.
- The adapter exposes integrity checks, a database export and per-collection record counts for the later migration and release tooling.
- Automated tests cover persistence after close/reopen, collection filtering and ordering, ID-preserving updates, multi-collection commit/rollback, atomic bulk insert and transaction scope.

The \`sql.js\` engine runs SQLite in WebAssembly memory and exports the complete database when persisting. It avoids a native add-on, but the entire database must fit in process memory and a complete snapshot is written after each committed write transaction. Performance and memory usage must be measured with representative ProjectFlow data before this engine is approved for larger workspaces. The adapter is an implementation increment, not a completed Windows compatibility pilot.

## Deliberately not enabled yet

- The React application still selects the Dexie adapter; no local-mode storage switch is active.
- No local HTTP API, loopback security boundary, server-side local authentication or API-enforced RBAC has been added yet.
- The public static account-directory JSON download/publish flow has not been reused as local credential storage.
- The current JSON backup export is not yet a versioned, strictly validated migration package.
- No SQLite import from a Dexie export, schema migration runner, local runtime launcher or ZIP release is included in this increment.

## Remaining implementation sequence

1. Complete and keep the SQLite adapter contract tests green, including transaction behavior and database reopen/persistence.
2. Add a loopback-only local API and a browser HTTP adapter. API access must use a per-launch local secret, strict Host/Origin validation and no permissive CORS.
3. Separate local account credentials from the static public account directory. Authentication and workspace/project authorization must be enforced by the local API before local mode is enabled.
4. Add a versioned backup format containing application version, Dexie schema version, export timestamp, per-collection counts and a format version.
5. Validate IDs, record shapes, duplicate keys and project/user/employee references before import. Preserve unknown fields; unsupported records block activation.
6. Import a Dexie export into a staging SQLite database, compare per-collection counts and representative reports, run SQLite integrity checks and retain a verified rollback copy.
7. Add adapter parity, migration, restore, failure/rollback and data-preservation tests before enabling local runtime selection.
8. Package the local runtime separately. Keep the SQLite file in the local ProjectFlow data directory, outside OneDrive. Only shared immutable event files may be placed in the approved OneDrive sync folder.

## Required adapter semantics

- Equality filters supplied in a \`where\` object are ANDed and use strict equality semantics.
- \`insert\` rejects an existing ID; \`upsert\` inserts or replaces by ID.
- \`update\` returns \`false\` when the ID does not exist and must not change the ID.
- \`insertMany\` and \`upsertMany\` are atomic.
- \`transaction\` commits all writes to the named collections together or rolls all of them back if the operation fails.
- Adapters preserve ISO date strings and existing entity IDs; they must not silently normalize or discard unknown record properties.

## Release guardrails

- Keep the hosted browser/Dexie path intact until the local API, identity, migration and compatibility gates pass.
- Do not merge to \`main\` or deploy without explicit approval.
- Do not publish operational data, local account directories, SQLite files, backups or event files to GitHub.
- Preserve the existing browser/Dexie path until the local adapter passes parity and migration checks.
- Store the local SQLite file outside OneDrive. Application updates must not overwrite the database, backups or user configuration.
