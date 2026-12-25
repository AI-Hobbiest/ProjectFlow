import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project } from '../../src/domain/project'
import type { FlowRecord } from '../../src/domain/flowRecord'
import { SqliteProjectFlowStore } from './sqliteProjectFlowStore'

let temporaryDirectory = ''

async function createStore() {
  const databasePath = join(temporaryDirectory, 'data', 'projectflow.sqlite')
  const store = await SqliteProjectFlowStore.open({ databasePath })
  return { store, databasePath }
}

function sampleProject(id = 'project-1'): Project {
  return {
    id,
    name: 'ProjectFlow test project',
    code: id.toUpperCase(),
    objective: 'Validate SQLite persistence',
    sponsor: 'Test sponsor',
    deliveryOwner: 'Test delivery owner',
    methodology: 'Hybrid',
    startDate: '2026-01-01',
    targetDate: '2026-12-31',
    priority: 'High',
    status: 'Active',
    health: 'On Track',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function sampleWorkItem(id = 'work-1'): FlowRecord {
  return {
    id,
    projectId: 'project-1',
    title: 'Storage contract test',
    type: 'Task',
    status: 'In Progress',
    owner: 'Tester',
    dueDate: '2026-02-01',
    priority: 'Medium',
    description: 'Exercise a transaction across collections.',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    customFields: { retained: true },
  }
}

describe('SqliteProjectFlowStore', () => {
  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'projectflow-sqlite-'))
  })

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('creates a versioned database and persists records across close and reopen', async () => {
    const { store, databasePath } = await createStore()
    const project = { ...sampleProject(), customField: { source: 'test', count: 4 } } as Project

    await store.projects.insert(project)
    await store.close()

    const reopened = await SqliteProjectFlowStore.open({ databasePath })
    await expect(reopened.projects.getById(project.id)).resolves.toEqual(project)
    await expect(reopened.verifyIntegrity()).resolves.toEqual(['ok'])
    await expect(reopened.getRecordCounts()).resolves.toMatchObject({ projects: 1, workItems: 0 })
    await reopened.close()
  })

  it('records schema migrations and keeps the migration ledger stable after reopen', async () => {
    const { store, databasePath } = await createStore()
    const applied = await store.listSchemaMigrations()
    expect(applied.map(item => item.version)).toEqual([2, 3, 4])
    expect(applied[1]).toMatchObject({
      migrationKey: 'local-credentials-and-migration-ledger-v3',
      checksum: 'projectflow-local-credentials-v3-2026-12',
    })
    expect(applied[2]).toMatchObject({
      migrationKey: 'transaction-level-delta-capture-v4',
      checksum: 'projectflow-delta-capture-v4-2026-12',
    })
    await store.close()

    const reopened = await SqliteProjectFlowStore.open({ databasePath })
    await expect(reopened.listSchemaMigrations()).resolves.toEqual(applied)
    await reopened.close()
  })

  it('captures only the records changed in each local transaction', async () => {
    const { store } = await createStore()
    await store.configureSyncIdentity({ hubId: 'hub-delta', deviceId: 'device-delta', actorId: 'owner-delta', actorRole: 'Administrator' })
    await store.projects.insert(sampleProject('delta-a'))
    await store.projects.insert(sampleProject('delta-b'))
    const initial = await store.listPendingSyncEvents()
    expect(initial).toHaveLength(2)
    await store.acknowledgeSyncEvents(initial.map(item => String(item.event.eventId)))
    await store.projects.update('delta-a', { name: 'Changed one record only' })
    const changed = await store.listPendingSyncEvents()
    expect(changed).toHaveLength(1)
    expect(changed[0].event).toMatchObject({
      entity: 'projects',
      entityId: 'delta-a',
      operation: 'upsert',
      baseRevision: 1,
      revision: 2,
    })
    await store.close()
  })

  it('treats an identical initial snapshot from another trusted device as an idempotent duplicate', async () => {
    const { store } = await createStore()
    const owner = {
      id:'same-owner-id',
      displayName:'ProjectFlow Owner',
      email:'owner@example.com',
      workspaceRole:'Administrator' as const,
      workspaceRoles:['Administrator' as const],
      status:'Active' as const,
      createdAt:'2026-01-01T00:00:00.000Z',
      updatedAt:'2026-01-01T00:00:00.000Z',
    }
    await store.users.insert(owner)
    await store.configureSyncIdentity({
      hubId:'shared-hub',
      deviceId:'receiving-device',
      actorId:owner.id,
      actorRole:'Administrator',
    })
    const localSnapshot = await store.listPendingSyncEvents()
    expect(localSnapshot).toHaveLength(1)
    const incoming = {
      ...localSnapshot[0].event,
      eventId:'same-owner-event-from-another-device',
      sourceDeviceId:'sending-device',
      sequence:1,
      actorId:owner.id,
      actorRole:'Administrator',
    }
    await expect(store.applyIncomingSyncEvent(incoming,'initial-owner-package')).resolves.toBe('duplicate')
    await expect(store.listOpenSyncConflicts()).resolves.toHaveLength(0)
    await expect(store.hasSyncReceipt('same-owner-event-from-another-device')).resolves.toBe(true)
    await store.close()
  })

  it('stores local credentials in SQLite without exposing them as syncable business collections', async () => {
    const { store } = await createStore()
    const credential = {
      userId: 'user-1',
      username: 'Project.Admin',
      passwordSalt: '00112233445566778899aabbccddeeff',
      passwordHash: 'a'.repeat(64),
      passwordAlgorithm: 'PBKDF2-SHA-256' as const,
      passwordIterations: 600_000,
      createdAtUtc: '2026-12-25T00:00:00.000Z',
      updatedAtUtc: '2026-12-25T00:00:00.000Z',
    }
    await store.upsertLocalCredential(credential)

    await expect(store.getLocalCredentialByUsername('  PROJECT.ADMIN  ')).resolves.toEqual(credential)
    await expect(store.getLocalCredentialByUserId('user-1')).resolves.toEqual(credential)
    await expect(store.getRecordCounts()).resolves.toMatchObject({
      users: 0,
      projects: 0,
    })
    await expect(store.enqueueSyncEvents([{
      eventId: 'credential-event',
      hubId: 'hub-a',
      sourceDeviceId: 'device-a',
      sequence: 1,
      actorId: 'user-1',
      actorRole: 'Administrator',
      occurredAtUtc: '2026-12-25T00:01:00.000Z',
      entity: 'localCredentials',
      entityId: 'user-1',
      operation: 'upsert',
      baseRevision: 0,
      revision: 1,
      record: { id: 'user-1', passwordHash: credential.passwordHash },
    }])).rejects.toThrow('unsupported collection')

    await store.removeLocalCredential('user-1')
    await expect(store.getLocalCredentialByUserId('user-1')).resolves.toBeUndefined()
    await store.close()
  })

  it('upserts a user profile and its local credential atomically while only syncing the profile', async () => {
    const { store } = await createStore()
    await store.configureSyncIdentity({ hubId: 'hub-a', deviceId: 'device-a', actorId: 'owner-a', actorRole: 'Administrator' })
    const user = {
      id: 'user-atomic', displayName: 'Atomic User', email: 'atomic@example.com',
      workspaceRole: 'Client Partner' as const, workspaceRoles: ['Client Partner' as const],
      status: 'Active' as const, createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
    }
    const credential = {
      userId: user.id, username: 'atomic.user', passwordSalt: '00112233445566778899aabbccddeeff',
      passwordHash: 'c'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256' as const,
      passwordIterations: 600_000, createdAtUtc: user.createdAt, updatedAtUtc: user.updatedAt,
    }
    await store.upsertLocalUserAndCredential(user, credential)
    await expect(store.users.getById(user.id)).resolves.toEqual(user)
    await expect(store.getLocalCredentialByUserId(user.id)).resolves.toEqual(credential)
    const events = await store.listPendingSyncEvents()
    expect(events.some(item => item.event.entity === 'users' && item.event.entityId === user.id)).toBe(true)
    expect(JSON.stringify(events)).not.toContain(credential.passwordHash)
    await store.close()
  })

  it('rejects a duplicate normalized username assigned to a different local user', async () => {
    const { store } = await createStore()
    const base = {
      username: 'Admin.User',
      passwordSalt: 'salt',
      passwordHash: 'hash',
      passwordAlgorithm: 'PBKDF2-SHA-256' as const,
      passwordIterations: 600_000,
      createdAtUtc: '2026-12-25T00:00:00.000Z',
      updatedAtUtc: '2026-12-25T00:00:00.000Z',
    }
    await store.upsertLocalCredential({ ...base, userId: 'user-a' })
    await expect(store.upsertLocalCredential({ ...base, userId: 'user-b', username: '  ADMIN.USER ' })).rejects.toThrow()
    await expect(store.getLocalCredentialByUsername('admin.user')).resolves.toMatchObject({ userId: 'user-a' })
    await store.close()
  })

  it('preserves contract filtering, ordering, limiting and update ID semantics', async () => {
    const { store } = await createStore()
    await store.projects.insertMany([
      { ...sampleProject('project-a'), priority: 'Low' },
      { ...sampleProject('project-b'), priority: 'High' },
      { ...sampleProject('project-c'), priority: 'Medium' },
    ])

    await expect(store.projects.list({
      where: { status: 'Active' },
      orderBy: 'code',
      direction: 'desc',
      limit: 1,
    })).resolves.toEqual([{ ...sampleProject('project-c'), priority: 'Medium' }])

    await expect(store.projects.update('project-b', { name: 'Updated name' })).resolves.toBe(true)
    await expect(store.projects.getById('project-b')).resolves.toMatchObject({
      id: 'project-b',
      name: 'Updated name',
    })
    await expect(store.projects.update('missing', { name: 'No row' })).resolves.toBe(false)
    await store.close()
  })

  it('commits multi-collection transactions as one unit', async () => {
    const { store } = await createStore()
    await store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
    })

    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await expect(store.workItems.getById('work-1')).resolves.toMatchObject({
      projectId: 'project-1',
      customFields: { retained: true },
    })
    await store.close()
  })

  it('rolls back every collection when a transaction callback fails', async () => {
    const { store } = await createStore()

    await expect(store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
      throw new Error('simulated failure')
    })).rejects.toThrow('simulated failure')

    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await expect(store.workItems.getById('work-1')).resolves.toBeUndefined()
    await expect(store.verifyIntegrity()).resolves.toEqual(['ok'])
    await store.close()
  })

  it('rolls back a failed nested transaction without discarding parent writes', async () => {
    const { store } = await createStore()

    await store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await expect(store.transaction(['workItems'], async () => {
        await store.workItems.insert(sampleWorkItem())
        throw new Error('nested failure')
      })).rejects.toThrow('nested failure')
    })

    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await expect(store.workItems.getById('work-1')).resolves.toBeUndefined()
    await store.close()
  })

  it('keeps insertMany atomic when a duplicate key is encountered', async () => {
    const { store } = await createStore()
    await store.projects.insert(sampleProject())

    await expect(store.projects.insertMany([
      sampleProject('project-2'),
      sampleProject('project-1'),
    ])).rejects.toThrow()

    await expect(store.projects.getById('project-2')).resolves.toBeUndefined()
    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await store.close()
  })

  it('rejects undeclared collections inside a transaction', async () => {
    const { store } = await createStore()
    await expect(store.transaction(['projects'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
    })).rejects.toThrow('was not declared')
    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await store.close()
  })

  it('rejects a file that is not a valid SQLite database', async () => {
    const otherPath = join(temporaryDirectory, 'not-a-database.sqlite')
    await writeFile(otherPath, 'not a database')
    await expect(SqliteProjectFlowStore.open({ databasePath: otherPath })).rejects.toThrow()
  })
})
