import type { WorkspaceRole } from './accessControl'

/**
 * Merge the authoritative SQLite assignment with the current login projection.
 * A login/session projection may be incomplete; it must never erase an existing
 * workspace role assignment. Only roles in the WorkspaceRole union are kept.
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
  const assigned = new Set<WorkspaceRole>([
    ...(existing?.workspaceRoles ?? (existing?.workspaceRole ? [existing.workspaceRole] : [])),
    ...(login.workspaceRoles ?? (login.workspaceRole ? [login.workspaceRole] : [])),
  ])
  const workspaceRoles = [...assigned]
  const workspaceRole = existing?.workspaceRole ?? login.workspaceRole ?? workspaceRoles[0] ?? null
  return { workspaceRole, workspaceRoles }
}
