# Data Migration and Release Gates

## 1. Current-state inventory required before migration

The current application uses Dexie/IndexedDB directly in several UI/data modules. The known database stores are:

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

This is an initial inventory from the current Dexie schema. The implementation phase must search the complete source tree for every direct database/table access, import/export path, account/session store and browser-storage use. Do not assume this list is exhaustive.

The current browser authentication flow also reads a static account directory and writes a browser session. This is not a server-enforced security boundary and must not be reused as hosted authentication.

## 2. Existing-data migration path

Before replacing the current browser persistence adapter:

1. Add or verify a complete, versioned export of every Dexie store.
2. Include export metadata: source application version, Dexie schema version, export timestamp, record counts and format version.
3. Validate required fields, IDs, references and duplicate keys before accepting the export.
4. Keep the original browser database untouched.
5. Import the export into a staging SQLite database.
6. Validate per-store counts and all relationships, including project references, user memberships, employee references and resource allocations.
7. Run SQLite integrity and foreign-key checks plus domain-level invariants.
8. Compare representative reports and calculated metrics between source and destination.
9. Only after a successful comparison, allow the user to activate the migrated database.
10. Retain the original export and a SQLite backup so the user can roll back.

No migration may silently drop unknown fields or records. Unsupported records must be reported and block activation until resolved.

## 3. Migration safety requirements

- Every schema change has a monotonically increasing schema version.
- Migrations are deterministic, repeatable where safe and transactional.
- A migration records its source and target schema versions.
- Backup validation happens before migration.
- Migration operates on a copy, never the only live database.
- Record counts and relationship checks are retained in a migration report.
- A failed migration leaves the previous live database unchanged.
- Rollback instructions are included in every release that changes schema.
- No migration runs automatically without a verified backup.

## 4. Mandatory release gates

A local ZIP is blocked if any critical check fails.

| Gate | Minimum evidence |
|---|---|
| Functional | Existing modules and end-to-end workflows operate correctly |
| RBAC | Every workspace and project role tested, including multi-role switching and Backup PM |
| Regression | Existing dashboards, projects, lifecycle, boards, timeline, risks, governance, reporting, resources and administration remain intact |
| Data integrity | Create, read, update, archive/delete where supported, import, export, relationships and calculated values verified |
| Migration | Backup, staged migration, count comparison, integrity checks and rollback tested |
| Offline | Core workflows work with external network unavailable |
| Runtime | Launcher works from a path with spaces under a standard user account |
| Persistence | Data survives browser closure, application stop/start and Windows restart |
| Packaging | ZIP extracts and runs without administrator rights or installation |
| Security | API bound to loopback, server-side authorization, no secrets in package, no permissive CORS |
| Release manifest | Version, commit SHA, runtime/build versions, schema version and test evidence present |

## 5. Release manifest fields

Every package includes a machine-readable manifest with:

- Product version and release channel.
- Git commit SHA and source branch.
- Build timestamp and CI run reference.
- Runtime name/version and supported Windows architecture.
- Database engine/driver version and schema version.
- Migration range included.
- Functional, RBAC, regression, data-integrity, offline and packaging outcomes.
- Known limitations and dependency/license inventory.
- SHA-256 checksums for release files.

## 6. Data separation

- The application ZIP must not contain a populated user database.
- User data lives outside the versioned application directory.
- Application upgrades must never overwrite the database, backups or logs.
- Backups are stored separately from the live database.
- A release package may include an empty starter database or create one on first launch.
- Test/demo data must be clearly labelled and must never overwrite real user data.

## 7. Approval policy

- Pull-request CI is automatic.
- GitHub Pages deployment is manual and requires an explicit workflow-dispatch confirmation.
- Local ZIP creation is a separate release action from normal CI.
- No ZIP is considered approved merely because it builds.
- User approval is required before a package is designated ready for the work laptop.
