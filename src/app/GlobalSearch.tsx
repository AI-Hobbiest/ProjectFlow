import { useEffect, useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { dexieProjectFlowStore } from '../data/dexieProjectFlowStore'
import type { FlowRecord } from '../domain/flowRecord'
import type { Project } from '../domain/project'
import { canAccessProject, canPerform, canSearchProjectRecord, roleCanReadModule, type AccessContext, type Permission, type UserRole } from '../domain/accessControl'
import type { WorkspaceUser } from '../domain/workspaceUser'
import type { Employee, ResourceAllocation } from '../domain/resource'

export interface GlobalSearchTarget {
  kind: 'project' | 'workItem' | 'lifecycle' | 'milestone' | 'risk' | 'governance' | 'employee' | 'user'
  module: string
  projectId?: string
  recordId: string
}
interface SearchResult extends GlobalSearchTarget { title: string; detail: string }
interface Props {
  activeRole: UserRole
  accessContext?: AccessContext
  visibleProjects: Project[]
  moduleAccessConfig: Record<string, Record<string, boolean>>
  onNavigate: (target: GlobalSearchTarget) => void
  onQueryChange?: (query: string) => void
}
const moduleForKind: Record<Exclude<GlobalSearchTarget['kind'], 'project' | 'employee' | 'user'>, { module: string; permission: Permission }> = {
  workItem: { module: 'Boards & Work Items', permission: 'workItem.read' },
  lifecycle: { module: 'Lifecycle Management', permission: 'project.read' },
  milestone: { module: 'Timeline & Planning', permission: 'project.read' },
  risk: { module: 'Risk Management', permission: 'risk.read' },
  governance: { module: 'Governance Centre', permission: 'governance.read' },
}
const matches = (query: string, fields: unknown[]) => {
  const needle = query.trim().toLocaleLowerCase()
  return Boolean(needle) && fields.some(value => String(value ?? '').toLocaleLowerCase().includes(needle))
}
const canOpenModule = (role: UserRole, config: Record<string, Record<string, boolean>>, module: string) =>
  config[role]?.[module] === true && roleCanReadModule(role, module)

export default function GlobalSearch({ activeRole, accessContext, visibleProjects, moduleAccessConfig, onNavigate, onQueryChange }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const projectById = useMemo(() => new Map(visibleProjects.map(project => [project.id, project])), [visibleProjects])

  useEffect(() => {
    const needle = query.trim()
    if (needle.length < 2 || !accessContext) {
      setResults([])
      setBusy(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(async () => {
      setBusy(true)
      try {
        const [workItems, lifecycle, milestones, risks, governance, employees, allocations, users, memberships] = await Promise.all([
          dexieProjectFlowStore.workItems.list(),
          dexieProjectFlowStore.lifecycle.list(),
          dexieProjectFlowStore.milestones.list(),
          dexieProjectFlowStore.risks.list(),
          dexieProjectFlowStore.governance.list(),
          dexieProjectFlowStore.employees.list(),
          dexieProjectFlowStore.resourceAllocations.list(),
          dexieProjectFlowStore.users.list(),
          dexieProjectFlowStore.memberships.list(),
        ])
        const found: SearchResult[] = []
        const inScope = (projectId: string, permission: Permission, module: string) =>
          projectById.has(projectId)
          && canSearchProjectRecord(accessContext, projectId, permission, canOpenModule(activeRole, moduleAccessConfig, module))
        const addRecords = (rows: FlowRecord[], kind: Exclude<GlobalSearchTarget['kind'], 'project' | 'employee' | 'user'>) => {
          const config = moduleForKind[kind]
          if (!canOpenModule(activeRole, moduleAccessConfig, config.module)) return
          for (const row of rows) {
            if (!inScope(row.projectId, config.permission, config.module)) continue
            if (!matches(needle, [row.title, row.type, row.status, row.owner, row.description, row.priority])) continue
            const project = projectById.get(row.projectId)
            found.push({
              kind, module: config.module, projectId: row.projectId, recordId: row.id,
              title: row.title, detail: [project?.code, project?.name, row.status, row.owner].filter(Boolean).join(' · '),
            })
          }
        }
        if (canOpenModule(activeRole, moduleAccessConfig, 'Projects & Portfolio')) {
          for (const project of visibleProjects) {
            if (!canPerform(accessContext, project.id, 'project.read')) continue
            if (matches(needle, [project.name, project.code, project.objective, project.sponsor, project.deliveryOwner])) {
              found.push({ kind: 'project', module: 'Projects & Portfolio', projectId: project.id, recordId: project.id, title: project.name, detail: [project.code, project.status, project.methodology].filter(Boolean).join(' · ') })
            }
          }
        }
        addRecords(workItems as FlowRecord[], 'workItem')
        addRecords(lifecycle as FlowRecord[], 'lifecycle')
        addRecords(milestones as FlowRecord[], 'milestone')
        addRecords(risks as FlowRecord[], 'risk')
        addRecords(governance as FlowRecord[], 'governance')

        if (canOpenModule(activeRole, moduleAccessConfig, 'Resource Management')) {
          const poolAccess = ['Administrator', 'Delivery Partner', 'Client Partner'].includes(activeRole) && accessContext.workspaceRole === activeRole
          const permittedProjectIds = new Set(visibleProjects.filter(project => canPerform(accessContext, project.id, 'resource.read')).map(project => project.id))
          const permittedEmployeeIds = poolAccess
            ? new Set((employees as Employee[]).map(employee => employee.id))
            : new Set((allocations as ResourceAllocation[]).filter(allocation => permittedProjectIds.has(allocation.projectId)).map(allocation => allocation.employeeId))
          for (const employee of employees as Employee[]) {
            if (!permittedEmployeeIds.has(employee.id)) continue
            const searchableEmployeeFields = poolAccess
              ? [employee.employeeCode, employee.fullName, employee.email, employee.department, employee.designation, employee.skills]
              : [employee.fullName]
            if (matches(needle, searchableEmployeeFields)) {
              found.push({ kind: 'employee', module: 'Resource Management', recordId: employee.id, title: employee.fullName, detail: poolAccess ? [employee.employeeCode, employee.department, employee.designation].filter(Boolean).join(' · ') : 'Assigned resource · Project-scoped view' })
            }
          }
        }

        if (canOpenModule(activeRole, moduleAccessConfig, 'Administration')) {
          const scopedUserIds = new Set(memberships
            .filter(item => item.active !== false && projectById.has(item.projectId) && canAccessProject(accessContext, item.projectId))
            .map(item => item.userId))
          for (const user of users as WorkspaceUser[]) {
            const canSeeUser = activeRole === 'Administrator' && (scopedUserIds.has(user.id) || user.id === accessContext.userId || activeRole === 'Administrator')
            if (!canSeeUser || user.status !== 'Active') continue
            if (matches(needle, [user.displayName, user.email])) {
              found.push({ kind: 'user', module: 'Administration', recordId: user.id, title: user.displayName, detail: user.email })
            }
          }
        }
        if (!cancelled) setResults(found.slice(0, 10))
      } catch {
        if (!cancelled) setResults([])
      } finally {
        if (!cancelled) setBusy(false)
      }
    }, 160)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [query, activeRole, accessContext, moduleAccessConfig, visibleProjects, projectById])

  const selectResult = (result: SearchResult) => {
    onNavigate(result)
    setOpen(false)
    setQuery('')
    onQueryChange?.('')
    setResults([])
  }

  return <div className="global-search-wrap">
    <label className="search-trigger search-enabled">
      <Search size={16}/>
      <input
        aria-label="Search accessible ProjectFlow records"
        placeholder="Search accessible records"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={event => { setQuery(event.target.value); onQueryChange?.(event.target.value); setOpen(true) }}
        onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); setQuery(''); onQueryChange?.('') } }}
      />
      {query && <button type="button" className="global-search-clear" aria-label="Clear search" onClick={() => { setQuery(''); onQueryChange?.(''); setResults([]); setOpen(false) }}><X size={13}/></button>}
    </label>
    {open && query.trim().length >= 2 && <div className="global-search-results" role="listbox" aria-label="Search results">
      {busy && <div className="global-search-empty">Searching accessible records…</div>}
      {!busy && results.length === 0 && <div className="global-search-empty">No matching records in your current role and project scope.</div>}
      {!busy && results.map(result => <button type="button" role="option" key={result.kind + ':' + result.recordId} onClick={() => selectResult(result)}>
        <strong>{result.title}</strong><span>{result.detail}</span><small>{result.module}</small>
      </button>)}
      <div className="global-search-footnote">Results respect active role, module access and project assignments. Bot-based search is not part of this edition.</div>
    </div>}
  </div>
}
