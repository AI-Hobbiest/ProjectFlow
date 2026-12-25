import { describe, expect, it } from 'vitest'
import type { ProjectFlowSyncStore, ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import {
  exportProjectFlowDeviceInvitation,
  trustProjectFlowDevice,
  validateProjectFlowDeviceInvitation,
} from './deviceTrust'
import type { ProjectFlowDeviceIdentity } from './deviceKeyVault'

function base64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}
function storeHarness() {
  const devices: ProjectFlowTrustedSyncDevice[] = []
  const store = {
    async listTrustedSyncDevices() { return [...devices] },
    async registerSyncDevice(value: Omit<ProjectFlowTrustedSyncDevice,'trustedAtUtc'>) {
      if (devices.some(item=>item.deviceId===value.deviceId)) throw new Error('duplicate device')
      devices.push({ ...value, trustedAtUtc: new Date().toISOString() })
    },
  } as unknown as ProjectFlowSyncStore
  return { store, devices }
}

describe('ProjectFlow trusted-device onboarding', () => {
  it('exports a public-only invitation and registers the imported signing key', async () => {
    const pair = await crypto.subtle.generateKey({ name:'ECDSA', namedCurve:'P-256' }, true, ['sign','verify']) as CryptoKeyPair
    const publicKey = base64(await crypto.subtle.exportKey('spki', pair.publicKey))
    const identity: ProjectFlowDeviceIdentity = {
      hubId:'hub-a', deviceId:'device-a', deviceName:'Work Laptop', signerKeyId:'device-a-key-v1',
      signingPrivateKey:pair.privateKey, signingPublicKeySpkiBase64:publicKey,
      createdAtUtc:'2026-12-25T00:00:00.000Z',
    }
    const invitation = exportProjectFlowDeviceInvitation(identity,'hub-a')
    expect(invitation).not.toHaveProperty('signingPrivateKey')
    expect(invitation).not.toHaveProperty('syncSecret')
    const { store, devices } = storeHarness()
    const trusted = await trustProjectFlowDevice(invitation,'hub-a',store)
    expect(devices).toHaveLength(1)
    expect(trusted.device).toMatchObject({ deviceId:'device-a', signerKeyId:'device-a-key-v1' })
    expect(trusted.publicKey.type).toBe('public')
    await expect(crypto.subtle.verify({ name:'ECDSA', hash:'SHA-256' }, trusted.publicKey,
      await crypto.subtle.sign({ name:'ECDSA', hash:'SHA-256' }, pair.privateKey, new TextEncoder().encode('proof')),
      new TextEncoder().encode('proof'))).resolves.toBe(true)
  })

  it('rejects invitations for another hub or malformed public keys', async () => {
    const pair = await crypto.subtle.generateKey({ name:'ECDSA', namedCurve:'P-256' }, true, ['sign','verify']) as CryptoKeyPair
    const invitation = exportProjectFlowDeviceInvitation({
      hubId:'hub-a', deviceId:'device-a', deviceName:'Laptop', signerKeyId:'device-key',
      signingPrivateKey:pair.privateKey,
      signingPublicKeySpkiBase64:base64(await crypto.subtle.exportKey('spki',pair.publicKey)),
      createdAtUtc:'2026-12-25T00:00:00.000Z',
    },'hub-a')
    expect(()=>validateProjectFlowDeviceInvitation(invitation,'hub-b')).toThrow('different sync hub')
    expect(()=>validateProjectFlowDeviceInvitation({...invitation,signingPublicKeySpkiBase64:'not-base64'},'hub-a')).toThrow('base64')
  })

  it('makes repeated import idempotent and refuses to overwrite a different trusted key', async () => {
    const pair = await crypto.subtle.generateKey({ name:'ECDSA', namedCurve:'P-256' }, true, ['sign','verify']) as CryptoKeyPair
    const publicKey = base64(await crypto.subtle.exportKey('spki', pair.publicKey))
    const invitation = {
      format:'projectflow-device-invitation' as const, version:1 as const, hubId:'hub-a',
      deviceId:'device-a', deviceName:'Laptop', signerKeyId:'key-a',
      signingPublicKeySpkiBase64:publicKey, createdAtUtc:'2026-12-25T00:00:00.000Z',
    }
    const { store, devices } = storeHarness()
    await trustProjectFlowDevice(invitation,'hub-a',store)
    await trustProjectFlowDevice(invitation,'hub-a',store)
    expect(devices).toHaveLength(1)
    await expect(trustProjectFlowDevice({...invitation,signerKeyId:'key-b'},'hub-a',store))
      .rejects.toThrow('different signing key')
  })
})
