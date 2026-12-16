import { useState } from 'react'
import {
  Activity, AlertTriangle, ArrowRight, Bell, Blocks, BookOpenCheck, BriefcaseBusiness,
  CalendarDays, CheckCircle2, ChevronDown, CircleHelp, ClipboardCheck, Command,
  FileBarChart, Gauge, GitBranch, LayoutDashboard, ListTodo, Menu, Plus, Search,
  Settings2, ShieldCheck, Sparkles, Target, Users, Workflow, X,
} from 'lucide-react'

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

const projects = [
  { name: 'Core Banking Modernisation', code: 'CBM-024', method: 'Hybrid', progress: 68, health: 'On track', tone: 'green', due: '18 Mar 2027', owner: 'RK' },
  { name: 'Customer 360 Platform', code: 'C360-011', method: 'Agile', progress: 42, health: 'At risk', tone: 'amber', due: '02 Apr 2027', owner: 'SP' },
  { name: 'Payments Regulatory Upgrade', code: 'PRU-008', method: 'Waterfall', progress: 81, health: 'On track', tone: 'green', due: '21 Feb 2027', owner: 'AM' },
  { name: 'Data Centre Exit', code: 'DCE-015', method: 'Hybrid', progress: 29, health: 'Delayed', tone: 'red', due: '30 May 2027', owner: 'JK' },
]

const pageInfo: Record<string, { eyebrow: string; description: string; icon: typeof BriefcaseBusiness; cards: { title: string; value: string; note: string }[]; sections: { title: string; description: string; items: string[] }[] }> = {
  'My Delivery Cockpit': {
    eyebrow: 'PERSONAL WORKSPACE', description: 'Your priorities, commitments and follow-ups in one focused view.', icon: Gauge,
    cards: [{ title: 'My open actions', value: '—', note: 'Assigned to you' }, { title: 'Due this week', value: '—', note: 'Upcoming commitments' }, { title: 'Decisions waiting', value: '—', note: 'Your input needed' }],
    sections: [{ title: 'My action queue', description: 'A consolidated list across all your projects.', items: ['Actions assigned to me', 'Overdue commitments', 'Upcoming milestones'] }, { title: 'My project watchlist', description: 'Keep the delivery items that matter most close at hand.', items: ['Pinned projects', 'Recently viewed', 'Updates since last visit'] }],
  },
  'Projects & Portfolio': {
    eyebrow: 'DELIVERY OVERVIEW', description: 'Create, organise and monitor initiatives across your portfolio.', icon: BriefcaseBusiness,
    cards: [{ title: 'Projects', value: '—', note: 'Across all statuses' }, { title: 'Portfolio health', value: '—', note: 'Based on delivery signals' }, { title: 'Unassigned owners', value: '—', note: 'Ownership gaps' }],
    sections: [{ title: 'Project register', description: 'The source of truth for scope, ownership, methodology and delivery health.', items: ['Project profile and objectives', 'Sponsor, delivery lead and team', 'Methodology: Waterfall, Agile or Hybrid'] }, { title: 'Portfolio controls', description: 'Group and compare initiatives without losing project-level detail.', items: ['Portfolio views and filters', 'Prioritisation and dependencies', 'Project stage and health'] }],
  },
  'Lifecycle Management': {
    eyebrow: 'DELIVERY FRAMEWORK', description: 'Manage the complete delivery lifecycle, with governance gates and methodology-specific execution.', icon: Workflow,
    cards: [{ title: 'Lifecycle model', value: '3', note: 'Waterfall · Agile · Hybrid' }, { title: 'Stage gates', value: '—', note: 'Configured per project' }, { title: 'Gate decisions', value: '—', note: 'Evidence and approvals' }],
    sections: [{ title: 'Waterfall lifecycle', description: 'A structured phase-and-gate path from initiation through closure.', items: ['Initiation and planning', 'Design, development and testing', 'SIT, UAT, deployment, hypercare and closure'] }, { title: 'Agile delivery', description: 'Iterative execution with product and engineering work structures.', items: ['Epics, features and user stories', 'Backlog, sprint and release planning', 'Definition of ready / done and acceptance'] }, { title: 'Hybrid delivery', description: 'Combine common governance with iterative team execution.', items: ['Shared governance milestones', 'Agile work inside delivery phases', 'Traceability from outcomes to releases'] }],
  },
  'Boards & Work Items': {
    eyebrow: 'EXECUTION MANAGEMENT', description: 'Plan and move work visually, from portfolio outcomes to team-level tasks.', icon: ListTodo,
    cards: [{ title: 'Backlog items', value: '—', note: 'Stories, tasks and bugs' }, { title: 'Active iterations', value: '—', note: 'Current sprint cycles' }, { title: 'Blocked work', value: '—', note: 'Needs intervention' }],
    sections: [{ title: 'Work hierarchy', description: 'Keep strategy and delivery connected through a consistent hierarchy.', items: ['Initiative → Epic → Feature', 'User story → Task / Bug', 'Acceptance criteria and dependencies'] }, { title: 'Visual execution', description: 'Drag work across configurable states and swimlanes.', items: ['Kanban and Scrum boards', 'WIP limits and blocked indicators', 'Bulk edit, filters and saved views'] }],
  },
  'Timeline & Planning': {
    eyebrow: 'SCHEDULE & DEPENDENCIES', description: 'Build realistic plans and understand the impact of change across milestones.', icon: CalendarDays,
    cards: [{ title: 'Milestones', value: '—', note: 'Planned delivery points' }, { title: 'Dependencies', value: '—', note: 'Cross-team relationships' }, { title: 'Schedule variance', value: '—', note: 'Baseline versus forecast' }],
    sections: [{ title: 'Planning workspace', description: 'Plan at the level that suits the delivery method.', items: ['Gantt timeline and critical path', 'Sprint and release calendar', 'Milestone baselines and forecasts'] }, { title: 'Dependency management', description: 'Make sequencing and downstream impact visible.', items: ['Predecessor / successor links', 'Cross-project dependencies', 'Impact analysis when dates move'] }],
  },
  'Risk Management': {
    eyebrow: 'DELIVERY ASSURANCE', description: 'Identify, assess and actively manage risks, assumptions, issues and dependencies.', icon: AlertTriangle,
    cards: [{ title: 'Open risks', value: '—', note: 'Across active projects' }, { title: 'High exposure', value: '—', note: 'Priority attention' }, { title: 'Mitigations overdue', value: '—', note: 'Action follow-up' }],
    sections: [{ title: 'RAID register', description: 'One consistent control model with project and portfolio views.', items: ['Risk, assumption, issue and dependency records', 'Probability × impact scoring and exposure', 'Owner, response, due date and status'] }, { title: 'Risk response', description: 'Turn risk visibility into accountable action.', items: ['Mitigation and contingency plans', 'Escalation thresholds and triggers', 'Risk trend and ageing analysis'] }],
  },
  'Governance Centre': {
    eyebrow: 'CONTROL & ACCOUNTABILITY', description: 'Bring decisions, approvals, evidence and governance cadence into one place.', icon: ShieldCheck,
    cards: [{ title: 'Pending approvals', value: '—', note: 'Awaiting a decision' }, { title: 'Governance actions', value: '—', note: 'Open follow-ups' }, { title: 'Evidence gaps', value: '—', note: 'Required artefacts' }],
    sections: [{ title: 'Governance workflow', description: 'Consistent controls without slowing delivery teams down.', items: ['Stage-gate reviews and sign-offs', 'Decision log with rationale and owner', 'Evidence checklist and audit trail'] }, { title: 'Governance calendar', description: 'Keep forums, checkpoints and obligations visible.', items: ['SteerCo and working group cadence', 'RAID and milestone reviews', 'Escalations and action tracking'] }],
  },
  'Delivery Intelligence': {
    eyebrow: 'DELIVERY INTELLIGENCE', description: 'Convert delivery data into explainable early warnings and practical recommendations.', icon: Sparkles,
    cards: [{ title: 'Signals detected', value: '—', note: 'Rules and thresholds' }, { title: 'Emerging trends', value: '—', note: 'Across delivery data' }, { title: 'Actions suggested', value: '—', note: 'Human-reviewed' }],
    sections: [{ title: 'Early warning signals', description: 'Spot patterns before they become delivery surprises.', items: ['Milestone slippage and velocity changes', 'Risk concentration and ageing actions', 'Dependency bottlenecks and capacity pressure'] }, { title: 'Explainable recommendations', description: 'Every insight should show why it appeared and what data supports it.', items: ['Evidence and calculation behind each signal', 'Suggested next actions and accountable owner', 'Accept, dismiss or track recommendation'] }],
  },
  'Reports & Analytics': {
    eyebrow: 'PERFORMANCE & INSIGHT', description: 'Understand delivery performance at project, programme and portfolio level.', icon: FileBarChart,
    cards: [{ title: 'Saved reports', value: '—', note: 'Reusable reporting views' }, { title: 'Portfolio trends', value: '—', note: 'Health over time' }, { title: 'Export formats', value: 'CSV / PDF', note: 'Shareable outputs' }],
    sections: [{ title: 'Delivery reporting', description: 'Consistent reporting for different audiences and methodologies.', items: ['Executive portfolio status', 'Milestone and schedule performance', 'RAID, financials and resource reports'] }, { title: 'Analysis workspace', description: 'Explore trends and produce evidence-led updates.', items: ['Configurable filters and date ranges', 'Drill-down from portfolio to work item', 'Export and reporting snapshots'] }],
  },
  'Team & Resources': {
    eyebrow: 'PEOPLE & CAPACITY', description: 'Understand ownership, team structure, availability and delivery capacity.', icon: Users,
    cards: [{ title: 'Team members', value: '—', note: 'Across the workspace' }, { title: 'Capacity', value: '—', note: 'Planned availability' }, { title: 'Allocation conflicts', value: '—', note: 'Potential overbooking' }],
    sections: [{ title: 'Resource planning', description: 'Connect people and skills to delivery commitments.', items: ['Roles, skills and team membership', 'Capacity and allocation planning', 'Workload and utilisation views'] }, { title: 'Ownership', description: 'Make accountability clear throughout the lifecycle.', items: ['RACI and responsibility mapping', 'Action and deliverable ownership', 'Resource demand by phase or sprint'] }],
  },
  Administration: {
    eyebrow: 'WORKSPACE CONFIGURATION', description: 'Configure the ProjectFlow workspace, standards and reusable delivery templates.', icon: Settings2,
    cards: [{ title: 'Workspace', value: 'Local', note: 'Current storage mode' }, { title: 'Templates', value: '—', note: 'Reusable frameworks' }, { title: 'Integrations', value: 'Not connected', note: 'Future capability' }],
    sections: [{ title: 'Workspace settings', description: 'Set up the defaults that make ProjectFlow feel like your delivery environment.', items: ['Profile, preferences and theme', 'Statuses, fields and numbering', 'Local data backup and restore'] }, { title: 'Delivery standards', description: 'Build repeatable practices without forcing every project into one method.', items: ['Waterfall, Agile and Hybrid templates', 'Banking and IT delivery playbooks', 'Custom lifecycle and governance rules'] }],
  },
}

function App() {
  const [active, setActive] = useState('Executive Dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [showNotice, setShowNotice] = useState(true)
  const [query, setQuery] = useState('')
  const selectedPage = pageInfo[active]
  const SelectedIcon = selectedPage?.icon

  return (
    <div className="app-shell">
      <aside className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''}`}>
        <div className="brand">
          <div className="brand-mark"><Command size={19} strokeWidth={2.5} /></div>
          {!collapsed && <div><div className="brand-name">projectflow<span>.</span></div><div className="brand-caption">DELIVERY MANAGEMENT</div></div>}
          <button className="icon-button sidebar-toggle" onClick={() => setCollapsed(!collapsed)} aria-label="Toggle sidebar"><Menu size={18} /></button>
        </div>
        <div className="workspace-switch">
          <div className="workspace-avatar">JP</div>
          {!collapsed && <div className="workspace-copy"><strong>Personal workspace</strong><span>Local environment</span></div>}
          {!collapsed && <ChevronDown size={15} className="muted-icon" />}
        </div>
        <nav className="nav-list">
          {['WORKSPACE', 'DELIVERY', 'CONTROL', 'INSIGHTS', 'SETUP'].map(group => (
            <div className="nav-group" key={group}>
              {!collapsed && <div className="nav-heading">{group}</div>}
              {navigation.filter(item => item.group === group).map(item => {
                const Icon = item.icon
                return <button key={item.label} title={collapsed ? item.label : undefined} className={`nav-item ${active === item.label ? 'active' : ''}`} onClick={() => setActive(item.label)}><Icon size={17} /><span>{!collapsed && item.label}</span>{!collapsed && item.label === 'Risk Management' && <i className="nav-count">!</i>}</button>
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="profile-row"><div className="profile-avatar">JP</div>{!collapsed && <div className="profile-copy"><strong>Project Owner</strong><span>Personal edition</span></div>}{!collapsed && <ChevronDown size={15} />}</div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{active}</strong></div>
          <div className="topbar-actions">
            <label className="search-trigger"><Search size={16} /><input aria-label="Search workspace" placeholder="Search workspace" value={query} onChange={e => setQuery(e.target.value)} /><kbd>⌘ K</kbd></label>
            <button className="icon-button" aria-label="Help"><CircleHelp size={18} /></button>
            <button className="icon-button notification-button" aria-label="Notifications"><Bell size={18} /></button>
            <div className="top-avatar">JP</div>
          </div>
        </header>

        <div className="page-content">
          {active === 'Executive Dashboard' ? (
            <>
              <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot" /> YOUR DELIVERY OVERVIEW</div><h1>Good afternoon.</h1><p className="page-subtitle">A clear view of delivery health, decisions and what needs attention.</p></div><span className="workspace-tag">PERSONAL WORKSPACE</span></div>
              {showNotice && <div className="notice"><div className="notice-icon"><Sparkles size={17} /></div><div><strong>Your delivery command centre starts here</strong><span>One connected workspace for Waterfall, Agile and Hybrid delivery — with governance and risk built in.</span></div><button className="notice-close" onClick={() => setShowNotice(false)} aria-label="Dismiss"><X size={16} /></button></div>}
              <div className="demo-note"><span className="demo-dot" /> Preview workspace · figures and project records are illustrative, not live project data.</div>
              <section className="metric-grid">
                {[{ label: 'Active projects', value: '08', note: 'Across your portfolio', icon: BriefcaseBusiness, tone: 'blue' }, { label: 'On-track delivery', value: '75%', note: '6 of 8 projects', icon: Target, tone: 'green' }, { label: 'Open risks', value: '12', note: '3 high exposure', icon: AlertTriangle, tone: 'amber' }, { label: 'Pending decisions', value: '04', note: '2 need attention', icon: ClipboardCheck, tone: 'violet' }].map(m => { const Icon = m.icon; return <article className="metric-card" key={m.label}><div className="metric-top"><span>{m.label}</span><div className={`metric-icon ${m.tone}`}><Icon size={17} /></div></div><div className="metric-value">{m.value}</div><div className="metric-note">{m.note}</div></article> })}
              </section>
              <div className="section-heading"><div><h2>Delivery portfolio</h2><p>Illustrative project records · your actual register will appear here</p></div><button className="text-button" onClick={() => setActive('Projects & Portfolio')}>Explore portfolio <ArrowRight size={15} /></button></div>
              <section className="portfolio-card"><div className="table-wrap"><table><thead><tr><th>PROJECT</th><th>METHODOLOGY</th><th>PROGRESS</th><th>HEALTH</th><th>TARGET DATE</th><th>OWNER</th></tr></thead><tbody>{projects.map(p => <tr key={p.code}><td><div className="project-name">{p.name}</div><div className="project-code">{p.code}</div></td><td><span className={`method-pill ${p.method.toLowerCase()}`}>{p.method}</span></td><td><div className="progress-cell"><div className="progress-track"><div className="progress-fill" style={{ width: `${p.progress}%` }} /></div><span>{p.progress}%</span></div></td><td><span className={`health-pill ${p.tone}`}><i />{p.health}</span></td><td className="date-cell">{p.due}</td><td><div className="owner-avatar">{p.owner}</div></td></tr>)}</tbody></table></div><div className="table-footer"><span>Sample data · 4 illustrative projects</span><button className="text-button" onClick={() => setActive('Projects & Portfolio')}>Open project register <ArrowRight size={14} /></button></div></section>
              <div className="bottom-grid"><section className="panel"><div className="panel-heading"><div><h2>Delivery priorities</h2><p>Examples of the actions this workspace will surface</p></div><span className="small-count">03</span></div><div className="action-list">{['Review UAT entry criteria','Update API dependency risk','Confirm sprint scope'].map((t,i)=><div className="action-item" key={t}><div className={`action-marker ${i===1?'red':i===2?'violet':'amber'}`}><AlertTriangle size={16}/></div><div className="action-copy"><strong>{t}</strong><span>{['Core Banking Modernisation','Customer 360 Platform','Payments Regulatory Upgrade'][i]}</span></div><span className="action-date">{i===2?'Tomorrow':'Today'}</span></div>)}</div><button className="panel-link" onClick={() => setActive('Governance Centre')}>Open governance centre <ArrowRight size={14}/></button></section>
              <section className="panel intelligence-panel"><div className="panel-heading"><div><div className="intelligence-label"><Sparkles size={14}/> DELIVERY INTELLIGENCE</div><h2>Early signals</h2><p>Explainable delivery insights</p></div><div className="pulse-icon"><Activity size={18}/></div></div><div className="signal-card"><div className="signal-top"><span className="signal-dot amber-dot"/> SAMPLE SIGNAL</div><strong>Dependency exposure</strong><p>When enabled, ProjectFlow will flag dependencies that could affect upcoming milestones and show the evidence behind each signal.</p><button onClick={() => setActive('Delivery Intelligence')}>Explore intelligence <ArrowRight size={13}/></button></div><div className="signal-foot"><ShieldCheck size={14}/> Insights will show their source and calculation.</div></section></div>
            </>
          ) : selectedPage ? (
            <>
              <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/>{selectedPage.eyebrow}</div><h1>{active}</h1><p className="page-subtitle">{selectedPage.description}</p></div><div className="page-icon"><SelectedIcon size={23}/></div></div>
              <div className="demo-note"><span className="demo-dot"/> Module blueprint · these are planned capabilities; live records and workflows will be added incrementally.</div>
              <section className="module-metrics">{selectedPage.cards.map((card,i)=><article className="module-metric" key={card.title}><span>{card.title}</span><strong>{card.value}</strong><small>{card.note}</small></article>)}</section>
              <div className="module-section-grid">{selectedPage.sections.map((section,i)=><section className="module-card" key={section.title}><div className="module-card-head"><div className="module-card-icon"><Blocks size={17}/></div><span className="module-index">0{i+1}</span></div><h2>{section.title}</h2><p>{section.description}</p><ul>{section.items.map(item=><li key={item}><CheckCircle2 size={14}/><span>{item}</span></li>)}</ul><div className="module-card-foot"><span>PLANNED CAPABILITY</span><ArrowRight size={15}/></div></section>)}</div>
              <section className="roadmap-panel"><div className="roadmap-icon"><BookOpenCheck size={18}/></div><div><strong>Built in increments, not mock buttons</strong><p>Next, we’ll turn this module blueprint into working screens with real local data, usable forms and connected workflows. Your existing navigation will stay consistent.</p></div></section>
            </>
          ) : null}
          <footer className="app-footer"><span>PROJECTFLOW <b>0.2.0</b></span><span>Local-first foundation <i/> Cloud sync is planned, not connected</span></footer>
        </div>
      </main>
    </div>
  )
}

export default App
