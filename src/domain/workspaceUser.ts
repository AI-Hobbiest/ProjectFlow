import type { ProjectMembership, ProjectRole, WorkspaceRole } from './accessControl'

export type WorkspaceUserStatus = 'Active' | 'Inactive'

export interface WorkspaceUser {
  id: string
  displayName: string
  email: string
  employeeId?: string
  workspaceRole: WorkspaceRole | null
  workspaceRoles?: WorkspaceRole[]
  status: WorkspaceUserStatus
  createdAt: string
  updatedAt: string
}

export interface ProjectAssignment extends ProjectMembership {
  id: string
  createdAt: string
  updatedAt: string
}

export type ProjectAssignmentInput = {
  projectId: string
  userId: string
  role: ProjectRole
}


/**
 * Reassigns the named project leadership roles without creating a second active
 * membership when an existing project member is promoted to PM or Backup PM.
 */
export function upsertProjectLeadershipAssignments(
  memberships: readonly ProjectAssignment[],
  projectId: string,
  projectManagerId: string,
  backupProjectManagerId: string,
  now: string,
  createId: () => string = () => crypto.randomUUID(),
): ProjectAssignment[] {
  const next = memberships.map(item => (
    item.projectId === projectId
      && item.active !== false
      && (item.role === 'Project Manager' || item.role === 'Backup PM')
      ? { ...item, active: false, updatedAt: now }
      : { ...item }
  ))

  for (const [userId, role] of [
    [projectManagerId, 'Project Manager'],
    [backupProjectManagerId, 'Backup PM'],
  ] as const) {
    if (!userId) continue

    const userRows = next.filter(item => item.projectId === projectId && item.userId === userId)
    const prior = userRows.find(item => item.active !== false) ?? userRows[0]

    for (const duplicate of userRows) {
      if (duplicate.id !== prior?.id && duplicate.active !== false) {
        const index = next.findIndex(item => item.id === duplicate.id)
        next[index] = { ...duplicate, active: false, updatedAt: now }
      }
    }

    const replacement: ProjectAssignment = prior
      ? { ...prior, role, active: true, updatedAt: now }
      : { id: createId(), projectId, userId, role, active: true, createdAt: now, updatedAt: now }

    if (prior) {
      const index = next.findIndex(item => item.id === prior.id)
      next[index] = replacement
    } else {
      next.push(replacement)
    }
  }

  return next
}
