import type { ProjectFlowSyncStore, ProjectFlowLocalDeviceKeyRecord } from '../data/storageContracts'

export interface ProjectFlowDeviceIdentity {
  hubId: string
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPrivateKey: CryptoKey
  signingPublicKeySpkiBase64: string
  createdAtUtc: string
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0))
}
function requireCrypto(provider: Crypto): void {
  if (!provider?.subtle || !provider.randomUUID) throw new Error('Secure Web Crypto is required for ProjectFlow device keys.')
}
function additionalData(hubId: string, deviceId: string, signerKeyId: string): Uint8Array {
  return new TextEncoder().encode('projectflow-device-key-v1:' + hubId + ':' + deviceId + ':' + signerKeyId)
}

export class ProjectFlowDeviceKeyManager {
  constructor(private readonly cryptoProvider: Crypto = globalThis.crypto) {
    requireCrypto(cryptoProvider)
  }

  private async wrappingKey(_hubId: string, secret: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
    const material = await this.cryptoProvider.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveKey'])
    return this.cryptoProvider.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt','decrypt'],
    )
  }

  async getOrCreateIdentity(
    store: ProjectFlowSyncStore,
    hubId: string,
    deviceName: string,
    localKeySecret: string,
  ): Promise<ProjectFlowDeviceIdentity> {
    if (!hubId.trim() || hubId.length > 100) throw new Error('A valid ProjectFlow sync hub ID is required.')
    const name = deviceName.trim()
    if (!name || name.length > 100) throw new Error('Enter a device name between 1 and 100 characters.')
    if (typeof localKeySecret !== 'string' || localKeySecret.length < 24 || localKeySecret.length > 256) {
      throw new Error('The device-key unlock secret must contain between 24 and 256 characters.')
    }
    const existing = await store.getLocalDeviceKeyRecord(hubId)
    if (existing) {
      const salt = fromBase64(existing.wrappingSaltBase64)
      const iv = fromBase64(existing.wrappingIvBase64)
      const key = await this.wrappingKey(hubId, localKeySecret, salt, existing.wrappingIterations)
      let privateBytes: ArrayBuffer
      try {
        privateBytes = await this.cryptoProvider.subtle.decrypt(
          { name:'AES-GCM', iv, additionalData:additionalData(hubId,existing.deviceId,existing.signerKeyId) },
          key,
          fromBase64(existing.encryptedPrivateKeyBase64),
        )
      } catch {
        throw new Error('The device-key unlock secret is incorrect or the local signing key record is damaged.')
      }
      const signingPrivateKey = await this.cryptoProvider.subtle.importKey(
        'pkcs8', privateBytes, { name:'ECDSA', namedCurve:'P-256' }, false, ['sign'],
      )
      if (name !== existing.deviceName) {
        await store.upsertLocalDeviceKeyRecord({ ...existing, deviceName:name, updatedAtUtc:new Date().toISOString() })
      }
      return {
        hubId, deviceId:existing.deviceId, deviceName:name, signerKeyId:existing.signerKeyId,
        signingPrivateKey, signingPublicKeySpkiBase64:existing.signingPublicKeySpkiBase64,
        createdAtUtc:existing.createdAtUtc,
      }
    }

    const pair = await this.cryptoProvider.subtle.generateKey(
      { name:'ECDSA', namedCurve:'P-256' }, true, ['sign','verify'],
    ) as CryptoKeyPair
    const privateBytes = await this.cryptoProvider.subtle.exportKey('pkcs8',pair.privateKey)
    const publicBytes = await this.cryptoProvider.subtle.exportKey('spki',pair.publicKey)
    const deviceId = this.cryptoProvider.randomUUID()
    const signerKeyId = deviceId + '-signing-v1'
    const salt = this.cryptoProvider.getRandomValues(new Uint8Array(16))
    const iv = this.cryptoProvider.getRandomValues(new Uint8Array(12))
    const iterations = 600_000
    const key = await this.wrappingKey(hubId,localKeySecret,salt,iterations)
    const encrypted = await this.cryptoProvider.subtle.encrypt(
      { name:'AES-GCM',iv,additionalData:additionalData(hubId,deviceId,signerKeyId) },
      key,
      privateBytes,
    )
    const createdAtUtc = new Date().toISOString()
    const record: ProjectFlowLocalDeviceKeyRecord = {
      hubId,deviceId,deviceName:name,signerKeyId,
      signingPublicKeySpkiBase64:toBase64(new Uint8Array(publicBytes)),
      encryptedPrivateKeyBase64:toBase64(new Uint8Array(encrypted)),
      wrappingSaltBase64:toBase64(salt),
      wrappingIvBase64:toBase64(iv),
      wrappingIterations:iterations,
      createdAtUtc,updatedAtUtc:createdAtUtc,
    }
    await store.upsertLocalDeviceKeyRecord(record)
    // Re-import the key as non-extractable after wrapping it for local persistence.
    const signingPrivateKey = await this.cryptoProvider.subtle.importKey(
      'pkcs8', privateBytes, { name:'ECDSA', namedCurve:'P-256' }, false, ['sign'],
    )
    return {
      hubId,deviceId,deviceName:name,signerKeyId,signingPrivateKey,
      signingPublicKeySpkiBase64:record.signingPublicKeySpkiBase64,createdAtUtc,
    }
  }
}

/**
 * Shared hub key and local device-key wrapping both use PBKDF2, but different
 * salts and authenticated context. Neither secret is stored in SQLite or hub.
 */
export async function deriveProjectFlowHubEncryptionKeyId(
  hubId: string,
  syncSecret: string,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<string> {
  requireCrypto(cryptoProvider)
  if (!hubId.trim() || typeof syncSecret !== 'string' || syncSecret.length < 24) {
    throw new Error('A valid hub ID and strong sync secret are required to derive the hub key ID.')
  }
  const digest = new Uint8Array(await cryptoProvider.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('projectflow-sync-key-id-v1:' + hubId + ':' + syncSecret),
  ))
  const hex = [...digest].map(value=>value.toString(16).padStart(2,'0')).join('')
  return 'pfhub-' + hex.slice(0,24)
}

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
  const material = await provider.subtle.importKey('raw',new TextEncoder().encode(syncSecret),'PBKDF2',false,['deriveKey'])
  return provider.subtle.deriveKey(
    { name:'PBKDF2',hash:'SHA-256',salt:new TextEncoder().encode('projectflow-sync-key-v1:'+hubId),iterations },
    material,
    { name:'AES-GCM',length:256 },
    false,
    ['encrypt','decrypt'],
  )
}
