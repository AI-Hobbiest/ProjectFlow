import type { ProjectFlowSyncStore, ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import type { ProjectFlowDeviceIdentity } from './deviceKeyVault'

export interface ProjectFlowDeviceInvitation {
  format: 'projectflow-device-invitation'
  version: 1
  hubId: string
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPublicKeySpkiBase64: string
  createdAtUtc: string
}

function decodeBase64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error('The device public key is not valid base64.')
  }
  const binary = atob(value)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

/** Public-only invitation payload; contains no password, private key or hub secret. */
export function exportProjectFlowDeviceInvitation(
  identity: ProjectFlowDeviceIdentity,
  hubId: string,
): ProjectFlowDeviceInvitation {
  if (!hubId.trim() || !identity.deviceId.trim() || !identity.signerKeyId.trim()
    || !identity.signingPublicKeySpkiBase64.trim()) {
    throw new Error('The device identity and hub ID are required.')
  }
  return {
    format: 'projectflow-device-invitation',
    version: 1,
    hubId,
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    signerKeyId: identity.signerKeyId,
    signingPublicKeySpkiBase64: identity.signingPublicKeySpkiBase64,
    createdAtUtc: identity.createdAtUtc,
  }
}

export function validateProjectFlowDeviceInvitation(input: unknown, expectedHubId: string): ProjectFlowDeviceInvitation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('The device invitation must be an object.')
  }
  const value = input as Record<string, unknown>
  for (const field of ['hubId','deviceId','deviceName','signerKeyId','signingPublicKeySpkiBase64','createdAtUtc']) {
    if (typeof value[field] !== 'string' || !String(value[field]).trim()) {
      throw new Error('The device invitation is missing ' + field + '.')
    }
  }
  if (value.format !== 'projectflow-device-invitation' || value.version !== 1) {
    throw new Error('The device invitation format or version is not supported.')
  }
  if (value.hubId !== expectedHubId) throw new Error('The device invitation belongs to a different sync hub.')
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(String(value.deviceId))
    || !/^[A-Za-z0-9_-]{1,150}$/.test(String(value.signerKeyId))) {
    throw new Error('The device invitation contains an invalid device or signing-key ID.')
  }
  const publicKey = decodeBase64(String(value.signingPublicKeySpkiBase64))
  if (publicKey.length < 80 || publicKey.length > 256) throw new Error('The device public key length is invalid.')
  if (Number.isNaN(Date.parse(String(value.createdAtUtc)))) throw new Error('The device invitation timestamp is invalid.')
  return {
    format: 'projectflow-device-invitation',
    version: 1,
    hubId: String(value.hubId),
    deviceId: String(value.deviceId),
    deviceName: String(value.deviceName),
    signerKeyId: String(value.signerKeyId),
    signingPublicKeySpkiBase64: String(value.signingPublicKeySpkiBase64),
    createdAtUtc: String(value.createdAtUtc),
  }
}

/** Persist an explicitly reviewed device invitation and import its public signing key. */
export async function trustProjectFlowDevice(
  input: unknown,
  expectedHubId: string,
  store: ProjectFlowSyncStore,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<{ device: ProjectFlowTrustedSyncDevice; publicKey: CryptoKey }> {
  const invitation = validateProjectFlowDeviceInvitation(input, expectedHubId)
  const publicKey = await cryptoProvider.subtle.importKey(
    'spki',
    decodeBase64(invitation.signingPublicKeySpkiBase64),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  )
  const existing = (await store.listTrustedSyncDevices()).find(item => item.deviceId === invitation.deviceId)
  if (existing) {
    if (existing.signerKeyId !== invitation.signerKeyId
      || existing.signingPublicKeySpkiBase64 !== invitation.signingPublicKeySpkiBase64) {
      throw new Error('This device ID is already trusted with a different signing key. Revoke the old device before re-enrolling it.')
    }
  } else {
    await store.registerSyncDevice({
      deviceId: invitation.deviceId,
      deviceName: invitation.deviceName,
      signerKeyId: invitation.signerKeyId,
      signingPublicKeySpkiBase64: invitation.signingPublicKeySpkiBase64,
    })
  }
  const device: ProjectFlowTrustedSyncDevice = {
    deviceId: invitation.deviceId,
    deviceName: invitation.deviceName,
    signerKeyId: invitation.signerKeyId,
    signingPublicKeySpkiBase64: invitation.signingPublicKeySpkiBase64,
    trustedAtUtc: new Date().toISOString(),
  }
  return { device, publicKey }
}
