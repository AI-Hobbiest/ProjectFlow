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

  it('issues a bootstrap token, consumes it once, and persists credentials privately', async () => {
    const token = await store.prepareBootstrapToken()
    expect(token).toBeTruthy()
    const digest = await hashLocalPassword('a sufficiently long password')
    await store.createFirstCredential({
      userId: 'u-1', username: 'Admin.User', passwordDigest: digest,
      setupToken: token!, createdAt: new Date().toISOString(),
    })
    await expect(store.createFirstCredential({
      userId: 'u-2', username: 'second.user', passwordDigest: digest,
      setupToken: token!, createdAt: new Date().toISOString(),
    })).rejects.toThrow(/already been completed/)

    await store.close()
    store = await SqliteLocalCredentialStore.open({ databasePath: join(directory, 'security.sqlite') })
    expect(await store.credentialCount()).toBe(1)
    expect((await store.getByUsername('ADMIN.USER'))?.userId).toBe('u-1')
    expect(await store.prepareBootstrapToken()).toBeUndefined()
  })

  it('rotates the bootstrap token when setup has not completed', async () => {
    const first = await store.prepareBootstrapToken()
    const second = await store.prepareBootstrapToken()
    expect(first).not.toBe(second)
    const digest = await hashLocalPassword('a sufficiently long password')
    await expect(store.createFirstCredential({
      userId: 'u-1', username: 'admin', passwordDigest: digest,
      setupToken: first!, createdAt: new Date().toISOString(),
    })).rejects.toThrow(/invalid or has expired/)
  })
})
