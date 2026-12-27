import { useEffect, useMemo, useState } from 'react'
import { projectRepository } from '../data/projectFlowRuntime'
import { projectFlowStore } from '../data/projectFlowRuntime'
import { projectRoles, validateProjectRoleAssignment, workspaceRoles, type ProjectRole, type WorkspaceRole } from '../domain/accessControl'
import type { Project } from '../domain/project'
import type { ProjectAssignment, WorkspaceUser } from '../domain/workspaceUser'
import { createLocalUserWithPassword, isUsernameAvailable, setLocalPassword } from '../auth/auth'
import { getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { isLocalProjectFlowRuntime, listLocalCredentialSummaries } from '../data/localApiProjectFlowStore'

const timestamp = () => new Date().toISOString()

export default function UserRoleManagement({ onDirectoryChanged }: { onDirectoryChanged?: () => void | Promise<void> }) {
  const [users, setUsers] = useState<WorkspaceUser[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [assignments, setAssignments] = useState<ProjectAssignment[]>([])
  const [employees, setEmployees] = useState<{id:string;fullName:string;employeeCode:string}[]>([])
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [workspaceRolesForNewUser, setWorkspaceRolesForNewUser] = useState<WorkspaceRole[]>([])
  const [assignmentUserId, setAssignmentUserId] = useState('')
  const [assignmentProjectId, setAssignmentProjectId] = useState('')
  const [assignmentRole, setAssignmentRole] = useState<ProjectRole>('Team Member')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [localCredentialUsernames, setLocalCredentialUsernames] = useState<Record<string, string>>({})
  const [credentialEditUserId, setCredentialEditUserId] = useState('')
  const [localUsername, setLocalUsername] = useState('')
  const [localPassword, setLocalPasswordValue] = useState('')
  const [updateMode, setUpdateMode] = useState(false)
  const [userFilters,setUserFilters]=useState<Record<string,string>>({})
  const [membershipFilters,setMembershipFilters]=useState<Record<string,string>>({})
  const [username, setUsername] = useState('')
  const [initialPassword, setInitialPassword] = useState('')
  const assignableProjectRoles = projectRoles.filter(role => !['Business Analyst','Developer','Tester'].includes(role))

  const refresh = async () => {
    const [userRows, projectRows, membershipRows] = await Promise.all([
      projectFlowStore.users.list({ orderBy: 'displayName' }),
      projectRepository.list(),
      projectFlowStore.memberships.list(),
    ])
    setUsers(userRows)
    setProjects(projectRows)
    setAssignments(membershipRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    setEmployees(await projectFlowStore.employees.list())
    if (isLocalProjectFlowRuntime()) {
      const credentials = await listLocalCredentialSummaries()
      setLocalCredentialUsernames(Object.fromEntries(credentials.map(item => [item.userId,item.username])))
    } else {
      const credentials = await Promise.all(userRows.map(async user => [user.id, await getActiveProjectFlowStore().getLocalCredentialByUserId(user.id)] as const))
      setLocalCredentialUsernames(Object.fromEntries(credentials.flatMap(([id, credential]) => credential ? [[id, credential.username]] : [])))
    }
    if (!assignmentUserId && userRows.find(user => user.status === 'Active')) {
      setAssignmentUserId(userRows.find(user => user.status === 'Active')!.id)
    }
    if (!assignmentProjectId && projectRows[0]) setAssignmentProjectId(projectRows[0].id)
  }

  useEffect(() => { void refresh() }, [])

  const activeUsers = useMemo(() => users.filter(user => user.status === 'Active'), [users])
  const assignmentCount = assignments.filter(assignment => assignment.active !== false).length

  const addUser = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!updateMode) return
    setError('')
    setMessage('')
    const normalizedEmail = email.trim().toLowerCase()
    if (!displayName.trim() || !normalizedEmail) return
    if (!username.trim() || initialPassword.length < 12) { setError('Enter a username and an initial password of at least 12 characters.'); return }
    setBusy(true)
    try {
      const duplicate = users.some(user => user.email.toLowerCase() === normalizedEmail)
      if (duplicate) throw new Error('A user with this email address already exists.')
      if (!await isUsernameAvailable(username)) throw new Error('That username is already in use on this SQLite installation.')
      const employee = await projectFlowStore.employees.findOne({ email: normalizedEmail })
      const now = timestamp()
      const user: WorkspaceUser = {
        id: crypto.randomUUID(),
        displayName: displayName.trim(),
        email: normalizedEmail,
        employeeId: employee?.id,
        workspaceRole: workspaceRolesForNewUser[0] ?? null,
        workspaceRoles: workspaceRolesForNewUser,
        status: 'Active',
        createdAt: now,
        updatedAt: now,
      }
      await createLocalUserWithPassword(user, username.trim(), initialPassword)
      setUsername('')
      setInitialPassword('')
      setDisplayName('')
      setEmail('')
      setWorkspaceRolesForNewUser([])
      setMessage('User profile and local credential saved in this SQLite database. The user must be enrolled separately on each additional device; passwords are not synchronised.')
      await refresh()
      await onDirectoryChanged?.()
      setAssignmentUserId(user.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to add this user.')
    } finally {
      setBusy(false)
    }
  }

  const saveLocalLogin = async (user: WorkspaceUser) => {
    if (!updateMode) return
    setError(''); setMessage('')
    try {
      if (!localUsername.trim()) throw new Error('Enter a local login username.')
      if (localPassword.length < 12) throw new Error('Enter a local password of at least 12 characters.')
      await setLocalPassword(user.id, localUsername.trim(), localPassword)
      setLocalPasswordValue('')
      setCredentialEditUserId('')
      await refresh()
      setMessage('Local login credentials saved in this SQLite database only. Enrol the same user separately on each additional device.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the local login.')
    }
  }

  const changeWorkspaceRole = async (user: WorkspaceUser, values: string[]) => {
    if (!updateMode) return
    const nextRoles = values.filter((value): value is WorkspaceRole => (workspaceRoles as readonly string[]).includes(value))
    const primaryRole = nextRoles[0] ?? null
    await projectFlowStore.users.update(user.id, { workspaceRole: primaryRole, workspaceRoles: nextRoles, updatedAt: timestamp() })
    await refresh()
    await onDirectoryChanged?.()
  }

  const changeProjectRole = async (assignment: ProjectAssignment, value: string) => {
    if (!updateMode) return
    const nextRole = value as ProjectRole
    const validation = validateProjectRoleAssignment(assignment.projectId, assignment.userId, nextRole, assignments.filter(item => item.id !== assignment.id))
    if (validation) { setError(validation); return }
    setError('')
    await projectFlowStore.memberships.update(assignment.id, { role: nextRole, updatedAt: timestamp() })
    setMessage('Project role updated.')
    await refresh()
    await onDirectoryChanged?.()
  }

  const toggleUserStatus = async (user: WorkspaceUser) => {
    if (!updateMode) return
    const nextStatus = user.status === 'Active' ? 'Inactive' : 'Active'
    await projectFlowStore.transaction(['users', 'memberships'], async () => {
      await projectFlowStore.users.update(user.id, { status: nextStatus, updatedAt: timestamp() })
      if (nextStatus === 'Inactive') {
        const current = await projectFlowStore.memberships.findMany({ userId: user.id })
        await Promise.all(current.map(item => projectFlowStore.memberships.update(item.id, {
          active: false,
          updatedAt: timestamp(),
        })))
      }
    })
    setMessage(nextStatus === 'Inactive'
      ? 'User deactivated. All project assignments have also been deactivated.'
      : 'User reactivated. Previous project assignments remain inactive until explicitly reassigned.')
    await refresh()
    await onDirectoryChanged?.()
  }

  const saveAssignment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!updateMode) return
    setError('')
    setMessage('')
    const user = users.find(item => item.id === assignmentUserId)
    if (!user || user.status !== 'Active') {
      setError('Choose an active workspace user.')
      return
    }
    if (!projects.some(project => project.id === assignmentProjectId)) {
      setError('Choose a project before assigning a project role.')
      return
    }
    const validation = validateProjectRoleAssignment(assignmentProjectId, assignmentUserId, assignmentRole, assignments)
    if (validation) {
      setError(validation)
      return
    }
    setBusy(true)
    try {
      const now = timestamp()
      const existing = await projectFlowStore.memberships.findOne({ projectId: assignmentProjectId, userId: assignmentUserId })
      if (existing) {
        await projectFlowStore.memberships.upsert({ ...existing, role: assignmentRole, active: true, updatedAt: now })
        setMessage('Project assignment updated.')
      } else {
        await projectFlowStore.memberships.insert({
          id: crypto.randomUUID(),
          projectId: assignmentProjectId,
          userId: assignmentUserId,
          role: assignmentRole,
          active: true,
          createdAt: now,
          updatedAt: now,
        })
        setMessage('Project assignment created.')
      }
      await refresh()
      await onDirectoryChanged?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save this project assignment.')
    } finally {
      setBusy(false)
    }
  }

  const deactivateAssignment = async (assignment: ProjectAssignment) => {
    if (!updateMode) return
    await projectFlowStore.memberships.update(assignment.id, { active: false, updatedAt: timestamp() })
    setMessage('Project assignment deactivated.')
    await refresh()
    await onDirectoryChanged?.()
  }

  const userName = (id: string) => users.find(user => user.id === id)?.displayName || 'Unknown user'
  const projectName = (id: string) => {
    const project = projects.find(item => item.id === id)
    return project ? `${project.code} · ${project.name}` : 'Project no longer available'
  }

  return <div className="user-role-management">
    <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading">
        <div>
          <span className="panel-kicker">WORKSPACE DIRECTORY</span>
          <h2>Application users & access</h2>
          <p>Manage application access separately from the employee master. A matching employee email links the records automatically; project roles are assigned to specific projects below.</p>
        </div>
        <div style={{display:'flex',gap:8,alignItems:'center'}}><button type="button" className={updateMode ? 'secondary-button' : 'primary-button'} onClick={() => setUpdateMode(value => !value)}>{updateMode ? 'LOCK ACCESS' : 'UPDATE ACCESS'}</button></div>
        <div className="role-summary">
          <strong>{users.length}</strong><span>Users</span>
          <strong>{activeUsers.length}</strong><span>Active</span>
        </div>
      </div>
      <form className="form-grid" onSubmit={addUser} style={{ alignItems: 'end' }}>
        <label className="field"><span>Full name</span><input disabled={!updateMode} value={displayName} onChange={event => setDisplayName(event.target.value)} placeholder="Enter user's name" required /></label>
        <label className="field"><span>Email address</span><input disabled={!updateMode} type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="name@company.com" required /></label>
        <label className="field"><span>Username</span><input disabled={!updateMode} value={username} onChange={event=>setUsername(event.target.value)} placeholder="Login username" required /></label><label className="field"><span>Initial password (12+ characters)</span><input disabled={!updateMode} type="password" autoComplete="new-password" value={initialPassword} onChange={event=>setInitialPassword(event.target.value)} placeholder="Set a temporary password" required minLength={12}/></label><div className="field"><span>Workspace roles · select all that apply</span><div className="workspace-role-checkboxes">{workspaceRoles.map(role=><label key={role}><input type="checkbox" disabled={!updateMode} checked={workspaceRolesForNewUser.includes(role)} onChange={()=>setWorkspaceRolesForNewUser(current=>current.includes(role)?current.filter(item=>item!==role):[...current,role])}/><span>{role}</span></label>)}</div><small>Leave all unchecked for project-only access.</small></div>
        <button className="primary-button" type="submit" disabled={!updateMode || busy}>{busy ? 'Saving…' : 'Add user'}</button>
      </form>
      <p className="page-subtitle" style={{marginTop:10}}>Select every workspace role the person is authorised to use. Project Manager and Backup PM remain project-level roles and are assigned per project in the Project Membership section below.</p>
      <div className="table-wrap" style={{ marginTop: 16 }}>
        <table>
          <thead><tr><th>USER</th><th>EMPLOYEE PROFILE</th><th>WORKSPACE ROLES</th><th>STATUS</th><th>PROJECT ASSIGNMENTS</th><th>LOCAL LOGIN</th><th>ACTION</th></tr><tr className="column-filter-row">{[['displayName','User'],['email','Email'],['employeeId','Employee profile'],['workspaceRoles','Workspace roles'],['status','Status']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={userFilters[key]||''} onChange={e=>setUserFilters(current=>({...current,[key]:e.target.value}))}/></th>)}<th/><th><button type="button" className="text-button" onClick={()=>setUserFilters({})}>Clear</button></th></tr></thead>
          <tbody>{users.filter(user=>Object.entries(userFilters).every(([key,value])=>{if(!value.trim())return true;const field=key==='employeeId'?(employees.find(employee=>employee.id===user.employeeId)?.employeeCode||''):key==='workspaceRoles'?(user.workspaceRoles??(user.workspaceRole?[user.workspaceRole]:[])).join(' '):String((user as unknown as Record<string,unknown>)[key]??'');return field.toLowerCase().includes(value.trim().toLowerCase())})).map(user => <tr key={user.id} id={'pf-record-'+user.id}>
            <td><strong>{user.displayName}</strong><div className="project-code">{user.email}</div></td>
            <td>{employees.find(employee=>employee.id===user.employeeId)?.employeeCode || 'Not linked'}</td>
            <td><div className="workspace-role-checkboxes workspace-role-checkboxes-compact">{workspaceRoles.map(role=><label key={role} title={role}><input type="checkbox" disabled={!updateMode} aria-label={`${role} for ${user.displayName}`} checked={(user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes(role)} onChange={event=>{const current=user.workspaceRoles ?? (user.workspaceRole?[user.workspaceRole]:[]);void changeWorkspaceRole(user,event.target.checked?[...current,role]:current.filter(item=>item!==role))}}/><span>{role}</span></label>)}</div></td>
            <td><span className={`status-chip ${user.status === 'Active' ? 'approved' : 'on-hold'}`}>{user.status}</span></td>
            <td>{assignments.filter(item => item.userId === user.id && item.active !== false).length}</td>
            <td>{credentialEditUserId === user.id ? <div className="local-login-enrol"><input aria-label="Local login username" value={localUsername} onChange={event=>setLocalUsername(event.target.value)} placeholder="Username"/><input aria-label="Local login password" type="password" autoComplete="new-password" value={localPassword} onChange={event=>setLocalPasswordValue(event.target.value)} placeholder="Password (12+ chars)"/><button type="button" className="text-button" onClick={()=>void saveLocalLogin(user)} disabled={!updateMode}>Save login</button><button type="button" className="text-button" onClick={()=>{setCredentialEditUserId('');setLocalPasswordValue('')}}>Cancel</button></div> : <div className="local-login-status">{localCredentialUsernames[user.id] ? <><span className="status-chip approved">On this device</span><small>{localCredentialUsernames[user.id]}</small></> : <><span className="status-chip on-hold">Not enrolled</span>{updateMode&&user.status==='Active'&&<button type="button" className="text-button" onClick={()=>{setCredentialEditUserId(user.id);setLocalUsername('');setLocalPasswordValue('')}}>Enrol login</button>}</>}</div>}</td>
            <td>{updateMode && <button type="button" className="text-button" onClick={() => void toggleUserStatus(user)}>{user.status === 'Active' ? 'Deactivate' : 'Reactivate'}</button>}</td>
          </tr>)}</tbody>
        </table>
        {users.length === 0 && <div className="panel-empty">No users have been added. Start by adding workspace members above.</div>}
      </div>
    </section>

    <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading">
        <div><span className="panel-kicker">PROJECT MEMBERSHIP</span><h2>Allocate project roles</h2><p>Assign a Project Manager, Backup PM, Team Member or Viewer to an individual project.</p></div>
        <div className="role-summary"><strong>{assignmentCount}</strong><span>Active assignments</span></div>
      </div>
      <form className="form-grid" onSubmit={saveAssignment} style={{ alignItems: 'end' }}>
        <label className="field"><span>Workspace user</span><select disabled={!updateMode} value={assignmentUserId} onChange={event => setAssignmentUserId(event.target.value)} required><option value="">Select user</option>{activeUsers.map(user => <option key={user.id} value={user.id}>{user.displayName} · {user.email}</option>)}</select></label>
        <label className="field"><span>Project</span><select disabled={!updateMode} value={assignmentProjectId} onChange={event => setAssignmentProjectId(event.target.value)} required><option value="">Select project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.code} · {project.name}</option>)}</select></label>
        <label className="field"><span>Project role</span><select disabled={!updateMode} value={assignmentRole} onChange={event => setAssignmentRole(event.target.value as ProjectRole)}>{assignableProjectRoles.map(role => <option key={role} value={role}>{role}</option>)}</select></label>
        <button className="primary-button" type="submit" disabled={!updateMode || busy || activeUsers.length === 0 || projects.length === 0}>{busy ? 'Saving…' : 'Save assignment'}</button>
      </form>
      <div className="table-wrap" style={{ marginTop: 16 }}>
        <table>
          <thead><tr><th>USER</th><th>PROJECT</th><th>PROJECT ROLE</th><th>STATUS</th><th>ACTION</th></tr><tr className="column-filter-row">{[['user','User'],['project','Project'],['role','Project role'],['active','Status']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={membershipFilters[key]||''} onChange={e=>setMembershipFilters(current=>({...current,[key]:e.target.value}))}/></th>)}<th><button type="button" className="text-button" onClick={()=>setMembershipFilters({})}>Clear</button></th></tr></thead>
          <tbody>{assignments.filter(assignment=>Object.entries(membershipFilters).every(([key,value])=>{if(!value.trim())return true;const field=key==='user'?userName(assignment.userId):key==='project'?projectName(assignment.projectId):key==='active'?(assignment.active===false?'Inactive':'Active'):String((assignment as unknown as Record<string,unknown>)[key]??'');return field.toLowerCase().includes(value.trim().toLowerCase())})).map(assignment => <tr key={assignment.id}>
            <td>{userName(assignment.userId)}</td><td>{projectName(assignment.projectId)}</td><td>{assignableProjectRoles.includes(assignment.role) ? <select className="role-select" title={updateMode?'Change project role':'Select UPDATE ACCESS to change role'} disabled={!updateMode} aria-label={`Project role for ${userName(assignment.userId)}`} value={assignment.role} onChange={event=>void changeProjectRole(assignment,event.target.value)}>{assignableProjectRoles.map(role=><option key={role} value={role}>{role}</option>)}</select> : <span className="role-label">{assignment.role} · resource designation</span>}</td>
            <td><span className={`status-chip ${assignment.active === false ? 'on-hold' : 'approved'}`}>{assignment.active === false ? 'Inactive' : 'Active'}</span></td>
            <td>{updateMode && assignment.active !== false && <button type="button" className="text-button" onClick={() => void deactivateAssignment(assignment)}>Deactivate</button>}</td>
          </tr>)}</tbody>
        </table>
        {assignments.length === 0 && <div className="panel-empty">No project memberships have been configured yet.</div>}
      </div>
    </section>

    {(error || message) && <p className={error ? 'inline-error' : 'page-subtitle'} role="status">{error || message}</p>}
    {!updateMode && <p className="page-subtitle" role="status">Read-only view. Select UPDATE ACCESS to enable workspace and project role changes. The edit state applies only to this Administration page.</p>}
    <section className="studio-panel role-security-note">
      <span className="panel-kicker">SQLITE IDENTITY & ACCESS</span>
      <h2>Local credentials · shared account and role profiles</h2>
      <p>Workspace user profiles, workspace roles and project memberships are stored in the active SQLite database and shared through the encrypted synchronisation protocol. Password credentials are stored separately in this device's SQLite credential table and are never included in business-data sync packages or ordinary backups. Each additional device requires an authorised local login enrolment for that user.</p>
      <p>Deactivating a user also deactivates their project assignments. Reactivating a user does not silently restore those assignments. The legacy account JSON is accepted only as a one-time migration source and is not used for normal sign-in or role updates.</p>
    </section>
  </div>
}
