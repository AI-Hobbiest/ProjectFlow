import { useEffect, useMemo, useState } from 'react'
import { projectFlowStore } from '../data/projectFlowRuntime'
import { projectRoles, roleCanReadModule, workspaceRoles, type UserRole } from '../domain/accessControl'

type ModuleAccessMap = Record<string, boolean>
type RoleModuleConfig = Record<UserRole, ModuleAccessMap>

const modules = [
  'Executive Dashboard','My Delivery Cockpit','Projects & Portfolio','Lifecycle Management',
  'Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre',
  'Delivery Intelligence','Project Health','Reports & Analytics','Finance Management',
  'Resource Management','Administration',
]
const roles = [...workspaceRoles, ...projectRoles] as UserRole[]
const allEnabled = () => Object.fromEntries(modules.map(module => [module, true]))
export const defaultRoleModuleConfig: RoleModuleConfig = {
  Administrator: allEnabled(),
  'Delivery Partner': allEnabled(),
  'Client Partner': allEnabled(),
  PMO: Object.fromEntries(modules.map(m => [m, ['Projects & Portfolio','Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre','Delivery Intelligence','Project Health','Reports & Analytics','Finance Management','Resource Management'].includes(m)])),
  'Project Manager': Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre','Delivery Intelligence','Project Health','Reports & Analytics','Resource Management'].includes(m)])),
  'Backup PM': Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre','Delivery Intelligence','Project Health','Reports & Analytics','Resource Management'].includes(m)])),
  'Team Member': Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Boards & Work Items','Timeline & Planning'].includes(m)])),
  'Business Analyst': Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Boards & Work Items','Risk Management','Governance Centre','Reports & Analytics'].includes(m)])),
  Developer: Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Boards & Work Items','Timeline & Planning'].includes(m)])),
  Tester: Object.fromEntries(modules.map(m => [m, ['My Delivery Cockpit','Projects & Portfolio','Boards & Work Items','Timeline & Planning'].includes(m)])),
  Viewer: Object.fromEntries(modules.map(m => [m, ['Projects & Portfolio','Boards & Work Items','Risk Management','Governance Centre','Reports & Analytics'].includes(m)])),
}
const protectedRoles = new Set<UserRole>(['Administrator','Client Partner','Delivery Partner'])
const sanitizeRoleConfig = (source: RoleModuleConfig): RoleModuleConfig => Object.fromEntries(roles.map(role => [role, Object.fromEntries(modules.map(module => [module, roleCanReadModule(role, module) && Boolean(source[role]?.[module])]))])) as RoleModuleConfig
const readConfig = (value: string): RoleModuleConfig => {
  try {
    const parsed = JSON.parse(value) as Partial<RoleModuleConfig>
    return sanitizeRoleConfig(Object.fromEntries(roles.map(role => [role, {
      ...defaultRoleModuleConfig[role],
      ...(parsed[role] || {}),
    }])) as RoleModuleConfig)
  } catch { return sanitizeRoleConfig(defaultRoleModuleConfig) }
}

export default function RoleModuleManagement({ activeRole, actorName, onChanged }: { activeRole: UserRole; actorName?: string; onChanged?: () => void | Promise<void> }) {
  const canConfigure = activeRole === 'Administrator' || activeRole === 'Client Partner' || activeRole === 'Delivery Partner'
  const [selectedRole, setSelectedRole] = useState<UserRole>('PMO')
  const [config, setConfig] = useState<RoleModuleConfig>(defaultRoleModuleConfig)
  const [savedConfig, setSavedConfig] = useState<RoleModuleConfig>(defaultRoleModuleConfig)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [history, setHistory] = useState<{id:string;title:string;owner:string;updatedAt:string}[]>([])
  const [historyFilters,setHistoryFilters]=useState<Record<string,string>>({})
  const isProtected = selectedRole === 'Administrator' || (activeRole !== 'Administrator' && protectedRoles.has(selectedRole))
  const dirty = JSON.stringify(config) !== JSON.stringify(savedConfig)

  const refresh = async () => {
    const rows = await projectFlowStore.audit.list({ where: { type: 'role-module-config' }, orderBy: 'updatedAt', direction: 'desc' })
    const latest = rows[0]
    const loaded = latest ? readConfig(latest.description) : defaultRoleModuleConfig
    setConfig(loaded)
    setSavedConfig(loaded)
    setHistory(rows.slice(0, 12).map(row => ({id:row.id,title:row.title,owner:row.owner,updatedAt:row.updatedAt})))
  }
  useEffect(() => { void refresh().catch(() => setError('Could not load role configuration.')) }, [])

  const enabledCount = useMemo(() => modules.filter(module => config[selectedRole]?.[module]).length, [config, selectedRole])
  const toggleModule = (module: string, enabled: boolean) => {
    if (!canConfigure || isProtected) return
    if (!roleCanReadModule(selectedRole, module)) return
    setConfig(current => ({ ...current, [selectedRole]: { ...current[selectedRole], [module]: enabled } }))
  }
  const save = async () => {
    if (!canConfigure || isProtected || !dirty) return
    setBusy(true); setError(''); setMessage('')
    try {
      const safeConfig = sanitizeRoleConfig({ ...config, Administrator: allEnabled() })
      const now = new Date().toISOString()
      const changedModules = modules.filter(module => config[selectedRole]?.[module] !== savedConfig[selectedRole]?.[module])
      const changeSummary = changedModules.map(module => `${module} ${config[selectedRole]?.[module] ? 'enabled' : 'disabled'}`).join(', ')
      await projectFlowStore.audit.insert({
        id: crypto.randomUUID(), projectId: '__workspace__', type: 'role-module-config',
        title: `Role access updated · ${selectedRole} · ${changeSummary || 'settings saved'}`, status: 'Saved', owner: actorName || activeRole,
        dueDate: '', priority: 'Normal',
        description: JSON.stringify(safeConfig), createdAt: now, updatedAt: now,
      })
      setConfig(safeConfig); setSavedConfig(safeConfig)
      await refresh(); await onChanged?.()
      setMessage(`Access settings for ${selectedRole} have been saved.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save role access settings.')
    } finally { setBusy(false) }
  }
  const reset = () => setConfig(current => ({ ...current, [selectedRole]: { ...defaultRoleModuleConfig[selectedRole] } }))

  return <div className="role-module-management">
    <section className="studio-panel" style={{marginBottom:16}}>
      <div className="studio-panel-heading">
        <div><span className="panel-kicker">ACCESS GOVERNANCE</span><h2>Role & module management</h2><p>Control which ProjectFlow modules each role can open. Project visibility and record-level actions are enforced separately.</p></div>
        <div className="role-summary"><strong>{roles.length}</strong><span>Configured roles</span></div>
      </div>
      {!canConfigure && <p className="inline-error" role="alert">Your active role can view these settings but cannot change them.</p>}
      <div className="form-grid" style={{alignItems:'end'}}>
        <label className="field"><span>Choose a role</span><select value={selectedRole} onChange={event=>setSelectedRole(event.target.value as UserRole)}>{roles.map(role=><option key={role} value={role}>{role}</option>)}</select></label>
        <div className="field"><span>Module access</span><strong>{isProtected ? 'Protected role · full access' : `${enabledCount} of ${modules.length} modules enabled`}</strong></div>
        <div className="field"><span>Project visibility</span><strong>{['Administrator','Client Partner','Delivery Partner'].includes(selectedRole) ? 'All projects' : 'Mapped projects only'}</strong></div>
      </div>
      {selectedRole === 'PMO' && <div className="module-access-note"><strong>PMO operating model</strong><p>PMO can read enabled delivery modules only for projects explicitly mapped to the user. Finance and Resource Management retain their existing permissions within the permitted project scope. Delivery-module visibility does not grant create, edit, delete or approval rights.</p></div>}
      <div className="module-access-grid">
        {modules.map(module => {
          const checked = Boolean(config[selectedRole]?.[module])
          return <label className={`module-access-row ${checked?'enabled':'disabled'}`} key={module}>
            <span className="module-access-copy"><strong>{module}</strong><small>{checked ? 'Access enabled' : 'No access'}</small></span>
            <input type="checkbox" checked={selectedRole==='Administrator' ? true : checked} disabled={!canConfigure || isProtected || !roleCanReadModule(selectedRole, module)} onChange={event=>toggleModule(module,event.target.checked)} aria-label={`${module} access for ${selectedRole}`}/>
          </label>
        })}
      </div>
      <div className="module-access-actions">
        <span>{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
        <div><button type="button" className="secondary-button" disabled={!canConfigure || isProtected || !dirty} onClick={reset}>Reset role defaults</button><button type="button" className="primary-button" disabled={!canConfigure || isProtected || !dirty || busy} onClick={()=>void save()}>{busy?'Saving…':'Save access settings'}</button></div>
      </div>
      {message&&<p className="page-subtitle" role="status">{message}</p>}{error&&<p className="inline-error" role="alert">{error}</p>}
    </section>
    <section className="studio-panel">
      <span className="panel-kicker">CHANGE HISTORY</span><h2>Recent access changes</h2>
      {history.length ? <div className="table-wrap"><table><thead><tr><th>CHANGE</th><th>UPDATED BY</th><th>DATE</th></tr><tr className="column-filter-row">{[['title','Change'],['owner','Updated by'],['updatedAt','Date']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={historyFilters[key]||''} onChange={e=>setHistoryFilters(current=>({...current,[key]:e.target.value}))}/>{key==='updatedAt'&&<button type="button" className="text-button" onClick={()=>setHistoryFilters({})}>Clear</button>}</th>)}</tr></thead><tbody>{history.filter(item=>Object.entries(historyFilters).every(([key,value])=>!value.trim()||String((item as unknown as Record<string,unknown>)[key]??'').toLowerCase().includes(value.trim().toLowerCase()))).map(item=><tr key={item.id}><td>{item.title}</td><td>{item.owner}</td><td>{new Date(item.updatedAt).toLocaleString()}</td></tr>)}</tbody></table></div> : <p className="page-subtitle">No role access changes recorded yet. Default role settings are currently in effect.</p>}
      <p className="page-subtitle">Administrator has full configuration authority. Client Partner and Delivery Partner can configure PMO and project-level roles, but cannot modify Administrator, Client Partner or Delivery Partner access.</p>
    </section>
  </div>
}
