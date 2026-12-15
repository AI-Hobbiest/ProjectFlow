# ProjectFlow

**ProjectFlow** is a personal-first Delivery Management System designed around three differentiators:

1. **Delivery Intelligence** — explainable project health, exposure and recovery insights.
2. **Hybrid-native execution** — Waterfall, Agile and Hybrid delivery using one shared project and work-item model.
3. **Governance automation** — configurable lifecycle gates, approvals, decisions, change control and audit history.

## Product principles

- Local-first for the first release; cloud-ready by architecture.
- One common domain model across methodologies.
- Drag-and-drop as a first-class interaction in suitable views.
- Configurable lifecycle phases and workflow statuses; no hardcoded process assumptions.
- No personal project data, credentials or secrets committed to this repository.
- No deployment until the release has been tested and explicitly approved.

## Initial technology direction

React, TypeScript, Vite, Tailwind CSS, dnd-kit, Zustand, Zod, Dexie/IndexedDB, Recharts, Vitest and Playwright.

## Development

The application scaffold is being established. Setup and run instructions will be added with the application foundation.

## Repository workflow

- `main` contains the stable baseline.
- Use short-lived feature branches for material changes.
- Validate changes before merging.
- Deployment is a separate, approval-controlled step.

See `docs/` for the product blueprint, architecture and data design.
