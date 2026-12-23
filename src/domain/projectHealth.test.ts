import { describe, expect, it } from 'vitest'
import { assessProjectHealth } from './projectHealth'
import type { Project } from './project'
import type { FlowRecord } from './flowRecord'

const project: Project = {
  id: 'p1', name: 'Test project', code: 'T-1', objective: '', sponsor: '', deliveryOwner: '',
  methodology: 'Hybrid', startDate: '2026-01-01', targetDate: '2026-12-31',
  priority: 'Medium', status: 'Active', health: 'At Risk', createdAt: '', updatedAt: '',
}
const row = (id: string, type: string, fields: Partial<FlowRecord> = {}): FlowRecord => ({
  id, projectId: 'p1', title: id, type, status: 'In Progress', owner: 'Owner',
  dueDate: '2026-12-30', priority: 'Medium', description: '',
  createdAt: '', updatedAt: '', ...fields,
})

describe('evidence-based project health', () => {
  it('does not trust a manually stored At Risk value when delivery evidence is missing', () => {
    const result = assessProjectHealth(project, [], [], [], '2026-12-23')
    expect(result.health).toBe('Not Assessed')
    expect(result.assessed).toBe(false)
  })

  it('marks a project Delayed when an open commitment is overdue and exposes its source', () => {
    const overdue = row('late-milestone', 'Milestone', { dueDate: '2026-12-20' })
    const result = assessProjectHealth(project, [], [overdue], [], '2026-12-23')
    expect(result.health).toBe('Delayed')
    expect(result.signals[0]).toMatchObject({ metric: 'Overdue commitment', recordId: 'late-milestone', actual: 'Due 2026-12-20; status In Progress' })
  })

  it('marks a project At Risk for blocked delivery work or high residual risk, not merely inherent risk', () => {
    const blocked = row('blocked-task', 'Task', { status: 'Blocked' })
    const highInherentOnly = row('risk-low-residual', 'Risk', { likelihood: 5, impact: 5, inherentScore: 25, residualLikelihood: 2, residualImpact: 2, residualScore: 4 })
    const result = assessProjectHealth(project, [blocked], [], [highInherentOnly], '2026-12-23')
    expect(result.health).toBe('At Risk')
    expect(result.signals.map(signal => signal.metric)).toContain('Blocked delivery item')
    expect(result.signals.map(signal => signal.metric)).not.toContain('High residual risk exposure')
  })

  it('marks On Track only when schedule baseline exists and no exception rules trigger', () => {
    const task = row('task-1', 'Task', { dueDate: '2026-12-30' })
    const milestone = row('milestone-1', 'Milestone', { status: 'Done', dueDate: '2026-12-15' })
    expect(assessProjectHealth(project, [task], [milestone], [], '2026-12-23').health).toBe('On Track')
  })
})
