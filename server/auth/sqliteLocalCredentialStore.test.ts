import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashLocalPassword } from './localPassword'
import { SqliteLocalCredentialStore } from './sqliteLocalCredentialStore'

describe('private SQLite credential store', () => {
  let directory: string
  let store: SqliteLocalCredentialStore

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'projectflow-auth-'))
    store = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
  })

  afterEach(async () => {
    await store.close()
    await rm(directory, { recursive: true, force: true })
  })

  it('provisions exactly one immutable Owner and persists the owner fingerprint', async () => {
    const digest = await hashLocalPassword('a sufficiently long password')
    const pair = generateKeyPairSync('ed25519')
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const challenge = randomBytes(48)
    await store.provisionOwnerCredential({
      userId: 'owner-1',
      username: 'Jai.Owner',
      passwordDigest: digest,
      ownerPublicKeyPem: publicKeyPem,
      challengeBase64Url: challenge.toString('base64url'),
      signatureBase64Url: sign(null, challenge, pair.privateKey).toString('base64url'),
      createdAt: new Date().toISOString(),
    })
    expect(await store.credentialCount()).toBe(1)
    expect(await store.getOwnerIdentity()).toEqual({
      userId: 'owner-1',
      publicKeySha256: createHash('sha256').update(publicKeyPem).digest('hex'),
    })
    expect((await store.getByUsername('JAI.OWNER'))?.userId).toBe('owner-1')
    await expect(store.provisionOwnerCredential({
      userId: 'owner-2',
      username: 'second.owner',
      passwordDigest: digest,
      ownerPublicKeyPem: publicKeyPem,
      challengeBase64Url: challenge.toString('base64url'),
      signatureBase64Url: sign(null, challenge, pair.privateKey).toString('base64url'),
      createdAt: new Date().toISOString(),
    })).rejects.toThrow(/already been provisioned/)
  })

  it('preserves the Owner identity across close and reopen and prevents credential removal', async () => {
    const digest = await hashLocalPassword('a sufficiently long password')
    const pair = generateKeyPairSync('ed25519')
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const challenge = randomBytes(48)
    await store.provisionOwnerCredential({
      userId: 'owner-1',
      username: 'owner',
      passwordDigest: digest,
      ownerPublicKeyPem: publicKeyPem,
      challengeBase64Url: challenge.toString('base64url'),
      signatureBase64Url: sign(null, challenge, pair.privateKey).toString('base64url'),
      createdAt: new Date().toISOString(),
    })
    await store.close()
    store = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
    expect((await store.getOwnerIdentity())?.userId).toBe('owner-1')
    await expect(store.removeCredential('owner-1')).rejects.toThrow(/cannot be removed or transferred/)
  })

  it('rejects an invalid Owner private-key proof without creating credentials', async () => {
    const publicPair = generateKeyPairSync('ed25519')
    const unrelatedPair = generateKeyPairSync('ed25519')
    const challenge = randomBytes(48)
    const publicKeyPem = publicPair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    await expect(store.provisionOwnerCredential({
      userId: 'owner-1',
      username: 'owner',
      passwordDigest: await hashLocalPassword('a sufficiently long password'),
      ownerPublicKeyPem: publicKeyPem,
      challengeBase64Url: challenge.toString('base64url'),
      signatureBase64Url: sign(null, challenge, unrelatedPair.privateKey).toString('base64url'),
      createdAt: new Date().toISOString(),
    })).rejects.toThrow(/Owner keypair proof/)
    expect(await store.credentialCount()).toBe(0)
    expect(await store.getOwnerIdentity()).toBeUndefined()
  })

  it('does not report an Owner before explicit offline provisioning', async () => {
    expect(await store.getOwnerIdentity()).toBeUndefined()
    expect(await store.credentialCount()).toBe(0)
  })
})
