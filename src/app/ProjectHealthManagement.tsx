import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ClipboardList, Plus, RefreshCw } from 'lucide-react'
import type { Project } from '../domain/project'
import type { ProjectHealthAssessment, HealthSignal } from '../domain/projectHealth'
import type { FlowRecord } from '../domain/flowRecord'
import { projectFlowStore } from '../data/projectFlowRuntime'

type RecoveryStatus = 'Open' | 'In Progress' | 'Completed' | 'Cancelled'
type RecoveryAction = FlowRecord & {
  signalId: string
  signalMetric: string
  targetDate: string
  outcome: string
  recoveryStatus: RecoveryStatus
}

function isRecoveryAction(record: FlowRecord): record is RecoveryAction {
  return record.type === 'Health Recovery Action'
}

export default function ProjectHealthManagement({
  projects,
  assessments,
  canManage,
  onOpenProject,
  onReviewSource,
  onReassess,
}: {
  projects: Project[]
  assessments: Record<string, ProjectHealthAssessment>
  canManage: boolean
  onOpenProject: (project: Project) => void
  onReviewSource: (signal: HealthSignal) => void
  onReassess: () => void
}) {
  const [actions, setActions] = useState<RecoveryAction[]>([])
  const [selectedProject, setSelectedProject] = useState('All')
  const [signal, setSignal] = useState<{ project: Project; signal: HealthSignal } | null>(null)
  const [title, setTitle] = useState('')
  const [owner, setOwner] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [outcome, setOutcome] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const refresh = async () => {
    const rows = await projectFlowStore.governance.list()
    setActions(rows.filter(isRecoveryAction))
  }
  useEffect(() => { void refresh() }, [])

  const visibleProjects = selectedProject === 'All' ? projects : projects.filter(project => project.id === selectedProject)
  const signals = visibleProjects.flatMap(project => (assessments[project.id]?.signals ?? []).map(item => ({ project, signal: item })))
  const attention = signals.sort((a, b) => (a.signal.severity === b.signal.severity ? 0 : a.signal.severity === 'critical' ? -1 : 1))
  const openActions = actions.filter(action => !['Completed', 'Cancelled'].includes(action.recoveryStatus))
  const actionsBySignal = useMemo(() => new Set(openActions.map(action => action.signalId)), [openActions])

  const createAction = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!signal || !canManage) return
    if (!title.trim() || !owner.trim() || !targetDate || !outcome.trim()) {
      setError('Action, owner, target date and expected outcome are required.')
      return
    }
    setSaving(true)
    setError('')
    const now = new Date().toISOString()
    const action: RecoveryAction = {
      id: crypto.randomUUID(),
      projectId: signal.project.id,
      type: 'Health Recovery Action',
      title: title.trim(),
      description: title.trim(),
      owner: owner.trim(),
      dueDate: targetDate,
      targetDate,
      outcome: outcome.trim(),
      priority: signal.signal.severity === 'critical' ? 'High' : 'Medium',
      status: 'Open',
      recoveryStatus: 'Open',
      signalId: signal.signal.id,
      signalMetric: signal.signal.metric,
      createdAt: now,
      updatedAt: now,
    }
    try {
      await projectFlowStore.transaction(['governance', 'audit'], async () => {
        await projectFlowStore.governance.insert(action)
        await projectFlowStore.audit.insert({ id: crypto.randomUUID(), projectId: action.projectId, title: 'Health recovery action created', type: 'Health Recovery Action', status: 'Created', owner: owner.trim(), dueDate: targetDate, priority: action.priority, description: action.title, entityId: action.id, createdAt: now, updatedAt: now })
      })
      setSignal(null); setTitle(''); setOwner(''); setTargetDate(''); setOutcome('')
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the recovery action.')
    } finally { setSaving(false) }
  }

  const updateActionStatus = async (action: RecoveryAction, status: RecoveryStatus) => {
    if (!canManage) return
    const closureEvidence = status === 'Completed' ? window.prompt('Enter completion evidence before closing this recovery action:') : undefined
    if (status === 'Completed' && !closureEvidence?.trim()) return
    const now = new Date().toISOString()
    await projectFlowStore.transaction(['governance', 'audit'], async () => {
      await projectFlowStore.governance.update(action.id, {
        status,
        recoveryStatus: status,
        updatedAt: now,
        ...(status === 'Completed' ? { completedAt: now, closureEvidence: closureEvidence!.trim() } : {}),
      } as Partial<Omit<FlowRecord, 'id'>>)
      await projectFlowStore.audit.insert({ id: crypto.randomUUID(), projectId: action.projectId, title: 'Health recovery action status changed', type: 'Health Recovery Action', status, owner: action.owner, dueDate: action.targetDate, priority: action.priority, description: closureEvidence || action.title, entityId: action.id, createdAt: now, updatedAt: now })
    })
    await refresh()
  }

  const criticalCount = attention.filter(item => item.signal.severity === 'critical').length
  const warningCount = attention.length - criticalCount
  const actionRows = actions.filter(action => visibleProjects.some(project => project.id === action.projectId))
  return <div id="module-overview-anchor" className="page-content-inner project-health-page">
    <section className="health-hero"><div className="health-hero-copy"><div className="eyebrow"><span className="eyebrow-dot"/> DELIVERY ASSURANCE / CONTROL ROOM</div><h1>Project health</h1><p>See where delivery is under pressure, understand the evidence and drive recovery actions to closure.</p><div className="health-hero-meta"><span>{visibleProjects.length} accessible projects</span><span>{attention.length} active signals</span><span>{openActions.length} open recovery actions</span></div></div><div className="health-hero-actions"><button className="secondary-button" onClick={() => void refresh()}><RefreshCw size={15}/> Refresh actions</button><button className="primary-button" onClick={onReassess}><RefreshCw size={15}/> Reassess health</button></div></section>
    <section id="module-work-area-anchor" className="health-filter-bar"><label className="field"><span>Project scope</span><select value={selectedProject} onChange={event => setSelectedProject(event.target.value)}><option value="All">All accessible projects</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label><div className="health-filter-count"><span>Showing</span><strong>{attention.length}</strong><span>signals across {visibleProjects.length} projects</span></div></section>
    <section className="health-kpi-grid"><article className="health-kpi health-kpi-critical"><span>Critical signals</span><strong>{criticalCount}</strong><small>Immediate intervention</small></article><article className="health-kpi health-kpi-warning"><span>Warning signals</span><strong>{warningCount}</strong><small>Monitor and mitigate</small></article><article className="health-kpi"><span>Open recovery actions</span><strong>{actionRows.filter(action => !['Completed','Cancelled'].includes(action.recoveryStatus)).length}</strong><small>Actions not yet closed</small></article><article className="health-kpi"><span>Projects in scope</span><strong>{visibleProjects.length}</strong><small>Role-accessible projects</small></article></section>
    <section className="health-definition-card"><div className="health-section-heading"><div><span className="panel-kicker">ASSESSMENT MODEL · VERSION 1.0.0</span><h2>How delivery health is determined</h2><p>Health is evidence-led. Missing information is never treated as a healthy result.</p></div><span className="health-definition-badge">Evidence-based</span></div><div className="health-rule-grid"><article><span className="health-rule-icon schedule">01</span><div><strong>Schedule</strong><p>Overdue delivery commitments create an adverse schedule signal.</p></div><span className="health-rule-status">Active</span></article><article><span className="health-rule-icon execution">02</span><div><strong>Execution</strong><p>Blocked open work indicates delivery execution pressure.</p></div><span className="health-rule-status">Active</span></article><article><span className="health-rule-icon risk">03</span><div><strong>Risk exposure</strong><p>Open residual risk and critical exposure contribute to the assessment.</p></div><span className="health-rule-status">Active</span></article><article className="health-rule-muted"><span className="health-rule-icon future">04</span><div><strong>Scope, cost, resources, quality & governance</strong><p>These dimensions are not yet assessed in this release.</p></div><span className="health-rule-status pending">Planned</span></article></div><p className="health-definition-footnote">Red schedule or execution signals produce Delayed. Amber signals and critical risk exposure produce At Risk. On Track requires complete project dates and dated commitments with no adverse signals. Incomplete evidence remains Not Assessed.</p></section>
    <section className="health-content-card"><div className="health-section-heading"><div><span className="panel-kicker">LIVE EXCEPTIONS</span><h2>Signals requiring attention</h2><p>Prioritised by severity. Open the project or inspect the originating record to take action.</p></div><span className="health-section-count">{attention.length} signals</span></div>
      {attention.length ? <div className="health-signal-list">{attention.map(({project,signal:item}) => <article key={project.id + item.id} className={item.severity === 'critical' ? 'critical' : 'warning'}><div className="health-signal-severity"><span className="health-signal-dot"/>{item.severity === 'critical' ? 'Critical' : 'Warning'}</div><div className="health-signal-main"><span className="health-signal-project">{project.name}</span><h3>{item.metric}</h3><p>{item.actual}</p><small>{item.rule}</small><div className="health-signal-meta"><span>{item.source}</span><span>Owner: {item.owner || 'Unassigned'}</span></div></div><div className="health-signal-actions"><button className="text-button" onClick={() => onOpenProject(project)}>Open project</button><button className="text-button" onClick={() => onReviewSource(item)}>Review source</button>{canManage && <button className="secondary-button" onClick={() => { setSignal({project,signal:item}); setError('') }}><Plus size={14}/> Recovery action</button>}</div>{actionsBySignal.has(item.id) && <span className="health-existing-action">Open recovery action exists</span>}</article>)}</div> : <div className="health-empty-state"><CheckCircle2 size={22}/><div><strong>No active warning signals</strong><p>There are no current exceptions in the available evidence. Confirm assessment coverage before interpreting this as healthy.</p></div></div>}
    </section>
    <section className="health-content-card"><div className="health-section-heading"><div><span className="panel-kicker">REMEDIATION TRACKER</span><h2>Recovery action register</h2><p>Track corrective actions, accountable owners and closure evidence.</p></div><span className="health-section-count">{actionRows.length} actions</span></div>
      {actionRows.length ? <div className="health-action-table-wrap"><table className="health-action-table"><thead><tr><th>PROJECT / ACTION</th><th>LINKED SIGNAL</th><th>OWNER</th><th>TARGET</th><th>STATUS</th></tr></thead><tbody>{actionRows.map(action => <tr key={action.id}><td><strong>{projects.find(project => project.id === action.projectId)?.name || 'Project'}</strong><span>{action.title}</span></td><td>{action.signalMetric}</td><td>{action.owner}</td><td>{action.targetDate}</td><td>{canManage ? <select aria-label={`Recovery action status for ${action.title}`} value={action.recoveryStatus} onChange={event => void updateActionStatus(action, event.target.value as RecoveryStatus)}>{(['Open','In Progress','Completed','Cancelled'] as RecoveryStatus[]).map(status => <option key={status}>{status}</option>)}</select> : <span className={`health-action-status ${action.recoveryStatus.toLowerCase().replace(' ','-')}`}>{action.recoveryStatus}</span>}</td></tr>)}</tbody></table></div> : <div className="health-empty-state compact"><ClipboardList size={20}/><div><strong>No recovery actions yet</strong><p>Create an action from a live signal to record ownership, target date and expected outcome.</p></div></div>}
    </section>
    {signal && <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSignal(null) }}><section className="project-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><div className="eyebrow">RECOVERY MANAGEMENT</div><h2>Create recovery action</h2><p>{signal.project.name} · {signal.signal.metric}</p></div><button className="icon-button" onClick={() => setSignal(null)}>×</button></div><form onSubmit={createAction}><div className="form-grid"><label className="field full"><span>Corrective action *</span><input value={title} onChange={event => setTitle(event.target.value)} required/></label><label className="field"><span>Owner *</span><input value={owner} onChange={event => setOwner(event.target.value)} required/></label><label className="field"><span>Target date *</span><input type="date" value={targetDate} onChange={event => setTargetDate(event.target.value)} required/></label><label className="field full"><span>Expected outcome / closure evidence *</span><textarea rows={3} value={outcome} onChange={event => setOutcome(event.target.value)} required/></label></div>{error && <div className="inline-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setSignal(null)}>Cancel</button><button type="submit" className="primary-button" disabled={saving}><CheckCircle2 size={15}/>{saving ? 'Saving…' : 'Save recovery action'}</button></div></form></section></div>}
  </div>
}
