import { useEffect, useMemo, useState } from 'react'
import {
  Activity, AlertTriangle, Archive, ArrowLeft, ArrowRight, Bell, BriefcaseBusiness,
  CalendarDays, Check, ChevronDown, CircleHelp, Command, FileBarChart, Gauge,
  LayoutDashboard, ListTodo, Menu, Plus, Search, Settings2, ShieldCheck,
  Sparkles, Target, Users, Workflow, X, Sun, Moon,
} from 'lucide-react'
import type { Methodology, Project, ProjectHealth, ProjectInput, ProjectPriority, ProjectStatus } from '../domain/project'
import { projectRepository } from '../data/dexieProjectRepository'
import PhaseOneModules from './PhaseOneModules'

const navigation = [
  { label: 'Executive Dashboard', icon: LayoutDashboard, group: 'WORKSPACE' },
  { label: 'My Delivery Cockpit', icon: Gauge, group: 'WORKSPACE' },
  { label: 'Projects & Portfolio', icon: BriefcaseBusiness, group: 'DELIVERY' },
  { label: 'Lifecycle Management', icon: Workflow, group: 'DELIVERY' },
  { label: 'Boards & Work Items', icon: ListTodo, group: 'DELIVERY' },
  { label: 'Timeline & Planning', icon: CalendarDays, group: 'DELIVERY' },
  { label: 'Risk Management', icon: AlertTriangle, group: 'CONTROL' },
  { label: 'Governance Centre', icon: ShieldCheck, group: 'CONTROL' },
  { label: 'Delivery Intelligence', icon: Sparkles, group: 'CONTROL' },
  { label: 'Reports & Analytics', icon: FileBarChart, group: 'INSIGHTS' },
  { label: 'Team & Resources', icon: Users, group: 'SETUP' },
  { label: 'Administration', icon: Settings2, group: 'SETUP' },
]
const emptyInput: ProjectInput = {
  name: '', code: '', objective: '', sponsor: '', deliveryOwner: '',
  methodology: 'Hybrid', startDate: '', targetDate: '', priority: 'Medium',
  status: 'Proposed', health: 'Not Assessed',
}
const statuses: ProjectStatus[] = ['Proposed', 'Active', 'On Hold', 'Completed']
const methods: Methodology[] = ['Waterfall', 'Agile', 'Hybrid']
const priorities: ProjectPriority[] = ['Critical', 'High', 'Medium', 'Low']

function App() {
  const [active, setActive] = useState('Executive Dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (localStorage.getItem('projectflow-theme') as 'light' | 'dark') || 'light')
  useEffect(() => { localStorage.setItem('projectflow-theme', theme) }, [theme])
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState(false)
  const [editing, setEditing] = useState<Project | null>(null)
  const [selected, setSelected] = useState<Project | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [form, setForm] = useState<ProjectInput>(emptyInput)
  const [error, setError] = useState('')

  const refresh = async () => {
    setLoading(true)
    try { setProjects(await projectRepository.list()) }
    catch { setError('Could not read the local project store. Please refresh the page.') }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [])

  const filteredProjects = useMemo(() => projects.filter(p => {
    const matches = [p.name, p.code, p.sponsor, p.deliveryOwner].join(' ').toLowerCase().includes(query.toLowerCase())
    return matches && (filter === 'All' || p.status === filter)
  }), [projects, query, filter])

  const openCreate = () => { setEditing(null); setForm(emptyInput); setError(''); setModal(true) }
  const openEdit = (project: Project) => {
    setEditing(project)
    const { id: _id, createdAt: _created, updatedAt: _updated, archivedAt: _archived, ...input } = project
    void _id; void _created; void _updated; void _archived
    setForm(input); setError(''); setModal(true)
  }
  const saveProject = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!form.name.trim() || !form.code.trim()) { setError('Project name and project code are required.'); return }
    if (form.targetDate && form.startDate && form.targetDate < form.startDate) { setError('Target date cannot be earlier than the start date.'); return }
    try {
      const normalized = { ...form, name: form.name.trim(), code: form.code.trim().toUpperCase() }
      const saved = editing ? await projectRepository.update(editing.id, normalized) : await projectRepository.create(normalized)
      setModal(false); setEditing(null); setSelected(saved); await refresh()
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to save this project.') }
  }
  const archiveProject = async (project: Project) => {
    if (!window.confirm(`Archive "${project.name}"? It will be removed from active views but retained locally.`)) return
    await projectRepository.archive(project.id); setSelected(null); await refresh()
  }

  const methodClass = (method: Methodology) => method.toLowerCase()
  const healthClass = (health: ProjectHealth) => health === 'On Track' ? 'green' : health === 'At Risk' ? 'amber' : health === 'Delayed' ? 'red' : 'neutral'
  const statusClass = (status: ProjectStatus) => status.toLowerCase().replaceAll(' ', '-')

  return (
    <div className={`app-shell ${theme === 'dark' ? 'theme-dark' : 'theme-light'}`}>
      <aside className={`app-sidebar command-sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}>
        <div className="brand command-brand">
          <div className="brand-mark command-mark"><Command size={19}/></div>
          {!collapsed && <div className="command-wordmark"><div className="brand-name">projectflow<span>.</span></div><div className="brand-caption">MAKE DELIVERY MOVE</div></div>}
          <button className="icon-button sidebar-toggle command-toggle" onClick={() => setCollapsed(!collapsed)} aria-label="Toggle navigation"><Menu size={18}/></button>
        </div>
        <div className="workspace-switch command-workspace">
          <div className="workspace-avatar"><Activity size={17}/></div>
          {!collapsed && <div className="workspace-copy"><span className="workspace-kicker">YOUR SPACE</span><strong>Personal workspace</strong><span>Local-first · This device</span></div>}
          {!collapsed && <ChevronDown size={15}/>}
        </div>
        <nav className="nav-list command-nav">
          {['WORKSPACE','DELIVERY','CONTROL','INSIGHTS','SETUP'].map(group => <div className="nav-group" key={group}>
            {!collapsed && <div className="nav-heading">{({WORKSPACE:'YOUR OVERVIEW',DELIVERY:'DELIVERY STUDIO',CONTROL:'CONTROL ROOM',INSIGHTS:'SIGNALS & INSIGHTS',SETUP:'WORKSPACE SETUP'} as Record<string,string>)[group]}</div>}
            {navigation.filter(n => n.group === group).map(item => { const Icon = item.icon; return <button key={item.label} title={collapsed ? item.label : undefined} className={`nav-item command-nav-item ${active === item.label ? 'active' : ''}`} onClick={() => { setActive(item.label); setSelected(null) }}><span className="command-nav-icon"><Icon size={18}/></span><span className="command-nav-label">{!collapsed && item.label}</span>{!collapsed && active === item.label && <span className="command-active-indicator"/>}</button> })}
          </div>)}
        </nav>
        <div className="sidebar-bottom command-bottom">
          {!collapsed && <button className="command-create" onClick={openCreate}><span><Plus size={17}/></span><div><strong>New project</strong><small>Start something great</small></div><kbd>N</kbd></button>}
          {collapsed && <button className="command-create command-create-compact" onClick={openCreate} title="New project"><Plus size={19}/></button>}
          <div className="profile-row command-profile"><div className="profile-avatar">PF</div>{!collapsed && <div className="profile-copy"><strong>Project Owner</strong><span>Personal edition</span></div>}{!collapsed && <button className="icon-button" aria-label="Profile settings"><Settings2 size={17}/></button>}</div>
        </div>
      </aside>

      <main className="main-area">
        <header className="workspace-header topbar"><div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{selected ? selected.name : active}</strong></div><div className="topbar-actions"><label className="search-trigger"><Search size={16}/><input aria-label="Search projects" placeholder="Search workspace" value={query} onChange={e => setQuery(e.target.value)}/></label><button className="icon-button theme-toggle" aria-label={`Switch theme`} title="Switch theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={18}/> : <Moon size={18}/>}</button><button className="icon-button" aria-label="Help"><CircleHelp size={18}/></button><button className="icon-button" aria-label="Notifications"><Bell size={18}/></button><div className="top-avatar">PF</div></div></header>

        <div className="page-content">
          {selected ? (
            <ProjectProfile project={selected} onBack={() => setSelected(null)} onEdit={() => openEdit(selected)} onArchive={() => void archiveProject(selected)} methodClass={methodClass} healthClass={healthClass}/>
          ) : active === 'Projects & Portfolio' ? (
            <>
              <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> PROJECT REGISTER</div><h1>Projects & Portfolio</h1><p className="page-subtitle">The single source of truth for your delivery initiatives.</p></div><button className="primary-button" onClick={openCreate}><Plus size={16}/> New project</button></div>
              <div className="portfolio-toolbar"><div className="filter-tabs">{['All', ...statuses].map(s => <button key={s} className={filter === s ? 'selected' : ''} onClick={() => setFilter(s)}>{s}</button>)}</div><span className="record-count">{filteredProjects.length} projects</span></div>
              {error && <div className="inline-error">{error}</div>}
              <section className="portfolio-card">
                {loading ? <div className="empty-state">Loading your project register…</div> : filteredProjects.length === 0 ? <div className="empty-state"><div className="empty-icon"><BriefcaseBusiness size={24}/></div><h2>{projects.length === 0 ? 'Your delivery workspace starts with a project' : 'No matching projects'}</h2><p>{projects.length === 0 ? 'Create your first project. Its methodology, ownership and dates will become the foundation for lifecycle, planning, risk and governance workflows.' : 'Try a different search or status filter.'}</p>{projects.length === 0 && <button className="primary-button" onClick={openCreate}><Plus size={16}/> Create first project</button>}</div> : <div className="table-wrap"><table><thead><tr><th>PROJECT</th><th>METHODOLOGY</th><th>STATUS</th><th>PRIORITY</th><th>TARGET DATE</th><th>OWNER</th></tr></thead><tbody>{filteredProjects.map(p => <tr key={p.id} className="clickable-row" onClick={() => setSelected(p)}><td><div className="project-name">{p.name}</div><div className="project-code">{p.code}</div></td><td><span className={`method-pill ${methodClass(p.methodology)}`}>{p.methodology}</span></td><td><span className={`status-pill ${statusClass(p.status)}`}>{p.status}</span></td><td>{p.priority}</td><td className="date-cell">{p.targetDate || 'Not set'}</td><td>{p.deliveryOwner || 'Unassigned'}</td></tr>)}</tbody></table></div>}
                {projects.length > 0 && <div className="table-footer"><span>Stored on this device · IndexedDB</span><span>Cloud sync is not connected</span></div>}
              </section>
            </>
          ) : active === 'Executive Dashboard' || active === 'My Delivery Cockpit' ? (
            <Dashboard projects={projects} loading={loading} onCreate={openCreate} onOpenRegister={() => setActive('Projects & Portfolio')} onSelect={setSelected}/>
          ) : (
            <PhaseOneModules area={active} onProjects={() => setActive('Projects & Portfolio')}/>
          )}
          <footer className="app-footer"><span>PROJECTFLOW <b>0.3.0</b></span><span>Local-first foundation <i/> Data stored on this device</span></footer>
        </div>
      </main>

      {modal && <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setModal(false) }}><section className="project-modal" role="dialog" aria-modal="true" aria-labelledby="project-modal-title"><div className="modal-heading"><div><div className="eyebrow">PROJECT FOUNDATION</div><h2 id="project-modal-title">{editing ? 'Edit project' : 'Create a project'}</h2><p>One project record will connect the delivery workflows that follow.</p></div><button className="icon-button" onClick={() => setModal(false)} aria-label="Close"><X size={19}/></button></div><form onSubmit={saveProject}><div className="form-grid"><label className="field full"><span>Project name <b>*</b></span><input autoFocus value={form.name} onChange={e => setForm({...form,name:e.target.value})} placeholder="e.g. Core Banking Modernisation" required/></label><label className="field"><span>Project code <b>*</b></span><input value={form.code} onChange={e => setForm({...form,code:e.target.value})} placeholder="e.g. CBM-001" required/></label><label className="field"><span>Methodology</span><select value={form.methodology} onChange={e => setForm({...form,methodology:e.target.value as Methodology})}>{methods.map(m => <option key={m}>{m}</option>)}</select></label><label className="field full"><span>Objective / business outcome</span><textarea rows={3} value={form.objective} onChange={e => setForm({...form,objective:e.target.value})} placeholder="What outcome is this project expected to deliver?"/></label><label className="field"><span>Sponsor</span><input value={form.sponsor} onChange={e => setForm({...form,sponsor:e.target.value})} placeholder="Executive sponsor"/></label><label className="field"><span>Delivery owner</span><input value={form.deliveryOwner} onChange={e => setForm({...form,deliveryOwner:e.target.value})} placeholder="Project / delivery lead"/></label><label className="field"><span>Start date</span><input type="date" value={form.startDate} onChange={e => setForm({...form,startDate:e.target.value})}/></label><label className="field"><span>Target date</span><input type="date" value={form.targetDate} onChange={e => setForm({...form,targetDate:e.target.value})}/></label><label className="field"><span>Priority</span><select value={form.priority} onChange={e => setForm({...form,priority:e.target.value as ProjectPriority})}>{priorities.map(p => <option key={p}>{p}</option>)}</select></label><label className="field"><span>Status</span><select value={form.status} onChange={e => setForm({...form,status:e.target.value as ProjectStatus})}>{statuses.map(s => <option key={s}>{s}</option>)}</select></label></div>{error && <div className="inline-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setModal(false)}>Cancel</button><button type="submit" className="primary-button"><Check size={16}/>{editing ? 'Save changes' : 'Create project'}</button></div></form></section></div>}
    </div>
  )
}

function Dashboard({ projects, loading, onCreate, onOpenRegister, onSelect }: { projects: Project[]; loading: boolean; onCreate: () => void; onOpenRegister: () => void; onSelect: (project: Project) => void }) {
  const active = projects.filter(p => p.status === 'Active').length
  const atRisk = projects.filter(p => p.health === 'At Risk' || p.health === 'Delayed').length
  const onTrack = projects.filter(p => p.health === 'On Track').length
  const delayed = projects.filter(p => p.health === 'Delayed').length
  const assessed = projects.filter(p => ['On Track','At Risk','Delayed'].includes(p.health)).length
  const healthPercent = assessed ? Math.round(onTrack / assessed * 100) : 0
  const healthGradient = assessed ? 'conic-gradient(#18bd83 0 ' + healthPercent + '%, #ffb84d ' + healthPercent + '% ' + Math.min(100,healthPercent + Math.round(projects.filter(p=>p.health==='At Risk').length/assessed*100)) + '%, #f06b78 0)' : 'conic-gradient(#dce2e8 0 100%)'
  const methodologyCounts = methods.map(method => ({ method, count: projects.filter(p => p.methodology === method).length }))
  const datedProjects = [...projects].filter(p => p.targetDate).sort((a,b) => a.targetDate.localeCompare(b.targetDate)).slice(0,4)
  return <>
    <section className="studio-hero"><div className="studio-hero-copy"><div className="eyebrow"><span className="eyebrow-dot"/> YOUR DELIVERY STUDIO</div><h1>Make progress visible.</h1><p>Plan, deliver and govern every initiative from one connected workspace.</p><div className="hero-actions"><button className="primary-button" onClick={onCreate}><Plus size={16}/> Create project</button><button className="hero-link" onClick={onOpenRegister}>Explore portfolio <ArrowRight size={15}/></button></div></div><div className="hero-art" aria-hidden="true"><div className="hero-orbit orbit-one"/><div className="hero-orbit orbit-two"/><div className="hero-core"><Workflow size={34}/></div><span className="hero-node node-one"><Target size={17}/></span><span className="hero-node node-two"><ShieldCheck size={17}/></span><span className="hero-node node-three"><Sparkles size={17}/></span></div><div className="hero-index">01 <span>/ DELIVERY WORKSPACE</span></div></section>
    <section className="metric-grid studio-metrics">{[{label:'Total projects',value:loading?'…':projects.length,note:'In your portfolio',icon:BriefcaseBusiness,tone:'blue'},{label:'Active delivery',value:loading?'…':active,note:'Currently in motion',icon:Target,tone:'green'},{label:'On track',value:loading?'…':onTrack,note:'Healthy initiatives',icon:Activity,tone:'violet'},{label:'Needs attention',value:loading?'…':atRisk,note:'At risk or delayed',icon:AlertTriangle,tone:'amber'}].map(m=>{const Icon=m.icon;return <article className={'metric-card studio-metric ' + m.tone} key={m.label}><div className="metric-top"><span>{m.label}</span><div className={'metric-icon ' + m.tone}><Icon size={18}/></div></div><div className="metric-value">{m.value}</div><div className="metric-note">{m.note}</div></article>})}</section>
    <div className="studio-grid">
      <section className="studio-panel health-panel"><div className="studio-panel-heading"><div><span className="panel-kicker">PORTFOLIO SIGNAL</span><h2>Delivery health</h2><p>Based on assessed project health records</p></div><span className="panel-index">A / 01</span></div>{assessed ? <div className="health-visual"><div className="health-donut" style={{background:healthGradient}}><div><strong>{healthPercent}%</strong><span>On track</span></div></div><div className="health-legend"><div><i className="legend-dot on-track"/><span>On track</span><strong>{onTrack}</strong></div><div><i className="legend-dot at-risk"/><span>At risk</span><strong>{projects.filter(p=>p.health==='At Risk').length}</strong></div><div><i className="legend-dot delayed"/><span>Delayed</span><strong>{delayed}</strong></div></div></div> : <div className="panel-empty">Health indicators will appear as project health is assessed.</div>}</section>
      <section className="studio-panel methodology-panel"><div className="studio-panel-heading"><div><span className="panel-kicker">WAYS OF WORKING</span><h2>Delivery mix</h2><p>Methodologies across your portfolio</p></div><span className="panel-index">A / 02</span></div><div className="methodology-list">{methodologyCounts.map(({method,count})=><div className="methodology-row" key={method}><span className={'method-dot ' + method.toLowerCase()}/><span>{method}</span><div className="method-bar"><i style={{width:projects.length ? (count/projects.length*100) + '%' : '0%'}}/></div><strong>{count}</strong></div>)}</div><div className="methodology-foot">{projects.length} projects · {projects.length ? 'Portfolio distribution' : 'No methodology data yet'}</div></section>
      <section className="studio-panel portfolio-panel"><div className="studio-panel-heading"><div><span className="panel-kicker">LIVE REGISTER</span><h2>Active portfolio</h2><p>Real projects stored in this workspace</p></div><button className="text-button" onClick={onOpenRegister}>View all <ArrowRight size={14}/></button></div>{loading ? <div className="panel-empty">Loading your portfolio…</div> : projects.length ? <div className="studio-project-list">{projects.slice(0,5).map(p=><button className="studio-project-row" key={p.id} onClick={()=>onSelect(p)}><span className={'project-symbol ' + p.methodology.toLowerCase()}>{p.methodology==='Agile'?'A':p.methodology==='Waterfall'?'W':'H'}</span><span className="studio-project-copy"><strong>{p.name}</strong><small>{p.code} · {p.methodology}</small></span><span className={'health-pill ' + (p.health==='On Track'?'green':p.health==='At Risk'?'amber':p.health==='Delayed'?'red':'neutral')}>{p.health}</span><ArrowRight size={15}/></button>)}</div> : <div className="panel-empty">Your first project will appear here. <button className="inline-action" onClick={onCreate}>Create a project <ArrowRight size={13}/></button></div>}</section>
      <section className="studio-panel milestone-panel"><div className="studio-panel-heading"><div><span className="panel-kicker">UPCOMING COMMITMENTS</span><h2>Target dates</h2><p>Project completion dates already recorded</p></div><span className="panel-index">A / 04</span></div>{datedProjects.length ? <div className="target-list">{datedProjects.map(p=><div className="target-row" key={p.id}><span className="target-marker"/><div><strong>{p.name}</strong><small>{p.code}</small></div><time>{p.targetDate}</time></div>)}</div> : <div className="panel-empty">Add target dates to projects to see upcoming commitments.</div>}<div className="quick-actions"><button onClick={onCreate}><Plus size={17}/><span>New project</span></button><button onClick={onOpenRegister}><BriefcaseBusiness size={17}/><span>Portfolio</span></button></div></section>
    </div><section className="studio-signoff"><div><Sparkles size={19}/><div><strong>One connected delivery model</strong><span>Delivery intelligence · Hybrid-native execution · Governance automation</span></div></div><span>PROJECTFLOW / STUDIO</span></section>
  </>
}

function ProjectProfile({ project, onBack, onEdit, onArchive, methodClass, healthClass }: { project: Project; onBack: () => void; onEdit: () => void; onArchive: () => void; methodClass: (m: Methodology) => string; healthClass: (h: ProjectHealth) => string }) {
  return <><button className="back-link" onClick={onBack}><ArrowLeft size={15}/> Back to projects</button><div className="welcome-row profile-welcome"><div><div className="eyebrow"><span className="eyebrow-dot"/> PROJECT PROFILE · {project.code}</div><h1>{project.name}</h1><p className="page-subtitle">{project.objective || 'No business objective has been added yet.'}</p></div><div className="profile-actions"><button className="secondary-button" onClick={onArchive}><Archive size={15}/> Archive</button><button className="primary-button" onClick={onEdit}>Edit project</button></div></div><section className="profile-summary"><div><span>METHODOLOGY</span><strong><i className={`method-pill ${methodClass(project.methodology)}`}>{project.methodology}</i></strong></div><div><span>STATUS</span><strong>{project.status}</strong></div><div><span>PRIORITY</span><strong>{project.priority}</strong></div><div><span>DELIVERY HEALTH</span><strong><i className={`health-pill ${healthClass(project.health)}`}>{project.health}</i></strong></div></section><div className="profile-grid"><section className="profile-card"><h2>Project definition</h2><p>Purpose, accountability and delivery approach.</p><dl><dt>Business objective</dt><dd>{project.objective || 'Not provided'}</dd><dt>Executive sponsor</dt><dd>{project.sponsor || 'Not assigned'}</dd><dt>Delivery owner</dt><dd>{project.deliveryOwner || 'Not assigned'}</dd><dt>Methodology</dt><dd>{project.methodology}</dd></dl></section><section className="profile-card"><h2>Delivery timeline</h2><p>Baseline dates for the project lifecycle.</p><dl><dt>Planned start</dt><dd>{project.startDate || 'Not set'}</dd><dt>Target completion</dt><dd>{project.targetDate || 'Not set'}</dd><dt>Created</dt><dd>{new Date(project.createdAt).toLocaleDateString()}</dd><dt>Last updated</dt><dd>{new Date(project.updatedAt).toLocaleDateString()}</dd></dl></section></div><section className="connected-workflows"><div><div className="eyebrow">CONNECTED WORKSPACE</div><h2>One project. Every delivery workflow.</h2><p>Lifecycle stages, work items, milestones, risks, decisions and reports will all reference this project identity—no disconnected duplicate records.</p></div><div className="workflow-chips"><span><Workflow size={14}/> Lifecycle</span><span><ListTodo size={14}/> Work items</span><span><CalendarDays size={14}/> Plan</span><span><AlertTriangle size={14}/> RAID</span><span><ShieldCheck size={14}/> Governance</span></div></section></>
}

function ModulePlaceholder({ active, onProjects }: { active: string; onProjects: () => void }) {
  return <><div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> CONNECTED DELIVERY WORKSPACE</div><h1>{active}</h1><p className="page-subtitle">This module will work from the same project records and shared delivery data.</p></div></div><section className="module-empty"><div className="empty-icon"><Workflow size={24}/></div><h2>Built on the project foundation</h2><p>Project register and local persistence are now the source of truth. The next workflow increments will connect this module to each project's lifecycle, work, plans, risks and governance records.</p><button className="secondary-button" onClick={onProjects}>Open project register <ArrowRight size={15}/></button></section></>
}

export default App
