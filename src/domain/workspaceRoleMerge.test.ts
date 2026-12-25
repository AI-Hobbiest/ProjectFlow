import { describe, expect, it } from 'vitest'
import { mergeWorkspaceRoleAssignments } from './workspaceRoleMerge'

describe('workspace role assignment merging', () => {
  it('preserves every role already assigned in SQLite when the login projection contains only Administrator', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Delivery Partner','Client Partner'] },
      { workspaceRole:'Administrator', workspaceRoles:['Administrator'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','Delivery Partner','Client Partner'],
    })
  })

  it('adds genuinely new assignments without duplicating existing roles', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','PMO'] },
      { workspaceRole:'PMO', workspaceRoles:['PMO','Delivery Partner'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','PMO','Delivery Partner'],
    })
  })

  it('initialises role assignments from the login when no persisted profile exists', () => {
    expect(mergeWorkspaceRoleAssignments(undefined, {
      workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'],
    })).toEqual({ workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'] })
  })
})
