import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { open, mkdir, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import {
  PROJECTFLOW_COLLECTIONS,
  type EntityStore,
  type ProjectFlowCollectionName,
  type ProjectFlowDataStore,
  type ProjectFlowEntities,
  type StoreListOptions,
} from '../../src/data/storageContracts'

const APPLICATION_ID = 0x50464c57
export const SQLITE_PROJECTFLOW_SCHEMA_VERSION = 1

type TransactionContext = {
  owner: SqliteProjectFlowStore
  collections: ReadonlySet<ProjectFlowCollectionName>
  active: boolean
}

let sqlJsPromise: Promise<SqlJsStatic> | undefined

async function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    // SQL.js resolves its bundled WASM asset automatically in Node.
    sqlJsPromise = initSqlJs()
  }
  return sqlJsPromise
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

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

function assertRecordId(id: string): void {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('Every ProjectFlow record must have a non-empty string ID.')
  }
}

function pragmaNumber(database: Database, pragma: string): number {
  const value = database.exec('PRAGMA ' + pragma)[0]?.values[0]?.[0]
  return typeof value === 'number' ? value : Number(value ?? 0)
}

/**
 * SQLite-backed implementation of the shared ProjectFlow data-store contract.
 *
 * sql.js executes SQLite in WebAssembly memory. After each committed write,
 * this adapter exports the database and atomically replaces the local file.
 * The database is never placed in browser storage.
 */
export class SqliteProjectFlowStore implements ProjectFlowDataStore {
  readonly databasePath: string
  readonly projects: ProjectFlowDataStore['projects']
  readonly lifecycle: ProjectFlowDataStore['lifecycle']
  readonly milestones: ProjectFlowDataStore['milestones']
  readonly workItems: ProjectFlowDataStore['workItems']
  readonly risks: ProjectFlowDataStore['risks']
  readonly governance: ProjectFlowDataStore['governance']
  readonly audit: ProjectFlowDataStore['audit']
  readonly users: ProjectFlowDataStore['users']
  readonly memberships: ProjectFlowDataStore['memberships']
  readonly employees: ProjectFlowDataStore['employees']
  readonly resourceAllocations: ProjectFlowDataStore['resourceAllocations']

  private database: Database
  private readonly SQL: SqlJsStatic
  private readonly transactionContext = new AsyncLocalStorage<TransactionContext>()
  private lockTail: Promise<void> = Promise.resolve()
  private closed = false

  private constructor(SQL: SqlJsStatic, database: Database, databasePath: string) {
    this.SQL = SQL
    this.database = database
    this.databasePath = databasePath

    this.projects = new SqliteEntityStore(this, 'projects')
    this.lifecycle = new SqliteEntityStore(this, 'lifecycle')
    this.milestones = new SqliteEntityStore(this, 'milestones')
    this.workItems = new SqliteEntityStore(this, 'workItems')
    this.risks = new SqliteEntityStore(this, 'risks')
    this.governance = new SqliteEntityStore(this, 'governance')
    this.audit = new SqliteEntityStore(this, 'audit')
    this.users = new SqliteEntityStore(this, 'users')
    this.memberships = new SqliteEntityStore(this, 'memberships')
    this.employees = new SqliteEntityStore(this, 'employees')
    this.resourceAllocations = new SqliteEntityStore(this, 'resourceAllocations')
  }

  static async open(options: { databasePath: string; createNew?: boolean }): Promise<SqliteProjectFlowStore> {
    if (!options.databasePath.trim()) {
      throw new Error('A local SQLite database path is required.')
    }

    const databasePath = resolve(options.databasePath)
    await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 })

    let existingBytes: Uint8Array | undefined
    let reservedNewFile = false
    if (options.createNew) {
      // Reserve the path exclusively so a staging import can never replace an existing file.
      const reservation = await open(databasePath, 'wx', 0o600)
      await reservation.close()
      reservedNewFile = true
    } else {
      try {
        existingBytes = new Uint8Array(await readFile(databasePath))
      } catch (error) {
        if (!isErrnoException(error) || error.code !== 'ENOENT') throw error
      }
    }

    const SQL = await loadSqlJs()
    const database = existingBytes ? new SQL.Database(existingBytes) : new SQL.Database()
    const store = new SqliteProjectFlowStore(SQL, database, databasePath)

    try {
      store.initializeSchema(existingBytes === undefined)
      const integrity = store.integrityCheckSync()
      if (integrity.length !== 1 || integrity[0] !== 'ok') {
        throw new Error('SQLite integrity check failed: ' + integrity.join('; '))
      }
      if (existingBytes === undefined) await store.persistAtomically()
      return store
    } catch (error) {
      database.close()
      store.closed = true
      if (reservedNewFile) {
        try { await unlink(databasePath) } catch { /* Best-effort reservation cleanup. */ }
      }
      throw error
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error('The ProjectFlow SQLite store is closed.')
  }

  private configureConnection(): void {
    this.database.run('PRAGMA foreign_keys = ON')
    this.database.run('PRAGMA journal_mode = MEMORY')
    this.database.run('PRAGMA temp_store = MEMORY')
  }

  private initializeSchema(isNewDatabase: boolean): void {
    this.configureConnection()

    const applicationId = pragmaNumber(this.database, 'application_id')
    if (isNewDatabase) {
      if (applicationId !== 0) {
        throw new Error('The target file is not an empty ProjectFlow database.')
      }
      this.database.run('PRAGMA application_id = ' + APPLICATION_ID)
    } else if (applicationId !== APPLICATION_ID) {
      throw new Error('The selected SQLite file is not a ProjectFlow database. It has been left unchanged.')
    }

    const schemaVersion = pragmaNumber(this.database, 'user_version')
    if (schemaVersion > SQLITE_PROJECTFLOW_SCHEMA_VERSION) {
      throw new Error(
        'This database was created by a newer ProjectFlow schema (' + schemaVersion
        + '). Update the application before opening it.',
      )
    }

    if (schemaVersion === 0) {
      const allowedCollections = PROJECTFLOW_COLLECTIONS.map(name => "'" + name + "'").join(', ')
      this.database.run(
        'CREATE TABLE IF NOT EXISTS projectflow_entities ('
        + 'collection TEXT NOT NULL CHECK (collection IN (' + allowedCollections + ')), '
        + 'id TEXT NOT NULL CHECK (length(id) > 0), '
        + 'payload_json TEXT NOT NULL, '
        + 'PRIMARY KEY (collection, id)'
        + ') WITHOUT ROWID',
      )
      this.database.run(
        'CREATE TABLE IF NOT EXISTS projectflow_metadata ('
        + 'metadata_key TEXT PRIMARY KEY, '
        + 'metadata_value TEXT NOT NULL'
        + ') WITHOUT ROWID',
      )
      this.database.run('PRAGMA user_version = ' + SQLITE_PROJECTFLOW_SCHEMA_VERSION)
      return
    }

    const requiredTables = this.database.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN "
      + "('projectflow_entities', 'projectflow_metadata')",
    )[0]?.values.map(row => String(row[0])) ?? []
    if (!requiredTables.includes('projectflow_entities') || !requiredTables.includes('projectflow_metadata')) {
      throw new Error('The ProjectFlow SQLite database is missing required tables. No repair was attempted.')
    }
  }

  private async withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.lockTail
    let release!: () => void
    this.lockTail = new Promise<void>(resolveLock => { release = resolveLock })
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }

  private currentTransaction(): TransactionContext | undefined {
    const context = this.transactionContext.getStore()
    return context?.owner === this && context.active ? context : undefined
  }

  private assertTransactionCollection(collection: ProjectFlowCollectionName): void {
    const context = this.currentTransaction()
    if (context && !context.collections.has(collection)) {
      throw new Error('Collection "' + collection + '" was not declared in the active ProjectFlow transaction.')
    }
  }

  private async withRead<T>(collection: ProjectFlowCollectionName, operation: () => T): Promise<T> {
    const run = () => {
      this.ensureOpen()
      this.assertTransactionCollection(collection)
      return operation()
    }
    if (this.currentTransaction()) return run()
    return this.withLock(run)
  }

  private async withWrite<T>(collection: ProjectFlowCollectionName, operation: () => T): Promise<T> {
    const context = this.currentTransaction()
    if (context) {
      this.ensureOpen()
      this.assertTransactionCollection(collection)
      return operation()
    }

    return this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        const result = operation()
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
        return result
      } catch (error) {
        if (committed) {
          await this.restoreLastPersistedDatabase(error)
        } else {
          try { this.database.run('ROLLBACK') } catch { /* Preserve the original operation error. */ }
        }
        throw error
      }
    })
  }

  private async persistAtomically(): Promise<void> {
    const temporaryPath = this.databasePath + '.' + randomUUID() + '.tmp'
    let handle: Awaited<ReturnType<typeof open>> | undefined

    try {
      const bytes = this.database.export()
      handle = await open(temporaryPath, 'wx', 0o600)
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
      handle = undefined
      await rename(temporaryPath, this.databasePath)
    } catch (error) {
      if (handle) {
        try { await handle.close() } catch { /* Best-effort cleanup. */ }
      }
      try { await unlink(temporaryPath) } catch { /* The temporary file may not exist. */ }
      throw error
    }
  }

  private async restoreLastPersistedDatabase(originalError: unknown): Promise<void> {
    try {
      const savedBytes = new Uint8Array(await readFile(this.databasePath))
      const restoredDatabase = new this.SQL.Database(savedBytes)
      this.database.close()
      this.database = restoredDatabase
      this.configureConnection()
    } catch (restoreError) {
      this.closed = true
      throw new AggregateError(
        [originalError, restoreError],
        'A SQLite save failed and the previous on-disk database could not be reloaded. Stop ProjectFlow and restore from a verified backup.',
      )
    }
  }

  private integrityCheckSync(): string[] {
    return this.database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
  }

  private getRecordSync<K extends ProjectFlowCollectionName>(
    collection: K,
    id: string,
  ): ProjectFlowEntities[K] | undefined {
    assertRecordId(id)
    const rows = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection = ? AND id = ?',
      [collection, id],
    )[0]?.values ?? []
    const payload = rows[0]?.[0]
    if (typeof payload !== 'string') return undefined
    return JSON.parse(payload) as ProjectFlowEntities[K]
  }

  private listRecordsSync<K extends ProjectFlowCollectionName>(
    collection: K,
    options: StoreListOptions<ProjectFlowEntities[K]> = {},
  ): ProjectFlowEntities[K][] {
    const rows = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection = ? ORDER BY id',
      [collection],
    )[0]?.values ?? []
    let records = rows.map(row => {
      const payload = row[0]
      if (typeof payload !== 'string') throw new Error('A stored ProjectFlow record has invalid JSON payload data.')
      return JSON.parse(payload) as ProjectFlowEntities[K]
    })

    if (options.where) records = records.filter(record => matches(record, options.where!))

    if (options.orderBy) {
      const field = String(options.orderBy)
      records = [...records].sort((left, right) => compareValues(
        (left as unknown as Record<string, unknown>)[field],
        (right as unknown as Record<string, unknown>)[field],
      ))
      if (options.direction === 'desc') records.reverse()
    }

    if (options.limit !== undefined) {
      records = records.slice(0, Math.max(0, Math.trunc(options.limit)))
    }
    return records
  }

  async getRecord<K extends ProjectFlowCollectionName>(
    collection: K,
    id: string,
  ): Promise<ProjectFlowEntities[K] | undefined> {
    return this.withRead(collection, () => this.getRecordSync(collection, id))
  }

  async listRecords<K extends ProjectFlowCollectionName>(
    collection: K,
    options: StoreListOptions<ProjectFlowEntities[K]> = {},
  ): Promise<ProjectFlowEntities[K][]> {
    return this.withRead(collection, () => this.listRecordsSync(collection, options))
  }

  async insertRecord<K extends ProjectFlowCollectionName>(
    collection: K,
    record: ProjectFlowEntities[K],
  ): Promise<void> {
    return this.withWrite(collection, () => {
      assertRecordId(record.id)
      this.database.run(
        'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?)',
        [collection, record.id, JSON.stringify(record)],
      )
    })
  }

  async insertManyRecords<K extends ProjectFlowCollectionName>(
    collection: K,
    records: readonly ProjectFlowEntities[K][],
  ): Promise<void> {
    if (records.length === 0) return
    return this.withWrite(collection, () => {
      for (const record of records) {
        assertRecordId(record.id)
        this.database.run(
          'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?)',
          [collection, record.id, JSON.stringify(record)],
        )
      }
    })
  }

  async upsertRecord<K extends ProjectFlowCollectionName>(
    collection: K,
    record: ProjectFlowEntities[K],
  ): Promise<void> {
    return this.withWrite(collection, () => {
      assertRecordId(record.id)
      this.database.run(
        'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?) '
        + 'ON CONFLICT(collection, id) DO UPDATE SET payload_json = excluded.payload_json',
        [collection, record.id, JSON.stringify(record)],
      )
    })
  }

  async upsertManyRecords<K extends ProjectFlowCollectionName>(
    collection: K,
    records: readonly ProjectFlowEntities[K][],
  ): Promise<void> {
    if (records.length === 0) return
    return this.withWrite(collection, () => {
      for (const record of records) {
        assertRecordId(record.id)
        this.database.run(
          'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?) '
          + 'ON CONFLICT(collection, id) DO UPDATE SET payload_json = excluded.payload_json',
          [collection, record.id, JSON.stringify(record)],
        )
      }
    })
  }

  async updateRecord<K extends ProjectFlowCollectionName>(
    collection: K,
    id: string,
    changes: Partial<Omit<ProjectFlowEntities[K], 'id'>>,
  ): Promise<boolean> {
    return this.withWrite(collection, () => {
      assertRecordId(id)
      const existing = this.getRecordSync(collection, id)
      if (!existing) return false
      const safeChanges = { ...changes } as Record<string, unknown>
      delete safeChanges.id
      const updated = { ...existing, ...safeChanges, id } as ProjectFlowEntities[K]
      this.database.run(
        'UPDATE projectflow_entities SET payload_json = ? WHERE collection = ? AND id = ?',
        [JSON.stringify(updated), collection, id],
      )
      return true
    })
  }

  async removeRecord(collection: ProjectFlowCollectionName, id: string): Promise<void> {
    return this.withWrite(collection, () => {
      assertRecordId(id)
      this.database.run(
        'DELETE FROM projectflow_entities WHERE collection = ? AND id = ?',
        [collection, id],
      )
    })
  }

  async removeManyRecords(collection: ProjectFlowCollectionName, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return
    return this.withWrite(collection, () => {
      for (const id of ids) {
        assertRecordId(id)
        this.database.run(
          'DELETE FROM projectflow_entities WHERE collection = ? AND id = ?',
          [collection, id],
        )
      }
    })
  }

  async clearRecords(collection: ProjectFlowCollectionName): Promise<void> {
    return this.withWrite(collection, () => {
      this.database.run('DELETE FROM projectflow_entities WHERE collection = ?', [collection])
    })
  }

  async verifyIntegrity(): Promise<string[]> {
    return this.withLock(() => {
      this.ensureOpen()
      return this.integrityCheckSync()
    })
  }

  async exportDatabase(): Promise<Uint8Array> {
    return this.withLock(() => {
      this.ensureOpen()
      return new Uint8Array(this.database.export())
    })
  }

  async getRecordCounts(): Promise<Record<ProjectFlowCollectionName, number>> {
    return this.withLock(() => {
      this.ensureOpen()
      const counts = Object.fromEntries(PROJECTFLOW_COLLECTIONS.map(name => [name, 0])) as Record<ProjectFlowCollectionName, number>
      const rows = this.database.exec(
        'SELECT collection, COUNT(*) AS record_count FROM projectflow_entities GROUP BY collection',
      )[0]?.values ?? []
      for (const row of rows) {
        const collection = String(row[0]) as ProjectFlowCollectionName
        if (PROJECTFLOW_COLLECTIONS.includes(collection)) counts[collection] = Number(row[1])
      }
      return counts
    })
  }

  async transaction<T>(
    collections: readonly ProjectFlowCollectionName[],
    operation: () => Promise<T>,
  ): Promise<T> {
    if (collections.length === 0) {
      throw new Error('A ProjectFlow transaction must include at least one collection.')
    }

    const uniqueCollections = [...new Set(collections)]
    for (const collection of uniqueCollections) {
      if (!PROJECTFLOW_COLLECTIONS.includes(collection)) {
        throw new Error('The ProjectFlow transaction contains an unknown collection.')
      }
    }

    const current = this.currentTransaction()
    if (current) {
      for (const collection of uniqueCollections) {
        if (!current.collections.has(collection)) {
          throw new Error('A nested transaction cannot expand the parent collection scope.')
        }
      }

      const savepoint = 'projectflow_nested_' + randomUUID().replaceAll('-', '')
      this.database.run('SAVEPOINT ' + savepoint)
      try {
        const result = await operation()
        this.database.run('RELEASE SAVEPOINT ' + savepoint)
        return result
      } catch (error) {
        try {
          this.database.run('ROLLBACK TO SAVEPOINT ' + savepoint)
          this.database.run('RELEASE SAVEPOINT ' + savepoint)
        } catch {
          /* Preserve the original nested transaction error. */
        }
        throw error
      }
    }

    return this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      const context: TransactionContext = {
        owner: this,
        collections: new Set(uniqueCollections),
        active: true,
      }
      try {
        const result = await this.transactionContext.run(context, operation)
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
        return result
      } catch (error) {
        if (committed) {
          await this.restoreLastPersistedDatabase(error)
        } else {
          try { this.database.run('ROLLBACK') } catch { /* Preserve the original transaction error. */ }
        }
        throw error
      } finally {
        context.active = false
      }
    })
  }

  async close(): Promise<void> {
    await this.withLock(async () => {
      if (this.closed) return
      await this.persistAtomically()
      this.database.close()
      this.closed = true
    })
  }
}

class SqliteEntityStore<K extends ProjectFlowCollectionName> implements EntityStore<ProjectFlowEntities[K]> {
  constructor(
    private readonly owner: SqliteProjectFlowStore,
    private readonly collection: K,
  ) {}

  getById(id: string): Promise<ProjectFlowEntities[K] | undefined> {
    return this.owner.getRecord(this.collection, id)
  }

  list(options?: StoreListOptions<ProjectFlowEntities[K]>): Promise<ProjectFlowEntities[K][]> {
    return this.owner.listRecords(this.collection, options)
  }

  findMany(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K][]> {
    return this.list({ where })
  }

  async findOne(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K] | undefined> {
    return (await this.list({ where, limit: 1 }))[0]
  }

  insert(record: ProjectFlowEntities[K]): Promise<void> {
    return this.owner.insertRecord(this.collection, record)
  }

  insertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> {
    return this.owner.insertManyRecords(this.collection, records)
  }

  upsert(record: ProjectFlowEntities[K]): Promise<void> {
    return this.owner.upsertRecord(this.collection, record)
  }

  upsertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> {
    return this.owner.upsertManyRecords(this.collection, records)
  }

  update(id: string, changes: Partial<Omit<ProjectFlowEntities[K], 'id'>>): Promise<boolean> {
    return this.owner.updateRecord(this.collection, id, changes)
  }

  remove(id: string): Promise<void> {
    return this.owner.removeRecord(this.collection, id)
  }

  removeMany(ids: readonly string[]): Promise<void> {
    return this.owner.removeManyRecords(this.collection, ids)
  }

  clear(): Promise<void> {
    return this.owner.clearRecords(this.collection)
  }
}
