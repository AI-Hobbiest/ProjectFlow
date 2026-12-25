import { describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import type { SqlJsStatic } from 'sql.js'
import {
  BrowserSqliteProjectFlowStore,
  type ProjectFlowBrowserFileHandle,
  type ProjectFlowBrowserWritable,
} from './browserSqliteProjectFlowStore'
import type { Project } from '../domain/project'

class MemorySqliteFileHandle implements ProjectFlowBrowserFileHandle {
  readonly name = 'ProjectFlow.sqlite'
  bytes = new Uint8Array()
  writeCount = 0
  async queryPermission() { return 'granted' as PermissionState }
  async getFile() {
    const snapshot = this.bytes.slice()
    return { size: snapshot.length, arrayBuffer: async () => snapshot.buffer.slice(snapshot.byteOffset, snapshot.byteOffset + snapshot.byteLength) }
  }
  async createWritable(): Promise<ProjectFlowBrowserWritable> {
    let pending = new Uint8Array()
    return {
      write: async data => {
        if (data instanceof ArrayBuffer) pending = new Uint8Array(data.slice(0))
        else {
          const view = data as ArrayBufferView
          pending = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
        }
      },
      close: async () => { this.bytes = pending; this.writeCount += 1 },
      abort: async () => { pending = new Uint8Array() },
    }
  }
}

function sampleProject(id = 'browser-project'): Project {
  return {
    id, name: 'Browser SQLite project', code: id.toUpperCase(), objective: 'Persist in selected SQLite file',
    sponsor: '', deliveryOwner: 'Owner', methodology: 'Hybrid', startDate: '2026-01-01',
    targetDate: '2026-12-31', priority: 'High', status: 'Active', health: 'Not Assessed',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('BrowserSqliteProjectFlowStore', () => {
  it('persists business records to a user-selected SQLite file and reopens it', async () => {
    const SQL: SqlJsStatic = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL, now: () => '2026-12-25T00:00:00.000Z' })
    await store.projects.insert(sampleProject())
    expect(handle.writeCount).toBeGreaterThanOrEqual(2)
    await store.close()

    const fileDatabase = new SQL.Database(handle.bytes)
    expect(fileDatabase.exec('PRAGMA user_version')[0]?.values[0]?.[0]).toBe(3)
    expect(fileDatabase.exec('SELECT COUNT(*) FROM projectflow_entities WHERE collection = ?', ['projects'])[0]?.values[0]?.[0]).toBe(1)
    fileDatabase.close()

    const reopened = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    await expect(reopened.projects.getById('browser-project')).resolves.toEqual(sampleProject())
    await reopened.close()
  })

  it('rolls back a failed multi-collection transaction without persisting partial rows', async () => {
    const SQL = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    const before = handle.bytes.slice()
    await expect(store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      throw new Error('simulated browser transaction failure')
    })).rejects.toThrow('simulated browser transaction failure')
    await expect(store.projects.getById('browser-project')).resolves.toBeUndefined()
    expect(handle.bytes).toEqual(before)
    await store.close()
  })

  it('stores authentication credentials inside SQLite but never exposes them through business collections', async () => {
    const SQL = await initSqlJs()
    const handle = new MemorySqliteFileHandle()
    const store = await BrowserSqliteProjectFlowStore.open(handle, { sqlJs: SQL })
    const credential = {
      userId: 'browser-user', username: 'Browser.Admin', passwordSalt: 'salt',
      passwordHash: 'a'.repeat(64), passwordAlgorithm: 'PBKDF2-SHA-256' as const,
      passwordIterations: 600_000, createdAtUtc: '2026-12-25T00:00:00.000Z',
      updatedAtUtc: '2026-12-25T00:00:00.000Z',
    }
    await store.upsertLocalCredential(credential)
    await expect(store.getLocalCredentialByUsername(' BROWSER.ADMIN ')).resolves.toEqual(credential)
    await expect(store.getLocalCredentialByUserId('browser-user')).resolves.toEqual(credential)
    await expect(store.getRecordCounts()).resolves.toMatchObject({ users: 0, projects: 0 })
    await store.removeLocalCredential('browser-user')
    await expect(store.getLocalCredentialByUserId('browser-user')).resolves.toBeUndefined()
    await store.close()
  })
})
