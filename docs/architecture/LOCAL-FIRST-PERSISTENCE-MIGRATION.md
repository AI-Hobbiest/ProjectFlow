# Local-first persistence migration

## Purpose

Prepare the existing ProjectFlow application for a local Windows runtime backed by SQLite without changing the live GitHub Pages application's persistence behavior.

## Current baseline

- The browser application uses Dexie/IndexedDB with schema version 5.
- The current schema has 11 collections: projects, lifecycle, milestones, workItems, risks, governance, audit, users, memberships, employees and resourceAllocations.
- Project CRUD already has a `ProjectRepository` interface, but several React modules still use Dexie directly for the other collections.
- The local SQLite runtime is not connected to the React application yet.

## Current increment: contract, Dexie adapter and first call-site migration

The `src/data/storageContracts.ts` module defines the storage-neutral contract and canonical collection inventory. `FlowRecord` is defined in the domain layer and re-exported from the existing Dexie module for backward compatibility.

The `src/data/dexieProjectFlowStore.ts` module implements the contract over the existing Dexie v5 tables. The main workspace (`src/app/App.tsx`) now uses this adapter for the current user's directory record and for workspace user/membership reads and project-leadership membership updates. Leadership updates remain inside one transaction.

The following are deliberately unchanged:
- The active Dexie database name and schema versions.
- Project CRUD, which continues to use the existing `ProjectRepository`.
- No production application module needs to access Dexie directly; the sample-project seeder and Phase One delivery modules have been migrated to the adapter.
- Authentication, account-directory behavior and UI.
- GitHub Pages build and deployment behavior.

Employee/Resource Management now uses the adapter for employee, allocation, user and membership reads/writes. Employee import and employee-to-user linking, and employee profile updates with user linking, run as adapter transactions across the employee and user collections. User/Role Management now uses the adapter for user, membership and employee operations; deactivating a user and deactivating their memberships remains one multi-collection transaction.

Phase One delivery modules now use the adapter for lifecycle, work item, milestone, risk, governance and audit records. Record/audit operations, and work-item import, retain a consistent transaction boundary where needed. Lifecycle seeding, project-scoped filtering, deletion, and existing editing flows use the same contract. JSON backup export uses all 11 stores; restore now upserts every recognised collection within one transaction, avoiding a half-restored dataset on a failed write. The sample-project seeder also uses the adapter and seeds its related employee/resource/delivery/audit records in one transaction.

The account-directory JSON download/publish UI is intentionally not changed in this persistence-only increment and must be separated for the future local runtime before local account data is used.

The Dexie adapter's list filtering and sorting are currently performed after loading the collection. This is suitable for the small current workspace collections; indexed query optimization should be added before large-scale datasets.

## Adapter migration sequence

1. Expand repository parity tests to cover transactional commit/rollback and backup migration against representative real records.
2. Separate local account/credential storage from the public static account-directory workflow before enabling a local runtime.
3. Add a local SQLite adapter behind the same contract. Do not select it in the live browser build.
4. Add versioned backup validation and transactional import from the existing Dexie JSON export into SQLite.
5. Add adapter parity, migration, restore, failure/rollback and data-preservation tests before enabling local runtime selection.
6. Package the local runtime separately. Keep the SQLite file in the local ProjectFlow data directory, outside OneDrive. Only shared event files may be placed in the approved OneDrive sync folder.

## Required adapter semantics

- Equality filters supplied in a `where` object are ANDed and use strict equality.
- `insert` rejects an existing ID; `upsert` inserts or replaces by ID.
- `update` returns `false` when the ID does not exist and must not change the ID.
- `insertMany` and `upsertMany` are atomic.
- `transaction` commits all writes to the named collections together or rolls all of them back if the operation fails.
- Adapters preserve ISO date strings and existing entity IDs; they must not silently normalize or discard unknown `FlowRecord` properties.

## Release guardrails

- Work only on `feature/local-first-runtime-foundation` until the changes are reviewed.
- Do not merge to `main` or deploy without explicit approval.
- Do not publish operational data, local account directories, SQLite files, backups or event files to GitHub.
- Preserve the existing browser/Dexie path until the local adapter passes parity and migration checks.
