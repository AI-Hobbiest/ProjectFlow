# ProjectFlow — Technical Architecture

## Architecture style

A layered, local-first architecture with a replaceable persistence adapter.

- **Presentation:** React components and feature views.
- **Application:** use cases, commands, queries and orchestration.
- **Domain:** entities, value objects, rules and domain services.
- **Infrastructure:** IndexedDB adapter, import/export, and future cloud/sync adapters.

UI components and business logic must not call IndexedDB directly. All persistence flows through repository interfaces.

## Technology direction

- React + TypeScript + Vite
- Tailwind CSS and reusable accessible components
- dnd-kit for drag-and-drop
- Zustand for UI/application state where needed
- Zod for runtime validation
- Dexie.js over IndexedDB for local persistence
- Recharts for analytics
- date-fns for date operations
- Vitest and Playwright for testing

Dependencies should be introduced when their relevant feature is implemented; avoid installing libraries speculatively.

## Persistence boundary

Define domain-oriented repository contracts (for example ProjectRepository, WorkItemRepository, RiskRepository). Phase 1 uses a local IndexedDB implementation. A future cloud adapter must implement the same contracts without leaking provider-specific details into the domain or UI.

## Cloud-readiness foundations

Design for future activation, but do not build an unused distributed system in Phase 1:

- UUID identifiers.
- Explicit schema version and migrations.
- Revision/change metadata at the persistence boundary.
- Soft deletion/tombstone-compatible semantics.
- An outbox/change journal contract that can be activated with sync.
- Conflict detection and explicit resolution; never silently overwrite.
- Idempotent change application.
- No cloud credentials or secrets in browser code.

Actual multi-user authorisation and security must be enforced by a trusted backend when cloud services are introduced. Client-side role checks are not a security boundary.

## Data protection

- Personal project data remains in the browser's local database by default.
- JSON backup/restore is required.
- Exported backups are user-controlled files; warn users that they may contain sensitive information.
- Never commit personal project data, secrets or credentials to Git.

## Hosting and release

The source repository is private. GitHub Pages from a private source repository may not be available under the current account/plan setup. If public app hosting is needed, use a separate public deployment target/repository containing only built assets, with no source maps or personal data. Do not deploy until explicitly approved.

## Quality gates

- TypeScript strict mode.
- Unit tests for domain rules and calculations.
- Repository adapter tests.
- Migration tests.
- End-to-end smoke tests for critical workflows.
- Sample Waterfall, Agile and Hybrid projects must validate the shared model before broad UI expansion.
