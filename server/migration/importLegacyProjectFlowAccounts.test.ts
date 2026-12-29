import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { importLegacyProjectFlowAccounts, importMissingLegacyProjectFlowAccounts } from './importLegacyProjectFlowAccounts'

let temp = ''
const stamp = '2026-12-25T00:00:00.000Z'

function account(overrides: Record<string, unknown> = {}) {
  return {
    username: 'delivery.admin',
    userId: 'user-1',
    displayName: 'Delivery Admin',
    email: 'delivery.admin@example.com',
    workspaceRole: 'Client Partner',
    workspaceRoles: ['Client Partner'],
    status: 'Active',
    salt: '00112233445566778899aabbccddeeff',
    passwordHash: 'a'.repeat(64),
    createdAt: stamp,
    ...overrides,
  }
}

function directory(accounts = [account()]) {
  return { version: 1, kdf: 'PBKDF2-SHA-256', iterations: 600_000, accounts }
}

describe('legacy ProjectFlow account migration', () => {
  beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'projectflow-account-migration-')) })
  afterEach(async () => { await rm(temp, { recursive: true, force: true }) })

  it('imports account credentials to the local SQLite table and merges rather than overwrites assigned roles', async () => {
    const store = await SqliteProjectFlowStore.open({ databasePath: join(temp, 'projectflow.sqlite') })
    await store.users.insert({
      id: 'user-1', displayName: 'Existing Profile', email: 'existing@example.com',
      workspaceRole: 'Delivery Partner', workspaceRoles: ['Delivery Partner'],
      status: 'Active', createdAt: stamp, updatedAt: stamp,
    })

    const report = await importLegacyProjectFlowAccounts(directory(), store, stamp)
    await expect(store.users.getById('user-1')).resolves.toMatchObject({
      displayName: 'Existing Profile',
      email: 'existing@example.com',
      workspaceRoles: ['Delivery Partner', 'Client Partner'],
    })
    await expect(store.getLocalCredentialByUsername('DELIVERY.ADMIN')).resolves.toMatchObject({
      userId: 'user-1',
      passwordAlgorithm: 'PBKDF2-SHA-256',
      passwordIterations: 600_000,
      passwordHash: 'a'.repeat(64),
    })
    expect(report).toMatchObject({
      importedCredentials: 1,
      existingCredentialsPreserved: 0,
      userProfilesCreated: 0,
      userProfilesUpdated: 1,
    })
    await store.close()
  })

  it('preserves an existing local credential when the old JSON directory is re-imported', async () => {
    const store = await SqliteProjectFlowStore.open({ databasePath: join(temp, 'projectflow.sqlite') })
    await store.upsertLocalCredential({
      userId: 'user-1', username: 'delivery.admin', passwordSalt: 'ffeeddccbbaa99887766554433221100',
      passwordHash: 'b'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256', passwordIterations: 600_000,
      createdAtUtc: stamp, updatedAtUtc: stamp,
    })
    const report = await importLegacyProjectFlowAccounts(directory(), store, stamp)
    await expect(store.getLocalCredentialByUserId('user-1')).resolves.toMatchObject({
      passwordHash: 'b'.repeat(64),
    })
    expect(report.existingCredentialsPreserved).toBe(1)
    expect(report.importedCredentials).toBe(0)
    await store.close()
  })

  it('rejects duplicate account identities before writing any user or credential', async () => {
    const store = await SqliteProjectFlowStore.open({ databasePath: join(temp, 'projectflow.sqlite') })
    await expect(importLegacyProjectFlowAccounts(directory([
      account(),
      account({ userId: 'user-2', username: ' DELIVERY.ADMIN ' }),
    ]), store, stamp)).rejects.toThrow('duplicate or blank usernames')
    await expect(store.users.list()).resolves.toHaveLength(0)
    await expect(store.getLocalCredentialByUsername('delivery.admin')).resolves.toBeUndefined()
    await store.close()
  })
  
  it('repairs missing legacy accounts without replacing an existing SQLite password hash', async () => {
    const store = await SqliteProjectFlowStore.open({ databasePath: join(temp, 'recovery.sqlite') });
    await store.users.insert({
      id: 'user-1', displayName: 'Existing Profile', email: 'existing@example.com',
      workspaceRole: 'Client Partner', workspaceRoles: ['Client Partner'],
      status: 'Active', createdAt: stamp, updatedAt: stamp,
    });
    await store.upsertLocalCredential({
      userId: 'user-1', username: 'delivery.admin',
      passwordSalt: 'ffeeddccbbaa99887766554433221100',
      passwordHash: 'b'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256',
      passwordIterations: 600_000, createdAtUtc: stamp, updatedAtUtc: stamp,
    });
    const missing = account({
      userId: 'user-2', username: 'delivery.user2',
      displayName: 'Missing User', email: 'missing@example.com',
      workspaceRole: 'PMO', workspaceRoles: ['PMO'],
    });
    const report = await importMissingLegacyProjectFlowAccounts(directory([account(), missing]), store, stamp);
    await expect(store.getLocalCredentialByUserId('user-1')).resolves.toMatchObject({ passwordHash: 'b'.repeat(64) });
    await expect(store.getLocalCredentialByUserId('user-2')).resolves.toMatchObject({
      username: 'delivery.user2', passwordHash: 'a'.repeat(64),
    });
    await expect(store.users.getById('user-1')).resolves.toMatchObject({ displayName: 'Existing Profile' });
    await expect(store.users.getById('user-2')).resolves.toMatchObject({ displayName: 'Missing User', workspaceRole: 'PMO' });
    expect(report.importedCredentials).toBe(1);
    await store.close();
  });
})
