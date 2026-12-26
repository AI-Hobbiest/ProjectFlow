import { describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import type { ProjectFlowBrowserFileHandle, ProjectFlowBrowserWritable } from './browserSqliteProjectFlowStore'
import { BrowserSqliteProjectFlowStore } from './browserSqliteProjectFlowStore'
import { clearActiveProjectFlowStore, getActiveProjectFlowStore, projectFlowStore, projectRepository, setActiveProjectFlowStore } from './projectFlowRuntime'

class RuntimeFileHandle implements ProjectFlowBrowserFileHandle {
  readonly name = 'Runtime.sqlite'
  bytes = new Uint8Array()
  async queryPermission() { return 'granted' as PermissionState }
  async getFile() {
    const bytes = this.bytes.slice()
    return { size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
  }
  async createWritable(): Promise<ProjectFlowBrowserWritable> {
    let next = new Uint8Array()
    return {
      write: async data => {
        if (data instanceof ArrayBuffer) next = new Uint8Array(data.slice(0))
        else {
          const view = data as ArrayBufferView
          next = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
        }
      },
      close: async () => { this.bytes = next },
      abort: async () => { next = new Uint8Array() },
    }
  }
}

describe('ProjectFlow active SQLite runtime provider', () => {
  it('routes entity stores and project repository operations to the selected SQLite file', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new RuntimeFileHandle(), { sqlJs: SQL })
    setActiveProjectFlowStore(store)
    try {
      const created = await projectRepository.create({
        name: 'Runtime-selected project',
        code: 'RUNTIME-001',
        objective: 'Verify runtime indirection',
        sponsor: 'Sponsor',
        deliveryOwner: 'Owner',
        projectType: 'Testing',
        engagementModel: 'Client-Managed / T&M',
        methodology: 'Hybrid',
        startDate: '2026-01-01',
        targetDate: '2026-12-31',
        priority: 'High',
        status: 'Active',
        health: 'Not Assessed',
      })
      await expect(projectFlowStore.projects.getById(created.id)).resolves.toMatchObject({ code: 'RUNTIME-001', projectType: 'Testing', engagementModel: 'Client-Managed / T&M' })
      await expect(projectRepository.list()).resolves.toHaveLength(1)
      await projectFlowStore.projects.insert({
        id: 'legacy-project', name: 'Legacy project', code: 'LEGACY-001', objective: '', sponsor: '', deliveryOwner: '',
        methodology: 'Waterfall', startDate: '', targetDate: '', priority: 'Medium', status: 'Archived', health: 'Not Assessed',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      })
      await expect(projectRepository.getById('legacy-project')).resolves.toMatchObject({ projectType: 'Implementation / Transformation', engagementModel: 'Not Specified' })
      await projectRepository.archive(created.id)
      await expect(projectRepository.list()).resolves.toHaveLength(0)
      await expect(projectRepository.list(true)).resolves.toHaveLength(2)
      expect(getActiveProjectFlowStore()).toBe(store)
    } finally {
      clearActiveProjectFlowStore()
      await store.close()
    }
  })

  it('fails closed when no SQLite database has been selected', async () => {
    clearActiveProjectFlowStore()
    expect(() => getActiveProjectFlowStore()).toThrow('Select your SQLite database')
    expect(() => projectFlowStore.projects.list()).toThrow('Select your SQLite database')
  })
})
