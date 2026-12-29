import { describe, expect, it } from 'vitest'
import type { WorkspaceUser } from '../domain/workspaceUser'
import type { ProjectFlowDataStore, ProjectFlowLocalCredentialStore } from './storageContracts'
import type { LocalCredentialRecord } from './sqliteMigrations'
import {
  importMissingLegacyProjectFlowAccounts,
  type LegacyProjectFlowAccount,
} from './importLegacyProjectFlowAccounts'

const stamp = '2026-12-29T00:00:00.000Z'

function account(overrides: Partial<LegacyProjectFlowAccount> = {}): LegacyProjectFlowAccount {
  return {
    username: 'jay.owner',
    userId: 'owner-1',
    displayName: 'Existing Owner',
    email: 'owner@example.test',
    workspaceRole: 'Administrator',
    workspaceRoles: ['Administrator'],
    status: 'Active',
    salt: '00112233445566778899aabbccddeeff',
    passwordHash: 'a'.repeat(64),
    createdAt: stamp,
    ...overrides,
  }
}

function makeStore(initialProfiles: WorkspaceUser[] = [], initialCredentials: LocalCredentialRecord[] = []) {
  const profiles = new Map(initialProfiles.map(row => [row.id, row]))
  const credentials = new Map(initialCredentials.map(row => [row.userId, row]))
  const store = {
    users: {
      async getById(id: string) { return profiles.get(id) },
      async upsert(row: WorkspaceUser) { profiles.set(row.id, row) },
    },
    async getLocalCredentialByUserId(userId: string) { return credentials.get(userId) },
    async getLocalCredentialByUsername(username: string) {
      const normalized = username.trim().normalize('NFKC').toLocaleLowerCase('en-US')
      return [...credentials.values()].find(row =>
        row.username.trim().normalize('NFKC').toLocaleLowerCase('en-US') === normalized,
      )
    },
    async upsertLocalUserAndCredential(user: WorkspaceUser, credential: LocalCredentialRecord) {
      profiles.set(user.id, user)
      credentials.set(credential.userId, credential)
    },
  } as unknown as ProjectFlowDataStore & ProjectFlowLocalCredentialStore

  return { store, profiles, credentials }
}

function credential(
  userId: string,
  username: string,
  passwordHash: string,
): LocalCredentialRecord {
  return {
    userId,
    username,
    passwordSalt: 'ffeeddccbbaa99887766554433221100',
    passwordHash,
    passwordAlgorithm: 'PBKDF2-SHA-256',
    passwordIterations: 600_000,
    createdAtUtc: stamp,
    updatedAtUtc: stamp,
  }
}

describe('missing legacy account recovery', () => {
  it('restores a missing account but never overwrites the existing SQLite password hash', async () => {
    const existingProfile: WorkspaceUser = {
      id: 'owner-1',
      displayName: 'User-edited Owner Profile',
      email: 'owner@personal.test',
      workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
      status: 'Active',
      createdAt: stamp,
      updatedAt: stamp,
    }
    const existingCredential = credential('owner-1', 'jay.owner', 'b'.repeat(64))
    const { store, profiles, credentials } = makeStore([existingProfile], [existingCredential])
    const missingAccount = account({
      userId: 'member-2',
      username: 'member.two',
      displayName: 'Member Two',
      email: 'member.two@example.test',
      workspaceRole: 'PMO',
      workspaceRoles: ['PMO'],
    })

    const report = await importMissingLegacyProjectFlowAccounts({
      version: 1,
      kdf: 'PBKDF2-SHA-256',
      iterations: 600_000,
      accounts: [account(), missingAccount],
    }, store, stamp)

    expect(credentials.get('owner-1')?.passwordHash).toBe('b'.repeat(64))
    expect(profiles.get('owner-1')?.displayName).toBe('User-edited Owner Profile')
    expect(credentials.get('member-2')?.passwordHash).toBe('a'.repeat(64))
    expect(profiles.get('member-2')).toMatchObject({
      id: 'member-2',
      displayName: 'Member Two',
      workspaceRole: 'PMO',
      workspaceRoles: ['PMO'],
    })
    expect(report.importedCredentials).toBe(1)
    expect(report.existingCredentialsPreserved).toBe(0)
  })

  it('rejects a username collision before changing any credential', async () => {
    const existingProfile: WorkspaceUser = {
      id: 'other-user',
      displayName: 'Other User',
      email: 'other@example.test',
      workspaceRole: 'PMO',
      workspaceRoles: ['PMO'],
      status: 'Active',
      createdAt: stamp,
      updatedAt: stamp,
    }
    const existingCredential = credential('other-user', 'jay.owner', 'c'.repeat(64))
    const { store, credentials } = makeStore([existingProfile], [existingCredential])
    await expect(importMissingLegacyProjectFlowAccounts({
      version: 1,
      kdf: 'PBKDF2-SHA-256',
      iterations: 600_000,
      accounts: [account()],
    }, store, stamp)).rejects.toThrow(/assigned to a different SQLite user/)
    expect(credentials.get('other-user')?.passwordHash).toBe('c'.repeat(64))
  })
})
