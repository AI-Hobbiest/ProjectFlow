import type { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { randomUUID, webcrypto } from 'node:crypto'
import { NodeDirectoryProjectFlowSyncHub } from './nodeDirectorySyncHub'
import { ProjectFlowDeviceKeyManager, deriveProjectFlowHubEncryptionKey, deriveProjectFlowHubEncryptionKeyId, type ProjectFlowDeviceIdentity } from '../../src/sync/deviceKeyVault'
import { exportProjectFlowDeviceInvitation, trustProjectFlowDevice } from '../../src/sync/deviceTrust'
import { SqliteSyncCoordinator } from '../../src/sync/sqliteSyncCoordinator'
import { createProjectFlowSyncAuthorizer } from '../../src/sync/projectFlowSyncAuthorization'
import type { UserRole } from '../../src/domain/accessControl'

const nodeCrypto = {
  subtle: webcrypto.subtle,
  getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
  randomUUID: () => randomUUID(),
} as unknown as Crypto

export interface NodeProjectFlowSyncConfig {
  hubId: string
  hubFolderPath: string
  sharedSecret: string
  deviceKeySecret: string
  deviceName: string
  actorId: string
  actorRole: UserRole
  intervalMs?: number
  onError?: (error: Error) => void
  onCycle?: (result: Awaited<ReturnType<SqliteSyncCoordinator['run']>>) => void
}

/**
 * Local work-laptop scheduler. Runs in the Node local runtime, not the UI tab,
 * so a two-minute sync cycle continues while the browser window is closed.
 * It uses the same SQLite file and the same immutable folder hub protocol as
 * the GitHub-hosted browser installation.
 */
export class NodeProjectFlowSyncService {
  private timer?: ReturnType<typeof setInterval>
  private coordinator?: SqliteSyncCoordinator
  private running?: Promise<void>
  private stopped = true
  private currentConfig?: NodeProjectFlowSyncConfig
  private currentIdentity?: ProjectFlowDeviceIdentity

  constructor(private readonly store: SqliteProjectFlowStore) {}

  get isConfigured(): boolean {
    return !this.stopped && this.coordinator !== undefined
  }

  async configure(config: NodeProjectFlowSyncConfig): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    await this.running?.catch(() => undefined)
    this.coordinator = undefined
    this.currentConfig = { ...config, onError: undefined, onCycle: undefined }
    const hub = await NodeDirectoryProjectFlowSyncHub.open(config.hubFolderPath, config.hubId)
    const keyManager = new ProjectFlowDeviceKeyManager(nodeCrypto)
    const identity = await keyManager.getOrCreateIdentity(
      this.store,
      config.hubId,
      config.deviceName,
      config.deviceKeySecret,
    )
    this.currentIdentity = identity
    await this.store.configureSyncIdentity({
      hubId: config.hubId,
      deviceId: identity.deviceId,
      actorId: config.actorId,
      actorRole: config.actorRole,
      deviceName: identity.deviceName,
    })
    const encryptionKey = await deriveProjectFlowHubEncryptionKey(config.hubId, config.sharedSecret, { cryptoProvider: nodeCrypto })
    const encryptionKeyId = await deriveProjectFlowHubEncryptionKeyId(config.hubId, config.sharedSecret, nodeCrypto)
    const previousKeyId = await this.store.getSyncMetadata<string>('sync:encryption-key-id')
    if (previousKeyId && previousKeyId !== encryptionKeyId) throw new Error('This hub already has packages encrypted with another key. Do not change its secret in place; hub-key rotation must use a new hub ID and empty sync folder.')
    await this.store.setSyncMetadata('sync:encryption-key-id', encryptionKeyId)
    const devices = await this.store.listTrustedSyncDevices()
    const trustedSigningKeys = new Map<string, CryptoKey>()
    for (const device of devices) {
      const keyBytes = Buffer.from(device.signingPublicKeySpkiBase64, 'base64')
      const key = await nodeCrypto.subtle.importKey(
        'spki',
        keyBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      )
      trustedSigningKeys.set(device.signerKeyId, key)
    }
    this.coordinator = new SqliteSyncCoordinator({
      store: this.store,
      hub,
      encryptionKey,
      encryptionKeyId,
      signingPrivateKey: identity.signingPrivateKey,
      signerKeyId: identity.signerKeyId,
      trustedSigningKeys,
      authorizeIncomingEvent: createProjectFlowSyncAuthorizer(this.store),
      cryptoProvider: nodeCrypto,
    })
    this.stopped = false
    const interval = config.intervalMs ?? 120_000
    if (!Number.isSafeInteger(interval) || interval < 30_000 || interval > 3_600_000) {
      throw new Error('The local sync interval must be between 30 seconds and one hour.')
    }
    this.timer = setInterval(() => {
      void this.run('interval', config)
    }, interval)
    // Do not block local application startup on the first network/file sync.
    void this.run('interval', config)
  }

  exportInvitation(): ReturnType<typeof exportProjectFlowDeviceInvitation> {
    if (!this.currentIdentity || !this.currentConfig) throw new Error('Configure the local sync hub before exporting a device invitation.')
    return exportProjectFlowDeviceInvitation(this.currentIdentity, this.currentConfig.hubId)
  }

  async trustDevice(invitation: unknown): Promise<void> {
    const config = this.currentConfig
    if (!config) throw new Error('Configure the local sync hub before trusting another device.')
    await trustProjectFlowDevice(invitation, config.hubId, this.store, nodeCrypto)
    // Rebuild the coordinator so its trusted signing-key set includes this device.
    await this.configure(config)
  }

  async setActorContext(actorId: string, actorRole: UserRole): Promise<void> {
    if (!actorId.trim()) throw new Error('A signed-in ProjectFlow user is required for sync.')
    const identity = await this.store.getSyncIdentity()
    if (!identity) throw new Error('Configure the local ProjectFlow sync hub before changing its actor context.')
    await this.store.configureSyncIdentity({
      hubId: identity.hubId,
      deviceId: identity.deviceId,
      deviceName: identity.deviceName,
      actorId,
      actorRole,
    })
  }

  async runNow(): Promise<void> {
    await this.run('manual')
  }

  private async run(trigger: 'manual' | 'interval', config?: NodeProjectFlowSyncConfig): Promise<void> {
    if (this.stopped || !this.coordinator) return
    if (this.running) return this.running
    this.running = (async () => {
      try {
        const result = await this.coordinator!.run(trigger)
        config?.onCycle?.(result)
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error('ProjectFlow local synchronisation failed.')
        config?.onError?.(error)
        if (trigger === 'manual') throw error
      }
    })()
    try { await this.running } finally { this.running = undefined }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    await this.running?.catch(() => undefined)
    this.coordinator = undefined
    this.currentIdentity = undefined
  }
}
