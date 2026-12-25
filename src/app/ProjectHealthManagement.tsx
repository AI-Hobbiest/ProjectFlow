import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ClipboardList, Plus, RefreshCw } from 'lucide-react'
import type { Project } from '../domain/project'
import type { ProjectHealthAssessment, HealthSignal } from '../domain/projectHealth'
import type { FlowRecord } from '../domain/flowRecord'
import { dexieProjectFlowStore } from '../data/dexieProjectFlowStore'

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
    const rows = await dexieProjectFlowStore.governance.list()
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
      await dexieProjectFlowStore.transaction(['governance', 'audit'], async () => {
        await dexieProjectFlowStore.governance.insert(action)
        await dexieProjectFlowStore.audit.insert({ id: crypto.randomUUID(), projectId: action.projectId, title: 'Health recovery action created', type: 'Health Recovery Action', status: 'Created', owner: owner.trim(), dueDate: targetDate, priority: action.priority, description: action.title, entityId: action.id, createdAt: now, updatedAt: now })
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
    await dexieProjectFlowStore.transaction(['governance', 'audit'], async () => {
      await dexieProjectFlowStore.governance.update(action.id, {
        status,
        recoveryStatus: status,
        updatedAt: now,
        ...(status === 'Completed' ? { completedAt: now, closureEvidence: closureEvidence!.trim() } : {}),
      } as Partial<Omit<FlowRecord, 'id'>>)
      await dexieProjectFlowStore.audit.insert({ id: crypto.randomUUID(), projectId: action.projectId, title: 'Health recovery action status changed', type: 'Health Recovery Action', status, owner: action.owner, dueDate: action.targetDate, priority: action.priority, description: closureEvidence || action.title, entityId: action.id, createdAt: now, updatedAt: now })
    })
    await refresh()
  }

  return <div className="page-content-inner">
    <div id="module-overview-anchor" className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> DELIVERY CONTROL</div><h1>Project Health Management</h1><p className="page-subtitle">Understand the evidence, correct the source and manage recovery to improve delivery health.</p></div><div className="profile-actions"><button className="secondary-button" onClick={() => void refresh()}><RefreshCw size={15}/> Refresh actions</button><button className="primary-button" onClick={onReassess}><RefreshCw size={15}/> Reassess health</button></div></div>
    <div className="portfolio-toolbar"><label className="field"><span>Project</span><select value={selectedProject} onChange={event => setSelectedProject(event.target.value)}><option value="All">All accessible projects</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label><span className="record-count">{attention.length} active health signals</span></div>
    <section className="profile-card">
      <h2>Health definition — Version 1.0.0</h2>
      <p>Schedule: overdue commitments; Execution: blocked open work; Risk: open residual exposure. Red schedule/execution signals produce Delayed. Amber signals and critical risk exposure produce At Risk. On Track requires complete project dates and dated delivery commitments with no adverse signals. Missing evidence is Not Assessed, never Green.</p>
      <div className="health-dimension-grid">{['Schedule','Execution','Risk','Scope','Cost','Resources','Quality','Governance'].map(name => <div key={name} className="health-dimension-chip"><strong>{name}</strong><small>{['Schedule','Execution','Risk'].includes(name) ? 'Phase 1 active' : 'Not yet assessed'}</small></div>)}</div>
    </section>
    <section className="profile-card">
      <h2><AlertTriangle size={18}/> Signals requiring attention</h2>
      {attention.length ? <div className="health-evidence-list">{attention.map(({project,signal:item}) => <article key={project.id + item.id}>
        <strong>{project.name} · {item.metric}</strong><span>{item.actual}</span><small>{item.rule} · {item.source} · Owner: {item.owner}</small>
        <div className="profile-actions"><button className="text-button" onClick={() => onOpenProject(project)}>Open project</button><button className="text-button" onClick={() => onReviewSource(item)}>Review source</button>{canManage && <button className="secondary-button" onClick={() => { setSignal({project,signal:item}); setError('') }}><Plus size={14}/> Create recovery action</button>}</div>
        {actionsBySignal.has(item.id) && <small>Open recovery action exists for this signal.</small>}
      </article>)}</div> : <p>No active warning signals in the available evidence. Check coverage before interpreting this as healthy.</p>}
    </section>
    <section id="module-work-area-anchor" className="profile-card">
      <h2><ClipboardList size={18}/> Recovery action register</h2>
      {actions.filter(action => visibleProjects.some(project => project.id === action.projectId)).length ? <div className="health-evidence-list">{actions.filter(action => visibleProjects.some(project => project.id === action.projectId)).map(action => <article key={action.id}>
        <strong>{projects.find(project => project.id === action.projectId)?.name || 'Project'} · {action.title}</strong><span>{action.outcome}</span><small>Signal: {action.signalMetric} · Owner: {action.owner} · Target: {action.targetDate}</small>
        <div className="profile-actions"><span className="status-pill">{action.recoveryStatus}</span>{canManage && <select aria-label="Recovery action status" value={action.recoveryStatus} onChange={event => void updateActionStatus(action, event.target.value as RecoveryStatus)}>{(['Open','In Progress','Completed','Cancelled'] as RecoveryStatus[]).map(status => <option key={status}>{status}</option>)}</select>}</div>
      </article>)}</div> : <p>No recovery actions have been created yet.</p>}
    </section>
    {signal && <div className="modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSignal(null) }}><section className="project-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><div className="eyebrow">RECOVERY MANAGEMENT</div><h2>Create recovery action</h2><p>{signal.project.name} · {signal.signal.metric}</p></div><button className="icon-button" onClick={() => setSignal(null)}>×</button></div><form onSubmit={createAction}><div className="form-grid"><label className="field full"><span>Corrective action *</span><input value={title} onChange={event => setTitle(event.target.value)} required/></label><label className="field"><span>Owner *</span><input value={owner} onChange={event => setOwner(event.target.value)} required/></label><label className="field"><span>Target date *</span><input type="date" value={targetDate} onChange={event => setTargetDate(event.target.value)} required/></label><label className="field full"><span>Expected outcome / closure evidence *</span><textarea rows={3} value={outcome} onChange={event => setOutcome(event.target.value)} required/></label></div>{error && <div className="inline-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setSignal(null)}>Cancel</button><button type="submit" className="primary-button" disabled={saving}><CheckCircle2 size={15}/>{saving ? 'Saving…' : 'Save recovery action'}</button></div></form></section></div>}
  </div>
}
