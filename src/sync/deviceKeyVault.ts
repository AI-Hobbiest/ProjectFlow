export interface ProjectFlowDeviceIdentity {
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPrivateKey: CryptoKey
  signingPublicKeySpkiBase64: string
  createdAtUtc: string
}

export interface DeviceKeyRecordStorage {
  get(deviceId: string): Promise<ProjectFlowDeviceIdentity | undefined>
  put(deviceId: string, identity: ProjectFlowDeviceIdentity): Promise<void>
  getCurrent(): Promise<ProjectFlowDeviceIdentity | undefined>
  setCurrent(deviceId: string): Promise<void>
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function requireCrypto(provider: Crypto): void {
  if (!provider?.subtle || !provider.randomUUID) throw new Error('A secure browser Web Crypto provider is required.')
}

/**
 * IndexedDB is used only as a structured-clone vault for non-extractable
 * browser CryptoKey objects and a current-device pointer. ProjectFlow business
 * records, account profiles and credentials are never stored here.
 */
export class IndexedDbDeviceKeyRecordStorage implements DeviceKeyRecordStorage {
  private databasePromise?: Promise<IDBDatabase>

  constructor(private readonly databaseName = 'projectflow-device-key-vault') {}

  private open(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(this.databaseName, 1)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('device-identities')) {
            db.createObjectStore('device-identities', { keyPath: 'deviceId' })
          }
          if (!db.objectStoreNames.contains('vault-meta')) {
            db.createObjectStore('vault-meta', { keyPath: 'key' })
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('Unable to open the local ProjectFlow device-key vault.'))
        request.onblocked = () => reject(new Error('The ProjectFlow device-key vault is blocked by another browser tab.'))
      })
    }
    return this.databasePromise
  }

  async get(deviceId: string): Promise<ProjectFlowDeviceIdentity | undefined> {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('device-identities', 'readonly')
      const request = tx.objectStore('device-identities').get(deviceId)
      request.onsuccess = () => resolve(request.result as ProjectFlowDeviceIdentity | undefined)
      request.onerror = () => reject(request.error ?? new Error('Unable to read the local device identity.'))
    })
  }

  async put(deviceId: string, identity: ProjectFlowDeviceIdentity): Promise<void> {
    if (deviceId !== identity.deviceId) throw new Error('A device identity must be stored under its own device ID.')
    const db = await this.open()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('device-identities', 'readwrite')
      tx.objectStore('device-identities').put(identity)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Unable to persist the local device identity.'))
      tx.onabort = () => reject(tx.error ?? new Error('The device identity write was aborted.'))
    })
  }

  async getCurrent(): Promise<ProjectFlowDeviceIdentity | undefined> {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['vault-meta', 'device-identities'], 'readonly')
      const metaRequest = tx.objectStore('vault-meta').get('current-device')
      metaRequest.onsuccess = () => {
        const pointer = metaRequest.result as { key: string; deviceId: string } | undefined
        if (!pointer?.deviceId) { resolve(undefined); return }
        const identityRequest = tx.objectStore('device-identities').get(pointer.deviceId)
        identityRequest.onsuccess = () => resolve(identityRequest.result as ProjectFlowDeviceIdentity | undefined)
        identityRequest.onerror = () => reject(identityRequest.error ?? new Error('Unable to load the selected device identity.'))
      }
      metaRequest.onerror = () => reject(metaRequest.error ?? new Error('Unable to load device-vault metadata.'))
      tx.onabort = () => reject(tx.error ?? new Error('Unable to load the selected device identity.'))
    })
  }

  async setCurrent(deviceId: string): Promise<void> {
    const db = await this.open()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['vault-meta', 'device-identities'], 'readwrite')
      const identityRequest = tx.objectStore('device-identities').get(deviceId)
      identityRequest.onsuccess = () => {
        if (!identityRequest.result) {
          tx.abort()
          reject(new Error('The selected ProjectFlow device identity does not exist.'))
          return
        }
        tx.objectStore('vault-meta').put({ key: 'current-device', deviceId })
      }
      identityRequest.onerror = () => reject(identityRequest.error ?? new Error('Unable to validate the selected device identity.'))
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('Unable to persist the selected device identity.'))
      tx.onabort = () => reject(tx.error ?? new Error('The selected device identity update was aborted.'))
    })
  }
}

export class ProjectFlowDeviceKeyManager {
  constructor(
    private readonly storage: DeviceKeyRecordStorage = new IndexedDbDeviceKeyRecordStorage(),
    private readonly cryptoProvider: Crypto = globalThis.crypto,
  ) {
    requireCrypto(cryptoProvider)
  }

  async getOrCreateIdentity(deviceName: string): Promise<ProjectFlowDeviceIdentity> {
    const requestedName = deviceName.trim()
    if (!requestedName || requestedName.length > 100) throw new Error('Enter a device name between 1 and 100 characters.')
    const existing = await this.storage.getCurrent()
    if (existing) {
      if (existing.deviceName === requestedName) return existing
      const renamed = { ...existing, deviceName: requestedName }
      await this.storage.put(existing.deviceId, renamed)
      return renamed
    }

    const generated = await this.cryptoProvider.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    ) as CryptoKeyPair
    const privatePkcs8 = await this.cryptoProvider.subtle.exportKey('pkcs8', generated.privateKey)
    const signingPrivateKey = await this.cryptoProvider.subtle.importKey(
      'pkcs8',
      privatePkcs8,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    const publicSpki = await this.cryptoProvider.subtle.exportKey('spki', generated.publicKey)
    const deviceId = this.cryptoProvider.randomUUID()
    const identity: ProjectFlowDeviceIdentity = {
      deviceId,
      deviceName: requestedName,
      signerKeyId: deviceId + '-signing-v1',
      signingPrivateKey,
      signingPublicKeySpkiBase64: toBase64(new Uint8Array(publicSpki)),
      createdAtUtc: new Date().toISOString(),
    }
    await this.storage.put(deviceId, identity)
    await this.storage.setCurrent(deviceId)
    return identity
  }
}

/**
 * Derives a shared AES-GCM key from a sync secret exchanged separately by an
 * authorised administrator. The secret itself is not persisted or published
 * to the sync folder. Every installation derives the same key independently.
 */
export async function deriveProjectFlowHubEncryptionKey(
  hubId: string,
  syncSecret: string,
  options: { iterations?: number; cryptoProvider?: Crypto } = {},
): Promise<CryptoKey> {
  const provider = options.cryptoProvider ?? globalThis.crypto
  requireCrypto(provider)
  if (!hubId.trim() || hubId.length > 100) throw new Error('A valid ProjectFlow hub ID is required.')
  if (typeof syncSecret !== 'string' || syncSecret.length < 24 || syncSecret.length > 256) {
    throw new Error('The ProjectFlow sync secret must contain between 24 and 256 characters.')
  }
  const iterations = options.iterations ?? 600_000
  if (!Number.isSafeInteger(iterations) || iterations < 300_000 || iterations > 2_000_000) {
    throw new Error('The sync-secret derivation work factor is outside the supported range.')
  }
  const material = await provider.subtle.importKey(
    'raw',
    new TextEncoder().encode(syncSecret),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return provider.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('projectflow-sync-key-v1:' + hubId),
      iterations,
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
