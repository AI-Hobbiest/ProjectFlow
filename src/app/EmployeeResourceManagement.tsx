import { useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { projectRepository } from '../data/projectFlowRuntime'
import { projectFlowStore } from '../data/projectFlowRuntime'
import type { Project } from '../domain/project'
import { validateResourceAllocation, type Employee, type ResourceAllocation } from '../domain/resource'
import { canAccessProject, canPerform, type AccessContext, type UserRole } from '../domain/accessControl'

const stamp = () => new Date().toISOString()
const emptyEmployee = { employeeCode: '', fullName: '', email: '', department: '', designation: '', location: '', skills: '', weeklyCapacityHours: 40 }
const emptyAllocation = { employeeId: '', projectId: '', role: '', allocationPercent: 100, startDate: '', endDate: '', status: 'Planned' as const }

export default function EmployeeResourceManagement({ selectedUserId, activeRole, accessContext, initialEmployeeId, section = 'Employee Directory' }: { selectedUserId: string; activeRole: UserRole; accessContext?: AccessContext; initialEmployeeId?: string; section?: 'Employee Directory' | 'Project Allocations' | 'Capacity Planning' }) {
  const [employees, setEmployees] = useState<Employee[]>([])
  const [allocations, setAllocations] = useState<ResourceAllocation[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [employeeForm, setEmployeeForm] = useState(emptyEmployee)
  const [allocationForm, setAllocationForm] = useState<{ employeeId: string; projectId: string; role: string; allocationPercent: number; startDate: string; endDate: string; status: ResourceAllocation['status'] }>(emptyAllocation)
  const [editingEmployee, setEditingEmployee] = useState<string | null>(null)
  const [editingAllocation, setEditingAllocation] = useState<string | null>(null)
  const [updateMode, setUpdateMode] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [canManagePool, setCanManagePool] = useState(false)
  const [canViewResources, setCanViewResources] = useState(true)
  const [allowedProjectIds, setAllowedProjectIds] = useState<string[]>([])
  const [importSummary, setImportSummary] = useState('')
  const [employeeFilters,setEmployeeFilters]=useState<Record<string,string>>({})
  const [allocationFilters,setAllocationFilters]=useState<Record<string,string>>({})

  const refresh = async () => {
    const [employeeRows, allocationRows, projectRows] = await Promise.all([
      projectFlowStore.employees.list({ orderBy: 'fullName' }),
      projectFlowStore.resourceAllocations.list(),
      projectRepository.list(),
    ])
    const poolAccess = Boolean(accessContext
      && ['Administrator', 'Delivery Partner', 'Client Partner'].includes(activeRole)
      && accessContext.workspaceRole === activeRole)
    const scopedProjects = projectRows.filter(project => Boolean(accessContext
      && canAccessProject(accessContext, project.id)
      && canPerform(accessContext, project.id, 'resource.read')))
    setEmployees(employeeRows)
    // Keep the full allocation set for cross-project capacity validation. Every rendered
    // list and metric below is still filtered to the active user's visible project scope.
    setAllocations(allocationRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    setProjects(scopedProjects)
    setAllowedProjectIds(scopedProjects.map(item => item.id))
    setCanManagePool(poolAccess)
    setCanViewResources(poolAccess || scopedProjects.length > 0)
  }
  const visibleProjects = useMemo(() => projects.filter(item => allowedProjectIds.includes(item.id)), [projects, allowedProjectIds])
  const activeEmployees = employees.filter(item => item.status === 'Active')
  const filteredEmployees=employees.filter(item=>Object.entries(employeeFilters).every(([key,value])=>!value.trim()||String((item as unknown as Record<string,unknown>)[key]??'').toLowerCase().includes(value.trim().toLowerCase())))
  const canAssign = Boolean(accessContext && visibleProjects.some(project => canPerform(accessContext, project.id, 'resource.assign')))
  const scopedAllocationRows = allocations.filter(item => visibleProjects.some(project => project.id === item.projectId))
  const filteredAllocations=scopedAllocationRows.filter(item=>Object.entries(allocationFilters).every(([key,value])=>{if(!value.trim())return true;const field=key==='employee'?(employees.find(person=>person.id===item.employeeId)?.fullName||''):key==='project'?((projects.find(project=>project.id===item.projectId)?.code||'')+' '+(projects.find(project=>project.id===item.projectId)?.name||'')):String((item as unknown as Record<string,unknown>)[key]??'');return field.toLowerCase().includes(value.trim().toLowerCase())}))
  const scopedEmployeeIds = new Set(scopedAllocationRows.map(item => item.employeeId))
  const visibleActiveEmployees = canManagePool ? activeEmployees : activeEmployees.filter(item => scopedEmployeeIds.has(item.id))
  const today = new Date().toISOString().slice(0, 10)
  const activeAllocations = scopedAllocationRows.filter(item => item.status === 'Active' && item.startDate <= today && item.endDate >= today && visibleActiveEmployees.some(employee => employee.id === item.employeeId))
  const totalCapacity = visibleActiveEmployees.reduce((sum, item) => sum + item.weeklyCapacityHours, 0)
  const allocatedCapacity = activeAllocations.reduce((sum, item) => sum + item.weeklyCapacityHours, 0)
  const utilization = totalCapacity ? Math.round(allocatedCapacity / totalCapacity * 100) : 0
  useEffect(() => {
    if (!initialEmployeeId || section !== 'Employee Directory' && section !== 'Project Allocations') return
    document.getElementById('pf-record-' + initialEmployeeId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [initialEmployeeId, section, employees, allocations])

  const importEmployees = async (file: File) => {
    setError(''); setMessage(''); setImportSummary('')
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const sheet = workbook.Sheets[workbook.SheetNames[0]]
      if (!sheet) throw new Error('The workbook has no worksheet.')
      const source = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
      const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
      const get = (row: Record<string, unknown>, aliases: string[]) => {
        const found = Object.entries(row).find(([name]) => aliases.includes(key(name)))
        return String(found?.[1] ?? '').trim()
      }
      const existingCodes = new Set(employees.map(item => item.employeeCode.toLowerCase()))
      const existingEmails = new Set(employees.map(item => item.email.toLowerCase()))
      const batchCodes = new Set<string>(), batchEmails = new Set<string>()
      const rows: Employee[] = []
      const issues: string[] = []
      source.forEach((row, index) => {
        const employeeCode = get(row, ['employeeid','employeecode','staffid','associateid']).toUpperCase()
        const fullName = get(row, ['fullname','employeename','name','associatename'])
        const email = get(row, ['email','workemail','emailaddress']).toLowerCase()
        if (!employeeCode && !fullName && !email) return
        if (!employeeCode || !fullName || !email || !email.includes('@')) { issues.push('Row '+(index+2)+': Employee ID, full name and valid email are required.'); return }
        if (existingCodes.has(employeeCode.toLowerCase()) || existingEmails.has(email) || batchCodes.has(employeeCode.toLowerCase()) || batchEmails.has(email)) {
          issues.push('Row '+(index+2)+': Duplicate Employee ID or email; skipped.'); return
        }
        batchCodes.add(employeeCode.toLowerCase()); batchEmails.add(email)
        rows.push({
          id: crypto.randomUUID(), employeeCode, fullName, email,
          department: get(row, ['department','function']),
          designation: get(row, ['designation','role','jobtitle']),
          location: get(row, ['location','office']),
          skills: get(row, ['skills','competencies']),
          weeklyCapacityHours: Math.max(1, Math.min(168, Number(get(row, ['weeklycapacityhours','capacityhours','weeklycapacity'])) || 40)),
          status: 'Active', createdAt: stamp(), updatedAt: stamp(),
        })
      })
      if (!rows.length) throw new Error(issues[0] || 'No valid associates found. Check the template columns.')
      await projectFlowStore.transaction(['employees', 'users'], async () => {
        await projectFlowStore.employees.insertMany(rows)
        for (const employee of rows) {
          const linkedUser = await projectFlowStore.users.findOne({ email: employee.email })
          if (linkedUser) await projectFlowStore.users.update(linkedUser.id, { employeeId: employee.id, updatedAt: stamp() })
        }
      })
      await refresh()
      setImportSummary(rows.length+' associates imported.'+(issues.length?' '+issues.length+' row(s) skipped.':''))
      setMessage('Bulk associate import completed.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to import associates.')
    }
  }

  const downloadEmployeeTemplate = () => {
    const rows = [['Employee ID','Full Name','Email','Department','Designation','Location','Skills','Weekly Capacity Hours'],['EMP-001','Aarav Menon','aarav.menon@example.com','Technology','Developer','Chennai','Java; SQL',40]]
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Associates')
    XLSX.writeFile(book, 'ProjectFlow-Associate-Import-Template.xlsx')
  }

  const saveEmployee = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!updateMode || !canManagePool) return
    setBusy(true); setError(''); setMessage('')
    try {
      const email = employeeForm.email.trim().toLowerCase()
      if (!employeeForm.fullName.trim() || !employeeForm.employeeCode.trim() || !email) throw new Error('Employee ID, full name and email are required.')
      const duplicate = employees.find(item => (item.employeeCode.toLowerCase() === employeeForm.employeeCode.trim().toLowerCase() || item.email.toLowerCase() === email) && item.id !== editingEmployee)
      if (duplicate) throw new Error('Employee ID or email already exists.')
      const existing = employees.find(item => item.id === editingEmployee)
      const next: Employee = { ...employeeForm, id: editingEmployee || crypto.randomUUID(), employeeCode: employeeForm.employeeCode.trim().toUpperCase(), fullName: employeeForm.fullName.trim(), email, department: employeeForm.department.trim(), designation: employeeForm.designation.trim(), location: employeeForm.location.trim(), skills: employeeForm.skills.trim(), status: existing?.status || 'Active', createdAt: existing?.createdAt || stamp(), updatedAt: stamp() }
      await projectFlowStore.transaction(['employees', 'users'], async () => {
        await projectFlowStore.employees.upsert(next)
        const linkedUser = await projectFlowStore.users.findOne({ email })
        if (linkedUser) await projectFlowStore.users.update(linkedUser.id, { employeeId: next.id, updatedAt: stamp() })
      })
      setEmployeeForm(emptyEmployee); setEditingEmployee(null); setMessage(editingEmployee ? 'Employee profile updated.' : 'Employee added to the resource pool.')
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save employee.') }
    finally { setBusy(false) }
  }

  const editEmployee = (employee: Employee) => {
    setEditingEmployee(employee.id)
    setEmployeeForm({ employeeCode: employee.employeeCode, fullName: employee.fullName, email: employee.email, department: employee.department, designation: employee.designation, location: employee.location, skills: employee.skills, weeklyCapacityHours: employee.weeklyCapacityHours })
    setUpdateMode(true)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const toggleEmployee = async (employee: Employee) => {
    if (!updateMode || !canManagePool) return
    const status = employee.status === 'Active' ? 'Inactive' : 'Active'
    await projectFlowStore.employees.update(employee.id, { status, updatedAt: stamp() })
    setMessage(status === 'Inactive' ? 'Employee deactivated. Existing allocation history is retained.' : 'Employee reactivated.')
    await refresh()
  }

  const saveAllocation = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!updateMode || !accessContext || !visibleProjects.some(item => item.id === allocationForm.projectId) || !canPerform(accessContext, allocationForm.projectId, 'resource.assign')) return
    setBusy(true); setError(''); setMessage('')
    try {
      const employee = employees.find(item => item.id === allocationForm.employeeId && item.status === 'Active')
      if (!employee) throw new Error('Select an active employee.')
      const validationError = validateResourceAllocation(allocationForm, allocations, editingAllocation || undefined)
      if (validationError) throw new Error(validationError.replace('the employee', employee.fullName))
      const existing = allocations.find(item => item.id === editingAllocation)
      const next: ResourceAllocation = { ...allocationForm, id: editingAllocation || crypto.randomUUID(), allocationPercent: Number(allocationForm.allocationPercent), weeklyCapacityHours: Math.round(employee.weeklyCapacityHours * Number(allocationForm.allocationPercent) / 100), createdAt: existing?.createdAt || stamp(), updatedAt: stamp() }
      await projectFlowStore.resourceAllocations.upsert(next)
      setAllocationForm(emptyAllocation); setEditingAllocation(null); setMessage(editingAllocation ? 'Resource allocation updated.' : 'Resource allocated to project.')
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save allocation.') }
    finally { setBusy(false) }
  }

  const editAllocation = (item: ResourceAllocation) => {
    if (!updateMode || !accessContext || !canPerform(accessContext, item.projectId, 'resource.assign')) return
    setEditingAllocation(item.id)
    setAllocationForm({ employeeId: item.employeeId, projectId: item.projectId, role: item.role, allocationPercent: item.allocationPercent, startDate: item.startDate, endDate: item.endDate, status: item.status })
    setUpdateMode(true)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const employeeName = (id: string) => employees.find(item => item.id === id)?.fullName || 'Employee unavailable'
  const projectName = (id: string) => { const item = projects.find(project => project.id === id); return item ? item.code + ' · ' + item.name : 'Project unavailable' }

  if (!canViewResources) return <section className="studio-panel"><span className="panel-kicker">ACCESS RESTRICTED</span><h2>Resource Management is not assigned to this user</h2><p>Workspace resource administration is available to Administrators, Delivery Partners and Client Partners. Project Managers and Backup PMs can manage allocations only for their assigned projects.</p></section>

  return <div className="employee-resource-management">
    <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> PEOPLE & CAPACITY</div><h1>Resource Management</h1><p className="page-subtitle">Maintain the employee pool, plan project allocations and monitor capacity.</p></div><button type="button" className={updateMode ? 'secondary-button' : 'primary-button'} disabled={!canManagePool && !canAssign} onClick={() => setUpdateMode(value => !value)}>{updateMode ? 'Done editing' : 'UPDATE'}</button></div>
    <div className="metric-grid">
      <section className="metric-card"><div className="metric-top">{canManagePool ? 'Employees in pool' : 'Employees allocated in scope'}</div><div className="metric-value">{visibleActiveEmployees.length}</div><div className="metric-change">{visibleActiveEmployees.length} active in scope</div></section>
      <section className="metric-card"><div className="metric-top">Active allocations</div><div className="metric-value">{activeAllocations.length}</div><div className="metric-change">Effective today</div></section>
      <section className="metric-card"><div className="metric-top">Available within scope</div><div className="metric-value">{Math.max(0, 100 - utilization)}%</div><div className="metric-change">Visible project allocations only</div></section>
      <section className="metric-card"><div className="metric-top">Allocated capacity</div><div className="metric-value">{utilization}%</div><div className="metric-change">{allocatedCapacity} of {totalCapacity} hours / week</div></section>
    </div>
    {!canManagePool && selectedUserId && <div className="notice"><div><strong>Project-scoped resource access</strong><span>You can view and manage allocations only for projects permitted by your active role and assignments. Employee master data remains restricted to workspace resource administrators.</span></div></div>}
    {section !== 'Project Allocations' && <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading"><div><span className="panel-kicker">EMPLOYEE MASTER</span><h2>Employee directory</h2><p>One organisation-wide record per employee. Deactivation preserves historical allocations.</p></div><div className="role-summary"><strong>{activeEmployees.length}</strong><span>Active employees</span></div></div>
      {canManagePool && updateMode && <div className="form-grid" style={{alignItems:'end',marginBottom:14}}>
        <label className="field"><span>Bulk import associates (.xlsx / .xls / .csv)</span><input type="file" accept=".xlsx,.xls,.csv" onChange={e=>{const file=e.target.files?.[0];if(file)void importEmployees(file);e.currentTarget.value=''}}/></label>
        <button type="button" className="secondary-button" onClick={downloadEmployeeTemplate}>Download import template</button>
        {importSummary&&<p className="page-subtitle" role="status">{importSummary}</p>}
      </div>}
      {canManagePool && updateMode && <form className="form-grid" onSubmit={saveEmployee} style={{ alignItems: 'end' }}>
        <label className="field"><span>Employee ID *</span><input value={employeeForm.employeeCode} onChange={e=>setEmployeeForm({...employeeForm,employeeCode:e.target.value})} required placeholder="EMP-001"/></label>
        <label className="field"><span>Full name *</span><input value={employeeForm.fullName} onChange={e=>setEmployeeForm({...employeeForm,fullName:e.target.value})} required placeholder="Employee name"/></label>
        <label className="field"><span>Work email *</span><input type="email" value={employeeForm.email} onChange={e=>setEmployeeForm({...employeeForm,email:e.target.value})} required placeholder="name@company.com"/></label>
        <label className="field"><span>Department</span><input value={employeeForm.department} onChange={e=>setEmployeeForm({...employeeForm,department:e.target.value})} placeholder="Engineering"/></label>
        <label className="field"><span>Designation</span><input value={employeeForm.designation} onChange={e=>setEmployeeForm({...employeeForm,designation:e.target.value})} placeholder="Senior Engineer"/></label>
        <label className="field"><span>Location</span><input value={employeeForm.location} onChange={e=>setEmployeeForm({...employeeForm,location:e.target.value})} placeholder="Chennai"/></label>
        <label className="field"><span>Weekly capacity (hours)</span><input type="number" min="1" max="168" value={employeeForm.weeklyCapacityHours} onChange={e=>setEmployeeForm({...employeeForm,weeklyCapacityHours:Number(e.target.value)})}/></label>
        <label className="field"><span>Skills / competencies</span><input value={employeeForm.skills} onChange={e=>setEmployeeForm({...employeeForm,skills:e.target.value})} placeholder="Java, SQL, Payments"/></label>
        <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : editingEmployee ? 'Save employee' : 'Add employee'}</button>
        {editingEmployee && <button type="button" className="secondary-button" onClick={()=>{setEditingEmployee(null);setEmployeeForm(emptyEmployee)}}>Cancel</button>}
      </form>}
      {canManagePool ? (
      <div className="table-wrap" style={{marginTop:16}}><table><thead><tr><th>EMPLOYEE</th><th>DEPARTMENT</th><th>DESIGNATION</th><th>LOCATION</th><th>SKILLS</th><th>CAPACITY</th><th>STATUS</th>{canManagePool&&<th>ACTION</th>}</tr><tr className="column-filter-row">{[['fullName','Employee'],['department','Department'],['designation','Designation'],['location','Location'],['skills','Skills'],['weeklyCapacityHours','Capacity'],['status','Status']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={employeeFilters[key]||''} onChange={e=>setEmployeeFilters(current=>({...current,[key]:e.target.value}))}/></th>)}{canManagePool&&<th><button type="button" className="text-button" onClick={()=>setEmployeeFilters({})}>Clear</button></th>}</tr></thead><tbody>{filteredEmployees.map(employee=><tr key={employee.id} id={'pf-record-'+employee.id}><td><strong>{employee.fullName}</strong><div className="project-code">{employee.employeeCode} · {employee.email}</div></td><td>{employee.department||'—'}</td><td>{employee.designation||'—'}</td><td>{employee.location||'—'}</td><td>{employee.skills||'—'}</td><td>{employee.weeklyCapacityHours} hrs/wk</td><td><span className={`status-chip ${employee.status==='Active'?'approved':'on-hold'}`}>{employee.status}</span></td>{canManagePool&&<td>{updateMode&&<><button className="text-button" type="button" onClick={()=>editEmployee(employee)}>Edit</button><button className="text-button" type="button" onClick={()=>void toggleEmployee(employee)}>{employee.status==='Active'?'Deactivate':'Reactivate'}</button></>}</td>}</tr>)}</tbody></table>{employees.length===0&&<div className="panel-empty">No employees yet. Unlock UPDATE and add the first employee to establish your resource pool.</div>}</div>
      ) : (
        <div className="notice" role="note"><div><strong>Employee directory details are restricted</strong><span>Project-scoped users can manage allocations for their assigned projects. Contact a workspace resource administrator to view or update employee profiles.</span></div></div>
      )}
    </section>}
    {section !== 'Employee Directory' && <section className="studio-panel">
      <div className="studio-panel-heading"><div><span className="panel-kicker">PROJECT STAFFING</span><h2>Project resource allocations</h2><p>Allocate active employees to projects with a role, percentage and effective date range. Overlapping allocations cannot exceed 100%.</p></div><div className="role-summary"><strong>{visibleProjects.length}</strong><span>Projects in scope</span></div></div>
      {updateMode && <form className="form-grid" onSubmit={saveAllocation} style={{alignItems:'end'}}>
        <label className="field"><span>Employee *</span><select value={allocationForm.employeeId} onChange={e=>setAllocationForm({...allocationForm,employeeId:e.target.value})} required><option value="">Select employee</option>{activeEmployees.map(item=><option key={item.id} value={item.id}>{item.employeeCode} · {item.fullName}</option>)}</select></label>
        <label className="field"><span>Project *</span><select value={allocationForm.projectId} onChange={e=>setAllocationForm({...allocationForm,projectId:e.target.value})} required><option value="">Select project</option>{visibleProjects.map(item=><option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
        <label className="field"><span>Project assignment / designation</span><input value={allocationForm.role} onChange={e=>setAllocationForm({...allocationForm,role:e.target.value})} placeholder="Business Analyst"/></label>
        <label className="field"><span>Allocation (%)</span><input type="number" min="1" max="100" value={allocationForm.allocationPercent} onChange={e=>setAllocationForm({...allocationForm,allocationPercent:Number(e.target.value)})}/></label>
        <label className="field"><span>Start date *</span><input type="date" value={allocationForm.startDate} onChange={e=>setAllocationForm({...allocationForm,startDate:e.target.value})} required/></label>
        <label className="field"><span>End date *</span><input type="date" value={allocationForm.endDate} onChange={e=>setAllocationForm({...allocationForm,endDate:e.target.value})} required/></label>
        <label className="field"><span>Allocation status</span><select value={allocationForm.status} onChange={e=>setAllocationForm({...allocationForm,status:e.target.value as ResourceAllocation['status']})}><option>Planned</option><option>Active</option><option>Completed</option></select></label>
        <button className="primary-button" type="submit" disabled={busy||activeEmployees.length===0||visibleProjects.length===0}>{busy?'Saving…':editingAllocation?'Save allocation':'Allocate resource'}</button>
        {editingAllocation&&<button type="button" className="secondary-button" onClick={()=>{setEditingAllocation(null);setAllocationForm(emptyAllocation)}}>Cancel</button>}
      </form>}
      <div className="table-wrap" style={{marginTop:16}}><table><thead><tr><th>EMPLOYEE</th><th>PROJECT</th><th>PROJECT ROLE</th><th>ALLOCATION</th><th>CAPACITY</th><th>PERIOD</th><th>STATUS</th><th>ACTION</th></tr><tr className="column-filter-row">{[['employee','Employee'],['project','Project'],['role','Project role'],['allocationPercent','Allocation'],['weeklyCapacityHours','Capacity'],['startDate','Start date'],['status','Status']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={allocationFilters[key]||''} onChange={e=>setAllocationFilters(current=>({...current,[key]:e.target.value}))}/></th>)}<th><button type="button" className="text-button" onClick={()=>setAllocationFilters({})}>Clear</button></th></tr></thead><tbody>{filteredAllocations.map(item=><tr key={item.id} id={allocations.findIndex(row=>row.employeeId===item.employeeId)===allocations.indexOf(item)?'pf-record-'+item.employeeId:undefined}><td><strong>{employeeName(item.employeeId)}</strong></td><td>{projectName(item.projectId)}</td><td>{item.role||'—'}</td><td>{item.allocationPercent}%</td><td>{item.weeklyCapacityHours} hrs/wk</td><td>{item.startDate} – {item.endDate}</td><td><span className={`status-chip ${item.status==='Completed'?'approved':item.status==='Active'?'in-progress':'pending'}`}>{item.status}</span></td><td>{updateMode&&<button className="text-button" type="button" onClick={()=>editAllocation(item)}>Edit</button>}</td></tr>)}</tbody></table>{filteredAllocations.length===0&&<div className="panel-empty">No project allocations have been recorded.</div>}</div>
    </section>}
    {section === 'Capacity Planning' && <section className="studio-panel"><span className="panel-kicker">CAPACITY PLANNING</span><h2>Current capacity by employee</h2><p>Active, date-effective allocations in the visible project scope are compared with each employee's weekly capacity. Capacity validation checks all overlapping project allocations without exposing out-of-scope assignment details.</p><div className="capacity-plan-list">{visibleActiveEmployees.map(employee=>{const allocated=activeAllocations.filter(item=>item.employeeId===employee.id).reduce((sum,item)=>sum+item.allocationPercent,0);return <div className="capacity-plan-row" key={employee.id}><div><strong>{employee.fullName}</strong><small>{employee.employeeCode} · {employee.weeklyCapacityHours} hrs/week</small></div><div className="capacity-plan-meter"><i style={{width:Math.min(100,allocated)+'%'}}/></div><b>{allocated}%</b><span>{Math.max(0,100-allocated)}% remaining in scope</span></div>})}</div>{!activeEmployees.length&&<div className="panel-empty">No active employees in the current scope.</div>}</section>}
    {(error||message)&&<p className={error?'inline-error':'page-subtitle'} role="status">{error||message}</p>}
    {!updateMode&&<p className="page-subtitle" style={{marginTop:12}}>Read-only view. Select UPDATE to make changes. Employee and allocation data is stored locally in this browser.</p>}
    <section className="studio-panel role-security-note" style={{marginTop:16}}><span className="panel-kicker">DATA & ACCESS BOUNDARY</span><h2>Local resource register</h2><p>Employee profiles and allocations are stored in this browser's IndexedDB. This is a workflow foundation, not a connected HR system or trusted multi-user resource platform. Authentication, central data storage and server-side authorization are still required for organisation-wide deployment.</p></section>
  </div>
}
