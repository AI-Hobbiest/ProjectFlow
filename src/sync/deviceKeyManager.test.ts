import { describe, expect, it } from 'vitest'
import {
  deriveProjectFlowHubEncryptionKey,
  ProjectFlowDeviceKeyManager,
  type DeviceKeyRecordStorage,
  type ProjectFlowDeviceIdentity,
} from './deviceKeyManager'

class MemoryDeviceVault implements DeviceKeyRecordStorage {
  private records = new Map<string, ProjectFlowDeviceIdentity>()
  private currentId?: string
  async get(key: string) { return this.records.get(key) }
  async put(key: string, value: ProjectFlowDeviceIdentity) {
    if (key !== value.deviceId) throw new Error('wrong device key')
    this.records.set(key, value)
  }
  async getCurrent() { return this.currentId ? this.records.get(this.currentId) : undefined }
  async setCurrent(deviceId: string) {
    if (!this.records.has(deviceId)) throw new Error('missing device')
    this.currentId = deviceId
  }
}

describe('ProjectFlow device key manager', () => {
  it('creates one stable per-installation signing identity with a non-extractable private key', async () => {
    const vault = new MemoryDeviceVault()
    const manager = new ProjectFlowDeviceKeyManager(vault)
    const first = await manager.getOrCreateIdentity('Work Laptop')
    const reopened = await manager.getOrCreateIdentity('Work Laptop')
    expect(reopened.deviceId).toBe(first.deviceId)
    expect(reopened.signerKeyId).toBe(first.signerKeyId)
    expect(reopened.signingPrivateKey.extractable).toBe(false)
    expect(reopened.signingPrivateKey.usages).toContain('sign')
    expect(reopened.signingPublicKeySpkiBase64.length).toBeGreaterThan(80)
  })

  it('allows a user to rename the device without rotating its signing key', async () => {
    const vault = new MemoryDeviceVault()
    const manager = new ProjectFlowDeviceKeyManager(vault)
    const first = await manager.getOrCreateIdentity('Laptop')
    const renamed = await manager.getOrCreateIdentity('Work Laptop')
    expect(renamed.deviceId).toBe(first.deviceId)
    expect(renamed.signerKeyId).toBe(first.signerKeyId)
    expect(renamed.deviceName).toBe('Work Laptop')
  })

  it('derives the same AES-GCM hub key from the same hub secret but isolates different hubs', async () => {
    const secret = 'a-long-random-shared-secret-used-only-for-sync'
    const a = await deriveProjectFlowHubEncryptionKey('hub-a', secret)
    const b = await deriveProjectFlowHubEncryptionKey('hub-a', secret)
    const c = await deriveProjectFlowHubEncryptionKey('hub-b', secret)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const message = new TextEncoder().encode('projectflow-sync-key-check')
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, a, message)
    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv }, b, encrypted)).resolves.toBeInstanceOf(ArrayBuffer)
    await expect(crypto.subtle.decrypt({ name: 'AES-GCM', iv }, c, encrypted)).rejects.toBeDefined()
  })

  it('rejects weak secrets and invalid KDF work factors', async () => {
    await expect(deriveProjectFlowHubEncryptionKey('hub', 'short')).rejects.toThrow('24 and 256')
    await expect(deriveProjectFlowHubEncryptionKey('hub', 'a-secure-shared-sync-secret-please', { iterations: 1000 })).rejects.toThrow('work factor')
  })
})
