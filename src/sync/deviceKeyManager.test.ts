import { randomUUID, webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  deriveProjectFlowHubEncryptionKey,
  ProjectFlowDeviceKeyManager,
} from './deviceKeyVault'
import type { ProjectFlowSyncStore, ProjectFlowLocalDeviceKeyRecord } from '../data/storageContracts'

const cryptoProvider = {
  subtle: webcrypto.subtle,
  getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
  randomUUID: () => randomUUID(),
} as unknown as Crypto

function createMemoryStore() {
  let record: ProjectFlowLocalDeviceKeyRecord | undefined
  const store = {
    async getLocalDeviceKeyRecord(hubId: string) {
      return record?.hubId === hubId ? record : undefined
    },
    async upsertLocalDeviceKeyRecord(value: ProjectFlowLocalDeviceKeyRecord) {
      record = { ...value }
    },
  } as unknown as ProjectFlowSyncStore
  return { store, getRecord: () => record }
}

describe('ProjectFlow device key manager', () => {
  it('persists a stable signing identity with a non-extractable private key', async () => {
    const { store, getRecord } = createMemoryStore()
    const manager = new ProjectFlowDeviceKeyManager(cryptoProvider)
    const secret = 'a-strong-local-device-key-unlock-secret'
    const first = await manager.getOrCreateIdentity(store, 'hub-a', 'Work Laptop', secret)
    const reopened = await manager.getOrCreateIdentity(store, 'hub-a', 'Work Laptop', secret)
    expect(reopened.deviceId).toBe(first.deviceId)
    expect(reopened.signerKeyId).toBe(first.signerKeyId)
    expect(reopened.signingPrivateKey.extractable).toBe(false)
    expect(reopened.signingPrivateKey.usages).toContain('sign')
    expect(reopened.signingPublicKeySpkiBase64.length).toBeGreaterThan(80)
    expect(getRecord()?.encryptedPrivateKeyBase64).toBeTruthy()
    expect(JSON.stringify(getRecord())).not.toContain(secret)
  })

  it('renames a device without rotating its signing identity', async () => {
    const { store } = createMemoryStore()
    const manager = new ProjectFlowDeviceKeyManager(cryptoProvider)
    const secret = 'a-strong-local-device-key-unlock-secret'
    const first = await manager.getOrCreateIdentity(store, 'hub-a', 'Laptop', secret)
    const renamed = await manager.getOrCreateIdentity(store, 'hub-a', 'Work Laptop', secret)
    expect(renamed.deviceId).toBe(first.deviceId)
    expect(renamed.signerKeyId).toBe(first.signerKeyId)
    expect(renamed.deviceName).toBe('Work Laptop')
  })

  it('derives hub encryption keys consistently and isolates different hubs', async () => {
    const secret = 'a-long-random-shared-secret-used-only-for-sync'
    const a = await deriveProjectFlowHubEncryptionKey('hub-a', secret, { cryptoProvider })
    const b = await deriveProjectFlowHubEncryptionKey('hub-a', secret, { cryptoProvider })
    const c = await deriveProjectFlowHubEncryptionKey('hub-b', secret, { cryptoProvider })
    const iv = cryptoProvider.getRandomValues(new Uint8Array(12))
    const message = new TextEncoder().encode('projectflow-sync-key-check')
    const encrypted = await cryptoProvider.subtle.encrypt({ name: 'AES-GCM', iv }, a, message)
    await expect(cryptoProvider.subtle.decrypt({ name: 'AES-GCM', iv }, b, encrypted)).resolves.toBeInstanceOf(ArrayBuffer)
    await expect(cryptoProvider.subtle.decrypt({ name: 'AES-GCM', iv }, c, encrypted)).rejects.toBeDefined()
  })

  it('rejects weak secrets and invalid derivation work factors', async () => {
    await expect(deriveProjectFlowHubEncryptionKey('hub', 'short', { cryptoProvider })).rejects.toThrow('24 and 256')
    await expect(deriveProjectFlowHubEncryptionKey('hub', 'a-secure-shared-secret-used-for-test', { iterations: 1000, cryptoProvider })).rejects.toThrow('work factor')
  })
})
