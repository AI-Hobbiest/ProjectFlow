import { useState } from 'react'
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowUpRight, Bell, BriefcaseBusiness,
  CalendarDays, CheckCircle2, ChevronDown, CircleHelp, ClipboardCheck, Command,
  Gauge, LayoutDashboard, ListTodo, Menu, Plus, Search, Settings2, ShieldCheck,
  Sparkles, Target, Users, Workflow, X,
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
  { label: 'Reports & Analytics', icon: Activity, group: 'INSIGHTS' },
]

const metrics = [
  { label: 'Active projects', value: '08', change: '+2 this month', up: true, icon: BriefcaseBusiness, tone: 'blue' },
  { label: 'On-track delivery', value: '75%', change: '6 of 8 projects', up: true, icon: Target, tone: 'green' },
  { label: 'Open risks', value: '12', change: '3 critical', up: false, icon: AlertTriangle, tone: 'amber' },
  { label: 'Pending decisions', value: '04', change: '2 need attention', up: false, icon: ClipboardCheck, tone: 'violet' },
]

const projects = [
  { name: 'Core Banking Modernisation', code: 'CBM-024', method: 'Hybrid', progress: 68, health: 'On track', tone: 'green', due: '18 Mar 2027', owner: 'RK' },
  { name: 'Customer 360 Platform', code: 'C360-011', method: 'Agile', progress: 42, health: 'At risk', tone: 'amber', due: '02 Apr 2027', owner: 'SP' },
  { name: 'Payments Regulatory Upgrade', code: 'PRU-008', method: 'Waterfall', progress: 81, health: 'On track', tone: 'green', due: '21 Feb 2027', owner: 'AM' },
  { name: 'Data Centre Exit', code: 'DCE-015', method: 'Hybrid', progress: 29, health: 'Delayed', tone: 'red', due: '30 May 2027', owner: 'JK' },
]

const actions = [
  { title: 'Review UAT entry criteria', project: 'Core Banking Modernisation', date: 'Today', type: 'Approval', tone: 'amber' },
  { title: 'Update API dependency risk', project: 'Customer 360 Platform', date: 'Today', type: 'Risk action', tone: 'red' },
  { title: 'Confirm sprint 12 scope', project: 'Payments Regulatory Upgrade', date: 'Tomorrow', type: 'Decision', tone: 'violet' },
]

function App() {
  const [active, setActive] = useState('Executive Dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [showNotice, setShowNotice] = useState(true)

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
          {['WORKSPACE', 'DELIVERY', 'CONTROL', 'INSIGHTS'].map(group => (
            <div className="nav-group" key={group}>
              {!collapsed && <div className="nav-heading">{group}</div>}
              {navigation.filter(item => item.group === group).map(item => {
                const Icon = item.icon
                return <button key={item.label} title={collapsed ? item.label : undefined} className={`nav-item ${active === item.label ? 'active' : ''}`} onClick={() => setActive(item.label)}><Icon size={17} /><span>{!collapsed && item.label}</span>{!collapsed && item.label === 'Risk Management' && <i className="nav-count">3</i>}</button>
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button className="nav-item"><Users size={17} /><span>{!collapsed && 'Team & Resources'}</span></button>
          <button className="nav-item"><Settings2 size={17} /><span>{!collapsed && 'Administration'}</span></button>
          <div className="profile-row"><div className="profile-avatar">JP</div>{!collapsed && <div className="profile-copy"><strong>Project Owner</strong><span>Personal edition</span></div>}{!collapsed && <ChevronDown size={15} />}</div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{active}</strong></div>
          <div className="topbar-actions">
            <button className="search-trigger"><Search size={16} /><span>Search anything</span><kbd>⌘ K</kbd></button>
            <button className="icon-button" aria-label="Help"><CircleHelp size={18} /></button>
            <button className="icon-button notification-button" aria-label="Notifications"><Bell size={18} /><i /></button>
            <div className="top-avatar">JP</div>
          </div>
        </header>

        <div className="page-content">
          <div className="welcome-row">
            <div>
              <div className="eyebrow"><span className="eyebrow-dot" /> TUESDAY, 15 DECEMBER 2026</div>
              <h1>{active === 'Executive Dashboard' ? 'Good afternoon.' : active}</h1>
              <p className="page-subtitle">{active === 'Executive Dashboard' ? 'Here’s the delivery pulse across your workspace.' : 'Your workspace is ready. This area will be built out in the next feature increments.'}</p>
            </div>
            <button className="primary-button"><Plus size={17} /> New project</button>
          </div>

          {showNotice && <div className="notice"><div className="notice-icon"><Sparkles size={17} /></div><div><strong>Your delivery command centre starts here</strong><span>One view across Waterfall, Agile and Hybrid delivery — with governance and risk built in.</span></div><button className="notice-close" onClick={() => setShowNotice(false)} aria-label="Dismiss"><X size={16} /></button></div>}

          <section className="metric-grid">
            {metrics.map(metric => {
              const Icon = metric.icon
              return <article className="metric-card" key={metric.label}><div className="metric-top"><span>{metric.label}</span><div className={`metric-icon ${metric.tone}`}><Icon size={17} /></div></div><div className="metric-value">{metric.value}</div><div className={`metric-change ${metric.up ? 'positive' : 'attention'}`}>{metric.up ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}{metric.change}</div></article>
            })}
          </section>

          <div className="section-heading"><div><h2>Delivery portfolio</h2><p>Snapshot of your active initiatives</p></div><button className="text-button">View portfolio <ArrowUpRight size={15} /></button></div>
          <section className="portfolio-card">
            <div className="table-wrap"><table><thead><tr><th>PROJECT</th><th>METHODOLOGY</th><th>PROGRESS</th><th>HEALTH</th><th>TARGET DATE</th><th>OWNER</th></tr></thead><tbody>
              {projects.map(project => <tr key={project.code}><td><div className="project-name">{project.name}</div><div className="project-code">{project.code}</div></td><td><span className={`method-pill ${project.method.toLowerCase()}`}>{project.method}</span></td><td><div className="progress-cell"><div className="progress-track"><div className="progress-fill" style={{ width: `${project.progress}%` }} /></div><span>{project.progress}%</span></div></td><td><span className={`health-pill ${project.tone}`}><i />{project.health}</span></td><td className="date-cell">{project.due}</td><td><div className="owner-avatar">{project.owner}</div></td></tr>)}
            </tbody></table></div>
            <div className="table-footer"><span>Showing 4 of 8 active projects</span><button className="text-button">View all projects <ArrowUpRight size={14} /></button></div>
          </section>

          <div className="bottom-grid">
            <section className="panel">
              <div className="panel-heading"><div><h2>Needs your attention</h2><p>Items requiring a decision or action</p></div><span className="small-count">03</span></div>
              <div className="action-list">{actions.map((item, index) => <div className="action-item" key={item.title}><div className={`action-marker ${item.tone}`}>{item.tone === 'green' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}</div><div className="action-copy"><strong>{item.title}</strong><span>{item.project}</span></div><div className="action-meta"><span className={`action-type ${item.tone}`}>{item.type}</span><small>{item.date}</small></div></div>)}</div>
              <button className="panel-link">Open governance centre <ArrowUpRight size={14} /></button>
            </section>
            <section className="panel intelligence-panel">
              <div className="panel-heading"><div><div className="intelligence-label"><Sparkles size={14} /> DELIVERY INTELLIGENCE</div><h2>Early signals</h2><p>Rule-based insights from your portfolio</p></div><div className="pulse-icon"><Activity size={18} /></div></div>
              <div className="signal-card"><div className="signal-top"><span className="signal-dot amber-dot" /> Schedule exposure</div><strong>Customer 360 Platform</strong><p>Two unresolved dependencies may affect the next milestone.</p><button>Review exposure <ArrowUpRight size={13} /></button></div>
              <div className="signal-foot"><ShieldCheck size={14} /> Insights will show their source and calculation.</div>
            </section>
          </div>
          <footer className="app-footer"><span>PROJECTFLOW <b>0.1.0</b></span><span>Local-first workspace <i /> Cloud sync not connected</span></footer>
        </div>
      </main>
    </div>
  )
}

export default App
