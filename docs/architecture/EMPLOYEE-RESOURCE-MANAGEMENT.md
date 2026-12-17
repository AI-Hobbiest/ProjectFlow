# ProjectFlow Employee and Resource Management

## Management boundaries

ProjectFlow separates four related responsibilities:

1. **Employee Management** maintains the organisation-wide employee master: employee ID, name, work email, department, designation, location, skills, weekly capacity and employment status.
2. **User & Access Management** maintains application user records and their workspace/project permissions. When an employee and application user share the same email address, their records are linked automatically.
3. **Project Management** creates the project foundation and assigns one Project Manager and one Backup PM. The two positions must be held by different active users.
4. **Resource Management** allocates active employees to projects with a role, allocation percentage, date range and status.

## Resource allocation rules

- Allocation percentage must be between 1% and 100%.
- Overlapping, non-completed allocations for the same employee cannot exceed 100%.
- Completed allocations do not consume future capacity.
- Deactivating an employee retains allocation history.
- Current utilisation is calculated from Active allocations whose date range includes today.
- Project Managers and Backup PMs can view and manage allocations only for projects to which they are actively assigned.
- Administrators, Delivery Partners and Client Partners can manage the organisation-wide employee pool and portfolio allocations.

## Project setup

The project create/edit workflow captures Project Manager and Backup PM assignments alongside project definition, sponsor, delivery owner, methodology, dates, priority and status. Saving the project synchronises the two leadership memberships. Replacing or clearing a leadership assignment deactivates the previous assignment rather than deleting its history.

The project register and project profile display the assigned Project Manager and Backup PM.

## Data and security boundary

The employee, user, project, membership and allocation records remain in browser IndexedDB. Employee email matching is a convenience link, not identity verification. The Access Preview selector is not authentication. Client-side role checks are not a security boundary. Central multi-user operation still requires an authenticated identity provider, trusted backend storage and server-side authorization.
