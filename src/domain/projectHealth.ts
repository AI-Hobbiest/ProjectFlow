import type { Project, ProjectHealth } from './project'
import type { FlowRecord } from './flowRecord'

export type HealthSignal = {
  id: string
  category: 'Schedule' | 'Execution' | 'Risk'
  metric: string
  actual: string
  rule: string
  source: string
  owner: string
  recordId: string
  severity: 'warning' | 'critical'
}

export type ProjectHealthAssessment = {
  health: ProjectHealth
  assessed: boolean
  assessedAt: string
  signals: HealthSignal[]
  coverage: string[]
  explanation: string
}

const open = (record: FlowRecord) => record.status !== 'Done'
const dateOf = (record: FlowRecord) => String(record.dueDate || record.plannedEndDate || '')
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)

export function assessProjectHealth(
  project: Project,
  workItems: FlowRecord[],
  milestones: FlowRecord[],
  risks: FlowRecord[],
  today = new Date().toISOString().slice(0, 10),
): ProjectHealthAssessment {
  const signals: HealthSignal[] = []
  const commitments = [...workItems, ...milestones]
  const datedCommitments = commitments.filter(record => validDate(dateOf(record)))
  const overdue = datedCommitments.filter(record => open(record) && dateOf(record) < today)
  const blocked = commitments.filter(record => open(record) && record.status === 'Blocked')
  const highResidualRisks = risks.filter(record => {
    if (!open(record)) return false
    const score = Number(record.residualScore ?? (Number(record.residualLikelihood ?? record.likelihood ?? 0) * Number(record.residualImpact ?? record.impact ?? 0)))
    return Number.isFinite(score) && score >= 15
  })

  overdue.forEach(record => signals.push({
    id: `overdue-${record.id}`, category: 'Schedule', metric: 'Overdue commitment',
    actual: `Due ${dateOf(record)}; status ${record.status}`, rule: 'Open commitment due date is earlier than today',
    source: record.type || (milestones.includes(record) ? 'Milestone' : 'Work item'),
    owner: record.owner || 'Unassigned', recordId: record.id, severity: 'critical',
  }))
  blocked.forEach(record => signals.push({
    id: `blocked-${record.id}`, category: 'Execution', metric: 'Blocked delivery item',
    actual: `Status: ${record.status}`, rule: 'Any open milestone or work item is Blocked',
    source: record.type || 'Delivery record', owner: record.owner || 'Unassigned',
    recordId: record.id, severity: 'warning',
  }))
  highResidualRisks.forEach(record => {
    const score = Number(record.residualScore ?? (Number(record.residualLikelihood ?? record.likelihood ?? 0) * Number(record.residualImpact ?? record.impact ?? 0)))
    signals.push({
      id: `risk-${record.id}`, category: 'Risk', metric: 'High residual risk exposure',
      actual: `Residual score ${score}/25`, rule: 'Open risk with residual score ≥ 15/25',
      source: 'Risk register', owner: record.owner || 'Unassigned', recordId: record.id, severity: 'warning',
    })
  })

  const hasExecutionEvidence = commitments.length > 0
  const hasScheduleBaseline = Boolean(project.startDate && project.targetDate && datedCommitments.length > 0)
  const coverage = [
    hasExecutionEvidence ? `${workItems.length} work items and ${milestones.length} milestones reviewed` : 'No work items or milestones recorded',
    hasScheduleBaseline ? 'Project start/target dates and dated commitments available' : 'Schedule baseline incomplete (project dates and dated commitments required)',
    risks.length ? `${risks.length} risk records reviewed` : 'No risk records available',
    'Budget variance and resource capacity are not included in this assessment yet',
  ]
  const assessed = hasExecutionEvidence && hasScheduleBaseline
  let health: ProjectHealth = 'Not Assessed'
  if (assessed) {
    if (overdue.length) health = 'Delayed'
    else if (blocked.length || highResidualRisks.length) health = 'At Risk'
    else health = 'On Track'
  }
  const explanation = !assessed
    ? 'Not assessed: add delivery work or milestones, a project start and target date, and dated commitments before a health status can be assigned.'
    : health === 'Delayed'
      ? `${overdue.length} open commitment(s) are past due.`
      : health === 'At Risk'
        ? `${blocked.length} blocked delivery item(s) and ${highResidualRisks.length} high residual risk(s) require attention.`
        : 'No overdue commitments, blocked delivery items or high residual risks were found in the available records.'
  return { health, assessed, assessedAt: new Date().toISOString(), signals, coverage, explanation }
}
