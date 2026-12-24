import { useEffect, useMemo, useState } from 'react'
import { projectRepository } from '../data/dexieProjectRepository'
import { dexieProjectFlowStore } from '../data/dexieProjectFlowStore'
import { projectRoles, validateProjectRoleAssignment, workspaceRoles, type ProjectRole, type WorkspaceRole } from '../domain/accessControl'
import type { Project } from '../domain/project'
import type { ProjectAssignment, WorkspaceUser } from '../domain/workspaceUser'
import { hashPassword, loadAccountDirectory, type AuthAccount } from '../auth/auth'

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
  const [updateMode, setUpdateMode] = useState(false)
  const [username, setUsername] = useState('')
  const [initialPassword, setInitialPassword] = useState('')
  const [accountDirectory, setAccountDirectory] = useState<{version:number;kdf:'PBKDF2-SHA-256';iterations:number;accounts:AuthAccount[]}>({version:1,kdf:'PBKDF2-SHA-256',iterations:600000,accounts:[]})
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const assignableProjectRoles = projectRoles.filter(role => !['Business Analyst','Developer','Tester'].includes(role))

  const refresh = async () => {
    const [userRows, projectRows, membershipRows] = await Promise.all([
      dexieProjectFlowStore.users.list({ orderBy: 'displayName' }),
      projectRepository.list(),
      dexieProjectFlowStore.memberships.list(),
    ])
    setUsers(userRows)
    setProjects(projectRows)
    setAssignments(membershipRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    setEmployees(await dexieProjectFlowStore.employees.list())
    if (!assignmentUserId && userRows.find(user => user.status === 'Active')) {
      setAssignmentUserId(userRows.find(user => user.status === 'Active')!.id)
    }
    if (!assignmentProjectId && projectRows[0]) setAssignmentProjectId(projectRows[0].id)
  }

  useEffect(() => { void refresh(); void loadAccountDirectory().then(directory => { setAccountDirectory(directory); setAccountsLoaded(true) }).catch(() => setError('Account directory could not be loaded. Account changes cannot be exported until it is available.')) }, [])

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
    if (!accountsLoaded) { setError('Wait for the account directory to load before adding users.'); return }
    setBusy(true)
    try {
      const duplicate = users.some(user => user.email.toLowerCase() === normalizedEmail)
      if (duplicate) throw new Error('A user with this email address already exists.')
      if (accountDirectory.accounts.some(account => account.username.toLowerCase() === username.trim().toLowerCase())) throw new Error('That username is already in use.')
      const employee = await dexieProjectFlowStore.employees.findOne({ email: normalizedEmail })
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
      const credential = await hashPassword(initialPassword)
      const nextAccount: AuthAccount = { username: username.trim(), userId: user.id, displayName: user.displayName, email: user.email, workspaceRole: user.workspaceRole, workspaceRoles: workspaceRolesForNewUser, status: 'Active', salt: credential.salt, passwordHash: credential.passwordHash, createdAt: now }
      setAccountDirectory(current => ({...current, accounts:[...current.accounts,nextAccount]}))
      await dexieProjectFlowStore.users.insert(user)
      setUsername('')
      setInitialPassword('')
      setDisplayName('')
      setEmail('')
      setWorkspaceRolesForNewUser([])
      setMessage('User added locally. Download the updated account JSON and publish it to GitHub for sign-in to become available.')
      await refresh()
      await onDirectoryChanged?.()
      setAssignmentUserId(user.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to add this user.')
    } finally {
      setBusy(false)
    }
  }

  const changeWorkspaceRole = async (user: WorkspaceUser, values: string[]) => {
    if (!updateMode) return
    const nextRoles = values.filter((value): value is WorkspaceRole => (workspaceRoles as readonly string[]).includes(value))
    const primaryRole = nextRoles[0] ?? null
    await dexieProjectFlowStore.users.update(user.id, { workspaceRole: primaryRole, workspaceRoles: nextRoles, updatedAt: timestamp() })
    setAccountDirectory(current => ({...current, accounts:current.accounts.map(account => account.userId === user.id ? {...account,workspaceRole:primaryRole,workspaceRoles:nextRoles} : account)}))
    await refresh()
    await onDirectoryChanged?.()
  }

  const changeProjectRole = async (assignment: ProjectAssignment, value: string) => {
    if (!updateMode) return
    const nextRole = value as ProjectRole
    const validation = validateProjectRoleAssignment(assignment.projectId, assignment.userId, nextRole, assignments.filter(item => item.id !== assignment.id))
    if (validation) { setError(validation); return }
    setError('')
    await dexieProjectFlowStore.memberships.update(assignment.id, { role: nextRole, updatedAt: timestamp() })
    setMessage('Project role updated.')
    await refresh()
    await onDirectoryChanged?.()
  }

  const toggleUserStatus = async (user: WorkspaceUser) => {
    if (!updateMode) return
    const nextStatus = user.status === 'Active' ? 'Inactive' : 'Active'
    setAccountDirectory(current => ({...current, accounts:current.accounts.map(account => account.userId === user.id ? {...account,status:nextStatus} : account)}))
    await dexieProjectFlowStore.transaction(['users', 'memberships'], async () => {
      await dexieProjectFlowStore.users.update(user.id, { status: nextStatus, updatedAt: timestamp() })
      if (nextStatus === 'Inactive') {
        const current = await dexieProjectFlowStore.memberships.findMany({ userId: user.id })
        await Promise.all(current.map(item => dexieProjectFlowStore.memberships.update(item.id, {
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
      const existing = await dexieProjectFlowStore.memberships.findOne({ projectId: assignmentProjectId, userId: assignmentUserId })
      if (existing) {
        await dexieProjectFlowStore.memberships.upsert({ ...existing, role: assignmentRole, active: true, updatedAt: now })
        setMessage('Project assignment updated.')
      } else {
        await dexieProjectFlowStore.memberships.insert({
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
    await dexieProjectFlowStore.memberships.update(assignment.id, { active: false, updatedAt: timestamp() })
    setMessage('Project assignment deactivated.')
    await refresh()
    await onDirectoryChanged?.()
  }

  const userName = (id: string) => users.find(user => user.id === id)?.displayName || 'Unknown user'
  const downloadAccountDirectory = () => { const blob = new Blob([JSON.stringify(accountDirectory,null,2)],{type:'application/json'}); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href=url; link.download='projectflow-accounts.json'; link.click(); URL.revokeObjectURL(url); setMessage('Account JSON downloaded. Publish it to public/data/projectflow-accounts.json through the approved GitHub workflow.') }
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
        <div style={{display:'flex',gap:8,alignItems:'center'}}><button type="button" className="secondary-button" onClick={downloadAccountDirectory} disabled={!accountsLoaded}>Download account JSON</button><button type="button" className={updateMode ? 'secondary-button' : 'primary-button'} onClick={() => setUpdateMode(value => !value)}>{updateMode ? 'LOCK ACCESS' : 'UPDATE ACCESS'}</button></div>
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
          <thead><tr><th>USER</th><th>EMPLOYEE PROFILE</th><th>WORKSPACE ROLES</th><th>STATUS</th><th>PROJECT ASSIGNMENTS</th><th>ACTION</th></tr></thead>
          <tbody>{users.map(user => <tr key={user.id} id={'pf-record-'+user.id}>
            <td><strong>{user.displayName}</strong><div className="project-code">{user.email}</div></td>
            <td>{employees.find(employee=>employee.id===user.employeeId)?.employeeCode || 'Not linked'}</td>
            <td><div className="workspace-role-checkboxes workspace-role-checkboxes-compact">{workspaceRoles.map(role=><label key={role} title={role}><input type="checkbox" disabled={!updateMode} aria-label={`${role} for ${user.displayName}`} checked={(user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes(role)} onChange={event=>{const current=user.workspaceRoles ?? (user.workspaceRole?[user.workspaceRole]:[]);void changeWorkspaceRole(user,event.target.checked?[...current,role]:current.filter(item=>item!==role))}}/><span>{role}</span></label>)}</div></td>
            <td><span className={`status-chip ${user.status === 'Active' ? 'approved' : 'on-hold'}`}>{user.status}</span></td>
            <td>{assignments.filter(item => item.userId === user.id && item.active !== false).length}</td>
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
          <thead><tr><th>USER</th><th>PROJECT</th><th>PROJECT ROLE</th><th>STATUS</th><th>ACTION</th></tr></thead>
          <tbody>{assignments.map(assignment => <tr key={assignment.id}>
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
      <span className="panel-kicker">CURRENT SECURITY BOUNDARY</span>
      <h2>Static account directory · MVP security boundary</h2>
      <p>Login credentials use PBKDF2-SHA-256 with per-account salts. Download the updated account JSON after creating users or changing roles/status, then publish it as public/data/projectflow-accounts.json. The repository is public: hashes and salts are visible and can be attacked offline. Client-side authorization is not a secure boundary; use this only for a controlled MVP, not confidential production data.</p>
      <p>Deactivating a user also deactivates their project assignments. Reactivating a user does not silently restore those assignments.</p>
    </section>
  </div>
}
