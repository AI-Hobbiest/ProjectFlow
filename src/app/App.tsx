import { useEffect, useMemo, useState } from 'react'
import {
  Activity, AlertTriangle, Archive, ArrowLeft, ArrowRight, Bell, BriefcaseBusiness,
  CalendarDays, Check, ChevronDown, CircleHelp, Command, FileBarChart, Gauge,
  LayoutDashboard, ListTodo, Menu, Plus, Settings2, ShieldCheck,
  Sparkles, Users, Workflow, X, Sun, Moon,
} from 'lucide-react'
import { DEFAULT_PROJECT_TYPE, projectTypes, type Methodology, type Project, type ProjectHealth, type ProjectInput, type ProjectPriority, type ProjectStatus } from '../domain/project'
import { assessProjectHealth, type ProjectHealthAssessment } from '../domain/projectHealth'
import type { FlowRecord } from '../domain/flowRecord'
import { projectRepository } from '../data/projectFlowRuntime'
import { projectFlowStore, getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { canAccessProject, canCreateProjects, canPerform, getAvailableRoles, roleCanReadModule, projectRoles, workspaceRoles, type AccessContext, type ProjectRole, type UserRole, type WorkspaceRole } from '../domain/accessControl'
import { mergeWorkspaceRoleAssignments } from '../domain/workspaceRoleMerge'
import { upsertProjectLeadershipAssignments, type WorkspaceUser, type ProjectAssignment } from '../domain/workspaceUser'
import PhaseOneModules from './PhaseOneModules'
import { defaultRoleModuleConfig } from './RoleModuleManagement'
import GlobalSearch, { type GlobalSearchTarget } from './GlobalSearch'
import ProjectHealthManagement from './ProjectHealthManagement'
import PatchManagement from './PatchManagement'
import { createSampleProject } from '../data/sampleProject'
import Login from './Login'
import DatabaseGate from './DatabaseGate'
import { endSession, restoreSession, type AuthAccount } from '../auth/auth'
import SyncHealthIndicator from './SyncHealthIndicator'
import { isLocalProjectFlowRuntime, setLocalProjectFlowRole } from '../data/localApiProjectFlowStore'

const navigation = [
  { label: 'Executive Dashboard', icon: LayoutDashboard, group: 'WORKSPACE', tone:'violet' },
  { label: 'My Delivery Cockpit', icon: Gauge, group: 'WORKSPACE', tone:'cyan' },
  { label: 'Projects & Portfolio', icon: BriefcaseBusiness, group: 'DELIVERY', tone:'blue' },
  { label: 'Lifecycle Management', icon: Workflow, group: 'DELIVERY', tone:'indigo' },
  { label: 'Boards & Work Items', icon: ListTodo, group: 'DELIVERY', tone:'orange' },
  { label: 'Timeline & Planning', icon: CalendarDays, group: 'DELIVERY', tone:'teal' },
  { label: 'Risk Management', icon: AlertTriangle, group: 'CONTROL', tone:'rose' },
  { label: 'Governance Centre', icon: ShieldCheck, group: 'CONTROL', tone:'amber' },
  { label: 'Delivery Intelligence', icon: Sparkles, group: 'CONTROL', tone:'purple' },
  { label: 'Project Health', icon: Activity, group: 'CONTROL', tone:'rose' },
  { label: 'Reports & Analytics', icon: FileBarChart, group: 'INSIGHTS', tone:'green' },
  { label: 'Finance Management', icon: FileBarChart, group: 'INSIGHTS', tone:'emerald' },
  { label: 'Resource Management', icon: Users, group: 'DELIVERY', tone:'pink' },
  { label: 'Administration', icon: Settings2, group: 'SETUP', tone:'slate' },
]

const emptyInput: ProjectInput = {
  name: '', code: '', objective: '', sponsor: '', deliveryOwner: '',
  projectType: DEFAULT_PROJECT_TYPE, methodology: 'Hybrid', startDate: '', targetDate: '', priority: 'Medium',
  status: 'Proposed', health: 'Not Assessed',
}
const statuses: ProjectStatus[] = ['Proposed', 'Active', 'On Hold', 'Completed']
const methods: Methodology[] = ['Waterfall', 'Agile', 'Hybrid']
const priorities: ProjectPriority[] = ['Critical', 'High', 'Medium', 'Low']
const initials = (name:string) => name.trim().split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0]?.toUpperCase()||'').join('') || 'U'

function WorkspaceApp({ account, onLogout }: { account: AuthAccount; onLogout: () => void }) {
  const [active, setActive] = useState('Executive Dashboard')
  const [expandedNav, setExpandedNav] = useState('')
  const [adminSection, setAdminSection] = useState('Role & Module Management')
  const [resourceSection, setResourceSection] = useState<'Employee Directory' | 'Project Allocations' | 'Capacity Planning'>('Employee Directory')
  const [collapsed, setCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (localStorage.getItem('projectflow-theme') as 'light' | 'dark') || 'light')
  const [fontFamily, setFontFamily] = useState<'system' | 'calibri' | 'segoe' | 'arial'>(() => (localStorage.getItem('projectflow-font-family') as 'system' | 'calibri' | 'segoe' | 'arial') || 'system')
  const [fontSize, setFontSize] = useState<'standard' | 'comfortable'>(() => (localStorage.getItem('projectflow-font-size') as 'standard' | 'comfortable') || 'standard')
  const [pendingModuleAnchor, setPendingModuleAnchor] = useState<'overview' | 'work-area' | null>(null)
  const [workspaceBranding,setWorkspaceBranding]=useState<{organizationName:string;organizationLogo:string}>({organizationName:'',organizationLogo:''})
  const [portfolioColumnFilters,setPortfolioColumnFilters]=useState<Record<string,string>>({})
  useEffect(() => { localStorage.setItem('projectflow-theme', theme) }, [theme])
  useEffect(() => { localStorage.setItem('projectflow-font-family', fontFamily) }, [fontFamily])
  useEffect(() => { localStorage.setItem('projectflow-font-size', fontSize) }, [fontSize])
  useEffect(()=>{let active=true;void projectFlowStore.audit.list({where:{projectId:'__workspace__',type:'workspace-branding'},orderBy:'updatedAt',direction:'desc'}).then(records=>{if(!active||!records[0])return;try{const saved=JSON.parse(records[0].description||'{}') as {organizationName?:string;organizationLogo?:string};setWorkspaceBranding({organizationName:saved.organizationName||'',organizationLogo:saved.organizationLogo||''})}catch{setWorkspaceBranding({organizationName:'',organizationLogo:''})}}).catch(()=>undefined);return()=>{active=false}},[])
  useEffect(() => {
    if (!pendingModuleAnchor) return
    const targetId = pendingModuleAnchor === 'overview' ? 'module-overview-anchor' : 'module-work-area-anchor'
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setPendingModuleAnchor(null)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [active, pendingModuleAnchor])
  const [projects, setProjects] = useState<Project[]>([])
  const [healthAssessments, setHealthAssessments] = useState<Record<string, ProjectHealthAssessment>>({})
  const [directoryUsers, setDirectoryUsers] = useState<WorkspaceUser[]>([])
  const [memberships, setMemberships] = useState<ProjectAssignment[]>([])
  const [moduleAccessConfig, setModuleAccessConfig] = useState(defaultRoleModuleConfig)
  const [selectedUserId] = useState(account.userId)
  const [activeRole, setActiveRole] = useState<UserRole>(account.workspaceRole ?? account.workspaceRoles?.[0] ?? account.projectRoles?.[0] ?? 'Viewer')
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState(false)
  const [editing, setEditing] = useState<Project | null>(null)
  const [selected, setSelected] = useState<Project | null>(null)
  const [searchTarget, setSearchTarget] = useState<GlobalSearchTarget | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [form, setForm] = useState<ProjectInput>(emptyInput)
  const [projectManagerId, setProjectManagerId] = useState('')
  const [backupProjectManagerId, setBackupProjectManagerId] = useState('')
  const [error, setError] = useState('')
  const [loadingSample, setLoadingSample] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)

  const refresh = async () => {
    setLoading(true)
    try {
      const [projectRows, userRows, membershipRows, workItems, milestones, risks, accessRows] = await Promise.all([
        projectRepository.list(), projectFlowStore.users.list(), projectFlowStore.memberships.list(),
        projectFlowStore.workItems.list(), projectFlowStore.milestones.list(), projectFlowStore.risks.list(),
        projectFlowStore.audit.list({ where: { type: 'role-module-config' }, orderBy: 'updatedAt', direction: 'desc' }),
      ])
      const assessments = Object.fromEntries(projectRows.map(project => [
        project.id,
        assessProjectHealth(project,
          workItems.filter(row => row.projectId === project.id) as FlowRecord[],
          milestones.filter(row => row.projectId === project.id) as FlowRecord[],
          risks.filter(row => row.projectId === project.id) as FlowRecord[],
        ),
      ]))
      const savedAccess = accessRows[0]?.description
      if (savedAccess) {
        try { const parsed = { ...defaultRoleModuleConfig, ...JSON.parse(savedAccess) }; setModuleAccessConfig(Object.fromEntries(Object.entries(parsed).map(([role, modules]) => [role, Object.fromEntries(Object.entries(modules as Record<string, boolean>).map(([module, enabled]) => [module, enabled && roleCanReadModule(role as UserRole, module)]))])) as typeof defaultRoleModuleConfig) }
        catch { setModuleAccessConfig(defaultRoleModuleConfig) }
      }
      setProjects(projectRows); setDirectoryUsers(userRows); setMemberships(membershipRows); setHealthAssessments(assessments)
    }
    catch { setError('Could not read the local project store. Please refresh the page.') }
    finally { setLoading(false) }
  }
  useEffect(() => { void refresh() }, [active])

  const selectedUser: WorkspaceUser | undefined = directoryUsers.find(user => user.id === selectedUserId && user.status === 'Active')
  const assignedWorkspaceRoles = selectedUser?.workspaceRoles ?? account.workspaceRoles ?? (selectedUser?.workspaceRole ? [selectedUser.workspaceRole] : account.workspaceRole ? [account.workspaceRole] : [])
  const adminAccount = assignedWorkspaceRoles.includes('Administrator')
  const availableRoles = useMemo<UserRole[]>(() => {
    return adminAccount ? [...workspaceRoles, ...projectRoles] : getAvailableRoles(assignedWorkspaceRoles, memberships, selectedUserId, selected?.id)
  }, [adminAccount, memberships, selectedUserId, assignedWorkspaceRoles.join('|'), selected?.id])
  useEffect(() => { if (availableRoles.length && !availableRoles.includes(activeRole)) setActiveRole(availableRoles[0]) }, [availableRoles.join('|')])
  useEffect(() => { if (activeRole !== 'Administrator' && ['User Management','Workspace Settings','Data & Sync','Application Updates'].includes(adminSection)) setAdminSection('Role & Module Management') }, [activeRole, adminSection])
  useEffect(() => { setResourceSection(['Administrator','Delivery Partner','Client Partner'].includes(activeRole) ? 'Employee Directory' : 'Project Allocations') }, [activeRole])
  const activeWorkspaceRole = (workspaceRoles as readonly string[]).includes(activeRole) ? activeRole as WorkspaceRole : undefined
  const activeProjectRole = (projectRoles as readonly string[]).includes(activeRole) ? activeRole as ProjectRole : undefined
  const previewAllProjects = adminAccount && activeRole !== 'Administrator'
  const accessContext: AccessContext | undefined = selectedUser ? { userId: selectedUser.id, workspaceRole: activeWorkspaceRole, activeProjectRole, previewAllProjects, projectMemberships: memberships } : undefined
  const visibleProjects = useMemo(() => selectedUserId ? (accessContext ? projects.filter(project => canAccessProject(accessContext, project.id)) : []) : projects, [projects, selectedUserId, memberships, activeRole, adminAccount, directoryUsers])
  const canCreate = Boolean(selectedUser && canCreateProjects(activeWorkspaceRole))
  const canAdminister = Boolean(adminAccount && activeRole === 'Administrator')
  const canLoadSample = canAdminister
  const visibleNavigation = useMemo(() => navigation.filter(item => moduleAccessConfig[activeRole]?.[item.label] === true && roleCanReadModule(activeRole, item.label)), [activeRole, moduleAccessConfig])
  useEffect(() => { if (selectedUser && visibleNavigation.length > 0 && !visibleNavigation.some(item => item.label === active)) setActive(visibleNavigation[0].label) }, [selectedUserId, active, activeRole, visibleNavigation])
  useEffect(() => {
    const syncCurrentUser = async () => {
      const now = new Date().toISOString()
      const existing = await projectFlowStore.users.getById(account.userId)
      const mergedWorkspaceRoles = mergeWorkspaceRoleAssignments(existing, account)
      await projectFlowStore.users.upsert({
        id: account.userId,
        displayName: account.displayName,
        email: account.email,
        workspaceRole: mergedWorkspaceRoles.workspaceRole,
        workspaceRoles: mergedWorkspaceRoles.workspaceRoles,
        status: 'Active',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      })
      await refresh()
    }
    void syncCurrentUser()
  }, [account.userId])
  // Keep the outbox actor context aligned with the live role switcher.
  // This runs only after the user has configured a sync identity; it never creates one.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const store = getActiveProjectFlowStore()
        const identity = await store.getSyncIdentity()
        if (!identity || cancelled) return
        if (identity.actorId === account.userId && identity.actorRole === activeRole) return
        await store.configureSyncIdentity({
          hubId: identity.hubId,
          deviceId: identity.deviceId,
          deviceName: identity.deviceName,
          actorId: account.userId,
          actorRole: activeRole,
        })
      } catch (error) {
        console.error('Unable to update ProjectFlow SQLite sync actor context.', error)
      }
    })()
    return () => { cancelled = true }
  }, [account.userId, activeRole])

  const canEditProject = (project: Project) => Boolean(accessContext && canPerform(accessContext, project.id, 'project.edit'))
  const canArchiveProject = (project: Project) => Boolean(accessContext && canPerform(accessContext, project.id, 'project.archive'))
  const projectRoleName = (projectId: string, role: ProjectAssignment['role']) => {
    const userId = memberships.find(item => item.projectId === projectId && item.role === role && item.active !== false)?.userId
    return directoryUsers.find(user => user.id === userId)?.displayName || 'Unassigned'
  }
  const filteredProjects = useMemo(() => visibleProjects.filter(p => {
    const matches = [p.name, p.code, p.projectType || DEFAULT_PROJECT_TYPE, p.sponsor, p.deliveryOwner].join(' ').toLowerCase().includes(query.toLowerCase())
    return matches && (filter === 'All' || p.status === filter)
  }), [visibleProjects, query, filter, directoryUsers])

  const openCreate = () => { if (!canCreate) return; setEditing(null); setForm(emptyInput); setProjectManagerId(''); setBackupProjectManagerId(''); setError(''); setModal(true) }
  const openEdit = (project: Project) => {
    setEditing(project)
    const { id: _id, createdAt: _created, updatedAt: _updated, archivedAt: _archived, ...input } = project
    void _id; void _created; void _updated; void _archived
    setForm(input)
    setProjectManagerId(memberships.find(item => item.projectId === project.id && item.role === 'Project Manager' && item.active !== false)?.userId || '')
    setBackupProjectManagerId(memberships.find(item => item.projectId === project.id && item.role === 'Backup PM' && item.active !== false)?.userId || '')
    setError(''); setModal(true)
  }
  const saveProject = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (editing ? !canEditProject(editing) : !canCreate) { setError('The selected role does not have permission to save this project.'); return }
    if (!form.name.trim() || !form.code.trim()) { setError('Project name and project code are required.'); return }
    if (form.targetDate && form.startDate && form.targetDate < form.startDate) { setError('Target date cannot be earlier than the start date.'); return }
    const activeUsers = directoryUsers.filter(user => user.status === 'Active')
    if (projectManagerId && !activeUsers.some(user => user.id === projectManagerId)) { setError('Choose an active Project Manager.'); return }
    if (backupProjectManagerId && !activeUsers.some(user => user.id === backupProjectManagerId)) { setError('Choose an active Backup PM.'); return }
    if (projectManagerId && projectManagerId === backupProjectManagerId) { setError('Project Manager and Backup PM must be different people.'); return }
    try {
      const normalized = { ...form, name: form.name.trim(), code: form.code.trim().toUpperCase() }
      const saved = editing ? await projectRepository.update(editing.id, normalized) : await projectRepository.create(normalized)
      const now = new Date().toISOString()
      await projectFlowStore.transaction(['memberships'], async () => {
        const current = await projectFlowStore.memberships.findMany({ projectId: saved.id })
        await projectFlowStore.memberships.upsertMany(upsertProjectLeadershipAssignments(
          current, saved.id, projectManagerId, backupProjectManagerId, now,
        ))
      })
      setModal(false); setEditing(null); setSelected(saved); await refresh()
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to save this project.') }
  }
  const archiveProject = async (project: Project) => {
    if (!window.confirm(`Retire "${project.name}"? It will be removed from active views but retained locally.`)) return
    await projectRepository.archive(project.id); setSelected(null); await refresh()
  }
  const loadSampleProject = async () => {
    if (!canLoadSample) return
    setLoadingSample(true); setError('')
    try { await createSampleProject(); await refresh(); setActive('Lifecycle Management'); setSelected(null) }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to create the sample project.') }
    finally { setLoadingSample(false) }
  }

  const methodClass = (method: Methodology) => method.toLowerCase()
  const healthClass = (health: ProjectHealth) => health === 'On Track' ? 'green' : health === 'At Risk' ? 'amber' : health === 'Delayed' ? 'red' : 'neutral'
  const statusClass = (status: ProjectStatus) => status.toLowerCase().replaceAll(' ', '-')

  return (
    <div className={`app-shell ${theme === 'dark' ? 'theme-dark' : 'theme-light'} font-family-${fontFamily} font-size-${fontSize}`}>
      <aside className={`app-sidebar command-sidebar ${collapsed ? 'sidebar-collapsed' : ''} ${mobileNavOpen ? 'mobile-nav-open' : ''}`}>
        <div className="brand command-brand">
          <div className="brand-mark command-mark"><Command size={19}/></div>
          {!collapsed && <><div className="command-wordmark"><div className="brand-name">projectflow<span>.</span></div><div className="brand-caption">MAKE DELIVERY MOVE</div>{workspaceBranding.organizationName ? <div className="brand-caption workspace-organisation-name">{workspaceBranding.organizationName}</div> : null}</div>{workspaceBranding.organizationLogo ? <img className="workspace-organisation-logo" src={workspaceBranding.organizationLogo} alt="Organisation logo"/> : null}</>}
          <button className="icon-button sidebar-toggle command-toggle" onClick={() => setCollapsed(!collapsed)} aria-label="Toggle navigation"><Menu size={18}/></button>
        </div>
        <div className="workspace-switch command-workspace">
          <div className="workspace-avatar"><Activity size={17}/></div>
          {!collapsed && <div className="workspace-copy"><span className="workspace-kicker">YOUR SPACE</span><strong>Personal workspace</strong><span>Local-first · This device</span></div>}
          {!collapsed && <ChevronDown size={15}/>}
        </div>
        <nav className="nav-list command-nav">
          {['WORKSPACE','DELIVERY','CONTROL','INSIGHTS','SETUP'].map(group => <div className="nav-group" key={group}>
            {!collapsed && <div className="nav-heading">{({WORKSPACE:'OVERVIEW',DELIVERY:'DELIVERY',CONTROL:'GOVERNANCE',INSIGHTS:'INSIGHTS',SETUP:'ADMINISTRATION'} as Record<string,string>)[group]}</div>}
            {visibleNavigation.filter(n => n.group === group).map(item => {
              const Icon = item.icon
              const moduleSubmenus: Record<string, string[]> = {
                'Lifecycle Management': ['Stage-gate overview', 'Stage register', 'Stage updates'],
                'Boards & Work Items': ['Workflow snapshot', 'Work board', 'Bulk work-item import'],
                'Timeline & Planning': ['Schedule preview', 'Milestone register', 'Date updates'],
                'Risk Management': ['Risk heatmap', 'Risk register', 'Risk scoring & mitigation'],
                'Governance Centre': ['Governance overview', 'Decisions & approvals', 'Governance updates'],
                'Delivery Intelligence': ['Delivery KPIs', 'Delivery exceptions', 'Risk exposure'],
                'Project Health': ['Health definition', 'Signals & evidence', 'Recovery actions'],
                'Reports & Analytics': ['Performance summary', 'Execution breakdown', 'Delivery registers'],
                'Finance Management': ['Finance overview', 'Capability roadmap'],
              }
              const submenu = item.label === 'Administration'
                ? (activeRole === 'Administrator' ? ['User Management','Role & Module Management','Workspace Settings','Data & Sync', ...(isLocalProjectFlowRuntime() ? ['Application Updates'] : [])] : ['Role & Module Management'])
                : item.label === 'Resource Management' ? ['Employee Directory','Project Allocations','Capacity Planning']
                : moduleSubmenus[item.label] ?? []
              const expanded = expandedNav === item.label
              const sectionActive = item.label === 'Administration' ? active === item.label : item.label === 'Resource Management' ? active === item.label : false
              return <div className="nav-item-wrap" key={item.label}>
                <button title={collapsed ? item.label : undefined} className={`nav-item command-nav-item ${active === item.label ? 'active' : ''}`} aria-expanded={submenu.length ? expanded : undefined} onClick={() => {
                  setActive(item.label); setSelected(null); setSearchTarget(null); setMobileNavOpen(false)
                  if (submenu.length) setExpandedNav(expanded ? '' : item.label)
                  else setExpandedNav('')
                }}>
                  <span className="command-nav-icon" data-nav-tone={item.tone}><Icon size={18}/></span>
                  <span className="command-nav-label">{!collapsed && item.label}</span>
                  {!collapsed && submenu.length > 0 && <ChevronDown size={14} className={expanded ? 'nav-chevron expanded' : 'nav-chevron'}/>}
                  {!collapsed && active === item.label && <span className="command-active-indicator"/>}
                </button>
                {!collapsed && expanded && submenu.length > 0 && <div className="nav-submenu">
                  {submenu.map(section => {
                    const selectedSection = item.label === 'Administration' ? adminSection === section && sectionActive : item.label === 'Resource Management' ? resourceSection === section && sectionActive : false
                    return <button type="button" key={section} className={`nav-subitem ${selectedSection ? 'active' : ''}`} onClick={() => {
                      setActive(item.label); setSelected(null); setSearchTarget(null)
                      if (item.label === 'Administration') setAdminSection(section)
                      else if (item.label === 'Resource Management') setResourceSection(section as 'Employee Directory' | 'Project Allocations' | 'Capacity Planning')
                      else setPendingModuleAnchor(submenu.indexOf(section) === 0 ? 'overview' : 'work-area')
                      setMobileNavOpen(false)
                    }}>{section}</button>
                  })}
                </div>}
              </div>
            })}
          </div>)}
        </nav>
        <div className="sidebar-bottom command-bottom">
          {!collapsed && canCreate && <button className="command-create" onClick={openCreate}><span><Plus size={17}/></span><div><strong>New project</strong><small>Start something great</small></div><kbd>N</kbd></button>}
          {collapsed && canCreate && <button className="command-create command-create-compact" onClick={openCreate} title="New project"><Plus size={19}/></button>}
          <div className="profile-row command-profile"><div className="profile-avatar">{initials(account.displayName)}</div>{!collapsed && <div className="profile-copy"><strong>{account.displayName}</strong><span>{activeRole}</span></div>}</div>
        </div>
      </aside>
      {mobileNavOpen && <button className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}/>}

      <main className="main-area">
        <header className="workspace-header topbar"><button className="icon-button mobile-nav-trigger" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={19}/></button><div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{selected ? selected.name : active}</strong></div><div className="topbar-actions"><SyncHealthIndicator/><label className="role-switcher"><span>ACTIVE ROLE</span><select aria-label="Switch active role" value={activeRole} onChange={event => { setActiveRole(event.target.value as UserRole); setLocalProjectFlowRole(event.target.value); setSelected(null); setSearchTarget(null); setQuery('') }}>{availableRoles.map(role => <option key={role} value={role}>{role}</option>)}</select></label><div className="session-identity"><span>{selectedUser?.displayName || account.displayName}</span><small>{activeRole}</small></div><GlobalSearch key={activeRole} activeRole={activeRole} accessContext={accessContext} visibleProjects={visibleProjects} moduleAccessConfig={moduleAccessConfig} onQueryChange={setQuery} onNavigate={target => { if (target.kind === 'project' && target.projectId) { const match = visibleProjects.find(project => project.id === target.projectId); if (match) { setActive('Projects & Portfolio'); setSelected(match); setSearchTarget(null) } } else { setSelected(null); setSearchTarget(target); setActive(target.module); setExpandedNav(['Resource Management','Administration'].includes(target.module) ? target.module : ''); if (target.kind === 'employee') setResourceSection(['Administrator','Delivery Partner','Client Partner'].includes(activeRole) ? 'Employee Directory' : 'Project Allocations'); if (target.kind === 'user') setAdminSection('User Management') } }}/><button className="icon-button theme-toggle" aria-label="Switch theme" title="Switch theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={18}/> : <Moon size={18}/>}</button><button className="icon-button" aria-label="Help"><CircleHelp size={18}/></button><button className="icon-button" aria-label="Notifications"><Bell size={18}/></button><div className="profile-menu-wrap"><button className="top-avatar" type="button" aria-label="Open profile and appearance settings" title="Profile & appearance settings" aria-expanded={profileOpen} onClick={()=>setProfileOpen(value=>!value)}>{initials(account.displayName)}</button>{profileOpen&&<div className="profile-popover appearance-popover"><div className="appearance-popover-heading"><strong>{account.displayName}</strong><span>Profile & preferences</span></div><span>{account.username}</span><small>{activeRole}</small><div className="appearance-controls"><span className="appearance-title">PERSONALISE YOUR WORKSPACE</span><label>Font family<select aria-label="Font family" value={fontFamily} onChange={event => setFontFamily(event.target.value as typeof fontFamily)}><option value="system">System default</option><option value="calibri">Calibri</option><option value="segoe">Segoe UI</option><option value="arial">Arial</option></select></label><label>Text size<select aria-label="Text size" value={fontSize} onChange={event => setFontSize(event.target.value as typeof fontSize)}><option value="standard">Standard</option><option value="comfortable">Comfortable</option></select></label><button type="button" className="appearance-reset" onClick={() => { setFontFamily('system'); setFontSize('standard'); setTheme('light') }}>Reset appearance</button></div><button type="button" onClick={onLogout}>Sign out</button></div>}</div></div></header>

        <div className="page-content">
          {visibleNavigation.length === 0 ? (
            <section className="module-empty"><h2>No modules are enabled for this role</h2><p>Your current role has no module access. Contact your workspace Administrator or an authorised delegated administrator.</p></section>
          ) : selected ? (
            <ProjectProfile project={selected} healthAssessment={healthAssessments[selected.id]} projectManager={projectRoleName(selected.id, 'Project Manager')} backupProjectManager={projectRoleName(selected.id, 'Backup PM')} onBack={() => setSelected(null)} onEdit={canEditProject(selected) ? () => openEdit(selected) : undefined} onArchive={canArchiveProject(selected) ? () => void archiveProject(selected) : undefined} onReviewSignal={(signal) => { setActive(signal.category === 'Risk' ? 'Risk Management' : signal.category === 'Schedule' && signal.source === 'Milestone' ? 'Timeline & Planning' : 'Boards & Work Items'); setSelected(null) }} methodClass={methodClass} healthClass={healthClass} statusClass={statusClass}/>
          ) : active === 'Administration' && adminSection === 'Application Updates' && canAdminister && isLocalProjectFlowRuntime() ? (
            <PatchManagement/>
          ) : active === 'Projects & Portfolio' ? (
            <>
              <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> PROJECT REGISTER</div><h1>Projects & Portfolio</h1><p className="page-subtitle">The single source of truth for your delivery initiatives.</p></div><div className="profile-actions">{canLoadSample&&<button className="secondary-button" onClick={()=>void loadSampleProject()} disabled={loadingSample}><Sparkles size={16}/>{loadingSample?'Preparing sample…':'Load sample project'}</button>}{canCreate&&<button className="primary-button" onClick={openCreate}><Plus size={16}/> New project</button>}</div></div>
              <div className="portfolio-toolbar"><div className="filter-tabs">{['All', ...statuses].map(s => <button key={s} className={filter === s ? 'selected' : ''} onClick={() => setFilter(s)}>{s}</button>)}</div><span className="record-count">{filteredProjects.length} projects</span></div>
              {error && <div className="inline-error">{error}</div>}
              <section className="portfolio-card">
                {loading ? <div className="empty-state">Loading your project register…</div> : filteredProjects.length === 0 ? <div className="empty-state"><div className="empty-icon"><BriefcaseBusiness size={24}/></div><h2>{projects.length === 0 ? 'Your delivery workspace starts with a project' : visibleProjects.length === 0 && selectedUser ? 'No projects are assigned to this user' : 'No matching projects'}</h2><p>{projects.length === 0 ? 'Create your first project. Its methodology, ownership and dates will become the foundation for lifecycle, planning, risk and governance workflows.' : visibleProjects.length === 0 && selectedUser ? 'This project-scoped user has no active project assignments.' : 'Try a different search or status filter.'}</p>{projects.length === 0 && canCreate && <button className="primary-button" onClick={openCreate}><Plus size={16}/> Create first project</button>}</div> : <div className="table-wrap"><table><thead><tr><th>PROJECT</th><th>PROJECT TYPE</th><th>METHODOLOGY</th><th>STATUS</th><th>PRIORITY</th><th>TARGET DATE</th><th>PROJECT MANAGER</th><th>OWNER</th></tr><tr className="column-filter-row">{[['name','Project'],['projectType','Project type'],['methodology','Methodology'],['status','Status'],['priority','Priority'],['targetDate','Target date'],['projectManager','Project manager'],['deliveryOwner','Owner']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={portfolioColumnFilters[key]||''} onChange={event=>setPortfolioColumnFilters(current=>({...current,[key]:event.target.value}))}/></th>)}</tr></thead><tbody>{filteredProjects.filter(p=>Object.entries(portfolioColumnFilters).every(([key,value])=>{if(!value.trim())return true;const field=key==='projectManager'?projectRoleName(p.id,'Project Manager'):String((p as unknown as Record<string,unknown>)[key]??'');return field.toLowerCase().includes(value.trim().toLowerCase())})).map(p => <tr key={p.id} className="clickable-row" onClick={() => setSelected(p)}><td><div className="project-name">{p.name}</div><div className="project-code">{p.code}</div></td><td><span className="project-type-pill">{p.projectType || DEFAULT_PROJECT_TYPE}</span></td><td><span className={`method-pill ${methodClass(p.methodology)}`}>{p.methodology}</span></td><td><span className={`status-pill ${statusClass(p.status)}`}>{p.status}</span></td><td>{p.priority}</td><td className="date-cell">{p.targetDate || 'Not set'}</td><td>{projectRoleName(p.id, 'Project Manager')}</td><td>{p.deliveryOwner || 'Unassigned'}</td></tr>)}</tbody></table></div>}
                {projects.length > 0 && <div className="table-footer"><span>Stored in ProjectFlow SQLite</span><span>Check the workspace sync status above</span></div>}
              </section>
            </>
          ) : active === 'Executive Dashboard' || active === 'My Delivery Cockpit' ? (
            <Dashboard projects={visibleProjects} healthAssessments={healthAssessments} loading={loading} onCreate={openCreate} canCreate={canCreate} onOpenRegister={() => setActive('Projects & Portfolio')} onSelect={setSelected}/>
          ) : active === 'Project Health' ? (
            <ProjectHealthManagement projects={visibleProjects} assessments={healthAssessments} canManage={['Administrator','Delivery Partner','Client Partner','Project Manager','Backup PM'].includes(activeRole)} onOpenProject={setSelected} onReviewSource={(signal) => { setActive(signal.category === 'Risk' ? 'Risk Management' : signal.category === 'Schedule' && signal.source === 'Milestone' ? 'Timeline & Planning' : 'Boards & Work Items') }} onReassess={() => void refresh()}/>
          ) : (
            <PhaseOneModules area={active} onProjects={() => setActive('Projects & Portfolio')} selectedUserId={selectedUserId} activeRole={activeRole} actorId={account.userId} actorName={account.displayName} previewAllProjects={previewAllProjects} onDirectoryChanged={refresh} searchTarget={searchTarget} adminSection={adminSection} resourceSection={resourceSection}/>
          )}
          <footer className="app-footer"><span>PROJECTFLOW <b>0.3.0</b></span><span>Local-first foundation <i/> Data stored on this device</span><span className="creator-attribution">Concept, Design & Developed By - JP Ganathe</span></footer>
        </div>
      </main>

      {modal && <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setModal(false) }}><section className="project-modal" role="dialog" aria-modal="true" aria-labelledby="project-modal-title"><div className="modal-heading"><div><div className="eyebrow">PROJECT FOUNDATION</div><h2 id="project-modal-title">{editing ? 'Edit project' : 'Create a project'}</h2><p>Set up the project foundation and assign its delivery leadership. Employee staffing can be completed in Resource Management.</p></div><button className="icon-button" onClick={() => setModal(false)} aria-label="Close"><X size={19}/></button></div><form onSubmit={saveProject}><div className="form-grid"><label className="field full"><span>Project name <b>*</b></span><input autoFocus value={form.name} onChange={e => setForm({...form,name:e.target.value})} placeholder="e.g. Core Banking Modernisation" required/></label><label className="field"><span>Project code <b>*</b></span><input value={form.code} onChange={e => setForm({...form,code:e.target.value})} placeholder="e.g. CBM-001" required/></label><label className="field"><span>Project type</span><select value={form.projectType || DEFAULT_PROJECT_TYPE} onChange={e => setForm({...form,projectType:e.target.value as ProjectInput['projectType']})}>{projectTypes.map(type => <option key={type} value={type}>{type}</option>)}</select></label><label className="field"><span>Methodology</span><select value={form.methodology} onChange={e => setForm({...form,methodology:e.target.value as Methodology})}>{methods.map(m => <option key={m}>{m}</option>)}</select></label><label className="field full"><span>Objective / business outcome</span><textarea rows={3} value={form.objective} onChange={e => setForm({...form,objective:e.target.value})} placeholder="What outcome is this project expected to deliver?"/></label><label className="field"><span>Sponsor</span><input value={form.sponsor} onChange={e => setForm({...form,sponsor:e.target.value})} placeholder="Executive sponsor"/></label><label className="field"><span>Delivery owner</span><input value={form.deliveryOwner} onChange={e => setForm({...form,deliveryOwner:e.target.value})} placeholder="Project / delivery lead"/></label><label className="field"><span>Project Manager</span><select value={projectManagerId} onChange={e=>setProjectManagerId(e.target.value)}><option value="">Not assigned</option>{directoryUsers.filter(user=>user.status==='Active').map(user=><option key={user.id} value={user.id}>{user.displayName} · {user.email}</option>)}</select></label><label className="field"><span>Backup PM</span><select value={backupProjectManagerId} onChange={e=>setBackupProjectManagerId(e.target.value)}><option value="">Not assigned</option>{directoryUsers.filter(user=>user.status==='Active'&&user.id!==projectManagerId).map(user=><option key={user.id} value={user.id}>{user.displayName} · {user.email}</option>)}</select></label><label className="field"><span>Start date</span><input type="date" value={form.startDate} onChange={e => setForm({...form,startDate:e.target.value})}/></label><label className="field"><span>Target date</span><input type="date" value={form.targetDate} onChange={e => setForm({...form,targetDate:e.target.value})}/></label><label className="field"><span>Priority</span><select value={form.priority} onChange={e => setForm({...form,priority:e.target.value as ProjectPriority})}>{priorities.map(p => <option key={p}>{p}</option>)}</select></label><label className="field"><span>Status</span><select value={form.status} onChange={e => setForm({...form,status:e.target.value as ProjectStatus})}>{statuses.map(s => <option key={s}>{s}</option>)}</select></label></div>{error && <div className="inline-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setModal(false)}>Cancel</button><button type="submit" className="primary-button"><Check size={16}/>{editing ? 'Save changes' : 'Create project'}</button></div></form></section></div>}
    </div>
  )
}

function Dashboard({ projects, healthAssessments, loading, onCreate, canCreate, onOpenRegister, onSelect }: { projects: Project[]; healthAssessments: Record<string, ProjectHealthAssessment>; loading: boolean; onCreate: () => void; canCreate: boolean; onOpenRegister: () => void; onSelect: (project: Project) => void }) {
  const healthOf = (project: Project): ProjectHealth => healthAssessments[project.id]?.health ?? 'Not Assessed'
  const active = projects.filter(p => p.status === 'Active').length
  const atRisk = projects.filter(p => healthOf(p) === 'At Risk' || healthOf(p) === 'Delayed').length
  const onTrack = projects.filter(p => healthOf(p) === 'On Track').length
  const delayed = projects.filter(p => healthOf(p) === 'Delayed').length
  const assessed = projects.filter(p => healthAssessments[p.id]?.assessed).length
  const healthPercent = assessed ? Math.round(onTrack / assessed * 100) : 0
  const methodologyCounts = methods.map(method => ({ method, count: projects.filter(p => p.methodology === method).length }))
  const datedProjects = [...projects].filter(p => p.targetDate).sort((a,b) => a.targetDate.localeCompare(b.targetDate)).slice(0,4)
  const activeProjects = projects.filter(p=>p.status==='Active').slice(0,4)
  const attentionProjects = projects.filter(p=>healthOf(p)==='At Risk'||healthOf(p)==='Delayed').slice(0,3)
  return <div className="pf-command-centre">
    <section className="pf-command-hero">
      <div className="pf-command-copy">
        <div className="pf-overline"><span/> DELIVERY CONTROL / OVERVIEW</div>
        <h1>Delivery,<br/><em>in motion.</em></h1>
        <p>Your portfolio, work in progress and delivery signals — together in one live command centre.</p>
        <div className="pf-hero-actions">{canCreate&&<button className="pf-action-primary" onClick={onCreate}><Plus size={17}/> Start a project</button>}<button className="pf-action-quiet" onClick={onOpenRegister}>Open portfolio <ArrowRight size={16}/></button></div>
      </div>
      <div className="pf-hero-pulse">
        <div className="pf-pulse-top"><span>PORTFOLIO PULSE</span><span className="pf-live-dot">LIVE</span></div>
        <div className="pf-pulse-number">{loading?'—':String(projects.length).padStart(2,'0')}</div>
        <div className="pf-pulse-label">projects in your workspace</div>
        <div className="pf-pulse-rule"><i style={{width:(projects.length?Math.max(8,Math.round(active/projects.length*100)):0)+'%'}}/></div>
        <div className="pf-pulse-foot"><span>{active} active</span><span>{atRisk} need attention</span></div>
        <div className="pf-pulse-orbit orbit-a"/><div className="pf-pulse-orbit orbit-b"/>
      </div>
      <div className="pf-hero-coordinate">PF / 001 <span>DELIVERY SYSTEM</span></div>
    </section>
    <section className="pf-kpi-strip">
      <article className="pf-kpi"><span className="pf-kpi-label"><i className="kpi-aqua"/> ACTIVE DELIVERY</span><strong>{loading?'—':active.toString().padStart(2,'0')}</strong><small>Initiatives in motion</small></article>
      <article className="pf-kpi"><span className="pf-kpi-label"><i className="kpi-green"/> ON TRACK</span><strong>{loading?'—':onTrack.toString().padStart(2,'0')}</strong><small>Evidence-based assessment</small></article>
      <article className="pf-kpi"><span className="pf-kpi-label"><i className="kpi-orange"/> NEEDS ATTENTION</span><strong>{loading?'—':atRisk.toString().padStart(2,'0')}</strong><small>At risk or delayed</small></article>
      <article className="pf-kpi"><span className="pf-kpi-label"><i className="kpi-slate"/> NOT ASSESSED</span><strong>{loading?'—':(projects.length-assessed).toString().padStart(2,'0')}</strong><small>Insufficient delivery evidence</small></article>
    </section>
    <div className="pf-command-grid">
      <section className="pf-panel pf-portfolio-panel">
        <div className="pf-panel-head"><div><span className="pf-panel-code">01 / ACTIVE WORK</span><h2>On the floor</h2><p>Projects currently moving through delivery.</p></div><button onClick={onOpenRegister}>ALL PROJECTS <ArrowRight size={14}/></button></div>
        {activeProjects.length ? <div className="pf-project-stack">{activeProjects.map((p,i)=>{const health=healthOf(p);return <button key={p.id} className="pf-project-line" onClick={()=>onSelect(p)}><span className="pf-project-index">{String(i+1).padStart(2,'0')}</span><span className="pf-project-main"><strong>{p.name}</strong><small>{p.code} <b>·</b> {p.projectType || DEFAULT_PROJECT_TYPE} <b>·</b> {p.methodology}</small></span><span className={'pf-health-tag '+(health==='On Track'?'good':health==='At Risk'?'warn':health==='Delayed'?'bad':'unset')}>{health}</span><ArrowRight size={16}/></button>})}</div> : <div className="pf-empty"><strong>No active projects yet.</strong><span>{canCreate ? "Create a project or open the register to get delivery moving." : "Open the portfolio to review projects available to this role."}</span>{canCreate&&<button onClick={onCreate}>Create project <ArrowRight size={14}/></button>}</div>}
      </section>
      <section className="pf-panel pf-health-panel">
        <div className="pf-panel-head"><div><span className="pf-panel-code">02 / DELIVERY SIGNAL</span><h2>Portfolio health</h2><p>Derived from schedule, execution and residual-risk evidence.</p></div></div>
        <div className="pf-health-content"><div className="pf-health-ring" style={{'--health-value':healthPercent+'%'} as React.CSSProperties}><div><strong>{assessed?healthPercent+'%':'—'}</strong><small>ON TRACK</small></div></div><div className="pf-health-legend"><div><i className="good-dot"/><span>On track</span><b>{onTrack}</b></div><div><i className="warn-dot"/><span>At risk</span><b>{projects.filter(p=>healthOf(p)==='At Risk').length}</b></div><div><i className="bad-dot"/><span>Delayed</span><b>{delayed}</b></div><div><i className="good-dot"/><span>Not assessed</span><b>{projects.length-assessed}</b></div></div></div>
        {attentionProjects.length>0&&<div className="pf-attention-list"><span>ATTENTION QUEUE</span>{attentionProjects.map(p=><button key={p.id} onClick={()=>onSelect(p)}><i className={healthOf(p)==='Delayed'?'bad-dot':'warn-dot'}/><strong>{p.name}</strong><small>{healthOf(p)}</small></button>)}</div>}
      </section>
      <section className="pf-panel pf-deadline-panel">
        <div className="pf-panel-head"><div><span className="pf-panel-code">03 / UPCOMING</span><h2>Commitment radar</h2><p>Nearest project target dates.</p></div><CalendarDays size={20}/></div>
        {datedProjects.length?<div className="pf-deadline-list">{datedProjects.map((p,i)=><button key={p.id} onClick={()=>onSelect(p)}><span className="pf-date-index">{String(i+1).padStart(2,'0')}</span><span><strong>{p.name}</strong><small>{p.code}</small></span><time>{p.targetDate}</time></button>)}</div>:<div className="pf-empty compact"><span>No target dates recorded yet.</span></div>}
      </section>
      <section className="pf-panel pf-method-panel">
        <div className="pf-panel-head"><div><span className="pf-panel-code">04 / DELIVERY MODEL</span><h2>Ways of working</h2><p>Methodology mix across your portfolio.</p></div></div>
        <div className="pf-method-list">{methodologyCounts.map(({method,count})=><div key={method} className={'pf-method-row '+method.toLowerCase()}><span>{method}</span><div><i style={{width:(projects.length?count/projects.length*100:0)+'%'}}/></div><b>{count}</b></div>)}</div>
        <div className="pf-method-footer">{projects.length} total projects <span>WATERFALL / AGILE / HYBRID</span></div>
      </section>
    </div>
  </div>
}
function ProjectProfile({ project, healthAssessment, projectManager, backupProjectManager, onBack, onEdit, onArchive, onReviewSignal, methodClass, healthClass, statusClass }: { project: Project; healthAssessment?: ProjectHealthAssessment; projectManager: string; backupProjectManager: string; onBack: () => void; onEdit?: () => void; onArchive?: () => void; onReviewSignal: (signal: import('../domain/projectHealth').HealthSignal) => void; methodClass: (m: Methodology) => string; healthClass: (h: ProjectHealth) => string; statusClass: (s: ProjectStatus) => string }) {
  const coverage = healthAssessment?.coverage || ['No assessment data available']
  const assessedAt = healthAssessment?.assessedAt ? new Date(healthAssessment.assessedAt).toLocaleString() : 'Not assessed'
  const signals = healthAssessment?.signals || []
  return <>
    <button className="back-link" onClick={onBack}><ArrowLeft size={15}/> Back to projects</button>
    <div className="welcome-row profile-welcome">
      <div><div className="eyebrow"><span className="eyebrow-dot"/> PROJECT PROFILE · {project.code}</div><h1>{project.name}</h1><p className="page-subtitle">{project.objective || 'No business objective has been added yet.'}</p></div>
      {(onArchive || onEdit) && <div className="profile-actions">{onArchive && <button className="secondary-button" onClick={onArchive}><Archive size={15}/> Retire project</button>}{onEdit && <button className="primary-button" onClick={onEdit}>Edit project</button>}</div>}
    </div>
    <section className="profile-summary">
      <div><span>PROJECT TYPE</span><strong><i className="project-type-pill">{project.projectType || DEFAULT_PROJECT_TYPE}</i></strong></div>
      <div><span>METHODOLOGY</span><strong><i className={`method-pill ${methodClass(project.methodology)}`}>{project.methodology}</i></strong></div>
      <div><span>STATUS</span><strong><i className={`status-pill ${statusClass(project.status)}`}>{project.status}</i></strong></div>
      <div><span>PRIORITY</span><strong>{project.priority}</strong></div>
      <div><span>DELIVERY HEALTH</span><strong><i className={`health-pill ${healthClass(healthAssessment?.health ?? 'Not Assessed')}`}>{healthAssessment?.health ?? 'Not Assessed'}</i></strong></div>
    </section>

    <section className="profile-card profile-health-overview">
      <div className="profile-section-heading">
        <div><div className="eyebrow">DELIVERY ASSURANCE</div><h2>Delivery health evidence</h2><p>Evidence behind the current project health assessment.</p></div>
        <div className="profile-assessed-at"><span>LAST ASSESSED</span><strong>{assessedAt}</strong></div>
      </div>
      <div className="profile-health-explanation">{healthAssessment?.explanation || 'Health has not been assessed.'}</div>
      <div className="profile-health-coverage">
        <div className="profile-subheading"><h3>Assessment coverage</h3><span>{coverage.length} evidence checks</span></div>
        <ul>{coverage.map((item, index) => <li key={index}><span className="coverage-marker"/><span>{item}</span></li>)}</ul>
      </div>
      <div className="profile-health-signals">
        <div className="profile-subheading"><h3>Signals driving this status</h3><span>{signals.length} {signals.length === 1 ? 'signal' : 'signals'}</span></div>
        {signals.length ? <div className="profile-health-signal-list">{signals.map(signal => <article key={signal.id} className={signal.severity === 'critical' ? 'critical' : 'warning'}>
          <div className="profile-signal-topline"><strong>{signal.metric}</strong><span className={`profile-signal-severity ${signal.severity}`}>{signal.severity === 'critical' ? 'Critical' : 'Warning'}</span></div>
          <p>{signal.actual}</p><small>{signal.rule}</small>
          <div className="profile-signal-footer"><span>{signal.source} · Owner: {signal.owner}</span><button type="button" className="text-button" onClick={() => onReviewSignal(signal)}>Review source record <ArrowRight size={13}/></button></div>
        </article>)}</div> : <div className="profile-no-signals"><Check size={16}/><span>No exception signals were found in the available records.</span></div>}
      </div>
    </section>

    <div className="profile-grid profile-context-grid">
      <section className="profile-card profile-context-card">
        <div className="profile-section-heading"><div><div className="eyebrow">PROJECT CONTEXT</div><h2>Project definition</h2><p>Purpose, accountability and delivery approach.</p></div><BriefcaseBusiness size={19}/></div>
        <dl>
          <dt>Business objective</dt><dd>{project.objective || 'Not provided'}</dd>
          <dt>Executive sponsor</dt><dd>{project.sponsor || 'Not assigned'}</dd>
          <dt>Delivery owner</dt><dd>{project.deliveryOwner || 'Not assigned'}</dd>
          <dt>Project Manager</dt><dd>{projectManager}</dd>
          <dt>Backup PM</dt><dd>{backupProjectManager}</dd>
          <dt>Project type</dt><dd>{project.projectType || DEFAULT_PROJECT_TYPE}</dd>
          <dt>Methodology</dt><dd>{project.methodology}</dd>
        </dl>
      </section>
      <section className="profile-card profile-context-card">
        <div className="profile-section-heading"><div><div className="eyebrow">DELIVERY BASELINE</div><h2>Delivery timeline</h2><p>Baseline dates and project record history.</p></div><CalendarDays size={19}/></div>
        <div className="profile-timeline-dates">
          <div><span>PLANNED START</span><strong>{project.startDate || 'Not set'}</strong></div>
          <div><span>TARGET COMPLETION</span><strong>{project.targetDate || 'Not set'}</strong></div>
        </div>
        <dl className="profile-timeline-meta"><dt>Created</dt><dd>{new Date(project.createdAt).toLocaleDateString()}</dd><dt>Last updated</dt><dd>{new Date(project.updatedAt).toLocaleDateString()}</dd></dl>
      </section>
    </div>
    <section className="connected-workflows"><div><div className="eyebrow">CONNECTED WORKSPACE</div><h2>One project. Every delivery workflow.</h2><p>Lifecycle stages, work items, milestones, risks, decisions and reports will all reference this project identity—no disconnected duplicate records.</p></div><div className="workflow-chips"><span><Workflow size={14}/> Lifecycle</span><span><ListTodo size={14}/> Work items</span><span><CalendarDays size={14}/> Plan</span><span><AlertTriangle size={14}/> RAID</span><span><ShieldCheck size={14}/> Governance</span></div></section>
  </>
}

function App() {
  const [databaseReady, setDatabaseReady] = useState(false)
  const [account, setAccount] = useState<AuthAccount | null>(null)
  const [checkingSession, setCheckingSession] = useState(false)
  useEffect(() => {
    if (!databaseReady) return
    let active = true
    setCheckingSession(true)
    void restoreSession().then(value => { if (active) setAccount(value) })
      .finally(() => { if (active) setCheckingSession(false) })
    return () => { active = false }
  }, [databaseReady])
  const logout = () => { endSession(); setAccount(null) }
  if (!databaseReady) return <DatabaseGate onReady={() => setDatabaseReady(true)}/>
  if (checkingSession) return <main className="app-shell theme-light" style={{minHeight:'100vh',display:'grid',placeItems:'center'}}>Opening SQLite workspace…</main>
  return account ? <WorkspaceApp account={account} onLogout={logout}/> : <Login onLogin={setAccount}/>
}

export default App
