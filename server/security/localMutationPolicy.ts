import { canPerform, type AccessContext, type Permission } from '../../src/domain/accessControl'
import type { ProjectFlowCollectionName } from '../../src/data/storageContracts'
import { projectRoles, workspaceRoles, type ProjectRole, type WorkspaceRole } from '../../src/domain/accessControl'
import type { WorkspaceUser } from '../../src/domain/workspaceUser'
import { assertLocalOwnerCanBeManaged, RoleNotAssignedError, validateLocalWorkspaceRoles } from './localAccessPolicy'

export type LocalMutationAction = 'insert' | 'upsert' | 'update' | 'remove'

export interface LocalMutationAuthorizationInput {
  collection: ProjectFlowCollectionName
  action: LocalMutationAction
  record?: unknown
  existing?: unknown
  user: WorkspaceUser
  ownerUserId: string
  context: AccessContext
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function projectIdFor(collection: ProjectFlowCollectionName, value: unknown): string {
  const row = object(value)
  const id = collection === 'projects' ? row.id : row.projectId
  return typeof id === 'string' ? id.trim() : ''
}

function requestedWorkspaceRoles(record: Record<string,unknown>): WorkspaceRole[] {
  if (Array.isArray(record.workspaceRoles)) {
    const values=record.workspaceRoles
    if (values.some(value => typeof value !== 'string' || !(workspaceRoles as readonly string[]).includes(value))) {
      throw new RoleNotAssignedError('The requested workspace role list contains an unsupported role.')
    }
    const roles=values as WorkspaceRole[]
    const primary=roles[0] ?? null
    if (record.workspaceRole !== primary) {
      throw new RoleNotAssignedError('The primary workspaceRole must match the first workspaceRoles entry.')
    }
    if (new Set(roles).size !== roles.length) {
      throw new RoleNotAssignedError('A workspace role cannot be assigned more than once.')
    }
    return roles
  }
  if (record.workspaceRole === null || record.workspaceRole === undefined) return []
  if (typeof record.workspaceRole !== 'string' || !(workspaceRoles as readonly string[]).includes(record.workspaceRole)) {
    throw new RoleNotAssignedError('The requested workspace role is unsupported.')
  }
  return [record.workspaceRole as WorkspaceRole]
}

function requirePermission(context: AccessContext, projectId: string, permission: Permission): void {
  if (!projectId || !canPerform(context, projectId, permission)) {
    throw new RoleNotAssignedError('The active role does not permit this change in the selected project.')
  }
}

/** Server-side write authorization. Client-side UPDATE controls are never trusted. */
export function authorizeLocalCollectionMutation(input: LocalMutationAuthorizationInput): void {
  const { collection, action, record, existing, user, ownerUserId, context } = input
  const next = object(record)
  const current = object(existing)
  const creating = action === 'insert' || ((action === 'upsert') && !existing)
  const deleting = action === 'remove'
  const candidate = deleting ? current : (record ?? existing)
  const projectId = projectIdFor(collection, candidate)

  if (collection === 'users') {
    const target = deleting ? current : (record ?? existing)
    const targetId = String(object(target).id ?? '')
    if (!targetId) throw new RoleNotAssignedError('A workspace user ID is required.')
    if (deleting) throw new RoleNotAssignedError('User records cannot be hard-deleted. Deactivate the account instead.')
    const roles = requestedWorkspaceRoles(next)
    if (targetId === ownerUserId) {
      if (action === 'insert' || (action === 'upsert' && !existing)) {
        throw new RoleNotAssignedError('The ProjectFlow Owner already exists.')
      }
      validateLocalWorkspaceRoles(targetId, roles, ownerUserId)
      if (next.status !== 'Active') throw new RoleNotAssignedError('The ProjectFlow Owner cannot be deactivated.')
      return
    }
    if (context.workspaceRole !== 'Administrator' || context.activeProjectRole) {
      const previousRoles = requestedWorkspaceRoles(current)
      const sameRoles = [...roles].sort().join('|') === [...previousRoles].sort().join('|')
      if (targetId !== user.id || !existing || !sameRoles || next.status !== current.status) {
        throw new RoleNotAssignedError('This role can update only its own basic profile; workspace roles and account status are controlled by the Owner.')
      }
      return
    }
    assertLocalOwnerCanBeManaged(targetId, ownerUserId)
    validateLocalWorkspaceRoles(targetId, roles as never[], ownerUserId)
    return
  }

  if (collection === 'memberships') {
    const membership = deleting ? current : (record ?? existing) as Record<string,unknown>
    const membershipProjectId = String(membership.projectId ?? '').trim()
    const membershipUserId = String(membership.userId ?? '').trim()
    if (!membershipProjectId || !membershipUserId) {
      throw new RoleNotAssignedError('A project membership requires a project ID and user ID.')
    }
    if (!deleting && (typeof membership.role !== 'string'
      || !(projectRoles as readonly string[]).includes(membership.role))) {
      throw new RoleNotAssignedError('A project membership must use a defined project role; workspace roles cannot be assigned here.')
    }
    requirePermission(context, membershipProjectId, 'project.manageMembers')
    return
  }

  if (collection === 'projects') {
    if (creating) requirePermission(context, '__workspace__', 'project.create')
    else if (deleting) requirePermission(context, projectId, 'project.archive')
    else requirePermission(context, projectId, 'project.edit')
    if (deleting) throw new RoleNotAssignedError('Projects must be archived, not hard-deleted.')
    return
  }

  if (collection === 'employees') {
    requirePermission(context, '__workspace__', 'resource.assign')
    return
  }

  if (collection === 'resourceAllocations') {
    const allocationProjectId = projectIdFor(collection, deleting ? existing : record ?? existing)
    requirePermission(context, allocationProjectId, 'resource.assign')
    return
  }

  if (collection === 'audit') {
    const auditType = String(next.type ?? current.type ?? '')
    if (auditType === 'role-module-config') {
      if (context.workspaceRole !== 'Administrator' || context.activeProjectRole) {
        throw new RoleNotAssignedError('Only the ProjectFlow Owner can change role and module visibility.')
      }
      if (deleting) throw new RoleNotAssignedError('Role and module configuration audit records cannot be deleted.')
      return
    }
    if (action === 'update' || deleting) {
      throw new RoleNotAssignedError('Audit history is append-only and cannot be edited or deleted.')
    }
    requirePermission(context, projectId, 'project.read')
    return
  }

  const permission: Permission = collection === 'lifecycle'
    ? 'project.manageLifecycle'
    : collection === 'milestones' ? 'project.edit'
    : collection === 'workItems'
      ? deleting ? 'workItem.delete' : creating ? 'workItem.create' : 'workItem.edit'
      : collection === 'risks' ? 'risk.manage'
      : collection === 'governance' ? 'governance.manage'
      : 'project.edit'

  try {
    requirePermission(context, deleting ? projectIdFor(collection, existing) : projectId, permission)
  } catch (error) {
    if (collection !== 'workItems' || deleting || creating || !(error instanceof RoleNotAssignedError)) throw error
    const currentOwner = String(current.owner ?? '').trim()
    const canEditAssigned = canPerform(context, projectId, 'workItem.editAssigned')
      && currentOwner.length > 0
      && currentOwner === user.displayName.trim()
    if (!canEditAssigned) throw error
  }

  if (collection === 'workItems' && !creating && !deleting
    && !canPerform(context, projectId, 'workItem.edit')
    && !(canPerform(context, projectId, 'workItem.editAssigned')
      && String(current.owner ?? '').trim() === user.displayName.trim())) {
    throw new RoleNotAssignedError('The active role may edit only work items assigned to this user.')
  }
}
