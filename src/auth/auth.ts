import type { WorkspaceRole } from '../domain/accessControl'

export interface AuthAccount {
  username: string
  userId: string
  displayName: string
  email: string
  workspaceRole: WorkspaceRole | null
  workspaceRoles?: WorkspaceRole[]
  status: 'Active' | 'Inactive'
  salt: string
  passwordHash: string
  createdAt: string
}
interface AccountDirectory { version: number; kdf: 'PBKDF2-SHA-256'; iterations: number; accounts: AuthAccount[] }
const SESSION_KEY = 'projectflow-auth-session'
const directoryUrl = () => new URL('data/projectflow-accounts.json', document.baseURI).toString()
export async function loadAccountDirectory(): Promise<AccountDirectory> {
  const response = await fetch(directoryUrl(), { cache: 'no-store' })
  if (!response.ok) throw new Error('The ProjectFlow account directory could not be loaded.')
  const directory = await response.json() as AccountDirectory
  if (directory.kdf !== 'PBKDF2-SHA-256' || !Array.isArray(directory.accounts)) throw new Error('The account directory format is not supported.')
  return directory
}
const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/.{1,2}/g) || [], byte => parseInt(byte, 16))
const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
export async function hashPassword(password: string, saltHex?: string, iterations = 600000) {
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  return { salt: bytesToHex(salt), passwordHash: bytesToHex(new Uint8Array(bits)), iterations }
}
export async function verifyPassword(password: string, account: AuthAccount, iterations: number) {
  const result = await hashPassword(password, account.salt, iterations)
  return result.passwordHash === account.passwordHash
}
export async function authenticate(username: string, password: string): Promise<AuthAccount> {
  const directory = await loadAccountDirectory()
  const account = directory.accounts.find(item => item.username.toLowerCase() === username.trim().toLowerCase())
  if (!account || account.status !== 'Active' || !await verifyPassword(password, account, directory.iterations)) throw new Error('Username or password is incorrect.')
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ username: account.username, userId: account.userId }))
  return { ...account, workspaceRoles: account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : []) }
}
export async function restoreSession(): Promise<AuthAccount | null> {
  const raw = sessionStorage.getItem(SESSION_KEY)
  if (!raw) return null
  try {
    const session = JSON.parse(raw) as { username: string; userId: string }
    const directory = await loadAccountDirectory()
    const account = directory.accounts.find(item => item.username === session.username && item.userId === session.userId && item.status === 'Active')
    return account ? { ...account, workspaceRoles: account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : []) } : null
  } catch { return null }
}
export function endSession() { sessionStorage.removeItem(SESSION_KEY) }
