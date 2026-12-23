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
import type { WorkspaceUser } from '../../src/domain/workspaceUser'

const OWNER_USERNAME = 'jai.owner'
const OWNER_PASSWORD = 'a sufficiently long password'
let ownerUser: WorkspaceUser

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

  it('rejects logout without the session CSRF token', async () => {
    const login = await loginOwner()
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    const response = await request('/api/v1/auth/logout', {
      method: 'POST', headers: { Cookie: cookie, Origin: api.origin },
    })
    expect(response.status).toBe(403)
  })
})
