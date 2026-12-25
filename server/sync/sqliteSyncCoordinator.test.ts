import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { NodeDirectoryProjectFlowSyncHub } from './nodeDirectorySyncHub'
import { SqliteSyncCoordinator } from '../../src/sync/sqliteSyncCoordinator'

let temporaryDirectory = ''
const now = '2026-12-25T00:00:00.000Z'

function base64(value: ArrayBuffer): string {
  return Buffer.from(value).toString('base64')
}

describe('Node SQLite multi-device sync integration', () => {
  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'projectflow-node-sync-'))
  })
  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('syncs business records between independent local SQLite files through a shared folder hub', async () => {
    const hub = await NodeDirectoryProjectFlowSyncHub.open(join(temporaryDirectory, 'sharepoint-hub'), 'local-sync-hub')
    const storeA = await SqliteProjectFlowStore.open({ databasePath: join(temporaryDirectory, 'device-a.sqlite') })
    const storeB = await SqliteProjectFlowStore.open({ databasePath: join(temporaryDirectory, 'device-b.sqlite') })
    const signerA = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const signerB = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const encryptionKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
    const publicA = base64(await crypto.subtle.exportKey('spki', signerA.publicKey))
    const publicB = base64(await crypto.subtle.exportKey('spki', signerB.publicKey))
    const trustedA = await crypto.subtle.importKey('spki', Buffer.from(publicA, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const trustedB = await crypto.subtle.importKey('spki', Buffer.from(publicB, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])

    await storeA.configureSyncIdentity({ hubId: 'local-sync-hub', deviceId: 'local-device-a', actorId: 'user-a', actorRole: 'Administrator' })
    await storeB.configureSyncIdentity({ hubId: 'local-sync-hub', deviceId: 'local-device-b', actorId: 'user-b', actorRole: 'Administrator' })
    await storeA.registerSyncDevice({ deviceId: 'local-device-b', deviceName: 'Local Device B', signerKeyId: 'key-b', signingPublicKeySpkiBase64: publicB, trustedAtUtc: now })
    await storeB.registerSyncDevice({ deviceId: 'local-device-a', deviceName: 'Local Device A', signerKeyId: 'key-a', signingPublicKeySpkiBase64: publicA, trustedAtUtc: now })

    const project = {
      id: 'node-shared-project', name: 'Local SQLite sync project', code: 'NODE-SYNC-01',
      objective: 'Verify local Node SQLite multi-device sync', sponsor: '', deliveryOwner: 'Owner',
      methodology: 'Hybrid' as const, startDate: '2026-01-01', targetDate: '2026-12-31',
      priority: 'High' as const, status: 'Active' as const, health: 'Not Assessed' as const,
      createdAt: now, updatedAt: now,
    }
    await storeA.projects.insert(project)

    const coordinatorA = new SqliteSyncCoordinator({
      store: storeA, hub, encryptionKey, encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signerA.privateKey, signerKeyId: 'key-a',
      trustedSigningKeys: new Map([['key-b', trustedB]]),
      authorizeIncomingEvent: async event => event.actorId === 'user-b',
      now: () => now,
    })
    const coordinatorB = new SqliteSyncCoordinator({
      store: storeB, hub, encryptionKey, encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signerB.privateKey, signerKeyId: 'key-b',
      trustedSigningKeys: new Map([['key-a', trustedA]]),
      authorizeIncomingEvent: async event => event.actorId === 'user-a',
      now: () => now,
    })

    try {
      const published = await coordinatorA.run('manual')
      expect(published.outgoingPackagesPublished).toBe(1)
      const received = await coordinatorB.run('manual')
      expect(received.eventsApplied).toBe(1)
      await expect(storeB.projects.getById(project.id)).resolves.toEqual(project)
      await coordinatorA.run('manual')
      await expect(storeA.listPendingSyncEvents()).resolves.toHaveLength(0)
      expect((await hub.listAcknowledgements()).length).toBe(1)
    } finally {
      await storeA.close()
      await storeB.close()
    }
  })
})
