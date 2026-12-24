import { describe, expect, it } from 'vitest'
import {
  canAccessProject,
  getAvailableRoles,
  canCreateProjects,
  canPerform,
  canSearchProjectRecord,
  roleCanReadModule,
  getProjectPermissions,
  validateProjectRoleAssignment,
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

  it('does not allow module visibility to exceed the role read permissions', () => {
    expect(roleCanReadModule('PMO', 'Finance Management')).toBe(true)
    expect(roleCanReadModule('PMO', 'Resource Management')).toBe(true)
    expect(roleCanReadModule('PMO', 'Governance Centre')).toBe(true)
    expect(roleCanReadModule('Team Member', 'Boards & Work Items')).toBe(true)
    expect(roleCanReadModule('Team Member', 'Risk Management')).toBe(false)
    expect(roleCanReadModule('Administrator', 'Finance Management')).toBe(true)
  })

  it('grants workspace-wide project visibility only to Administrator, CP and DP', () => {
    for (const workspaceRole of ['Administrator', 'Client Partner', 'Delivery Partner'] as const) {
      const context: AccessContext = { userId: 'wide-user', workspaceRole, projectMemberships: [] }
      expect(canAccessProject(context, 'project-a')).toBe(true)
      expect(canAccessProject(context, 'project-b')).toBe(true)
    }
    const pmo: AccessContext = { userId: 'pmo-user', workspaceRole: 'PMO', projectMemberships: [] }
    expect(canAccessProject(pmo, 'project-a')).toBe(false)
  })

  it('gives PMO mapped-project read access while keeping delivery actions read-only', () => {
    const context: AccessContext = { userId: 'pmo-1', workspaceRole: 'PMO', projectMemberships: [{ userId: 'pmo-1', projectId: 'mapped-project', role: 'Team Member' }] }
    expect(canCreateProjects('PMO')).toBe(false)
    expect(canAccessProject(context, 'mapped-project')).toBe(true)
    expect(canAccessProject(context, 'unmapped-project')).toBe(false)
    expect(canPerform(context, 'mapped-project', 'finance.manage')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'resource.read')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'resource.assign')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'workItem.read')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'risk.read')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'governance.read')).toBe(true)
    expect(canPerform(context, 'mapped-project', 'workItem.create')).toBe(false)
    expect(canPerform(context, 'mapped-project', 'risk.manage')).toBe(false)
    expect(canPerform(context, 'mapped-project', 'governance.manage')).toBe(false)
    expect(canPerform(context, 'mapped-project', 'approval.review')).toBe(false)
    expect(canPerform(context, 'mapped-project', 'project.create')).toBe(false)
  })

  it('gives Backup PM exactly the same project permissions as Project Manager', () => {
    const primary = getProjectPermissions(member('Project Manager'), 'project-a')
    const backup = getProjectPermissions(member('Backup PM'), 'project-a')
    expect([...backup].sort()).toEqual([...primary].sort())
  })

  it('supports dual roles for any workspace role without broadening PM project scope', () => {
    for (const workspaceRole of ['Delivery Partner', 'Client Partner', 'PMO', 'Administrator'] as const) {
      const userId = `dual-${workspaceRole}`
      const assignments = [
        { userId, projectId: 'project-a', role: 'Project Manager' as const, active: true },
        { userId, projectId: 'project-b', role: 'Backup PM' as const, active: true },
        { userId, projectId: 'project-c', role: 'Project Manager' as const, active: false },
      ]
      const available = getAvailableRoles([workspaceRole], assignments, userId)
      expect(available).toContain(workspaceRole)
      expect(available).toContain('Project Manager')
      expect(available).toContain('Backup PM')
      expect(getAvailableRoles([workspaceRole], assignments, userId, 'project-a')).toEqual([workspaceRole, 'Project Manager'])

      const asPm: AccessContext = { userId, activeProjectRole: 'Project Manager', projectMemberships: assignments }
      expect(canAccessProject(asPm, 'project-a')).toBe(true)
      expect(canAccessProject(asPm, 'project-b')).toBe(false)
      expect(canAccessProject(asPm, 'project-c')).toBe(false)
      expect(canPerform(asPm, 'project-a', 'project.edit')).toBe(true)
      expect(canPerform(asPm, 'project-b', 'project.edit')).toBe(false)
      expect(canPerform(asPm, 'project-a', 'workspace.admin')).toBe(false)
    }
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

  it('filters search to visible modules and the exact active project-role assignments', () => {
    const context: AccessContext = {
      userId: 'dp-pm-search',
      workspaceRole: 'Delivery Partner',
      activeProjectRole: 'Project Manager',
      projectMemberships: [{ userId: 'dp-pm-search', projectId: 'project-a', role: 'Project Manager' }],
    }
    expect(canSearchProjectRecord(context, 'project-a', 'workItem.read', true)).toBe(true)
    expect(canSearchProjectRecord(context, 'project-a', 'workItem.read', false)).toBe(false)
    expect(canSearchProjectRecord(context, 'project-b', 'workItem.read', true)).toBe(false)
    expect(canSearchProjectRecord(context, 'project-a', 'workItem.delete', true)).toBe(true)
    expect(canSearchProjectRecord(context, 'project-b', 'workItem.delete', true)).toBe(false)
  })

  it('does not inherit Administrator or portfolio workspace permissions while acting as a mapped project role', () => {
    for (const workspaceRole of ['Administrator', 'Delivery Partner', 'Client Partner', 'PMO'] as const) {
      const context: AccessContext = {
        userId: 'dual-context-user',
        workspaceRole,
        activeProjectRole: 'Project Manager',
        projectMemberships: [{ userId: 'dual-context-user', projectId: 'project-a', role: 'Project Manager' }],
      }
      expect(canAccessProject(context, 'project-a')).toBe(true)
      expect(canAccessProject(context, 'project-b')).toBe(false)
      expect(canPerform(context, 'project-a', 'project.edit')).toBe(true)
      expect(canPerform(context, 'project-a', 'workspace.admin')).toBe(false)
      expect(canPerform(context, 'project-b', 'project.read')).toBe(false)
    }
  })

  it('keeps Team Member and Viewer permissions narrower than PM permissions', () => {
    expect(canPerform(member('Team Member'), 'project-a', 'workItem.editAssigned')).toBe(true)
    expect(canPerform(member('Team Member'), 'project-a', 'workItem.delete')).toBe(false)
    expect(canPerform(member('Viewer'), 'project-a', 'project.edit')).toBe(false)
  })

  it('scopes a selected project role to projects where that exact role is assigned', () => {
    const context: AccessContext = {
      userId: 'multi-role-user',
      activeProjectRole: 'Project Manager',
      projectMemberships: [
        { userId: 'multi-role-user', projectId: 'project-a', role: 'Project Manager' },
        { userId: 'multi-role-user', projectId: 'project-b', role: 'Team Member' },
      ],
    }
    expect(canAccessProject(context, 'project-a')).toBe(true)
    expect(canAccessProject(context, 'project-b')).toBe(false)
    expect(canPerform(context, 'project-a', 'project.edit')).toBe(true)
    expect(canPerform(context, 'project-b', 'project.edit')).toBe(false)
  })

  it('keeps project-role scope mapped even during Administrator role preview', () => {
    const context: AccessContext = {
      userId: 'admin',
      activeProjectRole: 'Project Manager',
      previewAllProjects: true,
      projectMemberships: [{ userId: 'admin', projectId: 'assigned-project', role: 'Project Manager' }],
    }
    expect(canAccessProject(context, 'assigned-project')).toBe(true)
    expect(canAccessProject(context, 'unassigned-project')).toBe(false)
    expect(canPerform(context, 'assigned-project', 'project.edit')).toBe(true)
    expect(canPerform(context, 'unassigned-project', 'project.edit')).toBe(false)
    expect(canPerform(context, 'assigned-project', 'workspace.admin')).toBe(false)
  })

  it('keeps PMO workspace access limited to mapped projects', () => {
    const context: AccessContext = {
      userId: 'multi-role-user',
      workspaceRole: 'PMO',
      projectMemberships: [{ userId: 'multi-role-user', projectId: 'project-a', role: 'Project Manager' }],
    }
    expect(canAccessProject(context, 'project-a')).toBe(true)
    expect(canPerform(context, 'project-a', 'finance.manage')).toBe(true)
    expect(canPerform(context, 'project-a', 'resource.assign')).toBe(true)
    expect(canPerform(context, 'project-a', 'workItem.read')).toBe(true)
    expect(canPerform(context, 'project-b', 'finance.manage')).toBe(false)
  })
})

describe('Project role assignment validation', () => {
  const current = [
    { projectId: 'project-a', userId: 'pm-1', role: 'Project Manager' as const, active: true },
    { projectId: 'project-a', userId: 'member-1', role: 'Team Member' as const, active: true },
  ]

  it('allows one active Project Manager and one active Backup PM', () => {
    expect(validateProjectRoleAssignment('project-a', 'backup-1', 'Backup PM', current)).toBeNull()
  })

  it('prevents a second active Project Manager on the same project', () => {
    expect(validateProjectRoleAssignment('project-a', 'pm-2', 'Project Manager', current))
      .toBe('This project already has an active Project Manager assigned.')
  })

  it('allows multiple Team Members', () => {
    expect(validateProjectRoleAssignment('project-a', 'member-2', 'Team Member', current)).toBeNull()
  })

  it('ignores inactive former role holders', () => {
    const inactive = [{ projectId: 'project-a', userId: 'former-pm', role: 'Backup PM' as const, active: false }]
    expect(validateProjectRoleAssignment('project-a', 'new-backup', 'Backup PM', inactive)).toBeNull()
  })
})
