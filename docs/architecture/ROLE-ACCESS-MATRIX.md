# ProjectFlow — Role-Based Access Control

## Scope model

ProjectFlow uses two permission scopes:

- **Workspace roles** apply across the portfolio.
- **Project roles** apply only to projects where the user has an active membership.

A user's effective project permissions are the union of their workspace-role grants and their active membership role for the requested project.

## Role matrix

| Role | Scope | Project creation | Main responsibilities |
|---|---|---:|---|
| Administrator | Entire workspace | Yes | System administration and all permissions |
| Delivery Partner | All projects | Yes | Delivery oversight, project setup, resource allocation and delivery governance |
| Client Partner | All projects | Yes | Client portfolio oversight, project setup, resource allocation and delivery governance |
| PMO | All projects | No | Finance, PMO governance, portfolio reporting and oversight |
| Project Manager | Assigned projects | No | Full project-level delivery management |
| Backup PM | Explicitly assigned projects only | No | Exactly the same project-level permissions as the Project Manager |
| Team Member | Assigned projects | No | Read project context and update assigned work |
| Viewer | Assigned projects | No | Read-only project visibility |

## Backup PM rule

Backup PM is a project membership role, not a workspace-wide role. The user receives the same project permissions as a Project Manager only for projects with an active Backup PM assignment. The role does not confer access to other projects.

## Permission boundaries

- PMO can access portfolio-wide project context and finance/PMO functions, but cannot create projects or manage delivery execution by virtue of the PMO role.
- Delivery Partner and Client Partner can create projects and manage delivery across the portfolio.
- Project Manager and Backup PM can manage project members, lifecycle, work items, resources, risks, governance, approvals and project reports within their assigned projects.
- Team Member cannot delete work items or manage project setup.
- Viewer has no write permissions.

## Enforcement and current application boundary

The domain policy in `src/domain/accessControl.ts` is the single source of truth for role grants and project-scope checks. UI actions must call this policy rather than infer access from labels or hide buttons alone.

The current application is local-first and does not yet have authenticated multi-user identity. These checks provide consistent application-level policy for the local phase; they are not a security boundary. When multi-user/cloud access is introduced, the same policy must be enforced by a trusted backend and every data operation must validate the authenticated user's workspace role and project membership.
