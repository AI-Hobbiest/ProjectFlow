import type { Table } from 'dexie'
import { database } from './dexieProjectRepository'
import type {
  EntityStore,
  ProjectFlowCollectionName,
  ProjectFlowDataStore,
  ProjectFlowEntities,
  ProjectFlowStores,
  StoreListOptions,
} from './storageContracts'

function matches<T>(record: T, where: Readonly<Partial<T>>): boolean {
  const values = Object.entries(where) as Array<[string, unknown]>
  const row = record as unknown as Record<string, unknown>
  return values.every(([field, value]) => row[field] === value)
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0
  if (left === null || left === undefined) return -1
  if (right === null || right === undefined) return 1

  if (typeof left === 'number' && typeof right === 'number') {
    return left < right ? -1 : 1
  }
  if (typeof left === 'boolean' && typeof right === 'boolean') {
    return left ? 1 : -1
  }

  const leftText = String(left)
  const rightText = String(right)
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0
}

/**
 * Dexie implementation of the storage-neutral EntityStore contract.
 * Queries are intentionally expressed in the contract rather than exposing
 * Dexie's fluent query API to application modules.
 */
export class DexieEntityStore<T extends { id: string }> implements EntityStore<T> {
  constructor(private readonly table: Table<T, string>) {}

  getById(id: string): Promise<T | undefined> {
    return this.table.get(id)
  }

  async list(options: StoreListOptions<T> = {}): Promise<T[]> {
    let rows = await this.table.toArray()

    if (options.where) {
      rows = rows.filter(row => matches(row, options.where!))
    }

    if (options.orderBy) {
      const field = String(options.orderBy)
      rows = [...rows].sort((left, right) => compareValues(
        (left as unknown as Record<string, unknown>)[field],
        (right as unknown as Record<string, unknown>)[field],
      ))
      if (options.direction === 'desc') rows.reverse()
    }

    if (options.limit !== undefined) {
      rows = rows.slice(0, Math.max(0, Math.trunc(options.limit)))
    }

    return rows
  }

  findMany(where: Readonly<Partial<T>>): Promise<T[]> {
    return this.list({ where })
  }

  async findOne(where: Readonly<Partial<T>>): Promise<T | undefined> {
    return (await this.list({ where, limit: 1 }))[0]
  }

  async insert(record: T): Promise<void> {
    await this.table.add(record)
  }

  async insertMany(records: readonly T[]): Promise<void> {
    if (records.length) await this.table.bulkAdd([...records])
  }

  async upsert(record: T): Promise<void> {
    await this.table.put(record)
  }

  async upsertMany(records: readonly T[]): Promise<void> {
    if (records.length) await this.table.bulkPut([...records])
  }

  async update(id: string, changes: Partial<Omit<T, 'id'>>): Promise<boolean> {
    const safeChanges = { ...changes } as Record<string, unknown>
    delete safeChanges.id
    const updateSpec = safeChanges as Parameters<Table<T, string>['update']>[1]
    return (await this.table.update(id, updateSpec)) > 0
  }

  async remove(id: string): Promise<void> {
    await this.table.delete(id)
  }

  async removeMany(ids: readonly string[]): Promise<void> {
    if (ids.length) await this.table.bulkDelete([...ids])
  }

  async clear(): Promise<void> {
    await this.table.clear()
  }
}

const stores: ProjectFlowStores = {
  projects: new DexieEntityStore<ProjectFlowEntities['projects']>(database.projects),
  lifecycle: new DexieEntityStore<ProjectFlowEntities['lifecycle']>(database.lifecycle),
  milestones: new DexieEntityStore<ProjectFlowEntities['milestones']>(database.milestones),
  workItems: new DexieEntityStore<ProjectFlowEntities['workItems']>(database.workItems),
  risks: new DexieEntityStore<ProjectFlowEntities['risks']>(database.risks),
  governance: new DexieEntityStore<ProjectFlowEntities['governance']>(database.governance),
  audit: new DexieEntityStore<ProjectFlowEntities['audit']>(database.audit),
  users: new DexieEntityStore<ProjectFlowEntities['users']>(database.users),
  memberships: new DexieEntityStore<ProjectFlowEntities['memberships']>(database.memberships),
  employees: new DexieEntityStore<ProjectFlowEntities['employees']>(database.employees),
  resourceAllocations: new DexieEntityStore<ProjectFlowEntities['resourceAllocations']>(database.resourceAllocations),
}

export const dexieProjectFlowStore: ProjectFlowDataStore = {
  ...stores,
  transaction<T>(
    collections: readonly ProjectFlowCollectionName[],
    operation: () => Promise<T>,
  ): Promise<T> {
    if (collections.length === 0) {
      return Promise.reject(new Error('A ProjectFlow transaction must include at least one collection.'))
    }

    const tables = [...new Set(collections)].map(name => database.table(name))
    const runTransaction = database.transaction.bind(database) as unknown as (
      mode: 'rw',
      ...args: [...ReturnType<typeof database.table>[], () => Promise<T>]
    ) => Promise<T>
    return runTransaction('rw', ...tables, operation)
  },
}
