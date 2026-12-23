import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { ProjectFlowDataStore, ProjectFlowCollectionName } from '../../src/data/storageContracts'
import type { WorkspaceUser } from '../../src/domain/workspaceUser'
import { PROJECTFLOW_COLLECTIONS } from '../../src/data/storageContracts'
import { hashLocalPassword, normalizeUsername, verifyLocalPassword } from '../auth/localPassword'
import type { SqliteLocalCredentialStore } from '../auth/sqliteLocalCredentialStore'
import { LocalSessionManager, hasValidCsrfToken, readSessionCookie } from '../security/localSessionManager'
import { filterAuthorizedCollectionRows, RoleNotAssignedError, resolveServerAccessContext } from '../security/localAccessPolicy'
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
    workspaceRoles: user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : []),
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
  onSetupToken?: (token: string) => void
  lockPath: string
}

export interface RunningLocalApi {
  server: Server
  host: string
  port: number
  origin: string
  setupToken?: string
  close(): Promise<void>
}

/**
 * Starts the API on IPv4 loopback only. UI serving is intentionally a later
 * integration step; this API never binds to a LAN or wildcard interface.
 */
export async function startLocalApiServer(options: StartLocalApiOptions): Promise<RunningLocalApi> {
  const runtimeLock = await acquireLocalRuntimeLock(options.lockPath)
  let setupToken: string | undefined
  try {
    setupToken = await options.credentialStore.prepareBootstrapToken()
  } catch (error) {
    await runtimeLock.release()
    throw error
  }
  try {
    if (setupToken) options.onSetupToken?.(setupToken)
  } catch (error) {
    await runtimeLock.release()
    throw error
  }

  const sessions = new LocalSessionManager()
  const loginAttempts = new Map<string, { count: number; windowStartedAt: number }>()
  let setupInProgress = false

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
        sendJson(response, 200, {
          setupRequired: (await options.credentialStore.credentialCount()) === 0,
        })
        return
      }

      if (method === 'POST' && url.pathname === '/api/v1/auth/setup') {
        if (setupInProgress) throw new HttpError(409, 'Initial administrator setup is already in progress.')
        setupInProgress = true
        try {
          const body = await readJson(request)
          const setupValue = body.setupToken
          const username = typeof body.username === 'string' ? body.username.trim() : ''
          const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
          const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
          const password = typeof body.password === 'string' ? body.password : ''
          if (typeof setupValue !== 'string' || setupValue.length < 32) throw new HttpError(400, 'The one-time setup token is required.')
          if (username.length < 3 || username.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
            throw new HttpError(400, 'Username must be 3–64 characters and use letters, numbers, dot, underscore or hyphen.')
          }
          if (!displayName || displayName.length > 120) throw new HttpError(400, 'A display name of up to 120 characters is required.')
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new HttpError(400, 'A valid email address is required.')
          if ((await options.credentialStore.credentialCount()) !== 0) throw new HttpError(409, 'Initial administrator setup has already been completed.')

          if (await options.dataStore.users.findOne({ email })) throw new HttpError(409, 'A user with this email address already exists.')
          const passwordDigest = await hashLocalPassword(password)
          const now = new Date().toISOString()
          const user: WorkspaceUser = {
            id: randomUUID(),
            displayName,
            email,
            workspaceRole: 'Administrator',
            workspaceRoles: ['Administrator'],
            status: 'Active',
            createdAt: now,
            updatedAt: now,
          }

          await options.dataStore.users.insert(user)
          try {
            await options.credentialStore.createFirstCredential({
              userId: user.id,
              username,
              passwordDigest,
              setupToken: setupValue,
              createdAt: now,
            })
          } catch (error) {
            await options.dataStore.users.remove(user.id)
            throw error
          }

          const session = sessions.create(user.id)
          sendJson(response, 201, { account: publicAccount(user, username), csrfToken: session.csrfToken }, {
            'Set-Cookie': session.setCookie,
          })
        } finally {
          setupInProgress = false
        }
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

        loginAttempts.delete(normalized)
        const session = sessions.create(user.id)
        sendJson(response, 200, { account: publicAccount(user, credential.username), csrfToken: session.csrfToken }, {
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
        sendJson(response, 200, {
          account: publicAccount(user, (await options.credentialStore.getByUserId(user.id))?.username ?? ''),
          csrfToken: session.csrfToken,
        })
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
          resolveServerAccessContext(user, assignments, requestedRole)
        } catch (error) {
          if (error instanceof RoleNotAssignedError) throw new HttpError(403, error.message)
          throw error
        }
        const rows = await options.dataStore[collection].list()
        const allowedRows = filterAuthorizedCollectionRows(collection, rows, user, assignments, requestedRole)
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
    setupToken,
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
