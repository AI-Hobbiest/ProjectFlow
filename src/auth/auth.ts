import type { ProjectRole, WorkspaceRole } from '../domain/accessControl'
import type { WorkspaceUser } from '../domain/workspaceUser'
import { getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import type { LocalCredentialRecord } from '../data/sqliteMigrations'
import { normalizeProjectFlowUsername } from '../data/sqliteMigrations'
import { isLocalProjectFlowRuntime, localProjectFlowRequest, setLocalProjectFlowCsrfToken, setLocalProjectFlowRole } from '../data/localApiProjectFlowStore'

export interface AuthAccount {
  username: string
  userId: string
  displayName: string
  email: string
  workspaceRole: WorkspaceRole | null
  workspaceRoles?: WorkspaceRole[]
  projectRoles?: ProjectRole[]
  status: 'Active' | 'Inactive'
  createdAt: string
}

const SESSION_KEY = 'projectflow-auth-session'
const DEFAULT_ITERATIONS = 600_000
function getSessionStorage(): Storage | undefined {
  try {
    return typeof globalThis.sessionStorage === 'undefined' ? undefined : globalThis.sessionStorage
  } catch {
    return undefined
  }
}
const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/.{1,2}/g) || [], byte => parseInt(byte, 16))
const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

export async function hashPassword(password: string, saltHex?: string, iterations = DEFAULT_ITERATIONS) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw new Error('Passwords must contain between 12 and 256 characters.')
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  return { salt: bytesToHex(salt), passwordHash: bytesToHex(new Uint8Array(bits)), iterations }
}

async function verifyPassword(password: string, credential: LocalCredentialRecord): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0 || password.length > 256
    || credential.passwordAlgorithm !== 'PBKDF2-SHA-256'
    || !/^[a-f0-9]{32}$/i.test(credential.passwordSalt)
    || !/^[a-f0-9]{64}$/i.test(credential.passwordHash)
    || !Number.isSafeInteger(credential.passwordIterations)
    || credential.passwordIterations < 100_000 || credential.passwordIterations > 2_000_000) return false
  // Legacy imported passwords are verified using their stored KDF settings even
  // if they predate the current 12-character enrolment policy.
  const salt = hexToBytes(credential.passwordSalt)
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: credential.passwordIterations },
    key,
    256,
  )
  const actual = new Uint8Array(bits)
  const expected = hexToBytes(credential.passwordHash)
  let difference = actual.length ^ expected.length
  const length = Math.max(actual.length, expected.length)
  for (let index = 0; index < length; index += 1) {
    difference |= (actual[index] ?? 0) ^ (expected[index] ?? 0)
  }
  return difference === 0
}

export async function isUsernameAvailable(username: string): Promise<boolean> {
  if (isLocalProjectFlowRuntime()) {
    const result = await localProjectFlowRequest<{available:boolean}>('/api/v1/auth/username-available?username=' + encodeURIComponent(username))
    return result.available
  }
  const existing = await getActiveProjectFlowStore().getLocalCredentialByUsername(username)
  return !existing
}

export async function createLocalUserWithPassword(
  user: WorkspaceUser,
  username: string,
  password: string,
): Promise<void> {
  const store = getActiveProjectFlowStore()
  if (!user.id.trim() || user.status !== 'Active') throw new Error('An active workspace user is required.')
  if (!username.trim()) throw new Error('A local login username is required.')
  if (await isUsernameAvailable(username) === false) throw new Error('That username is already in use on this SQLite installation.')
  const hashed = await hashPassword(password)
  const now = new Date().toISOString()
  await store.upsertLocalUserAndCredential(user, {
    userId:user.id,
    username:username.trim(),
    passwordSalt:hashed.salt,
    passwordHash:hashed.passwordHash,
    passwordAlgorithm:'PBKDF2-SHA-256',
    passwordIterations:hashed.iterations,
    createdAtUtc:now,
    updatedAtUtc:now,
  })
}

export async function setLocalPassword(
  userId: string,
  username: string,
  password: string,
): Promise<void> {
  const store = getActiveProjectFlowStore()
  const user = await store.users.getById(userId)
  if (!user) throw new Error('The workspace user does not exist in the active SQLite database.')
  if (user.status !== 'Active') throw new Error('An inactive user cannot receive local credentials.')
  const existing = await store.getLocalCredentialByUsername(username)
  if (existing && existing.userId !== userId) throw new Error('That username is already assigned to another local user.')
  const existingForUser = await store.getLocalCredentialByUserId(userId)
  const hashed = await hashPassword(password)
  const now = new Date().toISOString()
  await store.upsertLocalCredential({
    userId,
    username: username.trim(),
    passwordSalt: hashed.salt,
    passwordHash: hashed.passwordHash,
    passwordAlgorithm: 'PBKDF2-SHA-256',
    passwordIterations: hashed.iterations,
    createdAtUtc: existingForUser?.createdAtUtc ?? now,
    updatedAtUtc: now,
  })
}

function accountFromProfile(user: WorkspaceUser, username: string): AuthAccount {
  return {
    username,
    userId: user.id,
    displayName: user.displayName,
    email: user.email,
    workspaceRole: user.workspaceRole,
    workspaceRoles: user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : []),
    status: user.status,
    createdAt: user.createdAt,
  }
}

export async function authenticate(username: string, password: string): Promise<AuthAccount> {
  if (isLocalProjectFlowRuntime()) {
    const result = await localProjectFlowRequest<{account:AuthAccount;csrfToken:string}>('/api/v1/auth/login', {
      method:'POST',
      body:JSON.stringify({username,password}),
    })
    setLocalProjectFlowCsrfToken(result.csrfToken)
    const role = result.account.workspaceRoles?.[0] ?? result.account.workspaceRole ?? result.account.projectRoles?.[0] ?? 'Viewer'
    setLocalProjectFlowRole(role)
    getSessionStorage()?.setItem(SESSION_KEY, JSON.stringify({ username:result.account.username, userId:result.account.userId }))
    return result.account
  }
  const store = getActiveProjectFlowStore()
  const normalized = normalizeProjectFlowUsername(username)
  const credential = await store.getLocalCredentialByUsername(normalized)
  if (!credential || !await verifyPassword(password, credential)) {
    throw new Error('Username or password is incorrect for this SQLite installation.')
  }
  const profile = await store.users.getById(credential.userId)
  if (!profile || profile.status !== 'Active') throw new Error('This ProjectFlow account is inactive or unavailable on this device.')
  getSessionStorage()?.setItem(SESSION_KEY, JSON.stringify({ username: credential.username, userId: credential.userId }))
  return accountFromProfile(profile, credential.username)
}

export async function restoreSession(): Promise<AuthAccount | null> {
  if (isLocalProjectFlowRuntime()) {
    try {
      const result = await localProjectFlowRequest<{account:AuthAccount;csrfToken:string}>('/api/v1/auth/me')
      setLocalProjectFlowCsrfToken(result.csrfToken)
      const role = result.account.workspaceRoles?.[0] ?? result.account.workspaceRole ?? 'Viewer'
      setLocalProjectFlowRole(role)
      return result.account
    } catch {
      setLocalProjectFlowCsrfToken('')
      return null
    }
  }
  const sessionStore = getSessionStorage()
  if (!sessionStore) return null
  const raw = sessionStore.getItem(SESSION_KEY)
  if (!raw) return null
  try {
    const session = JSON.parse(raw) as { username: string; userId: string }
    if (!session.username || !session.userId) return null
    const store = getActiveProjectFlowStore()
    const [credential, profile] = await Promise.all([
      store.getLocalCredentialByUserId(session.userId),
      store.users.getById(session.userId),
    ])
    if (!credential || !profile || profile.status !== 'Active'
      || normalizeProjectFlowUsername(credential.username) !== normalizeProjectFlowUsername(session.username)) {
      sessionStore.removeItem(SESSION_KEY)
      return null
    }
    return accountFromProfile(profile, credential.username)
  } catch {
    sessionStorage.removeItem(SESSION_KEY)
    return null
  }
}

export function endSession(): void {
  if (isLocalProjectFlowRuntime()) {
    void localProjectFlowRequest('/api/v1/auth/logout', { method:'POST', body:JSON.stringify({}) })
      .catch(() => undefined)
    setLocalProjectFlowCsrfToken('')
  }
  getSessionStorage()?.removeItem(SESSION_KEY)
}
