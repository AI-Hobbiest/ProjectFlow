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
