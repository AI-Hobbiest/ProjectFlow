import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    actorId: 'user-a',
    occurredAtUtc: '2026-12-24T10:00:00.000Z',
    entity: 'projects',
    entityId: 'project-1',
    operation: 'upsert',
    baseRevision: 0,
    revision: 1,
    record: { id: 'project-1', name: 'Project One' },
    ...overrides,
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
})
