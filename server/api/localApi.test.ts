import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { mkdtemp, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunningLocalApi } from './localApi'
import { startLocalApiServer } from './localApi'
import { hashLocalPassword } from '../auth/localPassword'
import { SqliteLocalCredentialStore } from '../auth/sqliteLocalCredentialStore'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import type { WorkspaceUser, ProjectAssignment } from '../../src/domain/workspaceUser'
import type { Project } from '../../src/domain/project'

const OWNER_USERNAME = 'jai.owner'
const OWNER_PASSWORD = 'a sufficiently long password'
let ownerUser: WorkspaceUser


function sampleProject(id: string): Project {
  return {
    id,
    name: 'Local API Project ' + id,
    code: id.toUpperCase(),
    objective: 'Exercise local API transaction permissions.',
    sponsor: 'Test sponsor',
    deliveryOwner: 'Test owner',
    methodology: 'Hybrid',
    startDate: '2026-01-01',
    targetDate: '2026-12-31',
    priority: 'Medium',
    status: 'Active',
    health: 'On Track',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

async function authenticatedOwnerContext(request: (path:string,init?:RequestInit,host?:string)=>Promise<Response>, origin:string) {
  const login=await request('/api/v1/auth/login',{
    method:'POST',
    headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({username:OWNER_USERNAME,password:OWNER_PASSWORD}),
  })
  const cookie=(login.headers.get('set-cookie')??'').split(';')[0]
  const payload=await login.json() as {csrfToken:string}
  return {cookie,csrfToken:payload.csrfToken}
}

describe('loopback local API', () => {
  let directory: string
  let dataStore: SqliteProjectFlowStore
  let credentialStore: SqliteLocalCredentialStore
  let api: RunningLocalApi

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'projectflow-api-'))
    dataStore = await SqliteProjectFlowStore.open({ databasePath: join(directory, 'business.sqlite') })
    credentialStore = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
    const now = new Date().toISOString()
    ownerUser = {
      id: randomUUID(),
      displayName: 'ProjectFlow Owner',
      email: 'owner@example.com',
      workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }
    await dataStore.users.insert(ownerUser)
    const ownerKeys = generateKeyPairSync('ed25519')
    const ownerPublicKeyPem = ownerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const ownerChallenge = randomBytes(48)
    await credentialStore.provisionOwnerCredential({
      userId: ownerUser.id,
      username: OWNER_USERNAME,
      passwordDigest: await hashLocalPassword(OWNER_PASSWORD),
      ownerPublicKeyPem,
      challengeBase64Url: ownerChallenge.toString('base64url'),
      signatureBase64Url: sign(null, ownerChallenge, ownerKeys.privateKey).toString('base64url'),
      createdAt: now,
    })
    api = await startLocalApiServer({ dataStore, credentialStore, lockPath: join(directory, 'runtime.lock') })
  })

  afterEach(async () => {
    await api.close()
    await credentialStore.close()
    await dataStore.close()
    await rm(directory, { recursive: true, force: true })
  })

  async function loginOwnerWithPassword(password: string) {
    return request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin },
      body: JSON.stringify({ username: OWNER_USERNAME, password }),
    })
  }

  const request = (path: string, init: RequestInit = {}, host?: string) => fetch(api.origin + path, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      ...(host ? { Host: host } : {}),
    },
  })

  function rawStatusWithHost(host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const socket = connect(api.port, api.host)
      let responseText = ''
      socket.on('connect', () => {
        socket.write(
          'GET /api/v1/health HTTP/1.1\r\n'
          + 'Host: ' + host + '\r\n'
          + 'Connection: close\r\n\r\n',
        )
      })
      socket.on('data', chunk => { responseText += chunk.toString('utf8') })
      socket.on('error', reject)
      socket.on('close', () => {
        const match = responseText.match(/^HTTP\/1\.1 (\d{3})/)
        if (!match) reject(new Error('The raw loopback request returned no HTTP status.'))
        else resolve(Number(match[1]))
      })
    })
  }

  async function loginOwner() {
    return request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin },
      body: JSON.stringify({ username: OWNER_USERNAME, password: OWNER_PASSWORD }),
    })
  }

  it('binds to IPv4 loopback and exposes a local-only health response', async () => {
    expect(api.host).toBe('127.0.0.1')
    const response = await request('/api/v1/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', localOnly: true })
  })

  it('rejects a foreign Host and a foreign Origin', async () => {
    const wrongHostStatus = await rawStatusWithHost('localhost:' + api.port)
    expect(wrongHostStatus).toBe(403)
    const wrongOrigin = await request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://example.com' },
      body: JSON.stringify({ username: OWNER_USERNAME, password: OWNER_PASSWORD }),
    })
    expect(wrongOrigin.status).toBe(403)
  })

  it('refuses to start before an offline Owner is provisioned', async () => {
    const emptyCredentialStore = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'unprovisioned-security.sqlite') })
    try {
      await expect(startLocalApiServer({
        dataStore,
        credentialStore: emptyCredentialStore,
        lockPath: join(directory, 'unprovisioned-runtime.lock'),
      })).rejects.toThrow(/Owner has not been provisioned/)
      await expect(access(join(directory, 'unprovisioned-runtime.lock'))).rejects.toThrow()
    } finally {
      await emptyCredentialStore.close()
    }
  })

  it('starts and authenticates the Owner from workspace SQLite when the legacy security database is empty', async () => {
    const now = new Date().toISOString()
    const digest = await hashLocalPassword(OWNER_PASSWORD)
    await dataStore.upsertLocalCredential({
      userId: ownerUser.id,
      username: OWNER_USERNAME,
      passwordSalt: digest.saltHex,
      passwordHash: digest.passwordHashHex,
      passwordAlgorithm: 'PBKDF2-SHA-256',
      passwordIterations: digest.iterations,
      createdAtUtc: now,
      updatedAtUtc: now,
    })
    const emptyLegacyStore = await SqliteLocalCredentialStore.open({
      databasePath: join(directory, 'empty-legacy-security.sqlite'),
    })
    let recoveredApi: RunningLocalApi | undefined
    try {
      recoveredApi = await startLocalApiServer({
        dataStore,
        credentialStore: emptyLegacyStore,
        lockPath: join(directory, 'workspace-sqlite-runtime.lock'),
      })
      const response = await fetch(recoveredApi.origin + '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: recoveredApi.origin },
        body: JSON.stringify({ username: OWNER_USERNAME, password: OWNER_PASSWORD }),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { account: { userId: string; isOwner: boolean } }
      expect(body.account.userId).toBe(ownerUser.id)
      expect(body.account.isOwner).toBe(true)
    } finally {
      if (recoveredApi) await recoveredApi.close()
      await emptyLegacyStore.close()
    }
  })

  it('prefers the workspace SQLite credential over a stale legacy credential for the same Owner', async () => {
    const now = new Date().toISOString()
    const workspacePassword = 'workspace SQLite password'
    const digest = await hashLocalPassword(workspacePassword)
    await dataStore.upsertLocalCredential({
      userId: ownerUser.id,
      username: OWNER_USERNAME,
      passwordSalt: digest.saltHex,
      passwordHash: digest.passwordHashHex,
      passwordAlgorithm: 'PBKDF2-SHA-256',
      passwordIterations: digest.iterations,
      createdAtUtc: now,
      updatedAtUtc: now,
    })

    const workspaceLogin = await loginOwnerWithPassword(workspacePassword)
    expect(workspaceLogin.status).toBe(200)
    const workspaceBody = await workspaceLogin.json() as { account: { username: string; userId: string; isOwner: boolean } }
    expect(workspaceBody.account).toMatchObject({
      username: OWNER_USERNAME,
      userId: ownerUser.id,
      isOwner: true,
    })

    const staleLegacyLogin = await loginOwner()
    expect(staleLegacyLogin.status).toBe(401)
  })

  it('blocks startup if any non-owner user record contains Administrator', async () => {
    const now = new Date().toISOString()
    await dataStore.users.insert({
      id: 'not-the-owner',
      displayName: 'Unauthorized Admin',
      email: 'unauthorized@example.com',
      workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    })
    await expect(startLocalApiServer({
      dataStore,
      credentialStore,
      lockPath: join(directory, 'forged-admin-runtime.lock'),
    })).rejects.toThrow(/reserved Administrator role/)
    await dataStore.users.remove('not-the-owner')
  })

  it('disables all HTTP first-run Administrator setup', async () => {
    expect('setupToken' in api).toBe(false)
    expect(await (await request('/api/v1/auth/status')).json()).toEqual({
      ownerProvisioned: true,
      administratorCreationEnabled: false,
    })
    const response = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin },
      body: JSON.stringify({
        username: 'another.admin', displayName: 'Another Administrator',
        email: 'other@example.com', password: OWNER_PASSWORD,
      }),
    })
    expect(response.status).toBe(404)
  })

  it('signs in the provisioned Owner as the sole Administrator without exposing credential material', async () => {
    const login = await loginOwner()
    expect(login.status).toBe(200)
    const body = await login.json() as { account: Record<string, unknown>; csrfToken: string }
    expect(body.account.userId).toBe(ownerUser.id)
    expect(body.account.isOwner).toBe(true)
    expect(body.account.workspaceRoles).toEqual(['Administrator'])
    expect(body.account).not.toHaveProperty('saltHex')
    expect(body.account).not.toHaveProperty('passwordHashHex')
    expect(login.headers.get('set-cookie')).toContain('HttpOnly')
    expect(login.headers.get('set-cookie')).toContain('SameSite=Strict')
    const me = await request('/api/v1/auth/me', {
      headers: { Cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] },
    })
    expect(me.status).toBe(200)
    expect((await me.json() as { account: Record<string, unknown> }).account.isOwner).toBe(true)
  })

  it('does not expose local username availability to unauthenticated or non-owner users', async () => {
    const anonymous=await request('/api/v1/auth/username-available?username=owner')
    expect(anonymous.status).toBe(401)

    const now=new Date().toISOString()
    const member:WorkspaceUser={
      id:'username-probe-user',displayName:'Username Probe',email:'username.probe@example.com',
      workspaceRole:null,workspaceRoles:[],status:'Active',createdAt:now,updatedAt:now,
    }
    await dataStore.users.insert(member)
    const digest=await hashLocalPassword('username probe password')
    await dataStore.upsertLocalCredential({
      userId:member.id,username:'username.probe',passwordSalt:digest.saltHex,
      passwordHash:digest.passwordHashHex,passwordAlgorithm:'PBKDF2-SHA-256',
      passwordIterations:digest.iterations,createdAtUtc:now,updatedAtUtc:now,
    })
    const login=await request('/api/v1/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json',Origin:api.origin},
      body:JSON.stringify({username:'username.probe',password:'username probe password'}),
    })
    const cookie=(login.headers.get('set-cookie')??'').split(';')[0]
    const denied=await request('/api/v1/auth/username-available?username=owner',{
      headers:{Origin:api.origin,Cookie:cookie},
    })
    expect(denied.status).toBe(403)
  })

  it('requires authentication for collection reads and validates Owner role selection server-side', async () => {
    expect((await request('/api/v1/collections/projects')).status).toBe(401)
    const login = await loginOwner()
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    const loginBody = await login.json() as { csrfToken: string }
    const escalation = await request('/api/v1/collections/projects', {
      headers: { Cookie: cookie, 'x-projectflow-active-role': 'Project Manager' },
    })
    expect(escalation.status).toBe(403)
    const projects = await request('/api/v1/collections/projects', { headers: { Cookie: cookie } })
    expect(projects.status).toBe(200)
    const csrf = await request('/api/v1/auth/logout', {
      method: 'POST', headers: { Cookie: cookie, Origin: api.origin, 'x-projectflow-csrf': loginBody.csrfToken },
    })
    expect(csrf.status).toBe(200)
    expect((await request('/api/v1/auth/me', { headers: { Cookie: cookie } })).status).toBe(401)
  })

  it('commits authorised multi-record writes atomically through the local API', async () => {
    const {cookie,csrfToken}=await authenticatedOwnerContext(request,api.origin)
    const project=sampleProject('local-api-atomic')
    const save=await request('/api/v1/transactions',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        Origin:api.origin,
        Cookie:cookie,
        'x-projectflow-csrf':csrfToken,
        'x-projectflow-active-role':'Administrator',
      },
      body:JSON.stringify({operations:[
        {collection:'projects',action:'insert',record:project},
        {collection:'workItems',action:'insert',record:{
          id:'local-api-atomic-work',projectId:project.id,title:'Atomic work item',type:'Task',
          status:'Not Started',owner:'',dueDate:'',priority:'Medium',description:'',
          createdAt:project.createdAt,updatedAt:project.updatedAt,
        }},
      ]}),
    })
    expect(save.status).toBe(200)
    await expect(dataStore.projects.getById(project.id)).resolves.toEqual(project)
    await expect(dataStore.workItems.getById('local-api-atomic-work')).resolves.toMatchObject({projectId:project.id})

    const duplicate=sampleProject('local-api-rollback')
    const failed=await request('/api/v1/transactions',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        Origin:api.origin,
        Cookie:cookie,
        'x-projectflow-csrf':csrfToken,
        'x-projectflow-active-role':'Administrator',
      },
      body:JSON.stringify({operations:[
        {collection:'projects',action:'insert',record:duplicate},
        {collection:'projects',action:'insert',record:duplicate},
      ]}),
    })
    expect(failed.status).toBe(500)
    await expect(dataStore.projects.getById(duplicate.id)).resolves.toBeUndefined()
  })

  it('rejects local transaction writes without CSRF and blocks access outside a project assignment', async () => {
    const now=new Date().toISOString()
    const member:WorkspaceUser={
      id:'local-api-pm',displayName:'Assigned PM',email:'assigned.pm@example.com',
      workspaceRole:null,workspaceRoles:[],status:'Active',createdAt:now,updatedAt:now,
    }
    await dataStore.users.insert(member)
    const assignment:ProjectAssignment={
      id:'local-api-pm-assignment',projectId:'local-api-pm-project',userId:member.id,
      role:'Project Manager',active:true,createdAt:now,updatedAt:now,
    }
    await dataStore.memberships.insert(assignment)
    await dataStore.projects.insert(sampleProject('local-api-pm-project'))
    await dataStore.projects.insert(sampleProject('local-api-other-project'))
    const digest=await hashLocalPassword('project manager test password')
    await dataStore.upsertLocalCredential({
      userId:member.id,username:'assigned.pm',passwordSalt:digest.saltHex,
      passwordHash:digest.passwordHashHex,passwordAlgorithm:'PBKDF2-SHA-256',
      passwordIterations:digest.iterations,createdAtUtc:now,updatedAtUtc:now,
    })

    const login=await request('/api/v1/auth/login',{
      method:'POST',headers:{'Content-Type':'application/json',Origin:api.origin},
      body:JSON.stringify({username:'assigned.pm',password:'project manager test password'}),
    })
    expect(login.status).toBe(200)
    const cookie=(login.headers.get('set-cookie')??'').split(';')[0]
    const loginPayload=await login.json() as {csrfToken:string;account:{projectRoles:string[];workspaceRoles:string[]}}
    expect(loginPayload.account.projectRoles).toContain('Project Manager')
    expect(loginPayload.account.workspaceRoles).toEqual([])
    const denied=await request('/api/v1/transactions',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:api.origin,Cookie:cookie,'x-projectflow-active-role':'Project Manager'},
      body:JSON.stringify({operations:[{collection:'projects',action:'update',id:'local-api-pm-project',changes:{name:'No CSRF'}}]}),
    })
    expect(denied.status).toBe(403)

    const assigned=await request('/api/v1/transactions',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:api.origin,Cookie:cookie,'x-projectflow-csrf':loginPayload.csrfToken,'x-projectflow-active-role':'Project Manager'},
      body:JSON.stringify({operations:[{collection:'projects',action:'update',id:'local-api-pm-project',changes:{name:'Updated by assigned PM'}}]}),
    })
    expect(assigned.status).toBe(200)
    const outside=await request('/api/v1/transactions',{
      method:'POST',
      headers:{'Content-Type':'application/json',Origin:api.origin,Cookie:cookie,'x-projectflow-csrf':loginPayload.csrfToken,'x-projectflow-active-role':'Project Manager'},
      body:JSON.stringify({operations:[{collection:'projects',action:'update',id:'local-api-other-project',changes:{name:'Should not change'}}]}),
    })
    expect(outside.status).toBe(404)
    await expect(dataStore.projects.getById('local-api-pm-project')).resolves.toMatchObject({name:'Updated by assigned PM'})
    await expect(dataStore.projects.getById('local-api-other-project')).resolves.toMatchObject({name:'Local API Project local-api-other-project'})
  })

  it('provisions a workspace profile and its local credential together', async () => {
    const {cookie,csrfToken}=await authenticatedOwnerContext(request,api.origin)
    const now=new Date().toISOString()
    const user={id:'local-user-a',displayName:'Local User A',email:'local-user-a@example.com',workspaceRole:'PMO',workspaceRoles:['PMO'],status:'Active',createdAt:now,updatedAt:now}
    const credential={userId:user.id,username:'local.user.a',passwordSalt:'11223344556677889900aabbccddeeff',passwordHash:'b'.repeat(64),passwordAlgorithm:'PBKDF2-SHA-256',passwordIterations:600000,createdAtUtc:now,updatedAtUtc:now}
    const created=await request('/api/v1/local-users',{method:'POST',headers:{'Content-Type':'application/json',Origin:api.origin,Cookie:cookie,'x-projectflow-csrf':csrfToken,'x-projectflow-active-role':'Administrator'},body:JSON.stringify({user,credential})})
    expect(created.status).toBe(200)
    await expect(dataStore.users.getById(user.id)).resolves.toMatchObject({displayName:user.displayName,workspaceRole:'PMO'})
    await expect(dataStore.getLocalCredentialByUserId(user.id)).resolves.toMatchObject({username:credential.username,passwordHash:credential.passwordHash})
    const duplicate=await request('/api/v1/local-users',{method:'POST',headers:{'Content-Type':'application/json',Origin:api.origin,Cookie:cookie,'x-projectflow-csrf':csrfToken,'x-projectflow-active-role':'Administrator'},body:JSON.stringify({user,credential:{...credential,username:'another.name'}})})
    expect(duplicate.status).toBe(409)
    await expect(dataStore.getLocalCredentialByUsername('another.name')).resolves.toBeUndefined()
  })
  it('rejects logout without the session CSRF token', async () => {
    const login = await loginOwner()
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    const response = await request('/api/v1/auth/logout', {
      method: 'POST', headers: { Cookie: cookie, Origin: api.origin },
    })
    expect(response.status).toBe(403)
  })
})
