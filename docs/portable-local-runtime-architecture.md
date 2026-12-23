# Portable Local Runtime Architecture

**Status:** Proposed architecture baseline — implementation is staged behind compatibility and regression gates.  
**Scope:** ProjectFlow local execution on a managed Windows work laptop without administrator privileges.

## 1. Goals and non-goals

### Goals

- Run ProjectFlow locally without GitHub, public hosting, an internet connection or an external service.
- Launch through a user-invoked `Start-ProjectFlow.bat` file.
- Require no administrator privileges, registry edits, system PATH changes, Windows services or machine-wide installation.
- Persist all business data in a durable SQLite database.
- Keep application binaries/source and user data in separate locations so application upgrades cannot overwrite user data.
- Reuse the same domain model, validation and business rules in local and future hosted modes.
- Preserve multi-user and multi-role product capabilities for the hosted product.
- Make backup, migration, integrity validation and rollback mandatory.

### Non-goals

- Creating a second repository, local fork or independently maintained local codebase.
- Replacing the product's multi-user architecture with a single-user-only design.
- Using LocalStorage, SessionStorage, IndexedDB or browser cache as the primary or sole store for business data.
- Installing Windows services, changing registry/system settings, bypassing endpoint security or requiring external SaaS services.
- Shipping real user project data inside application release ZIPs.

## 2. Target architecture

```text
Start-ProjectFlow.bat
        |
        v
Bundled portable runtime
        |
        v
Local HTTP API (127.0.0.1 only)
        |
        +---- Shared domain services / validation / authorization
        |
        v
SQLite persistence adapter
        |
        v
User data directory (outside application package)

Browser UI
        |
        +---- HTTP API only; no direct browser-database persistence
```

The local API serves the built UI and the API from the same loopback origin. It must bind only to `127.0.0.1`, reject unexpected Host/Origin values, avoid permissive CORS, use an appropriate local-session/CSRF protection design and never expose a LAN-facing listener by default.

The launcher must handle paths containing spaces, detect an already-running instance, show a useful error if the runtime is blocked, and open the local application in the default browser. It must not attempt to bypass company security controls.

## 3. Runtime and SQLite selection

The first pilot must compare supported options rather than assume an executable or database driver will be accepted by corporate endpoint controls.

Evaluation criteria:

- Runs from an extracted folder under a standard user account.
- Does not require installation, elevation, registry changes or a system-wide PATH update.
- No native C/C++ add-on or custom compiled native executable.
- SQLite database is file-backed and survives application/browser closure and machine restart.
- Transactional writes, foreign keys, integrity checks, safe backup and rollback are supported.
- Offline operation after extraction; no runtime downloads or telemetry calls.
- Supported Windows architecture and runtime version are pinned and documented.
- Dependency licenses and security updates are reviewable.

Candidate direction: bundle an official portable Node.js runtime and use its built-in HTTP/file-system facilities. Evaluate a pure WebAssembly SQLite adapter as the no-native-addon option. The built-in `node:sqlite` API is not selected until its stability level and required Node release are acceptable for a production package. Do not introduce a native SQLite binding without a separate explicit technical and security review.

**Decision gate:** no runtime is declared supported until the pilot passes on the actual work laptop and the database survives a full close/restart/persistence test. If corporate policy blocks the runtime, stop and request an IT-approved execution path; do not work around the restriction.

## 4. Storage boundary and shared domain

The current UI has direct Dexie access in multiple modules. Migration must first introduce a storage/API boundary and move all reads and writes behind repository/service interfaces.

Target responsibilities:

- UI: presentation, navigation and interaction only.
- API: request validation, session handling, authorization and response contracts.
- Domain services: shared product rules and workflow invariants.
- Persistence adapters: SQLite for local mode; a suitable shared database adapter for hosted mode.
- Migration layer: versioned schema changes, backup validation, data transformation and rollback.

The API contract and domain rules must be shared between local and hosted deployments. The persistence implementation may differ. Do not couple business logic to SQLite-specific SQL or browser storage APIs.

The initial data inventory must include every existing store and its relationships, including projects, lifecycle, milestones, work items, risks, governance, audit history, workspace users, project memberships, employees and resource allocations. Additional stores discovered during the inventory must be included before migration begins.

## 5. Identity, multi-user and RBAC

- Local mode may use a local workspace identity store, but authorization checks must run in the API/domain layer rather than trusting client-side role state.
- Hosted mode must use server-managed identity/session handling and server-enforced workspace/project permissions.
- Preserve Administrator, Delivery Partner, Client Partner, PMO, Project Manager, Backup PM, Team Member and Viewer role semantics.
- Backup PM retains the agreed project-level permissions on projects where designated.
- Static account JSON and browser-only password checks are not an acceptable hosted authentication boundary.
- Role and membership changes must be audited and tested against both local and hosted API contracts.

## 6. Data and package separation

Recommended layout:

```text
ProjectFlow/
  app/                  # versioned application/runtime files
  scripts/
  docs/
  Start-ProjectFlow.bat

%LOCALAPPDATA%\ProjectFlow\
  data/
    projectflow.sqlite  # user data; never overwritten by an app upgrade
  backups/
  logs/
  migration-staging/
```

The actual data path must be confirmed during the Windows pilot. The release ZIP contains the application and runtime, but not a populated personal database. First launch creates an empty database using the current schema migrations.

## 7. Offline requirements

- All JavaScript, CSS, fonts, icons and required assets are packaged locally.
- No CDN, remote font, external authentication, analytics or runtime network call is required.
- The only network listener is loopback for the local UI/API.
- Offline verification includes disconnecting external network access after extraction and confirming login, read, create, update, delete, import, export and reporting workflows still work.
- External links, if present, are clearly treated as optional and must not block core workflows.

## 8. Release package contents

Each approved local release ZIP must include:

- Built ProjectFlow application.
- Pinned portable runtime and required runtime assets.
- `Start-ProjectFlow.bat` and a safe stop/diagnostic path.
- Versioned database migration definitions and migration runner.
- Empty-database initialization; never the user's live database.
- Release manifest: product version, source commit SHA, build/runtime versions, database schema version, package timestamp and test results.
- Installation, first-run, backup, upgrade and rollback instructions.
- Release notes and known limitations.
- Functional, RBAC, regression, data-integrity, offline and package-validation reports.
- Dependency/license inventory and checksums for packaged files.

## 9. Upgrade and rollback contract

1. Stop the local application and ensure no database handle remains open.
2. Create a timestamped backup of the current database.
3. Validate the backup with SQLite integrity checks and a readable schema/version check.
4. Copy the backup to a staging database.
5. Apply migrations to the staging copy only.
6. Validate schema version, table/record counts, required relationships, foreign keys and domain invariants.
7. Run application smoke tests against the migrated copy.
8. Only after all checks pass, switch the application to the migrated database.
9. Preserve the original backup until the user confirms the upgraded application is healthy.
10. If any step fails, retain the original database and provide a one-step documented rollback.

Never run an unverified migration directly against the only copy of user data.

## 10. Delivery phases

- **Phase A — Architecture and inventory:** document current data stores, access patterns, exports/imports, authentication and all direct Dexie usage.
- **Phase B — Runtime compatibility pilot:** prove portable runtime launch, loopback API, SQLite persistence and offline startup on the work laptop.
- **Phase C — Storage/API boundary:** introduce repository/service contracts without changing user-visible workflows.
- **Phase D — SQLite adapter and migration:** implement schema migrations, import of existing browser-exported data, backup/restore and rollback.
- **Phase E — Hosted-ready identity/API:** move authentication and RBAC enforcement to the API boundary; preserve multi-role behavior.
- **Phase F — Release hardening:** functional, RBAC, regression, data integrity, offline, packaging and upgrade tests; create an approved ZIP only after all critical gates pass.

Each phase is delivered through the single GitHub repository and a reviewable pull request. Do not combine a large persistence rewrite with unrelated UI changes.
