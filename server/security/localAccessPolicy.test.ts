import { describe, expect, it } from 'vitest'
import type { ProjectAssignment, WorkspaceUser } from '../../src/domain/workspaceUser'
import { filterAuthorizedCollectionRows, resolveServerAccessContext, RoleNotAssignedError } from './localAccessPolicy'

const user: WorkspaceUser = {
  id: 'u-1', displayName: 'Test User', email: 'test@example.com',
  workspaceRole: null, workspaceRoles: [], status: 'Active',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
const memberships: ProjectAssignment[] = [
  { id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager', active: true, createdAt: '', updatedAt: '' },
  { id: 'm-2', projectId: 'p-2', userId: 'u-2', role: 'Project Manager', active: true, createdAt: '', updatedAt: '' },
]

describe('local API access policy', () => {
  it('rejects a role that is not assigned to the authenticated user', () => {
    expect(() => resolveServerAccessContext(user, memberships, 'Administrator')).toThrow(RoleNotAssignedError)
  })

  it('does not allow preview mode to grant access to another project', () => {
    const visible = filterAuthorizedCollectionRows('projects', [
      { id: 'p-1', name: 'Assigned' }, { id: 'p-2', name: 'Unassigned' },
    ], user, memberships, 'Project Manager')
    expect(visible).toEqual([{ id: 'p-1', name: 'Assigned' }])
  })

  it('filters work items to projects for which the selected role grants read access', () => {
    const visible = filterAuthorizedCollectionRows('workItems', [
      { id: 'w-1', projectId: 'p-1' }, { id: 'w-2', projectId: 'p-2' },
    ], user, memberships, 'Project Manager')
    expect(visible).toEqual([{ id: 'w-1', projectId: 'p-1' }])
  })

  it('allows non-admin users to read only their own user profile', () => {
    const visible = filterAuthorizedCollectionRows('users', [
      { id: 'u-1' }, { id: 'u-2' },
    ], user, memberships, 'Project Manager')
    expect(visible).toEqual([{ id: 'u-1' }])
  })

  it('allows members to see their own assignment but not other project memberships', () => {
    const visible = filterAuthorizedCollectionRows('memberships', [
      { id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager' },
      { id: 'm-2', projectId: 'p-2', userId: 'u-2', role: 'Project Manager' },
    ], user, memberships, 'Project Manager')
    expect(visible).toEqual([{ id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager' }])
  })

  it('grants the administrator workspace-wide visibility only from its stored role', () => {
    const admin = { ...user, workspaceRole: 'Administrator' as const, workspaceRoles: ['Administrator' as const] }
    const visible = filterAuthorizedCollectionRows('projects', [
      { id: 'p-1' }, { id: 'p-2' },
    ], admin, memberships, 'Administrator')
    expect(visible).toHaveLength(2)
  })
})
