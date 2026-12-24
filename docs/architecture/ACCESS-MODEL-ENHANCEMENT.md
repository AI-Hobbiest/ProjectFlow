# ProjectFlow Access Model and Workspace Experience Enhancement

## Purpose

Evolve the current role and module access implementation without replacing the existing RBAC model, changing user assignments, or migrating business records. The enhancement coordinates access context, navigation, search, portfolio filtering, page structure and resource allocation.

## Governing model

- **Role = authority.** The active role determines permitted actions. PMO receives read-only authority in explicitly enabled delivery modules; its existing Finance and Resource Management authority remains unchanged. Project Manager and Backup PM retain their existing project-management authority.
- **Module configuration = visibility.** Role/module configuration determines which workspaces are exposed. It must not grant an action that the role's permission policy does not grant.
- **Assignment = project scope.** Project roles are effective only for active memberships on the selected project. A project-role context must never grant access to another project.
- **Role context = operating capacity.** A user may hold a workspace role and one or more project roles. The role switcher must show only roles valid for the current project context, and changing context must not mutate assignments.

## Role and permission behaviour

1. Administrator, Delivery Partner and Client Partner retain their current workspace-wide project authority.
2. PMO retains portfolio-wide read visibility and its existing Finance and Resource Management permissions. PMO delivery-module access is configurable and read-only: enabling visibility must not grant create, edit, delete, approval or administration permissions.
3. Project Manager and Backup PM retain equivalent project-level permissions, each limited to projects with that user's active assignment.
4. When a user has both a workspace role and a project role, the selected role is an explicit operating context. Permissions are evaluated for that context, not accidentally unioned in a way that elevates authority.
5. Role switching is project-aware. A project role is offered only when the user has that active role assignment on the selected project. If no project is selected, only valid workspace roles are offered.
6. The UI is not an authorization boundary. Existing application permission checks must remain authoritative; any future authenticated runtime must enforce the same policy server-side.

## Navigation and page composition

- Group administration functions under Administration submenus: User Management, Role & Module Management and Workspace Settings.
- Group Resource Management functions under Employee Directory, Project Allocations and Capacity Planning.
- Preserve existing module entry points and deep links while introducing the hierarchy.
- Standardise page composition into overview, key metrics, working area, registers/detail views and administration/configuration sections. This is a structural layout system, not a theme-only refresh.

## Global search

Search projects, work items, risks, milestones, governance records, employees and users. Every result must be filtered using the active role and project scope before it is displayed. Opening a result must navigate to its owning module and selected record. Search must not become an alternate route around module visibility or project scope.

## Portfolio filter

Add a shared ALL PROJECTS option to applicable portfolio-level workspaces. It means all projects visible to the current access context, never all records in the database. Individual project selection filters the same workspace. Modules that are inherently single-project remain single-project.

## Resource allocation

Extend the existing allocation model; do not create a duplicate mapping table. Support multiple concurrent project allocations per employee, allocation percentage, start/end dates and capacity visibility. Validate peak overlapping allocation across the proposed date range, excluding the record being edited. Preserve completed allocation history. Reject invalid dates, non-positive allocation and overlapping totals above 100%.

## Delivery milestones

### M1 — Access foundation
- Separate module visibility from action authority.
- Add PMO read-only delivery permissions for configurable modules.
- Make role switching project-aware and preserve workspace/project role distinctions.
- Add tests for PMO read-only access, PMO/PM dual-role switching, inactive assignments, cross-project isolation and non-escalation.

### M2 — Navigation and page structure
- Add Administration and Resource Management submenus.
- Apply shared page-section structure without changing module business logic.
- Regression-test responsive navigation and direct navigation.

### M3 — Permission-aware global search
- Index the required record types.
- Filter results before display and validate navigation targets.
- Test hidden-module and cross-project leakage.

### M4 — Portfolio-wide project selector
- Add ALL PROJECTS only to applicable modules.
- Reuse the same permission-filtered project set used by the project selector.
- Test PMO, Administrator, CP, DP and project-role scopes.

### M5 — Resource allocation extension
- Extend existing allocation validation and capacity views.
- Preserve existing allocation IDs and history; no destructive migration.
- Test date boundaries, concurrent assignments, edits, completed allocations and over-allocation.

## Release safeguards

- Work on this feature branch from the current production main.
- Do not merge, deploy GitHub Pages, or modify production data as part of branch implementation.
- Keep existing storage contracts and hosted Dexie path unchanged.
- Add regression tests with each milestone and require unit tests, typecheck and production build to pass before review.
- Do not alter existing user, membership, employee or allocation assignments merely to fit the new model.
