# ProjectFlow — Role-Based Access Control

## Scope model

ProjectFlow separates authority, module visibility and project scope:

- **Workspace roles** define portfolio/workspace authority. Administrator, Delivery Partner and Client Partner have workspace-wide project scope; PMO project visibility is limited to projects where the PMO user has an active project assignment.
- **Project roles** define project-level authority and apply only to projects where the user has that exact active membership.
- **Module configuration** controls which workspaces a role can open. It cannot grant write, approval or administration permissions absent from the permission policy.
- **Active role context** selects either a workspace role or a project role at a time. Workspace and project-role grants are not unioned. Switching from DP/CP/PMO/Administrator to PM or Backup PM limits the view and actions to projects mapped to that selected project role.

## Role matrix

| Role | Scope | Project creation | Main responsibilities |
|---|---|---:|---|
| Administrator | Entire workspace | Yes | System administration and all permissions |
| Delivery Partner | All projects | Yes | Delivery oversight, project setup, resource allocation and delivery governance |
| Client Partner | All projects | Yes | Client portfolio oversight, project setup, resource allocation and delivery governance |
| PMO | Mapped active projects only | No | Finance, PMO governance, portfolio reporting and read-only access to enabled delivery modules |
| Project Manager | Assigned projects | No | Full project-level delivery management |
| Backup PM | Explicitly assigned projects only | No | Exactly the same project-level permissions as the Project Manager |
| Team Member | Assigned projects | No | Read project context and update assigned work |
| Viewer | Assigned projects | No | Read-only project visibility |

## Dual-role rule

Any workspace role may coexist with one or more project roles. Examples include a Delivery Partner or Client Partner acting as Project Manager on a specific project, as well as PMO acting as PM. The role switcher offers workspace roles held by the user and project roles held on the selected project. In portfolio context, a project role may be selected when the user has at least one active assignment for it; the resulting project list contains only projects where that exact role is active. Selecting a project role never inherits workspace-wide authority, even for an Administrator.

## Backup PM rule

Backup PM is a project membership role, not a workspace-wide role. The user receives the same project permissions as a Project Manager only for projects with an active Backup PM assignment. The role does not confer access to other projects.

## Permission boundaries

- PMO can access project context only for projects where the user has an active mapping. PMO can read enabled delivery modules but cannot manage delivery execution by virtue of the PMO role. Its Finance and Resource Management permissions remain within mapped project scope.
- Delivery Partner and Client Partner can create projects and manage delivery across the portfolio.
- Project Manager and Backup PM can manage project members, lifecycle, work items, resources, risks, governance, approvals and project reports within their assigned projects.
- Team Member cannot delete work items or manage project setup.
- Viewer has no write permissions.

## Enforcement and current application boundary

The domain policy in `src/domain/accessControl.ts` is the single source of truth for role grants and project-scope checks. UI actions must call this policy rather than infer access from labels or hide buttons alone.

The current application is local-first and does not yet have authenticated multi-user identity. These checks provide consistent application-level policy for the local phase; they are not a security boundary. When multi-user/cloud access is introduced, the same policy must be enforced by a trusted backend and every data operation must validate the authenticated user's workspace role and project membership.


## Workspace directory and assignments

The local-first workspace directory stores user display name, normalized email address, optional workspace role, active/inactive status and timestamps. Project assignments link one directory user to one project and one project role.

- Email addresses are unique in the local workspace directory.
- A user can have one active project role per project; changing the role updates that membership rather than creating a duplicate.
- A project can have at most one active Project Manager and one active Backup PM.
- Team Member and Viewer assignments may be held by multiple users.
- Deactivating a user deactivates all their project assignments.
- Reactivating a user does not automatically reactivate old project assignments; they must be deliberately reassigned.
- User, membership, employee and resource allocation records are included in version 3 JSON backup and restore. Application users are linked to employee profiles by matching normalized work email; this is a convenience relationship and not identity verification.

## Current UI scope

Administration contains application user access and project role assignment. Employee profiles are maintained separately in Resource Management. This is a role-management data-entry foundation only. It does not create login credentials, establish user identity or make the browser database private to each person. The application must not present these local records as authenticated sessions. Individual sign-in, server-side authorization and per-request access enforcement remain prerequisites for production multi-user security.

## Read-only default and access preview

Delivery modules now load records in read-only mode. The toolbar provides an explicit **UPDATE** control; it is enabled only when the selected preview identity has a relevant write permission. Create, edit, delete, status-change and work-item import handlers also check the permission policy and update-mode state. The project selector is scoped to projects accessible to the selected preview identity. Team Members can edit only work items whose owner matches their directory display name or email; they cannot create or delete work items. PMO remains read-only in enabled delivery modules and only within mapped projects.

The selected directory user is labelled **Access preview — not sign-in**. It is a local testing aid only and must never be treated as proof of identity. A person with access to the browser can change the preview identity or inspect/modify IndexedDB. User and role administration also opens read-only and requires its own UPDATE control before local changes.

These UI checks are not a security boundary. Do not use them to claim authenticated access control. Server-side identity and authorization are still required before multi-user production use.

## Project register enforcement

The workspace access-preview selector is available in the application header. When a preview identity is selected, the project register, dashboard and project selector show only projects the identity can access. Delivery Partner, Client Partner and Administrator can create projects; PMO cannot. Project Manager and Backup PM can edit only assigned project records, while archive and project-creation actions remain limited to roles with those explicit permissions. With no preview identity selected, the local workspace remains in read-only browsing mode and project creation is unavailable.

## Employee and resource management

Resource Management maintains the employee master separately from application access. Portfolio-level employee-pool administration is available to Administrator, Delivery Partner and Client Partner. Project Managers and Backup PMs can manage allocations only for their assigned projects. PMO and other project roles do not receive organisation-wide resource-pool access.

Allocations capture employee, project, project assignment, allocation percentage, effective dates and status. Non-completed overlapping allocations for the same employee are validated so their combined allocation cannot exceed 100%. Current utilisation counts Active allocations whose date range includes the current date. Employee deactivation preserves allocation history.

Project create/edit also captures one Project Manager and one Backup PM. Saving leadership assignments deactivates replaced assignments and retains their history. The portfolio register and project profile display the assigned leadership.

## Permission-aware global search

The current edition provides deterministic local text search across projects, work items, lifecycle stages, milestones, risks, governance records, employee records and application users. Search results are filtered by the active role's module visibility, read permission and project scope before display. A Project Manager or Backup PM cannot search records outside projects with that exact active assignment. Project-scoped employee search returns only the employee identity already exposed through an allocation in scope; organisation-wide employee details remain restricted to resource-pool administrators. User records are searchable only in the Administrator's User Management context.

Bot-based, AI-assisted and conversational search are explicitly deferred to a later edition.

## Portfolio selection

Applicable delivery, control and reporting workspaces support an ALL PROJECTS view when more than one project is visible to the active role. This is the aggregate of only those visible projects. It is read-only; selecting an individual project restores its normal role-authorized update behaviour.
