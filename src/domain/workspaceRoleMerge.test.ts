import { describe, expect, it } from 'vitest'
import { mergeWorkspaceRoleAssignments } from './workspaceRoleMerge'

describe('workspace role assignment merging', () => {
  it('preserves every persisted role when the login projection contains only Administrator', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Delivery Partner','Client Partner'] },
      { workspaceRole:'Administrator', workspaceRoles:['Administrator'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','Delivery Partner','Client Partner'],
    })
  })

  it('does not resurrect a role intentionally removed from the persisted profile', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Client Partner'] },
      { workspaceRole:'Administrator', workspaceRoles:['Administrator','Client Partner','Delivery Partner'] },
    )).toEqual({
      workspaceRole:'Administrator',
      workspaceRoles:['Administrator','Client Partner'],
    })
  })

  it('treats an explicitly empty SQLite assignment list as authoritative', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole: null, workspaceRoles: [] },
      { workspaceRole: 'Administrator', workspaceRoles: ['Administrator', 'PMO'] },
    )).toEqual({ workspaceRole: null, workspaceRoles: [] })
  })

  it('selects a still-assigned primary role when the stored primary role was revoked', () => {
    expect(mergeWorkspaceRoleAssignments(
      { workspaceRole: 'Administrator', workspaceRoles: ['PMO', 'Client Partner'] },
      { workspaceRole: 'Administrator', workspaceRoles: ['Administrator', 'PMO', 'Client Partner'] },
    )).toEqual({ workspaceRole: 'PMO', workspaceRoles: ['PMO', 'Client Partner'] })
  })

  it('initialises roles from login only when no persisted profile exists', () => {
    expect(mergeWorkspaceRoleAssignments(undefined, {
      workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'],
    })).toEqual({ workspaceRole:'Client Partner', workspaceRoles:['Client Partner','PMO'] })
  })
})
