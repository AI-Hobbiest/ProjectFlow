import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunningLocalApi } from './localApi'
import { startLocalApiServer } from './localApi'
import { SqliteLocalCredentialStore } from '../auth/sqliteLocalCredentialStore'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'

describe('loopback local API', () => {
  let directory: string
  let dataStore: SqliteProjectFlowStore
  let credentialStore: SqliteLocalCredentialStore
  let api: RunningLocalApi

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'projectflow-api-'))
    dataStore = await SqliteProjectFlowStore.open({ databasePath: join(directory, 'business.sqlite') })
    credentialStore = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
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

  async function setupAdmin() {
    const response = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: api.origin },
      body: JSON.stringify({
        setupToken: api.setupToken, username: 'admin.user',
        displayName: 'Local Administrator', email: 'admin@example.com',
        password: 'a sufficiently long password',
      }),
    })
    return response
  }

  it('binds to IPv4 loopback and exposes a local-only health response', async () => {
    expect(api.host).toBe('127.0.0.1')
    const response = await request('/api/v1/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', localOnly: true })
  })

  it('rejects a foreign Host and a foreign Origin', async () => {
    const wrongHost = await request('/api/v1/health', {}, 'localhost:' + api.port)
    expect(wrongHost.status).toBe(403)
    const wrongOrigin = await request('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://example.com' },
      body: JSON.stringify({}),
    })
    expect(wrongOrigin.status).toBe(403)
  })

  it('creates the first administrator once and does not expose password hashes', async () => {
    const response = await setupAdmin()
    expect(response.status).toBe(201)
    const body = await response.json() as { account: Record<string, unknown>; csrfToken: string }
    expect(body.account.workspaceRoles).toEqual(['Administrator'])
    expect(body.account).not.toHaveProperty('saltHex')
    expect(body.account).not.toHaveProperty('passwordHashHex')
    expect(response.headers.get('set-cookie')).toContain('HttpOnly')
    expect(response.headers.get('set-cookie')).toContain('SameSite=Strict')
    expect((await request('/api/v1/auth/status')).status).toBe(200)
    expect(await (await request('/api/v1/auth/status')).json()).toEqual({ setupRequired: false })
    expect((await setupAdmin()).status).toBe(409)
  })

  it('requires authentication for collection reads and validates selected roles server-side', async () => {
    expect((await request('/api/v1/collections/projects')).status).toBe(401)
    const login = await setupAdmin()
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
    const login = await setupAdmin()
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
    const response = await request('/api/v1/auth/logout', {
      method: 'POST', headers: { Cookie: cookie, Origin: api.origin },
    })
    expect(response.status).toBe(403)
  })
})
