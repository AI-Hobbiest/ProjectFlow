import { workspaceRoles, type WorkspaceRole } from '../domain/accessControl'
import type { WorkspaceUser } from '../domain/workspaceUser'
import type { ProjectFlowDataStore, ProjectFlowLocalCredentialStore } from './storageContracts'
import { normalizeProjectFlowUsername } from './sqliteMigrations'

export interface LegacyProjectFlowAccount {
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

export interface LegacyProjectFlowAccountDirectory {
  version: number
  kdf: 'PBKDF2-SHA-256'
  iterations: number
  accounts: LegacyProjectFlowAccount[]
}

export interface LegacyAccountImportReport {
  importedCredentials: number
  existingCredentialsPreserved: number
  userProfilesCreated: number
  userProfilesUpdated: number
  inactiveAccounts: number
  warnings: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateLegacyProjectFlowAccounts(input: unknown): LegacyProjectFlowAccountDirectory {
  if (!isRecord(input) || !Number.isSafeInteger(input.version)
    || input.kdf !== 'PBKDF2-SHA-256' || !Number.isSafeInteger(input.iterations)
    || Number(input.iterations) < 100_000 || !Array.isArray(input.accounts)) {
    throw new Error('The legacy ProjectFlow account directory has an unsupported format.')
  }
  const usernames = new Set<string>()
  const userIds = new Set<string>()
  for (let index = 0; index < input.accounts.length; index += 1) {
    const row = input.accounts[index]
    const path = 'accounts[' + index + ']'
    if (!isRecord(row)) throw new Error(path + ' must be an account object.')
    for (const field of ['username', 'userId', 'displayName', 'email', 'salt', 'passwordHash', 'createdAt']) {
      if (typeof row[field] !== 'string' || !String(row[field]).trim()) throw new Error(path + '.' + field + ' is required.')
    }
    if (!String(row.email).includes('@')) throw new Error(path + '.email is invalid.')
    if (row.status !== 'Active' && row.status !== 'Inactive') throw new Error(path + '.status is invalid.')
    if (row.workspaceRole !== null && row.workspaceRole !== undefined
      && !workspaceRoles.includes(row.workspaceRole as WorkspaceRole)) throw new Error(path + '.workspaceRole is unsupported.')
    const roles = Array.isArray(row.workspaceRoles) ? row.workspaceRoles : row.workspaceRole ? [row.workspaceRole] : []
    if (roles.some(role => !workspaceRoles.includes(role as WorkspaceRole))) throw new Error(path + '.workspaceRoles contains an unsupported role.')
    if (!/^[a-f0-9]{32}$/i.test(String(row.salt))) throw new Error(path + '.salt must be a 16-byte hexadecimal value.')
    if (!/^[a-f0-9]{64}$/i.test(String(row.passwordHash))) throw new Error(path + '.passwordHash must be a 32-byte hexadecimal value.')
    const normalized = normalizeProjectFlowUsername(String(row.username))
    if (!normalized || usernames.has(normalized)) throw new Error('The legacy account directory contains duplicate or blank usernames.')
    if (userIds.has(String(row.userId))) throw new Error('The legacy account directory contains duplicate user IDs.')
    usernames.add(normalized)
    userIds.add(String(row.userId))
  }
  return input as unknown as LegacyProjectFlowAccountDirectory
}

/** One-time import. Password material is local-only and excluded from sync and business backups. */
export async function importLegacyProjectFlowAccounts(
  input: unknown,
  store: ProjectFlowDataStore & ProjectFlowLocalCredentialStore,
  now = new Date().toISOString(),
): Promise<LegacyAccountImportReport> {
  const directory = validateLegacyProjectFlowAccounts(input)
  const report: LegacyAccountImportReport = {
    importedCredentials: 0, existingCredentialsPreserved: 0,
    userProfilesCreated: 0, userProfilesUpdated: 0,
    inactiveAccounts: 0, warnings: [],
  }
  for (const account of directory.accounts) {
      const existing = await store.users.getById(account.userId)
      const existingCredential = await store.getLocalCredentialByUserId(account.userId)
      const existingRoles = existing?.workspaceRoles ?? (existing?.workspaceRole ? [existing.workspaceRole] : [])
      const importedRoles = account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : [])
      const mergedRoles = [...new Set<WorkspaceRole>([...existingRoles, ...importedRoles])]
      const user: WorkspaceUser = existing ? {
        ...existing,
        workspaceRole: existing.workspaceRole ?? account.workspaceRole ?? mergedRoles[0] ?? null,
        workspaceRoles: mergedRoles,
        updatedAt: now,
      } : {
        id: account.userId, displayName: account.displayName, email: account.email,
        workspaceRole: account.workspaceRole ?? mergedRoles[0] ?? null,
        workspaceRoles: mergedRoles, status: account.status,
        createdAt: account.createdAt, updatedAt: now,
      }
      if (!existingCredential) {
        await store.upsertLocalUserAndCredential(user, {
          userId: account.userId, username: account.username,
          passwordSalt: account.salt, passwordHash: account.passwordHash,
          passwordAlgorithm: 'PBKDF2-SHA-256', passwordIterations: directory.iterations,
          createdAtUtc: account.createdAt, updatedAtUtc: now,
        })
        report.importedCredentials += 1
      } else {
        await store.users.upsert(user)
        report.existingCredentialsPreserved += 1
      }
      if (existing) report.userProfilesUpdated += 1
      else report.userProfilesCreated += 1
      if (user.status === 'Inactive') report.inactiveAccounts += 1
  }
  if (report.existingCredentialsPreserved) {
    report.warnings.push('Existing SQLite credentials were preserved; imported password hashes did not overwrite them.')
  }
  return report
}

/**
 * Recovery import for hosted and portable installations.
 * Existing account credentials are never replaced. Only records missing a
 * user profile or local credential are repaired from the trusted legacy
 * account directory.
 */
export async function importMissingLegacyProjectFlowAccounts(
  input: unknown,
  store: ProjectFlowDataStore & ProjectFlowLocalCredentialStore,
  now = new Date().toISOString(),
): Promise<LegacyAccountImportReport> {
  const directory = validateLegacyProjectFlowAccounts(input);
  const missing: LegacyProjectFlowAccount[] = [];
  for (const account of directory.accounts) {
    const [profile, credential, usernameOwner] = await Promise.all([
      store.users.getById(account.userId),
      store.getLocalCredentialByUserId(account.userId),
      store.getLocalCredentialByUsername(account.username),
    ]);
    if (usernameOwner && usernameOwner.userId !== account.userId) {
      throw new Error('The recovery account username is already assigned to a different SQLite user. No credential was changed.');
    }
    if (!profile || !credential) missing.push(account);
  }
  return importLegacyProjectFlowAccounts({ ...directory, accounts: missing }, store, now);
}
