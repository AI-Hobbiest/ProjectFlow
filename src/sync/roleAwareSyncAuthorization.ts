import { projectRoles, workspaceRoles } from '../domain/accessControl'
import type { WorkspaceRole, ProjectRole, UserRole } from '../domain/accessControl'
import type { WorkspaceUser, ProjectAssignment } from '../domain/workspaceUser'
import type { ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import type { SyncChangeEvent } from './syncProtocol'

export interface SyncActorState {
  user: WorkspaceUser
  memberships: readonly ProjectAssignment[]
}

export interface RoleAwareSyncAuthorizationDependencies {
  resolveActorState(actorId: string): Promise<SyncActorState | undefined>
  /**
   * Must enforce the existing module/action permissions for the selected role.
   * This is deliberately required; the policy never defaults to allow.
   */
  authorizeCollectionOperation(
    actor: WorkspaceUser,
    activeRole: UserRole,
    event: SyncChangeEvent,
    projectId: string | undefined,
  ): Promise<boolean>
  now?: () => string
}

function isWorkspaceRole(role: string): role is WorkspaceRole {
  return (workspaceRoles as readonly string[]).includes(role)
}
function isProjectRole(role: string): role is ProjectRole {
  return (projectRoles as readonly string[]).includes(role)
}
function projectIdForEvent(event: SyncChangeEvent): string | undefined {
  if (typeof event.projectId === 'string' && event.projectId.trim()) return event.projectId
  if (event.entity === 'projects') return event.entityId
  const record = event.operation === 'upsert' ? event.record as Record<string, unknown> : undefined
  return typeof record?.projectId === 'string' && record.projectId.trim() ? record.projectId : undefined
}

/**
 * Builds a non-escalating sync authorizer. The active role stamped on the
 * event must still be assigned to that actor. Project roles are valid only
 * on a matching, active membership for the exact record project. Workspace
 * role privileges are never unioned with project-role privileges.
 */
export function createRoleAwareSyncAuthorizer(
  dependencies: RoleAwareSyncAuthorizationDependencies,
): (event: SyncChangeEvent, trustedDevice: ProjectFlowTrustedSyncDevice) => Promise<boolean> {
  if (!dependencies || typeof dependencies.resolveActorState !== 'function'
    || typeof dependencies.authorizeCollectionOperation !== 'function') {
    throw new Error('Role-aware sync requires actor-state lookup and a collection/action authorization policy.')
  }
  return async (event, trustedDevice) => {
    if (!event.actorRole || trustedDevice.deviceId !== event.sourceDeviceId) return false
    const actorState = await dependencies.resolveActorState(event.actorId)
    if (!actorState) return false
    const { user, memberships } = actorState
    if (user.id !== event.actorId || user.status !== 'Active') return false
    const role = event.actorRole as UserRole
    const projectId = projectIdForEvent(event)
    const assignedWorkspaceRoles = user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])

    if (isWorkspaceRole(role)) {
      if (!assignedWorkspaceRoles.includes(role)) return false
      // PMO portfolio access is project-assignment scoped; it never means all
      // projects merely because the workspace role exists.
      if (role === 'PMO') {
        if (!projectId || !memberships.some(item =>
          item.userId === user.id && item.projectId === projectId
          && item.active !== false)) return false
      }
    } else if (isProjectRole(role)) {
      if (!projectId || !memberships.some(item =>
        item.userId === user.id && item.projectId === projectId
        && item.role === role && item.active !== false)) return false
    } else {
      return false
    }

    return dependencies.authorizeCollectionOperation(user, role, event, projectId)
  }
}
