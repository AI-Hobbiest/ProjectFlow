# ProjectFlow

**ProjectFlow** is a personal-first Delivery Management System designed around three differentiators:

1. **Delivery Intelligence** — explainable project health, exposure and recovery insights.
2. **Hybrid-native execution** — Waterfall, Agile and Hybrid delivery using one shared project and work-item model.
3. **Governance automation** — configurable lifecycle gates, approvals, decisions, change control and audit history.

## Product principles

- One GitHub repository is the master source of truth.
- Local use is offline-capable and independent of GitHub, hosting and internet access.
- Local project data is stored in a durable database, never solely in browser storage.
- Local and hosted modes share the same domain model, validation and business rules.
- The product remains multi-user and multi-role capable; local mode is not a fork or a replacement architecture.
- Personal project data, credentials and secrets are never committed to this repository.
- Application upgrades and user data are kept separate.
- Every data migration is backed up, validated on a copy and rollback-capable.
- No release or deployment without explicit approval.

## Product architecture

The React/TypeScript client communicates through an application API and shared domain services.

- **Portable local mode:** loopback-only local API with a durable SQLite database stored outside the application package.
- **Future hosted mode:** hosted API and shared database with server-enforced authentication and role-based authorization.
- **Shared core:** common domain contracts, validation, business rules and migration definitions.

The exact portable runtime and SQLite driver are subject to a Windows compatibility and offline persistence pilot. Native C/C++ add-ons, administrator-level installation, Windows registry/system changes and external services are not part of the intended local deployment.

See [Portable Local Runtime Architecture](docs/portable-local-runtime-architecture.md), [Data Migration & Release Gates](docs/data-migration-and-release-gates.md), [V3 Shared File Store Pilot](docs/shared-file-store-v3-design.md), [V3 Pilot Update Instructions](docs/v3-pilot-update-instructions.md) and [V4 Update Wizard Requirements](docs/v4-update-wizard-requirements.md).

## Initial application stack

React, TypeScript, Vite, Tailwind CSS, dnd-kit, Zustand, Zod, Recharts, Vitest and the existing application dependencies. The current Dexie/IndexedDB implementation is a legacy browser-persistence adapter to be migrated in controlled stages; it is not the target persistent store for local mode.

## Development

- Install dependencies with the repository's package manager and lockfile.
- Run `npm test`, `npm run typecheck` and `npm run build` before proposing a merge.
- Keep changes in short-lived feature branches and merge through pull requests.

## Repository and release workflow

- `main` is the stable master baseline.
- Exactly one GitHub repository is maintained for this product.
- Feature branches are temporary and do not represent separate product repositories.
- CI validates pull requests and pushes to `main`.
- GitHub Pages deployment is manual and requires an explicit workflow-dispatch confirmation.
- Local ZIP packages are created only from an approved, tested commit and are never auto-published.
- Every local package must include a release manifest, installation/upgrade instructions, compatibility details and regression evidence.
- A release is blocked by any critical functional, RBAC, regression, data-integrity, offline or packaging failure.
