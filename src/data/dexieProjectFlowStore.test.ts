import type { Table } from 'dexie'
import { describe, expect, it } from 'vitest'
import { DexieEntityStore } from './dexieProjectFlowStore'

interface TestRecord {
  id: string
  name: string
  active: boolean
  score: number
}

function createTable(initial: readonly TestRecord[] = []): Table<TestRecord, string> {
  const rows = new Map(initial.map(record => [record.id, { ...record }]))
  return {
    get: async (id: string) => rows.get(id),
    toArray: async () => [...rows.values()].map(record => ({ ...record })),
    add: async (record: TestRecord) => {
      if (rows.has(record.id)) throw new Error('Duplicate key')
      rows.set(record.id, { ...record })
      return record.id
    },
    bulkAdd: async (records: TestRecord[]) => {
      if (records.some(record => rows.has(record.id))) throw new Error('Duplicate key')
      for (const record of records) rows.set(record.id, { ...record })
    },
    put: async (record: TestRecord) => {
      rows.set(record.id, { ...record })
      return record.id
    },
    bulkPut: async (records: TestRecord[]) => {
      for (const record of records) rows.set(record.id, { ...record })
    },
    update: async (id: string, changes: Record<string, unknown>) => {
      const existing = rows.get(id)
      if (!existing) return 0
      rows.set(id, { ...existing, ...changes, id })
      return 1
    },
    delete: async (id: string) => { rows.delete(id) },
    bulkDelete: async (ids: string[]) => { for (const id of ids) rows.delete(id) },
    clear: async () => { rows.clear() },
  } as unknown as Table<TestRecord, string>
}

describe('DexieEntityStore', () => {
  it('filters, orders and limits records through the storage contract', async () => {
    const store = new DexieEntityStore(createTable([
      { id: 'a', name: 'Alpha', active: true, score: 10 },
      { id: 'b', name: 'Beta', active: true, score: 20 },
      { id: 'c', name: 'Gamma', active: false, score: 30 },
    ]))

    await expect(store.list({
      where: { active: true },
      orderBy: 'score',
      direction: 'desc',
      limit: 1,
    })).resolves.toEqual([
      { id: 'b', name: 'Beta', active: true, score: 20 },
    ])
  })

  it('updates an existing row without allowing the ID to change', async () => {
    const store = new DexieEntityStore(createTable([
      { id: 'a', name: 'Alpha', active: true, score: 10 },
    ]))

    await expect(store.update('a', { name: 'Renamed' })).resolves.toBe(true)
    await expect(store.getById('a')).resolves.toEqual({
      id: 'a', name: 'Renamed', active: true, score: 10,
    })
    await expect(store.update('missing', { name: 'No row' })).resolves.toBe(false)
  })

  it('performs inserts and upserts without changing the public contract', async () => {
    const store = new DexieEntityStore(createTable())
    await store.insert({ id: 'a', name: 'Alpha', active: true, score: 10 })
    await store.upsert({ id: 'a', name: 'Updated', active: false, score: 15 })
    await expect(store.findOne({ id: 'a', active: false })).resolves.toEqual({
      id: 'a', name: 'Updated', active: false, score: 15,
    })
  })
})
