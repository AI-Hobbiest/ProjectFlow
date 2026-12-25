import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import type { Project } from '../../src/domain/project'
import { SqliteProjectFlowStore } from './sqliteProjectFlowStore'

let temporaryDirectory = ''

async function createStore() {
  const databasePath = join(temporaryDirectory, 'data', 'projectflow.sqlite')
  const store = await SqliteProjectFlowStore.open({ databasePath })
  return { store, databasePath }
}

function event(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: 'event-1',
    hubId: 'hub-a',
    sourceDeviceId: 'device-a',
    sequence: 1,
    actorId: 'user-a', actorRole: 'Administrator',
    occurredAtUtc: '2026-12-24T10:00:00.000Z',
    entity: 'projects',
    entityId: 'project-1',
    projectId: 'project-1',
    operation: 'upsert',
    baseRevision: 0,
    revision: 1,
    record: { id: 'project-1', name: 'Project One' },
    ...overrides,
  }
}


function sampleProject(id = 'project-1'): Project {
  return {
    id,
    name: 'ProjectFlow sync test',
    code: id.toUpperCase(),
    objective: 'Test durable sync capture',
    sponsor: '',
    deliveryOwner: 'Owner',
    methodology: 'Hybrid',
    startDate: '2026-01-01',
    targetDate: '2026-12-31',
    priority: 'High',
    status: 'Active',
    health: 'Not Assessed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('ProjectFlow SQLite sync journal', () => {
  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'projectflow-sync-journal-'))
  })

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('persists pending events across close and reopen', async () => {
    const { store, databasePath } = await createStore()
    await store.enqueueSyncEvents([event()])
    await expect(store.listPendingSyncEvents()).resolves.toMatchObject([
      { event: { eventId: 'event-1', sourceDeviceId: 'device-a', sequence: 1 } },
    ])
    await store.close()

    const reopened = await SqliteProjectFlowStore.open({ databasePath })
    await expect(reopened.listPendingSyncEvents()).resolves.toHaveLength(1)
    await reopened.acknowledgeSyncEvents(['event-1'], '2026-12-24T10:01:00.000Z')
    await expect(reopened.listPendingSyncEvents()).resolves.toHaveLength(0)
    await reopened.close()
  })

  it('rejects duplicate event IDs and device sequences atomically', async () => {
    const { store } = await createStore()
    await expect(store.enqueueSyncEvents([event(), event({ eventId: 'event-2' })])).rejects.toThrow()
    await expect(store.listPendingSyncEvents()).resolves.toHaveLength(0)
    await store.enqueueSyncEvents([event()])
    await expect(store.enqueueSyncEvents([event({ eventId: 'different-event' })])).rejects.toThrow()
    await expect(store.listPendingSyncEvents()).resolves.toHaveLength(1)
    await store.close()
  })

  it('records receipts idempotently and rejects sequence reuse', async () => {
    const { store } = await createStore()
    const receipt = {
      eventId: 'incoming-1',
      sourceDeviceId: 'device-b',
      sequence: 4,
      packageId: 'package-1',
      result: 'applied' as const,
    }
    await expect(store.recordSyncReceipt(receipt)).resolves.toBe(true)
    await expect(store.recordSyncReceipt(receipt)).resolves.toBe(false)
    await expect(store.recordSyncReceipt({ ...receipt, eventId: 'incoming-2' })).rejects.toThrow('already been used')
    await expect(store.hasSyncReceipt('incoming-1')).resolves.toBe(true)
    await expect(store.hasSyncReceipt('missing')).resolves.toBe(false)
    await store.close()
  })

  it('stores revision state, tombstones and conflict snapshots', async () => {
    const { store } = await createStore()
    await store.setSyncRecordState({
      collection: 'projects',
      entityId: 'project-1',
      revision: 2,
      deleted: false,
      payloadHash: 'abc123',
      payload: { id: 'project-1', name: 'Local version' },
    })
    await expect(store.getSyncRecordState('projects', 'project-1')).resolves.toMatchObject({
      revision: 2,
      deleted: false,
      payloadHash: 'abc123',
      payload: { name: 'Local version' },
    })
    await store.setSyncRecordState({
      collection: 'projects',
      entityId: 'project-2',
      revision: 3,
      deleted: true,
      payloadHash: 'tombstone',
    })
    await expect(store.getSyncRecordState('projects', 'project-2')).resolves.toMatchObject({
      revision: 3,
      deleted: true,
    })

    await store.createSyncConflict({
      conflictId: 'conflict-1',
      eventId: 'event-conflict',
      collection: 'projects',
      entityId: 'project-1',
      localRevision: 2,
      incomingBaseRevision: 1,
      incomingRevision: 2,
      localPayload: { id: 'project-1', name: 'Local version' },
      incomingPayload: { id: 'project-1', name: 'Remote version' },
    })
    await expect(store.listOpenSyncConflicts()).resolves.toMatchObject([
      { conflictId: 'conflict-1', status: 'open', localRevision: 2 },
    ])
    await store.resolveSyncConflict('conflict-1', 'keep-local')
    await expect(store.listOpenSyncConflicts()).resolves.toHaveLength(0)
    await store.close()
  })

  it('persists trusted devices and sync metadata without putting keys in event payloads', async () => {
    const { store, databasePath } = await createStore()
    await store.registerSyncDevice({
      deviceId: 'device-b',
      deviceName: 'Laptop B',
      signerKeyId: 'device-b-key-1',
      signingPublicKeySpkiBase64: 'cHVibGljLWtleQ==',
    })
    await store.setSyncMetadata('hubId', 'hub-a')
    await expect(store.getSyncMetadata('hubId')).resolves.toBe('hub-a')
    await expect(store.listTrustedSyncDevices()).resolves.toMatchObject([
      { deviceId: 'device-b', signerKeyId: 'device-b-key-1' },
    ])
    await store.revokeSyncDevice('device-b')
    await expect(store.listTrustedSyncDevices()).resolves.toHaveLength(0)
    await store.close()

    const reopened = await SqliteProjectFlowStore.open({ databasePath })
    await expect(reopened.getSyncMetadata('hubId')).resolves.toBe('hub-a')
    await reopened.close()
  })

  it('validates event identity, revisions and collection before writing', async () => {
    const { store } = await createStore()
    await expect(store.enqueueSyncEvents([event({ sequence: 0 })])).rejects.toThrow('positive safe integer')
    await expect(store.enqueueSyncEvents([event({ revision: 4 })])).rejects.toThrow('advance exactly one')
    await expect(store.enqueueSyncEvents([event({ entity: 'unknown' })])).rejects.toThrow('unsupported collection')
    await expect(store.enqueueSyncEvents([event({ record: { id: 'other' } })])).rejects.toThrow('matches entityId')
    await expect(store.listPendingSyncEvents()).resolves.toHaveLength(0)
    await store.close()
  })
  it('captures existing, changed and deleted business records into the outbox', async () => {
    const { store } = await createStore()
    await store.projects.insert(sampleProject())

    await expect(store.configureSyncIdentity({
      hubId: 'hub-a',
      deviceId: 'device-a',
      actorId: 'owner-a', actorRole: 'Administrator',
      deviceName: 'Laptop A',
    })).resolves.toBe(1)

    const initial = await store.listPendingSyncEvents()
    expect(initial).toHaveLength(1)
    expect(initial[0].event).toMatchObject({
      hubId: 'hub-a',
      sourceDeviceId: 'device-a',
      actorId: 'owner-a', actorRole: 'Administrator',
      entity: 'projects',
      entityId: 'project-1',
      operation: 'upsert',
      baseRevision: 0,
      revision: 1,
    })

    await store.projects.update('project-1', {
      name: 'Updated project name',
      updatedAt: '2026-12-24T10:05:00.000Z',
    })
    await store.projects.remove('project-1')

    const pending = await store.listPendingSyncEvents()
    expect(pending).toHaveLength(3)
    expect(pending[1].event).toMatchObject({
      entityId: 'project-1',
      operation: 'upsert',
      baseRevision: 1,
      revision: 2,
      record: { name: 'Updated project name' },
    })
    expect(pending[2].event).toMatchObject({
      entityId: 'project-1',
      operation: 'delete',
      baseRevision: 2,
      revision: 3,
    })
    await expect(store.getSyncRecordState('projects', 'project-1')).resolves.toMatchObject({
      revision: 3,
      deleted: true,
    })
    await store.close()
  })

  it('captures multi-collection transactions as one durable sync unit', async () => {
    const { store } = await createStore()
    await store.configureSyncIdentity({ hubId: 'hub-a', deviceId: 'device-a', actorId: 'owner-a', actorRole: 'Administrator' })
    await store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert({
        id: 'work-1',
        projectId: 'project-1',
        title: 'Sync transaction',
        type: 'Task',
        status: 'Not Started',
        owner: '',
        dueDate: '',
        priority: 'Medium',
        description: '',
        createdAt: '2026-12-24T10:00:00.000Z',
        updatedAt: '2026-12-24T10:00:00.000Z',
      })
    })

    const pending = await store.listPendingSyncEvents()
    expect(pending).toHaveLength(2)
    expect(pending.map(item => item.event.entity).sort()).toEqual(['projects', 'workItems'])
    await store.close()
  })

  it('applies incoming events once and records durable receipts', async () => {
    const { store } = await createStore()
    const incoming = event()
    await expect(store.applyIncomingSyncEvent(incoming, 'package-1')).resolves.toBe('applied')
    await expect(store.projects.getById('project-1')).resolves.toMatchObject({
      id: 'project-1',
      name: 'Project One',
    })
    await expect(store.applyIncomingSyncEvent(incoming, 'package-1')).resolves.toBe('duplicate')
    await expect(store.hasSyncReceipt('event-1')).resolves.toBe(true)
    await expect(store.listPendingSyncEvents()).resolves.toHaveLength(0)
    await store.close()
  })

  it('applies every event in a package atomically and rolls back the complete package on failure', async () => {
    const { store } = await createStore()
    await store.recordSyncReceipt({
      eventId: 'occupied-event', sourceDeviceId: 'device-a', sequence: 9,
      packageId: 'older-package', result: 'applied',
    })
    const first = event({ eventId: 'package-event-1', entityId: 'project-1', record: { id: 'project-1', name: 'Package project' } })
    const second = event({
      eventId: 'package-event-2', sourceDeviceId: 'device-a', sequence: 9,
      entity: 'workItems', entityId: 'work-1', record: { id: 'work-1', title: 'Package work item' },
    })
    await expect(store.applyIncomingSyncPackage([first, second], 'atomic-package')).rejects.toThrow('already been used')
    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await expect(store.hasSyncReceipt('package-event-1')).resolves.toBe(false)

    const validSecond = { ...second, sourceDeviceId: 'device-a', sequence: 2 }
    await expect(store.applyIncomingSyncPackage([first, validSecond], 'valid-package')).resolves.toEqual({
      applied: 2, conflict: 0, duplicate: 0,
    })
    await expect(store.projects.getById('project-1')).resolves.toMatchObject({ name: 'Package project' })
    await expect(store.workItems.getById('work-1')).resolves.toMatchObject({ title: 'Package work item' })
    await store.close()
  })

  it('applies incoming packages atomically and rolls back every event if a later event is rejected', async () => {
    const { store } = await createStore()
    await store.recordSyncReceipt({
      eventId: 'occupied-event', sourceDeviceId: 'device-a', sequence: 9,
      packageId: 'prior-package', result: 'applied',
    })
    const first = event({ eventId: 'batch-event-1' })
    const second = event({
      eventId: 'batch-event-2', sourceDeviceId: 'device-a', sequence: 9,
      entity: 'workItems', entityId: 'work-1', record: { id: 'work-1', title: 'Work' },
    })
    await expect(store.applyIncomingSyncPackage([first, second], 'batch-package')).rejects.toThrow('already been used')
    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await expect(store.hasSyncReceipt('batch-event-1')).resolves.toBe(false)

    const valid = { ...second, sourceDeviceId: 'device-a', sequence: 2 }
    await expect(store.applyIncomingSyncPackage([first, valid], 'valid-batch')).resolves.toEqual({
      applied: 2, conflict: 0, duplicate: 0,
    })
    await expect(store.projects.getById('project-1')).resolves.toMatchObject({ name: 'Project One' })
    await expect(store.workItems.getById('work-1')).resolves.toMatchObject({ title: 'Work' })
    await store.close()
  })

  it('does not re-snapshot all existing records when the active actor role changes', async () => {
    const { store } = await createStore()
    await store.configureSyncIdentity({ hubId:'hub-role',deviceId:'device-role',actorId:'user-role',actorRole:'Administrator' })
    await store.projects.insert({
      id:'role-project',name:'Role project',code:'ROLE-001',objective:'Role switch event context',
      sponsor:'',deliveryOwner:'Owner',methodology:'Hybrid',startDate:'2026-01-01',targetDate:'2026-12-31',
      priority:'High',status:'Active',health:'Not Assessed',createdAt:'2026-12-25T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z',
    })
    const before = await store.listPendingSyncEvents()
    await store.configureSyncIdentity({ hubId:'hub-role',deviceId:'device-role',actorId:'user-role',actorRole:'Project Manager' })
    const after = await store.listPendingSyncEvents()
    expect(after).toHaveLength(before.length)
    await store.projects.insert({
      id:'role-project-2',name:'Role project 2',code:'ROLE-002',objective:'Role switch context',
      sponsor:'',deliveryOwner:'Owner',methodology:'Hybrid',startDate:'2026-01-01',targetDate:'2026-12-31',
      priority:'High',status:'Active',health:'Not Assessed',createdAt:'2026-12-25T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z',
    })
    const pending = await store.listPendingSyncEvents()
    expect(pending.some(item => item.event.entityId === 'role-project-2' && item.event.actorRole === 'Project Manager')).toBe(true)
    await store.close()
  })

  it('publishes an accepted conflict resolution as a new outgoing revision', async () => {
    const { store } = await createStore()
    await store.configureSyncIdentity({hubId:'hub-conflict',deviceId:'device-local',actorId:'local-user',actorRole:'Administrator'})
    const local = {id:'conflict-project',name:'Local project',code:'CONFLICT-1',objective:'local',
      sponsor:'',deliveryOwner:'Owner',methodology:'Hybrid',startDate:'2026-01-01',targetDate:'2026-12-31',
      priority:'High',status:'Active',health:'Not Assessed',createdAt:'2026-12-25T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z'}
    await store.projects.insert(local)
    const before = await store.listPendingSyncEvents()
    const incoming = event({
      eventId:'incoming-conflict-event',sourceDeviceId:'remote-device',sequence:1,
      entity:'projects',entityId:local.id,projectId:local.id,operation:'upsert',
      baseRevision:0,revision:1,record:{...local,name:'Remote resolution',objective:'remote'},
    })
    await expect(store.applyIncomingSyncEvent(incoming,'conflict-package')).resolves.toBe('conflict')
    const conflicts = await store.listOpenSyncConflicts()
    expect(conflicts).toHaveLength(1)
    await store.resolveSyncConflict(conflicts[0].conflictId,'accept-incoming')
    const after = await store.listPendingSyncEvents()
    expect(after.length).toBeGreaterThan(before.length)
    expect(after.some(item=>item.event.entityId===local.id && item.event.record?.name==='Remote resolution')).toBe(true)
    await store.close()
  })

  it('turns revision mismatches into conflicts without overwriting local data', async () => {
    const { store } = await createStore()
    await store.projects.insert(sampleProject())
    await store.configureSyncIdentity({ hubId: 'hub-a', deviceId: 'device-a', actorId: 'owner-a', actorRole: 'Administrator' })

    const incoming = event({
      eventId: 'remote-event',
      sourceDeviceId: 'device-b',
      sequence: 1,
      baseRevision: 0,
      revision: 1,
      record: { id: 'project-1', name: 'Remote version' },
    })
    await expect(store.applyIncomingSyncEvent(incoming, 'remote-package')).resolves.toBe('conflict')
    await expect(store.projects.getById('project-1')).resolves.toMatchObject({
      name: 'ProjectFlow sync test',
    })
    await expect(store.listOpenSyncConflicts()).resolves.toMatchObject([
      {
        eventId: 'remote-event',
        localRevision: 1,
        incomingBaseRevision: 0,
        incomingRevision: 1,
        incomingPayload: { name: 'Remote version' },
      },
    ])
    await expect(store.hasSyncReceipt('remote-event')).resolves.toBe(true)
    await store.close()
  })

  it('migrates a schema version 1 database without changing business rows', async () => {
    const databasePath = join(temporaryDirectory, 'legacy', 'projectflow.sqlite')
    await mkdir(join(temporaryDirectory, 'legacy'), { recursive: true })
    const SQL = await initSqlJs()
    const legacy = new SQL.Database()
    legacy.run('PRAGMA application_id = 0x50464c57')
    legacy.run('PRAGMA user_version = 1')
    legacy.run(
      'CREATE TABLE projectflow_entities ('
      + 'collection TEXT NOT NULL, id TEXT NOT NULL, payload_json TEXT NOT NULL, '
      + 'PRIMARY KEY (collection, id)) WITHOUT ROWID',
    )
    legacy.run(
      'CREATE TABLE projectflow_metadata ('
      + 'metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL) WITHOUT ROWID',
    )
    legacy.run(
      'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?)',
      ['projects', 'legacy-project', JSON.stringify(sampleProject('legacy-project'))],
    )
    const bytes = legacy.export()
    legacy.close()
    await writeFile(databasePath, bytes)

    const migrated = await SqliteProjectFlowStore.open({ databasePath })
    await expect(migrated.projects.getById('legacy-project')).resolves.toMatchObject({
      id: 'legacy-project',
      name: 'ProjectFlow sync test',
    })
    await expect(migrated.verifyIntegrity()).resolves.toEqual(['ok'])
    await expect(migrated.listPendingSyncEvents()).resolves.toHaveLength(0)
    await migrated.close()
  })

})
