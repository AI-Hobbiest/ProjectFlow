import { webcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  decryptSyncPackage,
  encryptSyncPackage,
  signSyncAcknowledgement,
  verifySyncAcknowledgement,
  PROJECTFLOW_SYNC_VERSION,
  type SyncPackagePayload,
} from './syncProtocol'

const cryptoProvider = webcrypto as unknown as Crypto

async function keys() {
  const encryptionKey = await cryptoProvider.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  )
  const signingPair = await cryptoProvider.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  return { encryptionKey, signingPair }
}

function payload(): SyncPackagePayload {
  const createdAtUtc = '2026-12-24T08:00:00.000Z'
  return {
    formatVersion: PROJECTFLOW_SYNC_VERSION,
    hubId: 'corporate-projectflow',
    sourceDeviceId: 'device-a',
    createdAtUtc,
    events: [{
      eventId: 'event-1',
      hubId: 'corporate-projectflow',
      sourceDeviceId: 'device-a',
      sequence: 1,
      actorId: 'user-a', actorRole: 'Administrator',
      occurredAtUtc: createdAtUtc,
      entity: 'projects',
      entityId: 'project-1',
      projectId: 'project-1',
      operation: 'upsert',
      baseRevision: 0,
      revision: 1,
      record: { id: 'project-1', name: 'Example project', status: 'Active' },
    }],
  }
}

describe('ProjectFlow encrypted sync package protocol', () => {
  it('encrypts, signs, verifies and decrypts an event package', async () => {
    const { encryptionKey, signingPair } = await keys()
    const original = payload()
    const encrypted = await encryptSyncPackage(original, {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      packageId: 'package-1',
      createdAtUtc: original.createdAtUtc,
      cryptoProvider,
    })

    expect(JSON.stringify(encrypted)).not.toContain('Example project')
    const decoded = await decryptSyncPackage(encrypted, {
      encryptionKey,
      trustedSigningKeys: new Map([['device-a-signing-v1', signingPair.publicKey]]),
      expectedHubId: 'corporate-projectflow',
      cryptoProvider,
    })
    expect(decoded.header.packageId).toBe('package-1')
    expect(decoded.payload).toEqual(original)
  })

  it('rejects a package signed by an untrusted key', async () => {
    const { encryptionKey, signingPair } = await keys()
    const other = await keys()
    const encrypted = await encryptSyncPackage(payload(), {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      cryptoProvider,
    })

    await expect(decryptSyncPackage(encrypted, {
      encryptionKey,
      trustedSigningKeys: new Map([['someone-else', other.signingPair.publicKey]]),
      expectedHubId: 'corporate-projectflow',
      cryptoProvider,
    })).rejects.toThrow('not trusted')
  })

  it('rejects a package belonging to another hub', async () => {
    const { encryptionKey, signingPair } = await keys()
    const encrypted = await encryptSyncPackage(payload(), {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      cryptoProvider,
    })

    await expect(decryptSyncPackage(encrypted, {
      encryptionKey,
      trustedSigningKeys: new Map([['device-a-signing-v1', signingPair.publicKey]]),
      expectedHubId: 'personal-projectflow',
      cryptoProvider,
    })).rejects.toThrow('different ProjectFlow synchronisation hub')
  })

  it('rejects tampering before attempting decryption', async () => {
    const { encryptionKey, signingPair } = await keys()
    const encrypted = await encryptSyncPackage(payload(), {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      cryptoProvider,
    })
    const tampered = structuredClone(encrypted)
    tampered.ciphertextBase64 = tampered.ciphertextBase64.slice(0, -4) + 'AAAA'

    await expect(decryptSyncPackage(tampered, {
      encryptionKey,
      trustedSigningKeys: new Map([['device-a-signing-v1', signingPair.publicKey]]),
      expectedHubId: 'corporate-projectflow',
      cryptoProvider,
    })).rejects.toThrow('signature is invalid')
  })

  it('signs and verifies an acknowledgement for an applied package', async () => {
    const { signingPair } = await keys()
    const acknowledgement = await signSyncAcknowledgement({
      hubId: 'corporate-projectflow',
      packageId: 'package-1',
      sourceDeviceId: 'device-a',
      acknowledgingDeviceId: 'device-b',
      eventIds: ['event-1','event-2'],
      appliedCount: 1,
      conflictCount: 1,
      duplicateCount: 0,
      acknowledgedAtUtc: '2026-12-24T09:00:00.000Z',
    }, {
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-b-signing-v1',
      cryptoProvider,
    })
    const verified = await verifySyncAcknowledgement(acknowledgement, {
      trustedSigningKeys: new Map([['device-b-signing-v1', signingPair.publicKey]]),
      expectedHubId: 'corporate-projectflow',
      cryptoProvider,
    })
    expect(verified).toMatchObject({
      packageId:'package-1', sourceDeviceId:'device-a', acknowledgingDeviceId:'device-b',
      appliedCount:1, conflictCount:1, duplicateCount:0,
    })
  })

  it('rejects acknowledgement tampering and mismatched outcome counts', async () => {
    const { signingPair } = await keys()
    const acknowledgement = await signSyncAcknowledgement({
      hubId:'corporate-projectflow', packageId:'package-1',
      sourceDeviceId:'device-a', acknowledgingDeviceId:'device-b',
      eventIds:['event-1'], appliedCount:1, conflictCount:0, duplicateCount:0,
      acknowledgedAtUtc:'2026-12-24T09:00:00.000Z',
    }, { signingPrivateKey:signingPair.privateKey, signerKeyId:'device-b-signing-v1', cryptoProvider })
    const tampered = { ...acknowledgement, appliedCount:0, conflictCount:1 }
    await expect(verifySyncAcknowledgement(tampered, {
      trustedSigningKeys:new Map([['device-b-signing-v1',signingPair.publicKey]]),
      expectedHubId:'corporate-projectflow', cryptoProvider,
    })).rejects.toThrow('signature is invalid')
    await expect(signSyncAcknowledgement({
      hubId:'corporate-projectflow', packageId:'package-1',
      sourceDeviceId:'device-a', acknowledgingDeviceId:'device-b',
      eventIds:['event-1'], appliedCount:0, conflictCount:0, duplicateCount:0,
      acknowledgedAtUtc:'2026-12-24T09:00:00.000Z',
    }, { signingPrivateKey:signingPair.privateKey, signerKeyId:'device-b-signing-v1', cryptoProvider }))
      .rejects.toThrow('counts must equal')
  })

  it('rejects credentials in business events', async () => {
    const unsafe = payload()
    unsafe.events[0].record = {
      id: 'project-1',
      nested: { passwordHash: 'must-never-be-exported' },
    }

    const { encryptionKey, signingPair } = await keys()
    await expect(encryptSyncPackage(unsafe, {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      cryptoProvider,
    })).rejects.toThrow('not permitted')
  })

  it('rejects duplicate event IDs and inconsistent record IDs', async () => {
    const duplicated = payload()
    duplicated.events.push({ ...duplicated.events[0] })
    const { encryptionKey, signingPair } = await keys()
    const options = {
      encryptionKey,
      encryptionKeyId: 'hub-key-v1',
      signingPrivateKey: signingPair.privateKey,
      signerKeyId: 'device-a-signing-v1',
      packageSequence: 1,
      cryptoProvider,
    }
    await expect(encryptSyncPackage(duplicated, options)).rejects.toThrow('Duplicate eventId')

    const mismatched = payload()
    mismatched.events[0].record = { id: 'different-id' }
    await expect(encryptSyncPackage(mismatched, options)).rejects.toThrow('must match entityId')
  })
})
