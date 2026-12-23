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
- Direct Dexie access in `PhaseOneModules`, `EmployeeResourceManagement` and `UserRoleManagement`; these are later migration slices.
- Authentication, account-directory behavior and UI.
- GitHub Pages build and deployment behavior.

The Dexie adapter's list filtering and sorting are currently performed after loading the collection. This is suitable for the small current workspace collections; indexed query optimization should be added before large-scale datasets.

## Adapter migration sequence

1. Complete adapter parity tests and migrate the remaining React modules one group at a time; keep Dexie as the browser default.
2. Add a local SQLite adapter behind the same contract. Do not select it in the live browser build.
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
