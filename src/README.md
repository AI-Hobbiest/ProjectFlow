# Source layout

- `app/` — application bootstrap, routing and shell.
- `components/` — shared presentation components.
- `features/` — feature-specific UI and application flows.
- `domain/` — entities, value objects and domain rules.
- `application/` — use cases and repository contracts.
- `infrastructure/local/` — IndexedDB/Dexie implementation.
- `infrastructure/cloud/` — future cloud adapter boundary.
- `infrastructure/sync/` — future sync contracts and change processing.
- `shared/` — cross-cutting utilities and types.

Add feature code in its owning area; keep persistence out of React components.
