import { describe, expect, it } from 'vitest'
import type { ProjectAssignment, WorkspaceUser } from '../../src/domain/workspaceUser'
import {
  assertLocalOwnerCanBeManaged,
  filterAuthorizedCollectionRows,
  resolveServerAccessContext,
  RoleNotAssignedError,
  validateLocalWorkspaceRoles,
} from './localAccessPolicy'

const OWNER_ID = 'owner-1'
const user: WorkspaceUser = {
  id: 'u-1', displayName: 'Test User', email: 'test@example.com',
  workspaceRole: null, workspaceRoles: [], status: 'Active',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}
const memberships: ProjectAssignment[] = [
  { id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager', active: true, createdAt: '', updatedAt: '' },
  { id: 'm-2', projectId: 'p-2', userId: 'u-2', role: 'Project Manager', active: true, createdAt: '', updatedAt: '' },
]

describe('local API owner and access policy', () => {
  it('rejects Administrator role selection for a non-owner account', () => {
    expect(() => resolveServerAccessContext(user, memberships, OWNER_ID, 'Administrator')).toThrow(RoleNotAssignedError)
  })

  it('detects an Administrator hidden in the legacy singular workspaceRole field', () => {
    const legacyAdmin: WorkspaceUser = { ...user, workspaceRole: 'Administrator', workspaceRoles: [] }
    expect(() => resolveServerAccessContext(legacyAdmin, memberships, OWNER_ID)).toThrow(/reserved/)
  })

  it('rejects any attempt to assign Administrator to another local user', () => {
    expect(() => validateLocalWorkspaceRoles('u-2', ['Administrator'], OWNER_ID)).toThrow(/reserved/)
    expect(() => validateLocalWorkspaceRoles('u-2', ['PMO', 'Administrator'], OWNER_ID)).toThrow(/reserved/)
  })

  it('keeps the Owner as the sole, immutable Administrator', () => {
    const owner: WorkspaceUser = {
      ...user, id: OWNER_ID, workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
    }
    const context = resolveServerAccessContext(owner, memberships, OWNER_ID)
    expect(context.workspaceRole).toBe('Administrator')
    expect(() => validateLocalWorkspaceRoles(OWNER_ID, [], OWNER_ID)).toThrow(/must retain/)
    expect(() => assertLocalOwnerCanBeManaged(OWNER_ID, OWNER_ID)).toThrow(/cannot be deactivated/)
  })

  it('does not allow preview mode to grant access to another project', () => {
    const visible = filterAuthorizedCollectionRows('projects', [
      { id: 'p-1', name: 'Assigned' }, { id: 'p-2', name: 'Unassigned' },
    ], user, memberships, OWNER_ID, 'Project Manager')
    expect(visible).toEqual([{ id: 'p-1', name: 'Assigned' }])
  })

  it('filters work items to projects for which the selected role grants read access', () => {
    const visible = filterAuthorizedCollectionRows('workItems', [
      { id: 'w-1', projectId: 'p-1' }, { id: 'w-2', projectId: 'p-2' },
    ], user, memberships, OWNER_ID, 'Project Manager')
    expect(visible).toEqual([{ id: 'w-1', projectId: 'p-1' }])
  })

  it('allows non-owner users to read only their own user profile', () => {
    const visible = filterAuthorizedCollectionRows('users', [
      { id: 'u-1' }, { id: OWNER_ID },
    ], user, memberships, OWNER_ID, 'Project Manager')
    expect(visible).toEqual([{ id: 'u-1' }])
  })

  it('allows members to see their own assignment but not other project memberships', () => {
    const visible = filterAuthorizedCollectionRows('memberships', [
      { id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager' },
      { id: 'm-2', projectId: 'p-2', userId: 'u-2', role: 'Project Manager' },
    ], user, memberships, OWNER_ID, 'Project Manager')
    expect(visible).toEqual([{ id: 'm-1', projectId: 'p-1', userId: 'u-1', role: 'Project Manager' }])
  })

  it('grants workspace-wide visibility only to the provisioned Owner identity', () => {
    const owner: WorkspaceUser = {
      ...user, id: OWNER_ID, workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
    }
    const visible = filterAuthorizedCollectionRows('projects', [
      { id: 'p-1' }, { id: 'p-2' },
    ], owner, memberships, OWNER_ID, 'Administrator')
    expect(visible).toHaveLength(2)
  })

  it('rejects a non-owner account that already contains Administrator in its stored roles', () => {
    const forged: WorkspaceUser = {
      ...user, workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
    }
    expect(() => resolveServerAccessContext(forged, memberships, OWNER_ID)).toThrow(/reserved/)
  })
})
