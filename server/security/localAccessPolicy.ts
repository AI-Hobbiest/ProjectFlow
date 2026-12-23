import {
  canPerform,
  type AccessContext,
  type Permission,
  type ProjectMembership,
  type ProjectRole,
  type UserRole,
  type WorkspaceRole,
  projectRoles,
  workspaceRoles,
} from '../../src/domain/accessControl'
import type { ProjectFlowCollectionName } from '../../src/data/storageContracts'
import type { WorkspaceUser, ProjectAssignment } from '../../src/domain/workspaceUser'

export class RoleNotAssignedError extends Error {
  constructor(message = 'The selected role is not assigned to this account.') {
    super(message)
    this.name = 'RoleNotAssignedError'
  }
}

export function getStoredWorkspaceRoles(user: WorkspaceUser): WorkspaceRole[] {
  const roles = new Set<WorkspaceRole>(user.workspaceRoles ?? [])
  if (user.workspaceRole) roles.add(user.workspaceRole)
  return [...roles]
}

/**
 * Local Administrator is a singleton capability reserved for the immutable
 * Owner principal. Nobody can assign, remove, deactivate or transfer it via
 * normal local account-management operations.
 */
export function validateLocalWorkspaceRoles(
  targetUserId: string,
  requestedRoles: readonly WorkspaceRole[],
  ownerUserId: string,
): void {
  const hasAdministrator = requestedRoles.includes('Administrator')
  if (targetUserId === ownerUserId) {
    if (requestedRoles.length !== 1 || !hasAdministrator) {
      throw new RoleNotAssignedError('The ProjectFlow Owner must retain the sole Administrator role.')
    }
    return
  }
  if (hasAdministrator) {
    throw new RoleNotAssignedError('Administrator is reserved for the single ProjectFlow Owner.')
  }
}

export function assertLocalOwnerCanBeManaged(
  targetUserId: string,
  ownerUserId: string,
): void {
  if (targetUserId === ownerUserId) {
    throw new RoleNotAssignedError('The ProjectFlow Owner cannot be deactivated, deleted or transferred through user management.')
  }
}

export function resolveServerAccessContext(
  user: WorkspaceUser,
  assignments: readonly ProjectAssignment[],
  ownerUserId: string,
  requestedRole?: string,
): AccessContext {
  const assignedWorkspaceRoles = getStoredWorkspaceRoles(user)
  validateLocalWorkspaceRoles(user.id, assignedWorkspaceRoles, ownerUserId)
  if (user.status !== 'Active') throw new RoleNotAssignedError('This local account is inactive.')

  const assignedProjectRoles = assignments
    .filter(item => item.userId === user.id && item.active !== false)
    .map(item => item.role)
  const availableRoles = [...new Set<UserRole>([...assignedWorkspaceRoles, ...assignedProjectRoles])]
  const selected = requestedRole || (user.id === ownerUserId ? 'Administrator' : availableRoles[0])
  if (!selected || !availableRoles.includes(selected as UserRole)) throw new RoleNotAssignedError()

  const isWorkspaceRole = (workspaceRoles as readonly string[]).includes(selected)
  const isProjectRole = (projectRoles as readonly string[]).includes(selected)
  if (!isWorkspaceRole && !isProjectRole) throw new RoleNotAssignedError()

  const projectMemberships: ProjectMembership[] = assignments
    .filter(item => item.active !== false)
    .map(item => ({
      projectId: item.projectId,
      userId: item.userId,
      role: item.role as ProjectRole,
      active: item.active,
    }))

  return {
    userId: user.id,
    workspaceRole: isWorkspaceRole ? selected as WorkspaceRole : undefined,
    activeProjectRole: isProjectRole ? selected as ProjectRole : undefined,
    // Preview mode is deliberately never populated from client input.
    previewAllProjects: false,
    projectMemberships,
  }
}

const collectionPermission: Record<ProjectFlowCollectionName, Permission> = {
  projects: 'project.read',
  lifecycle: 'project.read',
  milestones: 'project.read',
  workItems: 'workItem.read',
  risks: 'risk.read',
  governance: 'governance.read',
  audit: 'project.read',
  users: 'workspace.admin',
  memberships: 'project.read',
  employees: 'resource.read',
  resourceAllocations: 'resource.read',
}

function rowObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

export function filterAuthorizedCollectionRows<K extends ProjectFlowCollectionName>(
  collection: K,
  rows: readonly unknown[],
  user: WorkspaceUser,
  assignments: readonly ProjectAssignment[],
  ownerUserId: string,
  requestedRole?: string,
): unknown[] {
  const context = resolveServerAccessContext(user, assignments, ownerUserId, requestedRole)

  if (collection === 'users') {
    if (user.id === ownerUserId) return [...rows]
    return rows.filter(row => rowObject(row).id === user.id)
  }

  if (collection === 'memberships') {
    return rows.filter(row => {
      const item = rowObject(row)
      if (item.userId === user.id) return true
      const projectId = typeof item.projectId === 'string' ? item.projectId : ''
      return Boolean(projectId) && canPerform(context, projectId, 'project.manageMembers')
    })
  }

  if (collection === 'employees') {
    return canPerform(context, '__workspace__', 'resource.read') ? [...rows] : []
  }

  const permission = collectionPermission[collection]
  return rows.filter(row => {
    const item = rowObject(row)
    const projectId = collection === 'projects'
      ? (typeof item.id === 'string' ? item.id : '')
      : (typeof item.projectId === 'string' ? item.projectId : '')

    if (!projectId) {
      // Unscoped audit records are visible only to the immutable Owner.
      return collection === 'audit' && user.id === ownerUserId
    }
    return canPerform(context, projectId, permission)
  })
}
