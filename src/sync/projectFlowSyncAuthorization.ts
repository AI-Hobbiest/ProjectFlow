import { canAccessProject, canPerform, type AccessContext, type ProjectRole, type WorkspaceRole } from '../domain/accessControl'
import type { ProjectFlowDataStore } from '../data/storageContracts'
import type { WorkspaceUser, ProjectAssignment } from '../domain/workspaceUser'
import type { SyncChangeEvent } from './syncProtocol'
import type { ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import { createRoleAwareSyncAuthorizer } from './roleAwareSyncAuthorization'

type SyncRoleState = { user: WorkspaceUser; memberships: ProjectAssignment[] }

function permissionForEvent(event: SyncChangeEvent): string | undefined {
  if (event.entity === 'projects') return event.operation === 'delete' ? 'project.delete' : 'project.edit'
  if (event.entity === 'lifecycle') return 'project.manageLifecycle'
  if (event.entity === 'milestones') return 'project.edit'
  if (event.entity === 'workItems') return event.operation === 'delete' ? 'workItem.delete' : 'workItem.update'
  if (event.entity === 'risks') return 'risk.manage'
  if (event.entity === 'governance') return 'governance.manage'
  if (event.entity === 'resourceAllocations') return 'resource.assign'
  if (event.entity === 'employees') return 'resource.assign'
  if (event.entity === 'audit') return 'governance.manage'
  return undefined
}

/**
 * ProjectFlow's concrete, fail-closed sync authorization. User directory and
 * membership writes are Administrator-only. Delivery records are checked
 * using the exact workspace/project role stamped on each event.
 */
export function createProjectFlowSyncAuthorizer(store: ProjectFlowDataStore) {
  return createRoleAwareSyncAuthorizer({
    resolveActorState: async (actorId): Promise<SyncRoleState | undefined> => {
      const [user, memberships] = await Promise.all([
        store.users.getById(actorId),
        store.memberships.list(),
      ])
      if (!user) return undefined
      return { user, memberships }
    },
    authorizeCollectionOperation: async (user, role, event, projectId) => {
      if (event.entity === 'users' || event.entity === 'memberships') {
        return role === 'Administrator'
      }
      const workspaceRole = ['Administrator', 'Delivery Partner', 'Client Partner', 'PMO'].includes(role)
        ? role as WorkspaceRole
        : undefined
      const projectRole = ['Project Manager', 'Backup PM', 'Team Member', 'Viewer'].includes(role)
        ? role as ProjectRole
        : undefined
      const access: AccessContext = {
        userId: user.id,
        workspaceRole,
        activeProjectRole: projectRole,
        projectMemberships: await store.memberships.list(),
      }
      if (projectId) {
        if (!canAccessProject(access, projectId)) return false
      } else if (projectRole || role === 'PMO') {
        return false
      }
      const permission = permissionForEvent(event)
      if (!permission) return false
      if (event.operation === 'upsert' && event.entity === 'projects' && role !== 'Administrator') {
        // Workspace portfolio roles may edit visible projects but cannot create a new project via replay.
        const existing = await store.projects.getById(event.entityId)
        if (!existing && role !== 'Delivery Partner' && role !== 'Client Partner') return false
      }
      return canPerform(access, projectId ?? '', permission as never)
    },
  })
}
