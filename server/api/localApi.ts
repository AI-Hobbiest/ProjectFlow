import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ProjectFlowDataStore, ProjectFlowCollectionName } from '../../src/data/storageContracts'
import type { WorkspaceUser } from '../../src/domain/workspaceUser'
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

const MAX_BODY_BYTES = 16 * 1024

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

function publicAccount(user: WorkspaceUser, username: string) {
  return {
    username,
    userId: user.id,
    displayName: user.displayName,
    email: user.email,
    workspaceRole: user.workspaceRole,
    workspaceRoles: getStoredWorkspaceRoles(user),
    isOwner: false,
    status: user.status,
  }
}

function publicOwnerAccount(user: WorkspaceUser, username: string) {
  return {
    username,
    userId: user.id,
    displayName: user.displayName,
    email: user.email,
    workspaceRole: 'Administrator',
    workspaceRoles: ['Administrator'],
    isOwner: true,
    status: user.status,
  }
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
  dataStore: ProjectFlowDataStore
  credentialStore: SqliteLocalCredentialStore
  port?: number
  lockPath: string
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
    const ownerIdentity = await options.credentialStore.getOwnerIdentity()
    if (!ownerIdentity) {
      throw new Error(
        'The ProjectFlow Owner has not been provisioned. Run the explicit local Owner provisioning utility; '
        + 'there is no first-run Administrator setup screen or HTTP setup endpoint.',
      )
    }
    ownerUserId = ownerIdentity.userId
    const owner = await options.dataStore.users.getById(ownerUserId)
    const allUsers = await options.dataStore.users.list()
    assertSingleOwnerState(owner, allUsers, ownerUserId)
    const ownerCredential = await options.credentialStore.getByUserId(ownerUserId)
    if (!ownerCredential) throw new Error('The ProjectFlow Owner credential is missing. Local startup has been blocked.')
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

        const credential = await options.credentialStore.getByUsername(username)
        if (!credential) {
          // Perform a dummy KDF so an unknown username does not get a cheap timing path.
          await verifyLocalPassword(password, {
            saltHex: '00000000000000000000000000000000',
            passwordHashHex: '0000000000000000000000000000000000000000000000000000000000000000',
            iterations: 600_000,
          })
          throw new HttpError(401, 'Username or password is incorrect.')
        }
        const valid = await verifyLocalPassword(password, credential)
        const user = valid ? await options.dataStore.users.getById(credential.userId) : undefined
        if (!user || user.status !== 'Active') throw new HttpError(401, 'Username or password is incorrect.')
        try {
          validateLocalWorkspaceRoles(user.id, getStoredWorkspaceRoles(user), ownerUserId)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }

        loginAttempts.delete(normalized)
        const session = sessions.create(user.id)
        const account = user.id === ownerUserId
          ? publicOwnerAccount(user, credential.username)
          : publicAccount(user, credential.username)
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
        const credential = await options.credentialStore.getByUserId(user.id)
        if (!credential) throw new HttpError(401, 'The local credential no longer exists.')
        const account = user.id === ownerUserId
          ? publicOwnerAccount(user, credential.username)
          : publicAccount(user, credential.username)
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

      const collectionMatch = url.pathname.match(/^\/api\/v1\/collections\/([A-Za-z]+)(?:\/([^/]+))?$/)
      if (collectionMatch && method === 'GET') {
        const session = parseCookieSession(request, sessions)
        if (!session) throw new HttpError(401, 'Sign in is required.')
        const user = await options.dataStore.users.getById(session.userId)
        if (!user || user.status !== 'Active') throw new HttpError(401, 'The account is inactive or no longer exists.')
        const collection = collectionMatch[1] as ProjectFlowCollectionName
        if (!PROJECTFLOW_COLLECTIONS.includes(collection)) throw new HttpError(404, 'The requested collection does not exist.')
        const assignments = await options.dataStore.memberships.list()
        const requestedRole = request.headers['x-projectflow-active-role']
        if (Array.isArray(requestedRole)) throw new HttpError(400, 'Only one active role may be selected.')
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
