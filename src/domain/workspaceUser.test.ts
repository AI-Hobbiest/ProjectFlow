import { describe, expect, it } from 'vitest'
import { upsertProjectLeadershipAssignments, type ProjectAssignment } from './workspaceUser'

const membership = (overrides: Partial<ProjectAssignment> = {}): ProjectAssignment => ({
  id: 'membership-1',
  projectId: 'project-1',
  userId: 'user-1',
  role: 'Team Member',
  active: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
})

describe('project leadership membership updates', () => {
  it('promotes an existing project member in place without a duplicate active membership', () => {
    const existing = membership()
    const result = upsertProjectLeadershipAssignments([existing], 'project-1', 'user-1', '', '2026-12-19T00:00:00.000Z', () => 'new-id')

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ id: existing.id, userId: 'user-1', role: 'Project Manager', active: true })
  })

  it('deactivates the previous leadership and reuses an existing membership for the replacement', () => {
    const oldManager = membership({ id: 'old-pm', userId: 'user-1', role: 'Project Manager' })
    const newManager = membership({ id: 'new-member', userId: 'user-2', role: 'Team Member' })
    const result = upsertProjectLeadershipAssignments([oldManager, newManager], 'project-1', 'user-2', '', '2026-12-19T00:00:00.000Z', () => 'new-id')

    expect(result.find(item => item.id === 'old-pm')?.active).toBe(false)
    expect(result.find(item => item.id === 'new-member')).toMatchObject({ role: 'Project Manager', active: true })
    expect(result.filter(item => item.userId === 'user-2' && item.active !== false)).toHaveLength(1)
  })
})
