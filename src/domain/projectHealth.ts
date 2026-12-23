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

export type HealthDimensionResult = {
  dimension: 'Schedule' | 'Execution' | 'Risk'
  status: 'Green' | 'Amber' | 'Red' | 'Not Assessed'
  evidenceCount: number
  explanation: string
}

export type ProjectHealthAssessment = {
  health: ProjectHealth
  assessed: boolean
  assessedAt: string
  signals: HealthSignal[]
  coverage: string[]
  dimensions: HealthDimensionResult[]
  explanation: string
  definitionVersion: string
}

export const PROJECT_HEALTH_DEFINITION_VERSION = '1.0.0'

export const projectHealthDefaults = {
  schedule: { amberMaxDaysLate: 5, redOverdueCount: 3 },
  execution: { amberBlockedCount: 1, redBlockedCount: 2 },
  risk: { amberMaxResidualScore: 14, redMinResidualScore: 15 },
} as const

const normalized = (value: unknown) => String(value ?? '').trim().toLowerCase()
const isClosed = (record: FlowRecord) => ['done', 'closed', 'cancelled', 'canceled', 'complete', 'completed'].includes(normalized(record.status))
const open = (record: FlowRecord) => !isClosed(record)
const dateOf = (record: FlowRecord) => String(record.dueDate || record.plannedEndDate || '')
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}
const daysBetween = (earlier: string, later: string) => {
  const start = Date.parse(`${earlier}T00:00:00.000Z`)
  const end = Date.parse(`${later}T00:00:00.000Z`)
  return Math.floor((end - start) / 86_400_000)
}
function residualScore(record: FlowRecord): number | undefined {
  if (record.residualScore !== undefined && record.residualScore !== null && record.residualScore !== '') {
    const score = Number(record.residualScore)
    return Number.isFinite(score) && score >= 1 && score <= 25 ? score : undefined
  }
  const likelihood = Number(record.residualLikelihood)
  const impact = Number(record.residualImpact)
  if (record.residualLikelihood === undefined || record.residualImpact === undefined) return undefined
  if (!Number.isFinite(likelihood) || !Number.isFinite(impact) || likelihood < 1 || likelihood > 5 || impact < 1 || impact > 5) return undefined
  return likelihood * impact
}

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
  const datedOpenCommitments = datedCommitments.filter(open)
  const overdue = datedCommitments
    .filter(record => open(record) && dateOf(record) < today)
    .map(record => ({ record, daysLate: daysBetween(dateOf(record), today) }))
  const blocked = commitments.filter(record => open(record) && normalized(record.status) === 'blocked')
  const activeRisks = risks.filter(open)
  const scoredRisks = activeRisks.map(record => ({ record, score: residualScore(record) }))
  const amberResidualRisks = scoredRisks.filter(item => item.score !== undefined && item.score > 8 && item.score < projectHealthDefaults.risk.redMinResidualScore)
  const highResidualRisks = scoredRisks.filter(item => item.score !== undefined && item.score >= projectHealthDefaults.risk.redMinResidualScore)

  overdue.forEach(({ record, daysLate }) => {
    const critical = daysLate > projectHealthDefaults.schedule.amberMaxDaysLate
      || overdue.length >= projectHealthDefaults.schedule.redOverdueCount
      || (milestones.includes(record) && normalized(record.priority) === 'critical')
    signals.push({
      id: `overdue-${record.id}`, category: 'Schedule', metric: 'Overdue commitment',
      actual: `Due ${dateOf(record)}; ${daysLate} day(s) late; status ${record.status}`,
      rule: critical
        ? 'Critical milestone overdue, commitment more than 5 days late, or 3+ overdue commitments'
        : '1–2 open non-critical commitments overdue by up to 5 days',
      source: milestones.includes(record) ? 'Milestone' : (record.type || 'Work item'),
      owner: record.owner || 'Unassigned', recordId: record.id, severity: critical ? 'critical' : 'warning',
    })
  })

  blocked.forEach(record => {
    const critical = blocked.length >= projectHealthDefaults.execution.redBlockedCount
      || normalized(record.priority) === 'critical'
    signals.push({
      id: `blocked-${record.id}`, category: 'Execution', metric: 'Blocked delivery item',
      actual: `Status: ${record.status}; priority: ${record.priority || 'Not set'}`,
      rule: critical ? '2+ blocked items or one explicitly critical item' : 'Any blocked open delivery item requires attention',
      source: milestones.includes(record) ? 'Milestone' : (record.type || 'Work item'),
      owner: record.owner || 'Unassigned', recordId: record.id, severity: critical ? 'critical' : 'warning',
    })
  })

  amberResidualRisks.forEach(({ record, score }) => {
    signals.push({
      id: `risk-${record.id}`, category: 'Risk', metric: 'Moderate residual risk exposure',
      actual: `Residual score ${score}/25`, rule: 'Open risk with residual score 9–14',
      source: 'Risk register', owner: record.owner || 'Unassigned',
      recordId: record.id, severity: 'warning',
    })
  })

  highResidualRisks.forEach(({ record, score }) => {
    signals.push({
      id: `risk-${record.id}`, category: 'Risk', metric: 'High residual risk exposure',
      actual: `Residual score ${score}/25`, rule: 'Open risk with residual score 15–25',
      source: 'Risk register', owner: record.owner || 'Unassigned',
      recordId: record.id, severity: 'critical',
    })
  })

  const hasExecutionEvidence = commitments.length > 0
  const undatedOpenCommitments = commitments.filter(record => open(record) && !validDate(dateOf(record)))
  const hasScheduleBaseline = Boolean(validDate(project.startDate) && validDate(project.targetDate)
    && project.targetDate >= project.startDate && datedOpenCommitments.length > 0 && undatedOpenCommitments.length === 0)
  const scheduleCritical = signals.some(signal => signal.category === 'Schedule' && signal.severity === 'critical')
  const executionCritical = signals.some(signal => signal.category === 'Execution' && signal.severity === 'critical')
  const hasWarning = signals.length > 0
  const hasRiskEvidence = risks.length > 0 && scoredRisks.every(item => item.score !== undefined)
  const assessed = hasExecutionEvidence && hasScheduleBaseline && hasRiskEvidence
  let health: ProjectHealth
  if (scheduleCritical || executionCritical) health = 'Delayed'
  else if (hasWarning) health = 'At Risk'
  else if (assessed) health = 'On Track'
  else health = 'Not Assessed'

  const dimensions: HealthDimensionResult[] = [
    {
      dimension: 'Schedule',
      status: signals.some(s => s.category === 'Schedule' && s.severity === 'critical') ? 'Red'
        : signals.some(s => s.category === 'Schedule') ? 'Amber'
          : hasScheduleBaseline ? 'Green' : 'Not Assessed',
      evidenceCount: datedCommitments.length,
      explanation: hasScheduleBaseline ? `${datedCommitments.length} dated commitments reviewed` : 'Project dates and dated commitments are required',
    },
    {
      dimension: 'Execution',
      status: executionCritical ? 'Red' : blocked.length ? 'Amber' : hasExecutionEvidence ? 'Green' : 'Not Assessed',
      evidenceCount: commitments.length,
      explanation: `${commitments.length} delivery commitments; ${blocked.length} blocked`,
    },
    {
      dimension: 'Risk',
      status: highResidualRisks.length ? 'Red' : amberResidualRisks.length ? 'Amber' : hasRiskEvidence ? 'Green' : 'Not Assessed',
      evidenceCount: activeRisks.length,
      explanation: activeRisks.length
        ? `${activeRisks.length} open risks reviewed; ${scoredRisks.filter(item => item.score === undefined).length} missing valid residual scores`
        : 'No open risk records available',
    },
  ]

  const coverage = [
    hasExecutionEvidence ? `${workItems.length} work items and ${milestones.length} milestones reviewed` : 'No work items or milestones recorded',
    hasScheduleBaseline ? 'Project start/target dates and all open commitments have valid dates' : `Schedule baseline incomplete (valid project dates and dated dates for all open commitments required; ${undatedOpenCommitments.length} undated open commitment(s))`,
    activeRisks.length ? `${activeRisks.length} open risk records reviewed` : 'No open risk records available',
    `${scoredRisks.filter(item => item.score === undefined).length} open risk(s) missing valid residual exposure`,
    'Scope, cost, resources, quality and governance dimensions are not yet included',
  ]
  const explanation = health === 'Delayed'
    ? `${signals.filter(s => (s.category === 'Schedule' || s.category === 'Execution') && s.severity === 'critical').length} critical schedule/execution signal(s) require recovery.`
    : health === 'At Risk'
      ? `${signals.length} warning/critical signal(s) require attention.`
      : health === 'Not Assessed'
        ? 'Not assessed: add a valid project baseline and dated delivery commitments. Missing evidence is not treated as healthy.'
        : 'No overdue commitments, blocked delivery items or high residual risks were found in the available evidence.'

  return {
    health, assessed, assessedAt: new Date().toISOString(), signals, coverage, dimensions,
    explanation, definitionVersion: PROJECT_HEALTH_DEFINITION_VERSION,
  }
}
