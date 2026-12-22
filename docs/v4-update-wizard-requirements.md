# ProjectFlow V4 — Update Wizard Requirements

**Status:** Mandatory product requirement for V4 onward  
**Principle:** No routine manual file-copy updates.

## Wizard flow

1. **Package selection** — accept an approved local update package.
2. **Authenticity and integrity** — verify signed manifest where signing is available, package SHA-256 checksums, release channel and source version.
3. **Compatibility** — verify installed version, supported platform/architecture, runtime version and database schema range.
4. **Preflight** — check app shutdown, file locks, available disk space, data paths, permissions and required dependencies.
5. **Backup** — create timestamped application/data backups and verify backup readability/integrity.
6. **Staging** — unpack to a versioned staging directory; never overwrite the active application in place.
7. **Migration rehearsal** — clone the database, run migrations on the clone, validate schema, record counts, relationships and domain invariants.
8. **Health checks** — run startup checks and automated smoke tests against staged files and migrated data.
9. **Activation** — switch the active-version pointer only after all checks pass.
10. **Post-activation verification** — verify app startup, login, core workflows and data access.
11. **Rollback** — if activation or health checks fail, automatically restore the prior active version and retain the failed package/logs.
12. **Completion report** — show installed version, migration range, backup location, test outcomes, warnings and rollback availability.

## UX requirements

- Guided, step-by-step progress with clear current/complete/blocked states.
- No silent destructive actions.
- Explain blockers in plain language and offer a safe retry.
- User must explicitly approve migrations and final activation.
- Preserve user data and configuration by default.
- Provide a detailed expandable diagnostic log.
- Support offline package installation.
- Support incremental updates; full runtime replacement only when required.
- Support Windows and macOS package metadata and platform checks.
- Do not depend on PowerShell scripts or administrator privileges for the normal managed-laptop workflow.

## Non-negotiable release gates

- A backup must be verified before any migration.
- Migrations run on a staged copy, not the only live database.
- Activation is atomic from the user's perspective.
- Failed update must leave the prior application and database usable.
- Rollback must be tested for every schema-changing release.
- The wizard must never overwrite the user's shared SharePoint workspace or immutable event history.
- Every update attempt is recorded in a local update audit log.
