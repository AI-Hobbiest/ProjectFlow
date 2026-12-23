import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project } from '../../src/domain/project'
import type { FlowRecord } from '../../src/domain/flowRecord'
import { SqliteProjectFlowStore } from './sqliteProjectFlowStore'

let temporaryDirectory = ''

async function createStore() {
  const databasePath = join(temporaryDirectory, 'data', 'projectflow.sqlite')
  const store = await SqliteProjectFlowStore.open({ databasePath })
  return { store, databasePath }
}

function sampleProject(id = 'project-1'): Project {
  return {
    id,
    name: 'ProjectFlow test project',
    code: id.toUpperCase(),
    objective: 'Validate SQLite persistence',
    sponsor: 'Test sponsor',
    deliveryOwner: 'Test delivery owner',
    methodology: 'Hybrid',
    startDate: '2026-01-01',
    targetDate: '2026-12-31',
    priority: 'High',
    status: 'Active',
    health: 'On Track',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function sampleWorkItem(id = 'work-1'): FlowRecord {
  return {
    id,
    projectId: 'project-1',
    title: 'Storage contract test',
    type: 'Task',
    status: 'In Progress',
    owner: 'Tester',
    dueDate: '2026-02-01',
    priority: 'Medium',
    description: 'Exercise a transaction across collections.',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    customFields: { retained: true },
  }
}

describe('SqliteProjectFlowStore', () => {
  beforeEach(async () => {
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'projectflow-sqlite-'))
  })

  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('creates a versioned database and persists records across close and reopen', async () => {
    const { store, databasePath } = await createStore()
    const project = { ...sampleProject(), customField: { source: 'test', count: 4 } } as Project

    await store.projects.insert(project)
    await store.close()

    const reopened = await SqliteProjectFlowStore.open({ databasePath })
    await expect(reopened.projects.getById(project.id)).resolves.toEqual(project)
    await expect(reopened.verifyIntegrity()).resolves.toEqual(['ok'])
    await expect(reopened.getRecordCounts()).resolves.toMatchObject({ projects: 1, workItems: 0 })
    await reopened.close()
  })

  it('preserves contract filtering, ordering, limiting and update ID semantics', async () => {
    const { store } = await createStore()
    await store.projects.insertMany([
      { ...sampleProject('project-a'), priority: 'Low' },
      { ...sampleProject('project-b'), priority: 'High' },
      { ...sampleProject('project-c'), priority: 'Medium' },
    ])

    await expect(store.projects.list({
      where: { status: 'Active' },
      orderBy: 'code',
      direction: 'desc',
      limit: 1,
    })).resolves.toEqual([{ ...sampleProject('project-c'), priority: 'Medium' }])

    await expect(store.projects.update('project-b', { name: 'Updated name' })).resolves.toBe(true)
    await expect(store.projects.getById('project-b')).resolves.toMatchObject({
      id: 'project-b',
      name: 'Updated name',
    })
    await expect(store.projects.update('missing', { name: 'No row' })).resolves.toBe(false)
    await store.close()
  })

  it('commits multi-collection transactions as one unit', async () => {
    const { store } = await createStore()
    await store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
    })

    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await expect(store.workItems.getById('work-1')).resolves.toMatchObject({
      projectId: 'project-1',
      customFields: { retained: true },
    })
    await store.close()
  })

  it('rolls back every collection when a transaction callback fails', async () => {
    const { store } = await createStore()

    await expect(store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
      throw new Error('simulated failure')
    })).rejects.toThrow('simulated failure')

    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await expect(store.workItems.getById('work-1')).resolves.toBeUndefined()
    await expect(store.verifyIntegrity()).resolves.toEqual(['ok'])
    await store.close()
  })

  it('rolls back a failed nested transaction without discarding parent writes', async () => {
    const { store } = await createStore()

    await store.transaction(['projects', 'workItems'], async () => {
      await store.projects.insert(sampleProject())
      await expect(store.transaction(['workItems'], async () => {
        await store.workItems.insert(sampleWorkItem())
        throw new Error('nested failure')
      })).rejects.toThrow('nested failure')
    })

    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await expect(store.workItems.getById('work-1')).resolves.toBeUndefined()
    await store.close()
  })

  it('keeps insertMany atomic when a duplicate key is encountered', async () => {
    const { store } = await createStore()
    await store.projects.insert(sampleProject())

    await expect(store.projects.insertMany([
      sampleProject('project-2'),
      sampleProject('project-1'),
    ])).rejects.toThrow()

    await expect(store.projects.getById('project-2')).resolves.toBeUndefined()
    await expect(store.projects.getById('project-1')).resolves.toBeDefined()
    await store.close()
  })

  it('rejects undeclared collections inside a transaction', async () => {
    const { store } = await createStore()
    await expect(store.transaction(['projects'], async () => {
      await store.projects.insert(sampleProject())
      await store.workItems.insert(sampleWorkItem())
    })).rejects.toThrow('was not declared')
    await expect(store.projects.getById('project-1')).resolves.toBeUndefined()
    await store.close()
  })

  it('rejects a file that is not a valid SQLite database', async () => {
    const otherPath = join(temporaryDirectory, 'not-a-database.sqlite')
    await writeFile(otherPath, 'not a database')
    await expect(SqliteProjectFlowStore.open({ databasePath: otherPath })).rejects.toThrow()
  })
})
