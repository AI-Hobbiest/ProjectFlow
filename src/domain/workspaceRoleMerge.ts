import type { WorkspaceRole } from './accessControl'

/**
 * SQLite is authoritative for workspace-role assignments once a user profile
 * exists. The login/session projection is used only for first-time bootstrap;
 * it must never add, remove or resurrect assignments on an existing profile.
 */
export function mergeWorkspaceRoleAssignments(
  existing: {
    workspaceRole?: WorkspaceRole | null
    workspaceRoles?: readonly WorkspaceRole[]
  } | undefined,
  login: {
    workspaceRole?: WorkspaceRole | null
    workspaceRoles?: readonly WorkspaceRole[]
  },
): { workspaceRole: WorkspaceRole | null; workspaceRoles: WorkspaceRole[] } {
  if (existing) {
    const assigned = [...new Set<WorkspaceRole>(
      existing.workspaceRoles ?? (existing.workspaceRole ? [existing.workspaceRole] : []),
    )]
    const workspaceRole = existing.workspaceRole && assigned.includes(existing.workspaceRole)
      ? existing.workspaceRole
      : assigned[0] ?? null
    return { workspaceRole, workspaceRoles: assigned }
  }
  const assigned = [...new Set<WorkspaceRole>(
    login.workspaceRoles ?? (login.workspaceRole ? [login.workspaceRole] : []),
  )]
  const workspaceRole = login.workspaceRole && assigned.includes(login.workspaceRole)
    ? login.workspaceRole
    : assigned[0] ?? null
  return { workspaceRole, workspaceRoles: assigned }
}
