import { afterEach, describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import { BrowserSqliteProjectFlowStore } from '../data/browserSqliteProjectFlowStore'
import { setActiveProjectFlowStore, clearActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { authenticate, endSession, hashPassword, restoreSession } from './auth'

class MemoryHandle {
  readonly name = 'auth.sqlite'
  bytes = new Uint8Array()
  async queryPermission() { return 'granted' as PermissionState }
  async getFile() {
    const value = this.bytes.slice()
    return { size: value.length, arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) }
  }
  async createWritable() {
    let pending = new Uint8Array()
    return {
      write: async (value: BufferSource) => {
        if (value instanceof ArrayBuffer) pending = new Uint8Array(value.slice(0))
        else { const view=value as ArrayBufferView; pending=new Uint8Array(view.buffer.slice(view.byteOffset,view.byteOffset+view.byteLength)) }
      },
      close: async () => { this.bytes=pending },
      abort: async () => { pending=new Uint8Array() },
    }
  }
}

const originalSessionStorage = globalThis.sessionStorage

afterEach(() => {
  endSession()
  clearActiveProjectFlowStore()
  if (originalSessionStorage) Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: originalSessionStorage })
  else Reflect.deleteProperty(globalThis, 'sessionStorage')
})

describe('SQLite-backed browser authentication', () => {
  it('enforces a new-password policy of 12 characters', async () => {
    await expect(hashPassword('TooShort7!')).rejects.toThrow('12 and 256')
    await expect(hashPassword('A password that is long enough')).resolves.toMatchObject({
      iterations: 600_000,
    })
  })

  it('authenticates against SQLite and can verify an older credential below the new enrolment length', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new MemoryHandle(), { sqlJs: SQL })
    const user = {
      id: 'user-1', displayName: 'Legacy User', email: 'legacy@example.com',
      workspaceRole: 'Delivery Partner' as const, workspaceRoles: ['Delivery Partner' as const],
      status: 'Active' as const, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    await store.users.insert(user)
    const password = 'Legacy7!'
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256)
    const saltHex = Array.from(salt, x=>x.toString(16).padStart(2,'0')).join('')
    const hashHex = Array.from(new Uint8Array(bits), x=>x.toString(16).padStart(2,'0')).join('')
    await store.upsertLocalCredential({
      userId: user.id, username: 'legacy.user', passwordSalt: saltHex, passwordHash: hashHex,
      passwordAlgorithm: 'PBKDF2-SHA-256', passwordIterations: 600_000,
      createdAtUtc: user.createdAt, updatedAtUtc: user.updatedAt,
    })
    setActiveProjectFlowStore(store)
    const session = {
      value: '',
      setItem(_key: string, value: string) { this.value=value },
      getItem(_key: string) { return this.value || null },
      removeItem() { this.value='' },
    }
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: session })

    await expect(authenticate(' LEGACY.USER ', password)).resolves.toMatchObject({
      userId: user.id, workspaceRole: 'Delivery Partner', workspaceRoles: ['Delivery Partner'],
    })
    await expect(restoreSession()).resolves.toMatchObject({ userId: user.id })
    await expect(authenticate('legacy.user', 'Wrong password')).rejects.toThrow('Username or password is incorrect')
    await store.close()
  })
})
