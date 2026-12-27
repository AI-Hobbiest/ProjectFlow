export const workspaceRoles = [
  'Administrator',
  'Delivery Partner',
  'Client Partner',
  'PMO',
] as const

export const projectRoles = [
  'Project Manager',
  'Backup PM',
  'Team Member',
  'Business Analyst',
  'Developer',
  'Tester',
  'Viewer',
] as const

export type WorkspaceRole = (typeof workspaceRoles)[number]
export type ProjectRole = (typeof projectRoles)[number]
export type UserRole = WorkspaceRole | ProjectRole

export const permissions = [
  'workspace.admin',
  'project.read',
  'project.create',
  'project.edit',
  'project.archive',
  'project.manageMembers',
  'project.manageLifecycle',
  'workItem.read',
  'workItem.create',
  'workItem.edit',
  'workItem.delete',
  'workItem.editAssigned',
  'resource.read',
  'resource.assign',
  'risk.read',
  'risk.manage',
  'governance.read',
  'governance.manage',
  'approval.review',
  'finance.read',
  'finance.manage',
  'pmo.manage',
  'reports.read',
] as const

export type Permission = (typeof permissions)[number]

export interface ProjectMembership {
  projectId: string
  userId: string
  role: ProjectRole
  active?: boolean
}

export interface AccessContext {
  userId: string
  workspaceRole?: WorkspaceRole
  activeProjectRole?: ProjectRole
  previewAllProjects?: boolean
  projectMemberships: readonly ProjectMembership[]
}

const allPermissions = new Set<Permission>(permissions)

const grants: Record<UserRole, readonly Permission[]> = {
  Administrator: permissions,
  'Delivery Partner': [
    'project.read', 'project.create', 'project.edit', 'project.archive',
    'project.manageMembers', 'project.manageLifecycle',
    'workItem.read', 'workItem.create', 'workItem.edit', 'workItem.delete',
    'resource.read', 'resource.assign', 'risk.read', 'risk.manage',
    'governance.read', 'governance.manage', 'approval.review', 'finance.read', 'finance.manage', 'reports.read',
  ],
  'Client Partner': [
    'project.read', 'project.create', 'project.edit', 'project.archive',
    'project.manageMembers', 'project.manageLifecycle',
    'workItem.read', 'workItem.create', 'workItem.edit', 'workItem.delete',
    'resource.read', 'resource.assign', 'risk.read', 'risk.manage',
    'governance.read', 'governance.manage', 'approval.review', 'finance.read', 'finance.manage', 'reports.read',
  ],
  PMO: [
    'project.read', 'workItem.read', 'risk.read', 'governance.read', 'reports.read',
    'finance.read', 'finance.manage', 'resource.read', 'resource.assign',
  ],
  'Project Manager': [
    'project.read', 'project.edit', 'project.manageMembers', 'project.manageLifecycle',
    'workItem.read', 'workItem.create', 'workItem.edit', 'workItem.delete',
    'resource.read', 'resource.assign', 'risk.read', 'risk.manage',
    'governance.read', 'governance.manage', 'approval.review', 'finance.read', 'finance.manage', 'reports.read',
  ],
  'Backup PM': [
    'project.read', 'project.edit', 'project.manageMembers', 'project.manageLifecycle',
    'workItem.read', 'workItem.create', 'workItem.edit', 'workItem.delete',
    'resource.read', 'resource.assign', 'risk.read', 'risk.manage',
    'governance.read', 'governance.manage', 'approval.review', 'finance.read', 'finance.manage', 'reports.read',
  ],
  'Team Member': [
    'project.read', 'workItem.read', 'workItem.editAssigned', 'resource.read',
  ],
  'Business Analyst': [
    'project.read', 'workItem.read', 'workItem.create', 'workItem.editAssigned', 'resource.read', 'risk.read', 'governance.read', 'reports.read',
  ],
  Developer: [
    'project.read', 'workItem.read', 'workItem.editAssigned', 'resource.read',
  ],
  Tester: [
    'project.read', 'workItem.read', 'workItem.editAssigned', 'resource.read',
  ],
  Viewer: ['project.read', 'workItem.read', 'risk.read', 'governance.read', 'reports.read'],
}

export function roleCanReadModule(role: UserRole, module: string): boolean {
  const permissionByModule: Record<string, Permission> = {
    'Executive Dashboard': 'project.read',
    'My Delivery Cockpit': 'project.read',
    'Projects & Portfolio': 'project.read',
    'Lifecycle Management': 'project.manageLifecycle',
    'Boards & Work Items': 'workItem.read',
    'Timeline & Planning': 'project.read',
    'Risk Management': 'risk.read',
    'Governance Centre': 'governance.read',
    'Delivery Intelligence': 'reports.read',
    'Project Health': 'project.read',
    'Reports & Analytics': 'reports.read',
    'Finance Management': 'finance.read',
    'Resource Management': 'resource.read',
    'Administration': 'workspace.admin',
  }
  if (role === 'Administrator') return true
  if (role === 'PMO' && module === 'Lifecycle Management') return grants.PMO.includes('project.read')
  if (module === 'Administration' && ['Client Partner', 'Delivery Partner'].includes(role)) return true
  const required = permissionByModule[module]
  return required ? grants[role].includes(required) : false
}

const workspaceWideRoles = new Set<WorkspaceRole>([
  'Administrator', 'Delivery Partner', 'Client Partner',
])

export function hasWorkspaceWideProjectAccess(role?: WorkspaceRole): boolean {
  return role !== undefined && workspaceWideRoles.has(role)
}

export function canCreateProjects(role?: WorkspaceRole): boolean {
  return role === 'Administrator' || role === 'Delivery Partner' || role === 'Client Partner'
}

export function getProjectRole(
  context: AccessContext,
  projectId: string,
): ProjectRole | undefined {
  if (context.previewAllProjects) return context.activeProjectRole
  if (context.activeProjectRole) {
    return context.projectMemberships.some(membership =>
      membership.projectId === projectId
        && membership.userId === context.userId
        && membership.active !== false
        && membership.role === context.activeProjectRole,
    ) ? context.activeProjectRole : undefined
  }
  if (context.workspaceRole && hasWorkspaceWideProjectAccess(context.workspaceRole)) return undefined
  return context.projectMemberships.find(
    membership => membership.projectId === projectId
      && membership.userId === context.userId
      && membership.active !== false,
  )?.role
}

/**
 * Returns only roles actually held by the user. In a project profile, project
 * role choices are restricted to active memberships on that exact project.
 * Workspace roles and project roles remain separate operating contexts.
 */
export function getAvailableRoles(
  assignedWorkspaceRoles: readonly WorkspaceRole[],
  memberships: readonly ProjectMembership[],
  userId: string,
  projectId?: string,
): UserRole[] {
  const assignedProjectRoles = memberships
    .filter(item => item.userId === userId
      && item.active !== false
      && (!projectId || item.projectId === projectId))
    .map(item => item.role)
  return [...new Set<UserRole>([...assignedWorkspaceRoles, ...assignedProjectRoles])]
}

export function canAccessProject(context: AccessContext, projectId: string): boolean {
  if (context.previewAllProjects) return true
  if (!context.activeProjectRole && hasWorkspaceWideProjectAccess(context.workspaceRole)) return true
  return getProjectRole(context, projectId) !== undefined
}

export function getProjectPermissions(
  context: AccessContext,
  projectId: string,
): ReadonlySet<Permission> {
  const result = new Set<Permission>()
  const projectRole = getProjectRole(context, projectId)
  if (context.activeProjectRole) {
    if (projectRole) {
      for (const permission of grants[projectRole]) result.add(permission)
    }
    return result
  }
  if (context.workspaceRole) {
    for (const permission of grants[context.workspaceRole]) result.add(permission)
    return result
  }
  if (projectRole) {
    for (const permission of grants[projectRole]) result.add(permission)
  }
  return result
}

/** Search has the same project and permission boundary as opening the record directly. */
export function canSearchProjectRecord(
  context: AccessContext,
  projectId: string,
  permission: Permission,
  moduleVisible: boolean,
): boolean {
  return moduleVisible && canAccessProject(context, projectId) && canPerform(context, projectId, permission)
}

export function canPerform(
  context: AccessContext,
  projectId: string,
  permission: Permission,
): boolean {
  if (!context.activeProjectRole && context.workspaceRole === 'Administrator') return allPermissions.has(permission)
  return canAccessProject(context, projectId)
    && getProjectPermissions(context, projectId).has(permission)
}

/**
 * Project Manager and Backup PM are unique named positions per project.
 * Team Member and Viewer can have multiple active assignments.
 */
export function validateProjectRoleAssignment(
  projectId: string,
  userId: string,
  role: ProjectRole,
  memberships: readonly ProjectMembership[],
): string | null {
  if (role !== 'Project Manager' && role !== 'Backup PM') return null

  const conflictingAssignment = memberships.find(membership =>
    membership.projectId === projectId
      && membership.userId !== userId
      && membership.active !== false
      && membership.role === role,
  )

  if (conflictingAssignment) {
    return `This project already has an active ${role} assigned.`
  }

  return null
}
