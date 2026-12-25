import { describe, expect, it } from 'vitest'
import { mergeWorkspaceRoleAssignments } from './workspaceRoleMerge'

describe('workspace role assignment merging', () => {
  it('preserves all SQLite assignments when the login projection contains only Administrator', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Delivery Partner','Client Partner'] },
      { workspaceRole:'Administrator', workspaceRoles:['Administrator'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','Delivery Partner','Client Partner'],
    })
  })

  it('does not resurrect a role intentionally removed from the SQLite profile', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Client Partner'] },
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Client Partner','Delivery Partner'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','Client Partner'],
    })
  })

  it('initialises assignments from the login projection only when no SQLite profile exists', () => {
    expect(mergeWorkspaceRoleAssignments(undefined, {
      workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'],
    })).toEqual({ workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'] })
  })
})
