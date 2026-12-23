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
const lowResidualRisk = row('risk-1', 'Risk', { residualLikelihood: 2, residualImpact: 2, residualScore: 4 })

describe('evidence-based project health', () => {
  it('does not trust a manually stored At Risk value when delivery evidence is missing', () => {
    const result = assessProjectHealth(project, [], [], [], '2026-12-23')
    expect(result.health).toBe('Not Assessed')
    expect(result.assessed).toBe(false)
  })

  it('keeps a confirmed overdue signal visible when the schedule baseline is incomplete', () => {
    const overdue = row('late-task', 'Task', { dueDate: '2026-12-17' })
    const result = assessProjectHealth({ ...project, startDate: '', targetDate: '' }, [overdue], [], [], '2026-12-23')
    expect(result.health).toBe('Delayed')
    expect(result.signals[0]).toMatchObject({ recordId: 'late-task', severity: 'critical' })
  })

  it('classifies a small overdue variance as At Risk rather than hiding it as Not Assessed', () => {
    const overdue = row('late-task', 'Task', { dueDate: '2026-12-21' })
    const result = assessProjectHealth({ ...project, startDate: '', targetDate: '' }, [overdue], [], [], '2026-12-23')
    expect(result.health).toBe('At Risk')
    expect(result.signals[0].severity).toBe('warning')
  })

  it('marks On Track only when schedule, execution and risk evidence are complete', () => {
    const task = row('task-1', 'Task', { dueDate: '2026-12-30' })
    const milestone = row('milestone-1', 'Milestone', { status: 'Done', dueDate: '2026-12-15' })
    expect(assessProjectHealth(project, [task], [milestone], [lowResidualRisk], '2026-12-23').health).toBe('On Track')
    expect(assessProjectHealth(project, [task], [milestone], [], '2026-12-23').health).toBe('Not Assessed')
  })

  it('does not substitute inherent risk when residual exposure is missing', () => {
    const risk = row('risk-no-residual', 'Risk', { likelihood: 5, impact: 5, inherentScore: 25 })
    const result = assessProjectHealth(project, [row('task-1', 'Task')], [], [risk], '2026-12-23')
    expect(result.health).toBe('Not Assessed')
    expect(result.signals.map(signal => signal.metric)).not.toContain('High residual risk exposure')
    expect(result.coverage.join(' ')).toContain('missing valid residual exposure')
  })

  it('uses residual rather than inherent exposure for high-risk signals', () => {
    const highInherentOnly = row('risk-low-residual', 'Risk', { likelihood: 5, impact: 5, inherentScore: 25, residualLikelihood: 2, residualImpact: 2, residualScore: 4 })
    const result = assessProjectHealth(project, [row('task-1', 'Task')], [], [highInherentOnly], '2026-12-23')
    expect(result.health).toBe('On Track')
    expect(result.signals.map(signal => signal.metric)).not.toContain('High residual risk exposure')
  })

  it('treats a high residual risk as At Risk, not Delayed', () => {
    const risk = row('risk-high', 'Risk', { residualLikelihood: 4, residualImpact: 4, residualScore: 16 })
    const result = assessProjectHealth(project, [row('task-1', 'Task')], [], [risk], '2026-12-23')
    expect(result.health).toBe('At Risk')
    expect(result.signals[0]).toMatchObject({ category: 'Risk', severity: 'critical' })
  })

  it('treats blocked work as Amber and escalates multiple blocked items', () => {
    const one = row('blocked-1', 'Task', { status: 'Blocked' })
    const two = row('blocked-2', 'Task', { status: 'Blocked' })
    const result = assessProjectHealth(project, [one, two], [], [lowResidualRisk], '2026-12-23')
    expect(result.health).toBe('Delayed')
    expect(result.signals.filter(signal => signal.category === 'Execution').every(signal => signal.severity === 'critical')).toBe(true)
  })

  it('ignores completed overdue records and rejects invalid dates', () => {
    const completed = row('done-1', 'Task', { status: 'Done', dueDate: '2026-12-01' })
    const invalid = row('invalid-date', 'Task', { dueDate: '2026-13-40' })
    const result = assessProjectHealth(project, [completed, invalid], [], [lowResidualRisk], '2026-12-23')
    expect(result.signals).toHaveLength(0)
    expect(result.health).toBe('Not Assessed')
  })
})
