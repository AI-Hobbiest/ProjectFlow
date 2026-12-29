import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { ProjectFlowDataStore } from '../../src/data/storageContracts'
import type { WorkspaceUser } from '../../src/domain/workspaceUser'
import { workspaceRoles, type WorkspaceRole } from '../../src/domain/accessControl'
import type { LocalCredentialRecord } from '../../src/data/sqliteMigrations'
import { PROJECTFLOW_COLLECTIONS } from '../../src/data/storageContracts'
import { normalizeUsername, verifyLocalPassword } from '../auth/localPassword'
import type { SqliteLocalCredentialStore } from '../auth/sqliteLocalCredentialStore'
import { LocalSessionManager, hasValidCsrfToken, readSessionCookie } from '../security/localSessionManager'
import {
  filterAuthorizedCollectionRows,
  getStoredWorkspaceRoles,
  RoleNotAssignedError,
  resolveServerAccessContext,
  validateLocalWorkspaceRoles,
} from '../security/localAccessPolicy'
import { validateLocalRequest, LOCAL_API_HOST } from '../security/requestGuards'
import { acquireLocalRuntimeLock } from '../runtime/instanceLock'
import { authorizeLocalCollectionMutation } from '../security/localMutationPolicy'
import { applyStagedProjectFlowPatch, getProjectFlowPatchStatus, stageProjectFlowPatchArchive } from '../updates/localPatchManager'
import type { NodeProjectFlowSyncService } from '../sync/nodeProjectFlowSyncService'
import type { EntityStore, ProjectFlowCollectionName, ProjectFlowLocalCredentialStore, ProjectFlowSyncStore } from '../../src/data/storageContracts'

const MAX_BODY_BYTES = 1024 * 1024
const MAX_PATCH_BODY_BYTES = 30 * 1024 * 1024

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') throw new HttpError(415, 'Content-Type must be application/json.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'The request body is too large.')
    chunks.push(buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'The request body must contain valid JSON.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'The request body must be a JSON object.')
  return value as Record<string, unknown>
}

async function readPatchArchive(request: IncomingMessage): Promise<Buffer> {
  const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/zip' && contentType !== 'application/x-zip-compressed') {
    throw new HttpError(415, 'Upload a ZIP patch file.')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_PATCH_BODY_BYTES) throw new HttpError(413, 'The patch ZIP exceeds the 30 MB upload limit.')
    chunks.push(buffer)
  }
  if (!size) throw new HttpError(400, 'The patch ZIP is empty.')
  return Buffer.concat(chunks)
}

function publicAccount(user: WorkspaceUser, username: string, projectRoles: string[] = []) {
  return {
    username,
    userId: user.id,
    displayName: user.displayName,
    email: user.email,
    workspaceRole: user.workspaceRole,
    workspaceRoles: getStoredWorkspaceRoles(user),
    projectRoles,
    isOwner: false,
    createdAt:user.createdAt,
    status: user.status,
  }
}

function publicOwnerAccount(user: WorkspaceUser, username: string, projectRoles: string[] = []) {
  return {
    username,
    userId: user.id,
    displayName: user.displayName,
    email: user.email,
    workspaceRole: 'Administrator',
    workspaceRoles: ['Administrator'],
    projectRoles,
    isOwner: true,
    createdAt:user.createdAt,
    status: user.status,
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

async function serveLocalApplication(
  request: IncomingMessage,
  response: ServerResponse,
  rootDirectory: string,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const requestedPath = decodeURIComponent(url.pathname)
  const candidate = resolve(rootDirectory, '.' + requestedPath)
  const root = resolve(rootDirectory)
  const safePath = candidate === root || candidate.startsWith(root + sep)
  let filePath = safePath ? candidate : resolve(root, 'index.html')
  try {
    const info = await stat(filePath)
    if (info.isDirectory()) filePath = resolve(filePath, 'index.html')
  } catch {
    filePath = resolve(root, 'index.html')
  }
  const bytes = await readFile(filePath)
  response.writeHead(200, {
    'Content-Type': CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  })
  if (request.method === 'HEAD') response.end()
  else response.end(bytes)
}

function singleHeaderValue(value: string | string[] | undefined, label: string): string | undefined {
  if (Array.isArray(value)) throw new HttpError(400, 'Only one ' + label + ' may be selected.')
  return value
}

function rowRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function parseCookieSession(request: IncomingMessage, sessions: LocalSessionManager) {
  return sessions.get(readSessionCookie(request.headers.cookie))
}

function requireCsrf(request: IncomingMessage, session: NonNullable<ReturnType<typeof parseCookieSession>>): void {
  const supplied = request.headers['x-projectflow-csrf']
  if (Array.isArray(supplied) || !hasValidCsrfToken(session, supplied)) {
    throw new HttpError(403, 'The CSRF token is missing or invalid.')
  }
}

export interface StartLocalApiOptions {
  dataStore: ProjectFlowDataStore & ProjectFlowLocalCredentialStore & ProjectFlowSyncStore & { databasePath?: string }
  credentialStore: SqliteLocalCredentialStore
  port?: number
  lockPath: string
  staticDirectory?: string
  syncService?: NodeProjectFlowSyncService
  projectFlowDataDirectory?: string
}

export interface RunningLocalApi {
  server: Server
  host: string
  port: number
  origin: string
  close(): Promise<void>
}

function assertSingleOwnerState(
  owner: WorkspaceUser | undefined,
  allUsers: readonly WorkspaceUser[],
  ownerUserId: string,
): asserts owner is WorkspaceUser {
  if (!owner || owner.id !== ownerUserId || owner.status !== 'Active') {
    throw new Error('The configured ProjectFlow Owner account is missing or inactive. Local startup has been blocked.')
  }

  validateLocalWorkspaceRoles(owner.id, getStoredWorkspaceRoles(owner), ownerUserId)
  for (const user of allUsers) {
    if (user.id === ownerUserId) continue
    const roles = getStoredWorkspaceRoles(user)
    if (roles.includes('Administrator')) {
      throw new Error('A non-owner account contains the reserved Administrator role. Local startup has been blocked.')
    }
  }
}

/**
 * Starts the API on IPv4 loopback only. The only Administrator identity is the
 * offline-provisioned Owner recorded in the private credential database.
 */
export async function startLocalApiServer(options: StartLocalApiOptions): Promise<RunningLocalApi> {
  const runtimeLock = await acquireLocalRuntimeLock(options.lockPath)
  let ownerUserId = ''
  try {
    const [ownerIdentity, allUsers] = await Promise.all([
      options.credentialStore.getOwnerIdentity(),
      options.dataStore.users.list(),
    ])
    const administratorUsers = allUsers.filter(user => getStoredWorkspaceRoles(user).includes('Administrator'))
    if (ownerIdentity) {
      ownerUserId = ownerIdentity.userId
    } else if (administratorUsers.length === 1) {
      ownerUserId = administratorUsers[0].id
    } else {
      throw new Error('The ProjectFlow SQLite workspace must contain exactly one Administrator Owner. Local startup has been blocked.')
    }
    const owner = await options.dataStore.users.getById(ownerUserId)
    assertSingleOwnerState(owner, allUsers, ownerUserId)
    if (administratorUsers.length !== 1 || administratorUsers[0].id !== ownerUserId) {
      throw new Error('The configured Owner identity does not match the single Administrator in the ProjectFlow SQLite workspace.')
    }
    const [legacyOwnerCredential, workspaceOwnerCredential] = await Promise.all([
      options.credentialStore.getByUserId(ownerUserId),
      options.dataStore.getLocalCredentialByUserId(ownerUserId),
    ])
    if (!legacyOwnerCredential && !workspaceOwnerCredential) {
      throw new Error('The ProjectFlow Owner has not been provisioned with a workspace SQLite credential.')
    }
  } catch (error) {
    await runtimeLock.release()
    throw error
  }

  const sessions = new LocalSessionManager()
  const loginAttempts = new Map<string, { count: number; windowStartedAt: number }>()

  const server = createServer(async (request, response) => {
    const address = server.address()
    const port = address && typeof address !== 'string' ? address.port : 0
    const safeMethod = request.method === 'GET' || request.method === 'HEAD'
    const guard = validateLocalRequest(request, port, !safeMethod)
    if (!guard.ok) {
      sendJson(response, guard.status, { error: guard.message })
      return
    }

    try {
      const origin = 'http://' + LOCAL_API_HOST + ':' + port
      const url = new URL(request.url ?? '/', origin)
      const method = request.method ?? 'GET'

      if (options.staticDirectory && (method === 'GET' || method === 'HEAD') && !url.pathname.startsWith('/api/')) {
        await serveLocalApplication(request, response, options.staticDirectory)
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/health') {
        sendJson(response, 200, { status: 'ok', localOnly: true })
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/auth/status') {
        sendJson(response, 200, { ownerProvisioned: true, administratorCreationEnabled: false })
        return
      }

      // There is deliberately no HTTP first-run setup route. Owner identity
      // creation is an offline operation requiring the Owner's private key.
      if (url.pathname === '/api/v1/auth/setup') {
        throw new HttpError(404, 'HTTP Administrator setup is disabled. Provision the single Owner locally.')
      }

      if (method === 'GET' && url.pathname === '/api/v1/auth/username-available') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        if (session.userId !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can check local username availability.')
        const username = String(url.searchParams.get('username') ?? '').trim()
        if (!username) throw new HttpError(400, 'A username is required.')
        const [ownerCredential, localCredential] = await Promise.all([
          options.credentialStore.getByUsername(username),
          options.dataStore.getLocalCredentialByUsername(username),
        ])
        sendJson(response, 200, { available: !ownerCredential && !localCredential })
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/local-credentials') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const actor = await options.dataStore.users.getById(session.userId)
        if (!actor || actor.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can view local enrolment status.')
        const users = await options.dataStore.users.list()
        const [ownerCredential, workspaceOwnerCredential] = await Promise.all([
          options.credentialStore.getByUserId(ownerUserId),
          options.dataStore.getLocalCredentialByUserId(ownerUserId),
        ])
        const enrolled = await Promise.all(users.map(async user => {
          if (user.id === ownerUserId) {
            const credential = workspaceOwnerCredential ?? ownerCredential
            return credential ? { userId:user.id, username:credential.username } : undefined
          }
          const credential = await options.dataStore.getLocalCredentialByUserId(user.id)
          return credential ? { userId:user.id, username:credential.username } : undefined
        }))
        sendJson(response, 200, enrolled.filter((item): item is {userId:string;username:string} => Boolean(item)))
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/auth/login') {
        const body = await readJson(request)
        const username = typeof body.username === 'string' ? body.username.trim() : ''
        const password = typeof body.password === 'string' ? body.password : ''
        if (!username || password.length === 0 || password.length > 256) throw new HttpError(400, 'Username and password are required.')

        const normalized = normalizeUsername(username)
        const attempt = loginAttempts.get(normalized) ?? { count: 0, windowStartedAt: Date.now() }
        if (Date.now() - attempt.windowStartedAt > 60_000) {
          attempt.count = 0
          attempt.windowStartedAt = Date.now()
        }
        if (attempt.count >= 5) throw new HttpError(429, 'Too many sign-in attempts. Wait one minute and try again.')
        attempt.count += 1
        loginAttempts.set(normalized, attempt)

        const workspaceCredential = await options.dataStore.getLocalCredentialByUsername(username)
        const legacyCredential = workspaceCredential ? undefined : await options.credentialStore.getByUsername(username)
        const credentialDigest = workspaceCredential
          ? {
              saltHex: workspaceCredential.passwordSalt,
              passwordHashHex: workspaceCredential.passwordHash,
              iterations: workspaceCredential.passwordIterations,
            }
          : legacyCredential
        if (!credentialDigest) {
          // Perform a dummy KDF so an unknown username does not get a cheap timing path.
          await verifyLocalPassword(password, {
            saltHex: '00000000000000000000000000000000',
            passwordHashHex: '0000000000000000000000000000000000000000000000000000000000000000',
            iterations: 600_000,
          })
          throw new HttpError(401, 'Username or password is incorrect.')
        }
        const valid = await verifyLocalPassword(password, credentialDigest)
        const credentialUserId = workspaceCredential?.userId ?? legacyCredential?.userId
        const usernameForSession = workspaceCredential?.username ?? legacyCredential?.username
        const user = valid && credentialUserId ? await options.dataStore.users.getById(credentialUserId) : undefined
        if (!user || user.status !== 'Active') throw new HttpError(401, 'Username or password is incorrect.')
        try {
          validateLocalWorkspaceRoles(user.id, getStoredWorkspaceRoles(user), ownerUserId)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }

        loginAttempts.delete(normalized)
        const session = sessions.create(user.id)
        const memberships = await options.dataStore.memberships.list()
        const assignedProjectRoles = memberships
          .filter(item => item.userId === user.id && item.active !== false)
          .map(item => item.role)
        const account = user.id === ownerUserId
          ? publicOwnerAccount(user, usernameForSession ?? username, assignedProjectRoles)
          : publicAccount(user, usernameForSession ?? username, assignedProjectRoles)
        sendJson(response, 200, { account, csrfToken: session.csrfToken }, {
          'Set-Cookie': session.setCookie,
        })
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/auth/me') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') {
          sessions.destroy(readSessionCookie(request.headers.cookie))
          throw new HttpError(401, 'The account is inactive or no longer exists.')
        }
        try {
          validateLocalWorkspaceRoles(user.id, getStoredWorkspaceRoles(user), ownerUserId)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }
        const workspaceCredential = await options.dataStore.getLocalCredentialByUserId(user.id)
        const legacyCredential = workspaceCredential ? undefined : await options.credentialStore.getByUserId(user.id)
        const username = workspaceCredential?.username ?? legacyCredential?.username
        if (!username) throw new HttpError(401, 'The local credential no longer exists.')
        const memberships = await options.dataStore.memberships.list()
        const assignedProjectRoles = memberships
          .filter(item => item.userId === user.id && item.active !== false)
          .map(item => item.role)
        const account = user.id === ownerUserId
          ? publicOwnerAccount(user, username, assignedProjectRoles)
          : publicAccount(user, username, assignedProjectRoles)
        sendJson(response, 200, { account, csrfToken: session.csrfToken })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/auth/logout') {
        const sessionId = readSessionCookie(request.headers.cookie)
        const session = sessions.get(sessionId)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, session)
        sessions.destroy(sessionId)
        sendJson(response, 200, { signedOut: true }, { 'Set-Cookie': sessions.clearCookie() })
        return
      }


      const requireOwnerUpdateAccess = async (mutating: boolean) => {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        if (mutating) requireCsrf(request, activeSession)
        const actor = await options.dataStore.users.getById(session.userId)
        if (!actor || actor.id !== ownerUserId) {
          throw new HttpError(403, 'Only the ProjectFlow Owner can manage application updates.')
        }
        const activeRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        if (activeRole !== 'Administrator') {
          throw new HttpError(403, 'Switch the active role to Administrator to manage application updates.')
        }
        return session
      }

      if (method === 'GET' && url.pathname === '/api/v1/updates/status') {
        await requireOwnerUpdateAccess(false)
        sendJson(response, 200, await getProjectFlowPatchStatus(process.cwd()))
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/updates/stage') {
        await requireOwnerUpdateAccess(true)
        const archive = await readPatchArchive(request)
        try {
          const staged = await stageProjectFlowPatchArchive(archive, process.cwd())
          sendJson(response, 200, staged)
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : 'The patch ZIP could not be validated.')
        }
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/updates/apply') {
        await requireOwnerUpdateAccess(true)
        const body = await readJson(request)
        const token = typeof body.token === 'string' ? body.token : ''
        if (!token) throw new HttpError(400, 'A validated patch upload is required.')
        const dataRoot = options.projectFlowDataDirectory
          ? resolve(options.projectFlowDataDirectory)
          : process.env.PROJECTFLOW_HOME ? resolve(process.env.PROJECTFLOW_HOME) : ''
        if (!dataRoot) throw new HttpError(500, 'The local data directory could not be resolved. No files were changed.')
        let applied
        try {
          applied = await applyStagedProjectFlowPatch(token, process.cwd(), dataRoot)
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : 'The patch could not be applied.')
        }
        response.once('finish', () => {
          setTimeout(() => {
            try { process.kill(process.pid, 'SIGTERM') } catch { /* Process is already stopping. */ }
          }, 1200)
        })
        sendJson(response, 200, {
          applied: true,
          version: applied.version,
          output: applied.output,
          restartRequired: true,
        })
        return
      }

      const collectionMatch = url.pathname.match(/^\/api\/v1\/collections\/([A-Za-z]+)(?:\/([^/]+))?$/)
      if (collectionMatch && method === 'GET') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const collection = collectionMatch[1] as ProjectFlowCollectionName
        if (!PROJECTFLOW_COLLECTIONS.includes(collection)) throw new HttpError(404, 'The requested collection does not exist.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        try {
          resolveServerAccessContext(user, assignments, ownerUserId, requestedRole)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }
        const rows = await options.dataStore[collection].list()
        const allowedRows = filterAuthorizedCollectionRows(collection, rows, user, assignments, ownerUserId, requestedRole)
        if (collectionMatch[2]) {
          const selected = allowedRows.find(row => (row as { id?: string }).id === decodeURIComponent(collectionMatch[2]!))
          if (!selected) throw new HttpError(404, 'The requested record does not exist or is not accessible.')
          sendJson(response, 200, { record: selected })
        } else {
          sendJson(response, 200, { records: allowedRows })
        }
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/transactions') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const operations = body.operations
        if (!Array.isArray(operations) || operations.length < 1 || operations.length > 1000) {
          throw new HttpError(400, 'A transaction must contain between 1 and 1,000 operations.')
        }
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        if (Array.isArray(requestedRole)) throw new HttpError(400, 'Only one active role may be selected.')
        let context
        try {
          context = resolveServerAccessContext(user, assignments, ownerUserId, requestedRole)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }
        if (options.syncService) {
          await options.syncService.setActorContext(session.userId, (requestedRole || context.workspaceRole || context.activeProjectRole) as never)
        }

        const parsed = operations.map((value, index) => {
          const item = rowRecord(value)
          const collection = item.collection as ProjectFlowCollectionName
          const action = String(item.action ?? '')
          if (!PROJECTFLOW_COLLECTIONS.includes(collection)) throw new HttpError(400, 'Transaction operation ' + index + ' contains an unknown collection.')
          if (!['insert','upsert','update','remove'].includes(action)) throw new HttpError(400, 'Transaction operation ' + index + ' contains an unsupported action.')
          const record = item.record && typeof item.record === 'object' && !Array.isArray(item.record) ? item.record as Record<string,unknown> : undefined
          const changes = item.changes && typeof item.changes === 'object' && !Array.isArray(item.changes) ? item.changes as Record<string,unknown> : undefined
          return { collection, action, record, id: item.id, changes, ids: item.ids }
        })

        const expanded: Array<{ collection: ProjectFlowCollectionName; action: 'insert'|'upsert'|'update'|'remove'; record?: Record<string,unknown>; id?: string; changes?: Record<string,unknown> }> = []
        for (const item of parsed) {
          if (item.action === 'remove' && Array.isArray(item.ids)) {
            for (const id of item.ids) expanded.push({ collection:item.collection, action:'remove', id:String(id) })
          } else {
            expanded.push({ ...item, action:item.action as 'insert'|'upsert'|'update'|'remove', record:item.record as Record<string,unknown>|undefined, id:typeof item.id==='string'?item.id:undefined, changes:item.changes as Record<string,unknown>|undefined })
          }
        }
        if (expanded.length > 1000) throw new HttpError(400, 'A transaction cannot exceed 1,000 expanded operations.')

        for (const item of expanded) {
          const collectionStore = options.dataStore[item.collection] as EntityStore<{id:string}>
          const existing = item.id ? await collectionStore.getById(item.id) : item.record?.id ? await collectionStore.getById(String(item.record.id)) : undefined
          if ((item.action === 'update' || item.action === 'remove') && !existing) {
            throw new HttpError(404, 'A transaction record does not exist or is not accessible.')
          }
          if (existing) {
            const visible = filterAuthorizedCollectionRows(item.collection, [existing], user, assignments, ownerUserId, requestedRole)
            if (!visible.length) throw new HttpError(404, 'A transaction record does not exist or is not accessible.')
          }
          let nextRecord = item.record
          if (item.action === 'update') {
            nextRecord = { ...rowRecord(existing), ...rowRecord(item.changes), id: item.id }
          }
          if (item.action === 'insert' && !item.record) throw new HttpError(400, 'Insert operations require a record.')
          if ((item.action === 'insert' || item.action === 'upsert') && (!item.record || typeof item.record.id !== 'string' || !item.record.id.trim())) {
            throw new HttpError(400, 'Insert and upsert operations require a record with an ID.')
          }
          authorizeLocalCollectionMutation({
            collection: item.collection,
            action: item.action,
            record: nextRecord,
            existing,
            user,
            ownerUserId,
            context,
          })
        }

        const collections = [...new Set(expanded.map(item => item.collection))]
        await options.dataStore.transaction(collections, async () => {
          for (const item of expanded) {
            const collectionStore = options.dataStore[item.collection] as EntityStore<{id:string}>
            if (item.action === 'insert') await collectionStore.insert(item.record as {id:string})
            else if (item.action === 'upsert') await collectionStore.upsert(item.record as {id:string})
            else if (item.action === 'update') await collectionStore.update(item.id as string, item.changes as never)
            else await collectionStore.remove(item.id as string)
          }
        })
        sendJson(response, 200, { applied: expanded.length })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/local-users') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const actor = await options.dataStore.users.getById(session.userId)
        if (!actor || actor.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can create workspace users.')
        const user = rowRecord(body.user)
        const credentialInput = rowRecord(body.credential)
        const userId = String(user.id ?? '')
        const username = String(credentialInput.username ?? '').trim()
        const salt = String(credentialInput.passwordSalt ?? '')
        const passwordHash = String(credentialInput.passwordHash ?? '')
        const algorithm = credentialInput.passwordAlgorithm
        const iterations = Number(credentialInput.passwordIterations)
        if (!userId || userId === ownerUserId || !username
          || String(user.status ?? '') !== 'Active'
          || !/^[a-f0-9]{32}$/i.test(salt)
          || !/^[a-f0-9]{64}$/i.test(passwordHash)
          || algorithm !== 'PBKDF2-SHA-256'
          || !Number.isSafeInteger(iterations) || iterations < 100_000 || iterations > 2_000_000) {
          throw new HttpError(400, 'A valid new workspace profile and PBKDF2-SHA-256 local credential are required.')
        }
        const roles = Array.isArray(user.workspaceRoles)
          ? user.workspaceRoles.filter((value): value is string => typeof value === 'string')
          : typeof user.workspaceRole === 'string' ? [user.workspaceRole] : []
        if (roles.some(role => !(workspaceRoles as readonly string[]).includes(role))) {
          throw new HttpError(400, 'The new user contains an unsupported workspace role.')
        }
        if ((user.workspaceRole ?? null) !== (roles[0] ?? null)) {
          throw new HttpError(400, 'The primary workspace role must match the first selected workspace role.')
        }
        validateLocalWorkspaceRoles(userId, roles as never[], ownerUserId)
        if (await options.dataStore.users.getById(userId)) throw new HttpError(409, 'That workspace user ID already exists.')
        if (await options.dataStore.users.findOne({ email: String(user.email ?? '').toLowerCase() })) {
          throw new HttpError(409, 'A user with this email address already exists.')
        }
        const [ownerDuplicate, localDuplicate] = await Promise.all([
          options.credentialStore.getByUsername(username),
          options.dataStore.getLocalCredentialByUsername(username),
        ])
        if (ownerDuplicate || localDuplicate) throw new HttpError(409, 'That username is already assigned to another local account.')
        const now = new Date().toISOString()
        const profile = {
          id:userId,
          displayName:String(user.displayName ?? '').trim(),
          email:String(user.email ?? '').trim().toLowerCase(),
          employeeId:typeof user.employeeId === 'string' ? user.employeeId : undefined,
          workspaceRole:typeof user.workspaceRole === 'string' ? user.workspaceRole as WorkspaceRole : null,
          workspaceRoles:roles as WorkspaceRole[],
          status:'Active' as const,
          createdAt:String(user.createdAt ?? now),
          updatedAt:String(user.updatedAt ?? now),
        }
        if (!profile.displayName || !profile.email) throw new HttpError(400, 'A display name and email address are required.')
        const credential:LocalCredentialRecord = {
          userId,
          username,
          passwordSalt:salt,
          passwordHash,
          passwordAlgorithm:'PBKDF2-SHA-256',
          passwordIterations:iterations,
          createdAtUtc:String(credentialInput.createdAtUtc ?? now),
          updatedAtUtc:String(credentialInput.updatedAtUtc ?? now),
        }
        await options.dataStore.upsertLocalUserAndCredential(profile, credential)
        sendJson(response, 200, { created:true, userId })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/local-credentials') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const suppliedCsrf = sessions.get(readSessionCookie(request.headers.cookie))
        if (!suppliedCsrf) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, suppliedCsrf)
        const actor = await options.dataStore.users.getById(session.userId)
        if (!actor || actor.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        const context = resolveServerAccessContext(actor, assignments, ownerUserId, requestedRole)
        if (context.workspaceRole !== 'Administrator' || context.activeProjectRole) throw new HttpError(403, 'Only the ProjectFlow Owner can enrol local credentials.')
        const credential = {
          userId: String(body.userId ?? ''),
          username: String(body.username ?? '').trim(),
          passwordSalt: String(body.passwordSalt ?? ''),
          passwordHash: String(body.passwordHash ?? ''),
          passwordAlgorithm: body.passwordAlgorithm as LocalCredentialRecord['passwordAlgorithm'],
          passwordIterations: Number(body.passwordIterations),
          createdAtUtc: String(body.createdAtUtc ?? new Date().toISOString()),
          updatedAtUtc: String(body.updatedAtUtc ?? new Date().toISOString()),
        }
        if (!credential.userId || !credential.username || !/^[a-f0-9]{32}$/i.test(credential.passwordSalt)
          || !/^[a-f0-9]{64}$/i.test(credential.passwordHash) || credential.passwordAlgorithm !== 'PBKDF2-SHA-256'
          || !Number.isSafeInteger(credential.passwordIterations) || credential.passwordIterations < 100000 || credential.passwordIterations > 2000000) {
          throw new HttpError(400, 'A valid PBKDF2-SHA-256 local credential is required.')
        }
        const targetProfile = await options.dataStore.users.getById(credential.userId)
        if (!targetProfile || targetProfile.status !== 'Active') throw new HttpError(404, 'An active workspace user is required before enrolling local credentials.')
        if (credential.userId === ownerUserId) throw new HttpError(400, 'The immutable Owner credential is managed separately.')
        const ownerDuplicate = await options.credentialStore.getByUsername(credential.username)
        const existingUsername = await options.dataStore.getLocalCredentialByUsername(credential.username)
        if (ownerDuplicate || (existingUsername && existingUsername.userId !== credential.userId)) {
          throw new HttpError(409, 'That username is already assigned to another local account.')
        }
        await options.dataStore.upsertLocalCredential(credential)
        sendJson(response, 200, { saved: true })
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/sync/status') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const identity = await options.dataStore.getSyncIdentity()
        const [lastSuccess, lastError, lastCycle, running, pending, savedConfig] = await Promise.all([
          options.dataStore.getSyncMetadata('sync:last-successful-at-utc'),
          options.dataStore.getSyncMetadata('sync:last-error'),
          options.dataStore.getSyncMetadata('sync:last-cycle-result'),
          options.dataStore.getSyncMetadata('sync:running'),
          options.dataStore.listPendingSyncEvents(5000),
          options.dataStore.getSyncMetadata('sync:local-config'),
        ])
        sendJson(response, 200, {
          configured: Boolean(identity) && Boolean(options.syncService?.isConfigured),
          identity,
          lastSuccessfulAtUtc: lastSuccess ?? null,
          lastError: lastError ?? null,
          lastCycle: lastCycle ?? null,
          running: running ?? null,
          pendingOutgoing: pending.length,
          savedConfig: savedConfig ?? null,
          serviceRunning: Boolean(options.syncService?.isConfigured),
        })
        return
      }

      if (method === 'DELETE' && url.pathname === '/api/v1/local-credentials') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const actor = await options.dataStore.users.getById(session.userId)
        if (!actor || actor.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can remove local credentials.')
        const targetId = String(body.userId ?? '')
        if (!targetId || targetId === ownerUserId) throw new HttpError(400, 'The Owner credential cannot be removed.')
        await options.dataStore.removeLocalCredential(targetId)
        sendJson(response, 200, { removed: true })
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/sync/devices') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const user = await options.dataStore.users.getById(session.userId)
        if (!user) throw new HttpError(401, 'The account is inactive or unavailable.')
        const assignments = await options.dataStore.memberships.list()
        const context = resolveServerAccessContext(user, assignments, ownerUserId, singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role'))
        if (context.workspaceRole !== 'Administrator') throw new HttpError(403, 'Only the ProjectFlow Owner can view trusted devices.')
        sendJson(response, 200, await options.dataStore.listTrustedSyncDevices())
        return
      }

      if (method === 'GET' && url.pathname === '/api/v1/sync/invitation') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can export a device invitation.')
        if (!options.syncService) throw new HttpError(501, 'The local Node sync service is not available.')
        sendJson(response, 200, { invitation: options.syncService.exportInvitation() })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/sync/devices') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can trust another installation.')
        if (!options.syncService) throw new HttpError(501, 'The local Node sync service is not available.')
        await options.syncService.trustDevice(body.invitation)
        sendJson(response, 200, { trusted: true, devices: await options.dataStore.listTrustedSyncDevices() })
        return
      }

      if (method === 'DELETE' && url.pathname.startsWith('/api/v1/sync/devices/')) {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.id !== ownerUserId) throw new HttpError(403, 'Only the ProjectFlow Owner can revoke a trusted device.')
        const deviceId = decodeURIComponent(url.pathname.slice('/api/v1/sync/devices/'.length))
        await options.dataStore.revokeSyncDevice(deviceId)
        sendJson(response, 200, { revoked: true })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/sync/configure') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const body = await readJson(request)
        const ownerSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!ownerSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, ownerSession)
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        const context = resolveServerAccessContext(user, assignments, ownerUserId, requestedRole)
        if (user.id !== ownerUserId || context.workspaceRole !== 'Administrator' || context.activeProjectRole) {
          throw new HttpError(403, 'Only the immutable ProjectFlow Owner can configure the local sync hub.')
        }
        if (!options.syncService) throw new HttpError(501, 'The local Node sync service is not available.')
        const hubId = String(body.hubId ?? '').trim()
        const hubFolderPath = String(body.hubFolderPath ?? '').trim()
        const sharedSecret = String(body.sharedSecret ?? '')
        const deviceKeySecret = String(body.deviceKeySecret ?? '')
        const deviceName = String(body.deviceName ?? 'ProjectFlow local device').trim()
        if (!hubId || hubId.length > 120 || !hubFolderPath || sharedSecret.length < 24 || deviceKeySecret.length < 24 || deviceName.length > 100) {
          throw new HttpError(400, 'Provide a hub ID, an existing OneDrive/SharePoint sync-folder path, device name and both 24-character secrets.')
        }
        const folder = resolve(hubFolderPath)
        const info = await stat(folder).catch(() => undefined)
        if (!info?.isDirectory()) throw new HttpError(400, 'The selected sync folder does not exist or is not a directory.')
        const databasePath = options.dataStore.databasePath
        if (databasePath && (folder === resolve(databasePath) || folder.startsWith(resolve(databasePath) + sep) || resolve(databasePath).startsWith(folder + sep))) {
          throw new HttpError(400, 'The active SQLite data directory and sync exchange folder must remain separate.')
        }
        const config = { hubId, hubFolderPath: folder, deviceName }
        await options.syncService.configure({
          ...config,
          sharedSecret,
          deviceKeySecret,
          actorId: session.userId,
          actorRole: context.workspaceRole ?? context.activeProjectRole ?? 'Administrator',
        })
        await options.dataStore.setSyncMetadata('sync:local-config', config)
        sendJson(response, 200, { configured: true, config })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/sync/run') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const activeSession = sessions.get(readSessionCookie(request.headers.cookie))
        if (!activeSession) throw new HttpError(401, 'Sign in is required.')
        requireCsrf(request, activeSession)
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = singleHeaderValue(request.headers['x-projectflow-active-role'], 'active role')
        const context = resolveServerAccessContext(user, assignments, ownerUserId, requestedRole)
        if (!options.syncService) throw new HttpError(501, 'The local Node sync service is not available.')
        await options.syncService.setActorContext(session.userId, (context.workspaceRole ?? context.activeProjectRole ?? 'Viewer') as never)
        await options.syncService.runNow()
        sendJson(response, 200, { completed: true })
        return
      }

      if (url.pathname.startsWith('/api/v1/collections/')) {
        throw new HttpError(405, 'Collection writes are not enabled in this API increment.')
      }

      throw new HttpError(404, 'The requested local API route does not exist.')
    } catch (error) {
      if (response.headersSent) {
        response.destroy()
        return
      }
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message })
        return
      }
      if (error instanceof RoleNotAssignedError) {
        sendJson(response, 403, { error: error.message })
        return
      }
      sendJson(response, 500, { error: 'The local request could not be completed.' })
    }
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(options.port ?? 0, LOCAL_API_HOST, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
  } catch (error) {
    await runtimeLock.release()
    throw error
  }

  const address = server.address()
  if (!address || typeof address === 'string' || address.address !== LOCAL_API_HOST) {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await runtimeLock.release()
    throw new Error('ProjectFlow failed to bind exclusively to IPv4 loopback.')
  }

  return {
    server,
    host: LOCAL_API_HOST,
    port: address.port,
    origin: 'http://' + LOCAL_API_HOST + ':' + address.port,
    close: async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve())
        })
      } finally {
        await runtimeLock.release()
      }
    },
  }
}
