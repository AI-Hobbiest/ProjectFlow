import { describe, expect, it } from 'vitest'
import {
  canAccessProject,
  canCreateProjects,
  canPerform,
  getProjectPermissions,
  type AccessContext,
} from './accessControl'

const member = (role: 'Project Manager' | 'Backup PM' | 'Team Member' | 'Viewer'): AccessContext => ({
  userId: 'user-1',
  projectMemberships: [{ userId: 'user-1', projectId: 'project-a', role }],
})

describe('ProjectFlow access policy', () => {
  it('allows Delivery Partner and Client Partner to create projects', () => {
    expect(canCreateProjects('Delivery Partner')).toBe(true)
    expect(canCreateProjects('Client Partner')).toBe(true)
  })

  it('prevents PMO from creating projects while granting finance and PMO access', () => {
    const context: AccessContext = { userId: 'pmo-1', workspaceRole: 'PMO', projectMemberships: [] }
    expect(canCreateProjects('PMO')).toBe(false)
    expect(canAccessProject(context, 'any-project')).toBe(true)
    expect(canPerform(context, 'any-project', 'finance.manage')).toBe(true)
    expect(canPerform(context, 'any-project', 'project.create')).toBe(false)
  })

  it('gives Backup PM exactly the same project permissions as Project Manager', () => {
    const primary = getProjectPermissions(member('Project Manager'), 'project-a')
    const backup = getProjectPermissions(member('Backup PM'), 'project-a')
    expect([...backup].sort()).toEqual([...primary].sort())
  })

  it('limits Backup PM access to projects where the user is assigned', () => {
    const context = member('Backup PM')
    expect(canAccessProject(context, 'project-a')).toBe(true)
    expect(canAccessProject(context, 'project-b')).toBe(false)
    expect(canPerform(context, 'project-b', 'project.edit')).toBe(false)
  })

  it('does not grant project access from an inactive assignment', () => {
    const context: AccessContext = {
      userId: 'user-1',
      projectMemberships: [{ userId: 'user-1', projectId: 'project-a', role: 'Backup PM', active: false }],
    }
    expect(canAccessProject(context, 'project-a')).toBe(false)
  })

  it('keeps Team Member and Viewer permissions narrower than PM permissions', () => {
    expect(canPerform(member('Team Member'), 'project-a', 'workItem.editAssigned')).toBe(true)
    expect(canPerform(member('Team Member'), 'project-a', 'workItem.delete')).toBe(false)
    expect(canPerform(member('Viewer'), 'project-a', 'project.edit')).toBe(false)
  })
})
