export interface ProjectFlowDeviceIdentity {
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPrivateKey: CryptoKey
  signingPublicKeySpkiBase64: string
  createdAtUtc: string
}

export interface DeviceKeyRecordStorage {
  get(key: string): Promise<ProjectFlowDeviceIdentity | undefined>
  put(key: string, value: ProjectFlowDeviceIdentity): Promise<void>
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

/** IndexedDB is used only as an opaque browser CryptoKey vault, never for ProjectFlow business data. */
export class IndexedDbDeviceKeyRecordStorage implements DeviceKeyRecordStorage {
  private databasePromise?: Promise<IDBDatabase>

  constructor(private readonly databaseName = 'projectflow-device-key-vault') {}

  private open(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(this.databaseName, 1)
        request.onupgradeneeded = () => {
          const database = request.result
          if (!database.objectStoreNames.contains('device-identities')) {
            database.createObjectStore('device-identities', { keyPath: 'deviceId' })
          }
          if (!database.objectStoreNames.contains('vault-meta')) {
            database.createObjectStore('vault-meta', { keyPath: 'key' })
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('Unable to open the browser device key vault.'))
        request.onblocked = () => reject(new Error('The ProjectFlow device key vault is blocked by another browser tab.'))
      })
    }
    return this.databasePromise
  }

  async get(key: string): Promise<ProjectFlowDeviceIdentity | undefined> {
    const database = await this.open()
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('device-identities', 'readonly')
      const request = transaction.objectStore('device-identities').get(key)
      request.onsuccess = () => resolve(request.result as ProjectFlowDeviceIdentity | undefined)
      request.onerror = () => reject(request.error ?? new Error('Unable to read the local device identity.'))
    })
  }

  async put(key: string, value: ProjectFlowDeviceIdentity): Promise<void> {
    if (key !== value.deviceId) throw new Error('Device key records must be stored under their device ID.')
    const database = await this.open()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('device-identities', 'readwrite')
      transaction.objectStore('device-identities').put(value)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to persist the local device identity.'))
      transaction.onabort = () => reject(transaction.error ?? new Error('The local device identity write was aborted.'))
    })
  }
  async getCurrent(): Promise<ProjectFlowDeviceIdentity | undefined> {
    const database = await this.open()
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(['vault-meta', 'device-identities'], 'readonly')
      const metaRequest = transaction.objectStore('vault-meta').get('current-device')
      metaRequest.onsuccess = () => {
        const deviceId = (metaRequest.result as { key: string; deviceId: string } | undefined)?.deviceId
        if (!deviceId) { resolve(undefined); return }
        const identityRequest = transaction.objectStore('device-identities').get(deviceId)
        identityRequest.onsuccess = () => resolve(identityRequest.result as ProjectFlowDeviceIdentity | undefined)
        identityRequest.onerror = () => reject(identityRequest.error ?? new Error('Unable to read the current device identity.'))
      }
      metaRequest.onerror = () => reject(metaRequest.error ?? new Error('Unable to read the device vault metadata.'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Unable to read the current device identity.'))
    })
  }

  async setCurrent(deviceId: string): Promise<void> {
    const database = await this.open()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(['vault-meta', 'device-identities'], 'readwrite')
      const identityRequest = transaction.objectStore('device-identities').get(deviceId)
      identityRequest.onsuccess = () => {
        if (!identityRequest.result) { transaction.abort(); reject(new Error('The selected device identity does not exist in the key vault.')); return }
        transaction.objectStore('vault-meta').put({ key: 'current-device', deviceId })
      }
      identityRequest.onerror = () => reject(identityRequest.error ?? new Error('Unable to validate the current device identity.'))
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to persist the current device identity.'))
      transaction.onabort = () => reject(transaction.error ?? new Error('The current device identity update was aborted.'))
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
    const all = await this.storage.getCurrent()
    if (all) {
      if (all.deviceName !== requestedName) {
        const renamed = { ...all, deviceName: requestedName }
        await this.storage.put(all.deviceId, renamed)
        return renamed
      }
      return all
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
    // Store the non-extractable private CryptoKey object, not its PKCS#8 bytes.
    await this.storage.put(deviceId, identity)
    await this.storage.setCurrent(deviceId)
    return identity
  }
}

/**
 * Derive the shared per-hub AES-GCM key from a sync secret transferred
 * separately by an administrator. The secret is never persisted or placed in
 * sync packages. Each device independently derives the same key.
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
  const salt = new TextEncoder().encode('projectflow-sync-key-v1:' + hubId)
  const material = await provider.subtle.importKey(
    'raw',
    new TextEncoder().encode(syncSecret),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return provider.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}
