import { describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import type { SqlJsStatic } from 'sql.js'
import {
  BrowserSqliteProjectFlowStore,
  openOrCreateProjectFlowBrowserSqliteFile,
  type ProjectFlowBrowserFileHandle,
  type ProjectFlowBrowserWritable,
} from './browserSqliteProjectFlowStore'
import type { Project } from '../domain/project'

class MemorySqliteFileHandle implements ProjectFlowBrowserFileHandle {
  readonly name = 'ProjectFlow.sqlite'
  bytes = new Uint8Array()
  writeCount = 0
  async queryPermission() { return 'granted' as PermissionState }
  async getFile() {
    const snapshot = this.bytes.slice()
    return { size: snapshot.length, arrayBuffer: async () => snapshot.buffer.slice(snapshot.byteOffset, snapshot.byteOffset + snapshot.byteLength) }
  }
  async createWritable(): Promise<ProjectFlowBrowserWritable> {
    let pending = new Uint8Array()
    return {
      write: async data => {
        if (data instanceof ArrayBuffer) pending = new Uint8Array(data.slice(0))
        else {
          const view = data as ArrayBufferView
          pending = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
        }
      },
      close: async () => { this.bytes = pending; this.writeCount += 1 },
      abort: async () => { pending = new Uint8Array() },
    }
  }
}

function sampleProject(id = 'browser-project'): Project {
  return {
    id, name: 'Browser SQLite project', code: id.toUpperCase(), objective: 'Persist in selected SQLite file',
    sponsor: '', deliveryOwner: 'Owner', methodology: 'Hybrid', startDate: '2026-01-01',
    targetDate: '2026-12-31', priority: 'High', status: 'Active', health: 'Not Assessed',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('BrowserSqliteProjectFlowStore', () => {
  it('automatically opens or creates one persistent private browser database without a picker', async () => {
    const handle = new MemorySqliteFileHandle()
    const calls: Array<{ name: string; create: boolean }> = []
    const resolved = await openOrCreateProjectFlowBrowserSqliteFile({
      getDirectory: async () => ({
        getFileHandle: async (name, options) => {
          calls.push({ name, create: options.create })
          return handle
        },
      }),
    })
    expect(resolved).toBe(handle)
    expect(calls).toEqual([{ name: 'ProjectFlow.sqlite', create: true }])
  })

  it('persists business records to a user-selected SQLite file and reopens it', async () => {
    const SQL: SqlJsStatic = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL, now: () => '2026-12-25T00:00:00.000Z' })
    await store.projects.insert(sampleProject())
    expect(handle.writeCount).toBeGreaterThanOrEqual(2)
    await store.close()

    const fileDatabase = new SQL.Database(handle.bytes)
    expect(fileDatabase.exec('PRAGMA user_version')[0]?.values[0]?.[0]).toBe(4)
    expect(fileDatabase.exec('SELECT COUNT(*) FROM projectflow_entities WHERE collection = ?', ['projects'])[0]?.values[0]?.[0]).toBe(1)
    fileDatabase.close()

    const reopened = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    await expect(reopened.projects.getById('browser-project')).resolves.toEqual(sampleProject())
    await reopened.close()
  })

  it('rolls back a failed multi-collection transaction without persisting partial rows', async () => {
    const SQL = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    const before = handle.bytes.slice()
    await expect(store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      throw new Error('simulated browser transaction failure')
    })).rejects.toThrow('simulated browser transaction failure')
    await expect(store.projects.getById('browser-project')).resolves.toBeUndefined()
    expect(handle.bytes).toEqual(before)
    await store.close()
  })

  it('captures SQLite business changes in the sync outbox while excluding local credentials', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.projects.insert(sampleProject())
    const captured = await store.configureSyncIdentity({ hubId: 'hub-1', deviceId: 'device-a', actorId: 'user-a', actorRole: 'Administrator', deviceName: 'Browser A' })
    expect(captured).toBe(1)
    const beforeCredential = await store.listPendingSyncEvents()
    expect(beforeCredential).toHaveLength(1)
    expect(beforeCredential[0].event).toMatchObject({
      hubId: 'hub-1', sourceDeviceId: 'device-a', actorId: 'user-a', actorRole: 'Administrator',
      entity: 'projects', entityId: 'browser-project', operation: 'upsert',
    })

    await store.upsertLocalCredential({
      userId: 'user-a', username: 'browser.admin', passwordSalt: 'salt',
      passwordHash: 'a'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256',
      passwordIterations: 600_000, createdAtUtc: '2026-12-25T00:00:00.000Z',
      updatedAtUtc: '2026-12-25T00:00:00.000Z',
    })
    const afterCredential = await store.listPendingSyncEvents()
    expect(afterCredential).toHaveLength(1)
    expect(JSON.stringify(afterCredential)).not.toContain('passwordHash')
    await store.close()
  })

  it('applies an incoming initial event, records an idempotent receipt and captures later local edits', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.configureSyncIdentity({ hubId: 'hub-1', deviceId: 'device-b', actorId: 'user-b', actorRole: 'Administrator' })
    const record = sampleProject('remote-project')
    const event = {
      eventId: 'remote-event-1', hubId: 'hub-1', sourceDeviceId: 'device-a', sequence: 1,
      actorId: 'user-a', actorRole: 'Administrator', occurredAtUtc: '2026-12-25T00:01:00.000Z',
      entity: 'projects', entityId: record.id, projectId: record.id, operation: 'upsert',
      baseRevision: 0, revision: 1, record,
    }
    await expect(store.applyIncomingSyncEvent(event, 'package-a')).resolves.toBe('applied')
    await expect(store.projects.getById(record.id)).resolves.toEqual(record)
    await expect(store.applyIncomingSyncEvent(event, 'package-a')).resolves.toBe('duplicate')
    await store.projects.update(record.id, { name: 'Edited on browser B' })
    const pending = await store.listPendingSyncEvents()
    expect(pending).toHaveLength(1)
    expect(pending[0].event).toMatchObject({
      sourceDeviceId: 'device-b', entity: 'projects', entityId: 'remote-project',
      baseRevision: 1, revision: 2, operation: 'upsert',
    })
    await store.close()
  })

  it('treats an identical local Owner bootstrap snapshot from another device as a duplicate', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    const owner = {
      id:'shared-owner-id',displayName:'ProjectFlow Owner',email:'owner@example.com',
      workspaceRole:'Administrator' as const,workspaceRoles:['Administrator' as const],
      status:'Active' as const,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z',
    }
    await store.users.insert(owner)
    await store.configureSyncIdentity({hubId:'shared-hub',deviceId:'receiving-device',actorId:owner.id,actorRole:'Administrator'})
    const snapshot=await store.listPendingSyncEvents()
    expect(snapshot).toHaveLength(1)
    const incoming={
      ...snapshot[0].event,
      eventId:'same-owner-event-from-sender',
      sourceDeviceId:'sending-device',
      sequence:1,
    }
    await expect(store.applyIncomingSyncEvent(incoming,'initial-owner-package')).resolves.toBe('duplicate')
    await expect(store.listOpenSyncConflicts()).resolves.toHaveLength(0)
    await expect(store.hasSyncReceipt('same-owner-event-from-sender')).resolves.toBe(true)
    await store.close()
  })

  it('applies encrypted-package event batches atomically with rollback on a late receipt conflict', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.recordSyncReceipt({
      eventId: 'occupied-event', sourceDeviceId: 'device-a', sequence: 9,
      packageId: 'older-package', result: 'applied',
    })
    const first = {
      eventId: 'package-event-1', hubId: 'hub-1', sourceDeviceId: 'device-a', sequence: 1,
      actorId: 'user-x', actorRole: 'Administrator', occurredAtUtc: '2026-12-25T00:01:00.000Z',
      entity: 'projects', entityId: 'package-project', projectId: 'package-project', operation: 'upsert',
      baseRevision: 0, revision: 1, record: sampleProject('package-project'),
    }
    const second = {
      eventId: 'package-event-2', hubId: 'hub-1', sourceDeviceId: 'device-a', sequence: 9,
      actorId: 'user-z', actorRole: 'Administrator', occurredAtUtc: '2026-12-25T00:01:00.000Z',
      entity: 'workItems', entityId: 'package-work', projectId: 'package-project', operation: 'upsert',
      baseRevision: 0, revision: 1, record: { id: 'package-work', projectId: 'package-project', title: 'Package work' },
    }
    await expect(store.applyIncomingSyncPackage([first, second], 'atomic-package')).rejects.toThrow('already been used')
    await expect(store.projects.getById('package-project')).resolves.toBeUndefined()
    await expect(store.hasSyncReceipt('package-event-1')).resolves.toBe(false)

    const validSecond = { ...second, sourceDeviceId: 'device-a', sequence: 2 }
    await expect(store.applyIncomingSyncPackage([first, validSecond], 'valid-package')).resolves.toEqual({
      applied: 2, conflict: 0, duplicate: 0,
    })
    await expect(store.projects.getById('package-project')).resolves.toMatchObject({ name: 'Browser SQLite project' })
    await expect(store.workItems.getById('package-work')).resolves.toMatchObject({ title: 'Package work' })
    await store.close()
  })

  it('does not create duplicate sync events when a browser role context is updated', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.configureSyncIdentity({ hubId:'hub-role',deviceId:'device-role',actorId:'user-role',actorRole:'Administrator' })
    await store.projects.insert(sampleProject('role-project'))
    const before = await store.listPendingSyncEvents()
    await store.configureSyncIdentity({ hubId:'hub-role',deviceId:'device-role',actorId:'user-role',actorRole:'Project Manager' })
    const after = await store.listPendingSyncEvents()
    expect(after).toHaveLength(before.length)
    await store.projects.insert(sampleProject('role-project-2'))
    const pending = await store.listPendingSyncEvents()
    expect(pending.some(item => item.event.entityId === 'role-project-2' && item.event.actorRole === 'Project Manager')).toBe(true)
    await store.close()
  })

  it('publishes an accepted browser conflict resolution as a new outgoing SQLite event', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.configureSyncIdentity({hubId:'hub-conflict',deviceId:'device-local',actorId:'local-user',actorRole:'Administrator'})
    const local = sampleProject('conflict-project')
    await store.projects.insert(local)
    const before = await store.listPendingSyncEvents()
    const incoming = {
      eventId:'incoming-conflict-event',hubId:'hub-conflict',sourceDeviceId:'remote-device',sequence:1,
      actorId:'remote-user',actorRole:'Administrator',projectId:local.id,
      occurredAtUtc:'2026-12-25T00:01:00.000Z',entity:'projects',entityId:local.id,operation:'upsert',
      baseRevision:0,revision:1,record:{...local,name:'Remote resolution'},
    }
    await expect(store.applyIncomingSyncEvent(incoming,'conflict-package')).resolves.toBe('conflict')
    const conflicts = await store.listOpenSyncConflicts()
    expect(conflicts).toHaveLength(1)
    await store.resolveSyncConflict(String(conflicts[0].conflictId),'accept-incoming')
    const after = await store.listPendingSyncEvents()
    expect(after.length).toBeGreaterThan(before.length)
    expect(after.some(item=>item.event.entityId===local.id && (item.event.record as {name?:string}|undefined)?.name==='Remote resolution')).toBe(true)
    await store.close()
  })

  it('creates a conflict when an incoming event is based on a stale project revision', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.configureSyncIdentity({ hubId: 'hub-1', deviceId: 'device-b', actorId: 'user-b', actorRole: 'Administrator' })
    await store.projects.insert(sampleProject('conflict-project'))
    const incoming = {
      eventId: 'remote-stale-event', hubId: 'hub-1', sourceDeviceId: 'device-a', sequence: 1,
      actorId: 'user-a', actorRole: 'Administrator', occurredAtUtc: '2026-12-25T00:02:00.000Z',
      entity: 'projects', entityId: 'conflict-project', projectId: 'conflict-project', operation: 'upsert',
      baseRevision: 0, revision: 1, record: { ...sampleProject('conflict-project'), name: 'Remote version' },
    }
    await expect(store.applyIncomingSyncEvent(incoming, 'package-stale')).resolves.toBe('conflict')
    await expect(store.listOpenSyncConflicts()).resolves.toHaveLength(1)
    await store.close()
  })

  it('atomically imports a user profile with a local-only credential', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemorySqliteFileHandle(), { sqlJs: SQL })
    await store.configureSyncIdentity({ hubId: 'hub-a', deviceId: 'device-a', actorId: 'owner-a', actorRole: 'Administrator' })
    const user = {
      id: 'browser-atomic', displayName: 'Atomic Browser User', email: 'atomic-browser@example.com',
      workspaceRole: 'PMO' as const, workspaceRoles: ['PMO' as const], status: 'Active' as const,
      createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
    }
    const credential = {
      userId: user.id, username: 'atomic.browser', passwordSalt: 'salt',
      passwordHash: 'd'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256' as const,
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

  it('stores authentication credentials inside SQLite but never exposes them through business collections', async () => {
    const SQL = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    const credential = {
      userId: 'browser-user', username: 'Browser.Admin', passwordSalt: 'salt',
      passwordHash: 'a'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256' as const,
      passwordIterations: 600_000, createdAtUtc: '2026-12-25T00:00:00.000Z',
      updatedAtUtc: '2026-12-25T00:00:00.000Z',
    }
    await store.upsertLocalCredential(credential)
    await expect(store.getLocalCredentialByUsername(' BROWSER.ADMIN ')).resolves.toEqual(credential)
    await expect(store.getLocalCredentialByUserId('browser-user')).resolves.toEqual(credential)
    await expect(store.getRecordCounts()).resolves.toMatchObject({ users: 0, projects: 0 })
    await store.removeLocalCredential('browser-user')
    await expect(store.getLocalCredentialByUserId('browser-user')).resolves.toBeUndefined()
    await store.close()
  })
})
