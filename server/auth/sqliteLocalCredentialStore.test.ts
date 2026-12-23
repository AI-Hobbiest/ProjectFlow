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
    await store.provisionOwnerCredential({
      userId: 'owner-1',
      username: 'Jai.Owner',
      passwordDigest: digest,
      publicKeySha256: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
    })
    expect(await store.credentialCount()).toBe(1)
    expect(await store.getOwnerIdentity()).toEqual({
      userId: 'owner-1',
      publicKeySha256: 'a'.repeat(64),
    })
    expect((await store.getByUsername('JAI.OWNER'))?.userId).toBe('owner-1')
    await expect(store.provisionOwnerCredential({
      userId: 'owner-2',
      username: 'second.owner',
      passwordDigest: digest,
      publicKeySha256: 'b'.repeat(64),
      createdAt: new Date().toISOString(),
    })).rejects.toThrow(/already been provisioned/)
  })

  it('preserves the Owner identity across close and reopen and prevents credential removal', async () => {
    const digest = await hashLocalPassword('a sufficiently long password')
    await store.provisionOwnerCredential({
      userId: 'owner-1',
      username: 'owner',
      passwordDigest: digest,
      publicKeySha256: 'c'.repeat(64),
      createdAt: new Date().toISOString(),
    })
    await store.close()
    store = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
    expect((await store.getOwnerIdentity())?.userId).toBe('owner-1')
    await expect(store.removeCredential('owner-1')).rejects.toThrow(/cannot be removed or transferred/)
  })

  it('does not report an Owner before explicit offline provisioning', async () => {
    expect(await store.getOwnerIdentity()).toBeUndefined()
    expect(await store.credentialCount()).toBe(0)
  })
})
