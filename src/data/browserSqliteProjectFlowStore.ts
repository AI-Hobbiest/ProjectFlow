import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import {
  PROJECTFLOW_COLLECTIONS,
  type EntityStore,
  type ProjectFlowCollectionName,
  type ProjectFlowDataStore,
  type ProjectFlowLocalCredentialStore,
  type ProjectFlowEntities,
  type StoreListOptions,
} from './storageContracts'
import {
  listAppliedProjectFlowMigrations,
  migrateProjectFlowSqliteSchema,
  normalizeProjectFlowUsername,
  type AppliedSchemaMigration,
  type LocalCredentialRecord,
} from './sqliteMigrations'

export interface ProjectFlowBrowserFile {
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface ProjectFlowBrowserWritable {
  write(data: BufferSource): Promise<void>
  close(): Promise<void>
  abort?(): Promise<void>
}

export interface ProjectFlowBrowserFileHandle {
  readonly name: string
  getFile(): Promise<ProjectFlowBrowserFile>
  createWritable(options?: { keepExistingData?: boolean }): Promise<ProjectFlowBrowserWritable>
  queryPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<PermissionState>
}

export interface BrowserSqliteOpenOptions {
  sqlJs?: SqlJsStatic
  now?: () => string
}

type TransactionScope = {
  collections: ReadonlySet<ProjectFlowCollectionName>
  active: boolean
}

let sqlJsPromise: Promise<SqlJsStatic> | undefined
async function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({ locateFile: () => wasmUrl })
  }
  return sqlJsPromise
}

function matches<T>(record: T, where: Readonly<Partial<T>>): boolean {
  const row = record as unknown as Record<string, unknown>
  return Object.entries(where).every(([field, value]) => row[field] === value)
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0
  if (left === null || left === undefined) return -1
  if (right === null || right === undefined) return 1
  if (typeof left === 'number' && typeof right === 'number') return left < right ? -1 : 1
  if (typeof left === 'boolean' && typeof right === 'boolean') return left ? 1 : -1
  const a = String(left), b = String(right)
  return a < b ? -1 : a > b ? 1 : 0
}

function assertId(id: string): void {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Every ProjectFlow record must have a non-empty string ID.')
}

/**
 * Browser-hosted SQLite adapter. It operates on a user-selected local .sqlite
 * file through the File System Access API. IndexedDB is not used for business
 * records; the selected SQLite file is the persistent data repository.
 *
 * The adapter persists the complete SQLite byte image on each committed
 * transaction. It is intentionally separate from the Node file adapter so no
 * Node-only module can enter the GitHub Pages browser bundle.
 */
export class BrowserSqliteProjectFlowStore implements ProjectFlowDataStore, ProjectFlowLocalCredentialStore {
  readonly databaseName: string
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

  private readonly SQL: SqlJsStatic
  private database: Database
  private readonly handle: ProjectFlowBrowserFileHandle
  private lastPersistedBytes: Uint8Array
  private lockTail: Promise<void> = Promise.resolve()
  private transactionScope: TransactionScope | undefined
  private closed = false

  private constructor(SQL: SqlJsStatic, database: Database, handle: ProjectFlowBrowserFileHandle, bytes: Uint8Array) {
    this.SQL = SQL
    this.database = database
    this.handle = handle
    this.databaseName = handle.name
    this.lastPersistedBytes = bytes
    this.projects = new BrowserSqliteEntityStore(this, 'projects')
    this.lifecycle = new BrowserSqliteEntityStore(this, 'lifecycle')
    this.milestones = new BrowserSqliteEntityStore(this, 'milestones')
    this.workItems = new BrowserSqliteEntityStore(this, 'workItems')
    this.risks = new BrowserSqliteEntityStore(this, 'risks')
    this.governance = new BrowserSqliteEntityStore(this, 'governance')
    this.audit = new BrowserSqliteEntityStore(this, 'audit')
    this.users = new BrowserSqliteEntityStore(this, 'users')
    this.memberships = new BrowserSqliteEntityStore(this, 'memberships')
    this.employees = new BrowserSqliteEntityStore(this, 'employees')
    this.resourceAllocations = new BrowserSqliteEntityStore(this, 'resourceAllocations')
  }

  static async open(
    handle: ProjectFlowBrowserFileHandle,
    options: BrowserSqliteOpenOptions = {},
  ): Promise<BrowserSqliteProjectFlowStore> {
    const permission = await handle.queryPermission?.({ mode: 'readwrite' })
    const granted = permission === undefined || permission === 'granted'
      || await handle.requestPermission?.({ mode: 'readwrite' }) === 'granted'
    if (!granted) throw new Error('ProjectFlow needs read/write permission for the selected SQLite file.')

    const SQL = options.sqlJs ?? await loadSqlJs()
    const file = await handle.getFile()
    const existingBytes = file.size ? new Uint8Array(await file.arrayBuffer()) : undefined
    const database = existingBytes ? new SQL.Database(existingBytes) : new SQL.Database()
    const store = new BrowserSqliteProjectFlowStore(SQL, database, handle, existingBytes ?? new Uint8Array())

    try {
      database.run('PRAGMA foreign_keys = ON')
      database.run('PRAGMA journal_mode = MEMORY')
      database.run('PRAGMA temp_store = MEMORY')
      const migrations = migrateProjectFlowSqliteSchema(database, {
        isNewDatabase: existingBytes === undefined,
        now: options.now,
      })
      const integrity = database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
      if (integrity.length !== 1 || integrity[0] !== 'ok') {
        throw new Error('SQLite integrity check failed: ' + integrity.join('; '))
      }
      if (existingBytes === undefined || migrations.length > 0) await store.persistAtomically()
      return store
    } catch (error) {
      database.close()
      store.closed = true
      throw error
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error('The ProjectFlow SQLite database is closed.')
  }

  private async withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.lockTail
    let release!: () => void
    this.lockTail = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }

  private assertScope(collection: ProjectFlowCollectionName): void {
    if (this.transactionScope?.active && !this.transactionScope.collections.has(collection)) {
      throw new Error('Collection "' + collection + '" was not declared in the active ProjectFlow transaction.')
    }
  }

  private async read<T>(collection: ProjectFlowCollectionName, operation: () => T): Promise<T> {
    const run = () => {
      this.ensureOpen()
      this.assertScope(collection)
      return operation()
    }
    if (this.transactionScope?.active) return run()
    return this.withLock(run)
  }

  private async write<T>(collection: ProjectFlowCollectionName, operation: () => T): Promise<T> {
    if (this.transactionScope?.active) {
      this.ensureOpen()
      this.assertScope(collection)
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
        if (committed) await this.restoreLastPersistedDatabase(error)
        else { try { this.database.run('ROLLBACK') } catch { /* preserve first error */ } }
        throw error
      }
    })
  }

  private async persistAtomically(): Promise<void> {
    const bytes = new Uint8Array(this.database.export())
    let writable: ProjectFlowBrowserWritable | undefined
    try {
      writable = await this.handle.createWritable({ keepExistingData: false })
      await writable.write(bytes)
      await writable.close()
      writable = undefined
      this.lastPersistedBytes = bytes
    } catch (error) {
      if (writable?.abort) {
        try { await writable.abort() } catch { /* preserve first failure */ }
      }
      throw error
    }
  }

  private async restoreLastPersistedDatabase(originalError: unknown): Promise<void> {
    try {
      const restored = new this.SQL.Database(this.lastPersistedBytes)
      this.database.close()
      this.database = restored
      this.database.run('PRAGMA foreign_keys = ON')
    } catch (restoreError) {
      this.closed = true
      throw new AggregateError([originalError, restoreError],
        'A SQLite save failed and the in-memory database could not be restored. Reopen ProjectFlow from a verified SQLite backup.')
    }
  }

  private getRecordSync<K extends ProjectFlowCollectionName>(collection: K, id: string): ProjectFlowEntities[K] | undefined {
    assertId(id)
    const rows = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection = ? AND id = ?',
      [collection, id],
    )[0]?.values ?? []
    const payload = rows[0]?.[0]
    return typeof payload === 'string' ? JSON.parse(payload) as ProjectFlowEntities[K] : undefined
  }

  private listRecordsSync<K extends ProjectFlowCollectionName>(collection: K, options: StoreListOptions<ProjectFlowEntities[K]> = {}): ProjectFlowEntities[K][] {
    const rows = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection = ? ORDER BY id',
      [collection],
    )[0]?.values ?? []
    let records = rows.map(row => {
      if (typeof row[0] !== 'string') throw new Error('A stored ProjectFlow record has an invalid SQLite payload.')
      return JSON.parse(row[0]) as ProjectFlowEntities[K]
    })
    if (options.where) records = records.filter(row => matches(row, options.where!))
    if (options.orderBy) {
      const field = String(options.orderBy)
      records = [...records].sort((a, b) => compareValues(
        (a as unknown as Record<string, unknown>)[field],
        (b as unknown as Record<string, unknown>)[field],
      ))
      if (options.direction === 'desc') records.reverse()
    }
    if (options.limit !== undefined) records = records.slice(0, Math.max(0, Math.trunc(options.limit)))
    return records
  }

  async getRecord<K extends ProjectFlowCollectionName>(collection: K, id: string): Promise<ProjectFlowEntities[K] | undefined> {
    return this.read(collection, () => this.getRecordSync(collection, id))
  }

  async listRecords<K extends ProjectFlowCollectionName>(collection: K, options?: StoreListOptions<ProjectFlowEntities[K]>): Promise<ProjectFlowEntities[K][]> {
    return this.read(collection, () => this.listRecordsSync(collection, options))
  }

  async insertRecord<K extends ProjectFlowCollectionName>(collection: K, record: ProjectFlowEntities[K]): Promise<void> {
    return this.write(collection, () => {
      assertId(record.id)
      this.database.run('INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?)',
        [collection, record.id, JSON.stringify(record)])
    })
  }

  async insertManyRecords<K extends ProjectFlowCollectionName>(collection: K, records: readonly ProjectFlowEntities[K][]): Promise<void> {
    if (!records.length) return
    return this.write(collection, () => {
      for (const record of records) {
        assertId(record.id)
        this.database.run('INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?)',
          [collection, record.id, JSON.stringify(record)])
      }
    })
  }

  async upsertRecord<K extends ProjectFlowCollectionName>(collection: K, record: ProjectFlowEntities[K]): Promise<void> {
    return this.write(collection, () => {
      assertId(record.id)
      this.database.run(
        'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
        + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
        [collection, record.id, JSON.stringify(record)],
      )
    })
  }

  async upsertManyRecords<K extends ProjectFlowCollectionName>(collection: K, records: readonly ProjectFlowEntities[K][]): Promise<void> {
    if (!records.length) return
    return this.write(collection, () => {
      for (const record of records) {
        assertId(record.id)
        this.database.run(
          'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
          + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
          [collection, record.id, JSON.stringify(record)],
        )
      }
    })
  }

  async updateRecord<K extends ProjectFlowCollectionName>(collection: K, id: string, changes: Partial<Omit<ProjectFlowEntities[K], 'id'>>): Promise<boolean> {
    return this.write(collection, () => {
      assertId(id)
      const existing = this.getRecordSync(collection, id)
      if (!existing) return false
      const safeChanges = { ...changes } as Record<string, unknown>
      delete safeChanges.id
      const updated = { ...existing, ...safeChanges, id } as ProjectFlowEntities[K]
      this.database.run('UPDATE projectflow_entities SET payload_json = ? WHERE collection = ? AND id = ?',
        [JSON.stringify(updated), collection, id])
      return true
    })
  }

  async removeRecord(collection: ProjectFlowCollectionName, id: string): Promise<void> {
    return this.write(collection, () => {
      assertId(id)
      this.database.run('DELETE FROM projectflow_entities WHERE collection = ? AND id = ?', [collection, id])
    })
  }

  async removeManyRecords(collection: ProjectFlowCollectionName, ids: readonly string[]): Promise<void> {
    if (!ids.length) return
    return this.write(collection, () => {
      const statement = this.database.prepare('DELETE FROM projectflow_entities WHERE collection = ? AND id = ?')
      try {
        for (const id of ids) { assertId(id); statement.run([collection, id]) }
      } finally { statement.free() }
    })
  }

  async clearRecords(collection: ProjectFlowCollectionName): Promise<void> {
    return this.write(collection, () => {
      this.database.run('DELETE FROM projectflow_entities WHERE collection = ?', [collection])
    })
  }

  async getLocalCredentialByUsername(username: string): Promise<LocalCredentialRecord | undefined> {
    const normalized = normalizeProjectFlowUsername(username)
    if (!normalized) return undefined
    return this.withLock(() => {
      this.ensureOpen()
      const row = this.database.exec(
        'SELECT user_id, username, password_salt, password_hash, password_algorithm, password_iterations, created_at_utc, updated_at_utc '
        + 'FROM projectflow_local_credentials WHERE username_normalized = ? LIMIT 1',
        [normalized],
      )[0]?.values[0]
      return row ? {
        userId: String(row[0]), username: String(row[1]), passwordSalt: String(row[2]),
        passwordHash: String(row[3]), passwordAlgorithm: String(row[4]) as LocalCredentialRecord['passwordAlgorithm'],
        passwordIterations: Number(row[5]), createdAtUtc: String(row[6]), updatedAtUtc: String(row[7]),
      } : undefined
    })
  }

  async upsertLocalCredential(credential: LocalCredentialRecord): Promise<void> {
    const normalized = normalizeProjectFlowUsername(credential.username)
    if (!credential.userId.trim() || !normalized || !credential.passwordSalt.trim() || !credential.passwordHash.trim()) {
      throw new Error('A local credential requires a user ID, username, salt and password hash.')
    }
    if (credential.passwordAlgorithm !== 'PBKDF2-SHA-256'
      || !Number.isSafeInteger(credential.passwordIterations) || credential.passwordIterations < 100_000) {
      throw new Error('The local credential KDF configuration is not supported.')
    }
    await this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        this.database.run(
          'INSERT INTO projectflow_local_credentials '
          + '(user_id,username,username_normalized,password_salt,password_hash,password_algorithm,password_iterations,created_at_utc,updated_at_utc) '
          + 'VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET username=excluded.username, '
          + 'username_normalized=excluded.username_normalized,password_salt=excluded.password_salt, '
          + 'password_hash=excluded.password_hash,password_algorithm=excluded.password_algorithm, '
          + 'password_iterations=excluded.password_iterations,updated_at_utc=excluded.updated_at_utc',
          [credential.userId, credential.username.trim(), normalized, credential.passwordSalt, credential.passwordHash,
            credential.passwordAlgorithm, credential.passwordIterations, credential.createdAtUtc, credential.updatedAtUtc],
        )
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
      } catch (error) {
        if (committed) await this.restoreLastPersistedDatabase(error)
        else { try { this.database.run('ROLLBACK') } catch { /* preserve first error */ } }
        throw error
      }
    })
  }

  async getLocalCredentialByUserId(userId: string): Promise<LocalCredentialRecord | undefined> {
    if (!userId.trim()) return undefined
    return this.withLock(() => {
      this.ensureOpen()
      const row = this.database.exec(
        'SELECT user_id, username, password_salt, password_hash, password_algorithm, password_iterations, created_at_utc, updated_at_utc '
        + 'FROM projectflow_local_credentials WHERE user_id = ? LIMIT 1',
        [userId],
      )[0]?.values[0]
      return row ? {
        userId: String(row[0]), username: String(row[1]), passwordSalt: String(row[2]),
        passwordHash: String(row[3]), passwordAlgorithm: String(row[4]) as LocalCredentialRecord['passwordAlgorithm'],
        passwordIterations: Number(row[5]), createdAtUtc: String(row[6]), updatedAtUtc: String(row[7]),
      } : undefined
    })
  }

  async removeLocalCredential(userId: string): Promise<void> {
    if (!userId.trim()) return
    await this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        this.database.run('DELETE FROM projectflow_local_credentials WHERE user_id = ?', [userId])
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
      } catch (error) {
        if (committed) await this.restoreLastPersistedDatabase(error)
        else { try { this.database.run('ROLLBACK') } catch { /* preserve original error */ } }
        throw error
      }
    })
  }

  async verifyIntegrity(): Promise<string[]> {
    return this.withLock(() => {
      this.ensureOpen()
      return this.database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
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
      const rows = this.database.exec('SELECT collection, COUNT(*) FROM projectflow_entities GROUP BY collection')[0]?.values ?? []
      for (const row of rows) counts[String(row[0]) as ProjectFlowCollectionName] = Number(row[1])
      return counts
    })
  }

  async listSchemaMigrations(): Promise<AppliedSchemaMigration[]> {
    return this.withLock(() => {
      this.ensureOpen()
      return listAppliedProjectFlowMigrations(this.database)
    })
  }

  async transaction<T>(collections: readonly ProjectFlowCollectionName[], operation: () => Promise<T>): Promise<T> {
    if (!collections.length) throw new Error('A ProjectFlow transaction must include at least one collection.')
    const unique = [...new Set(collections)]
    for (const name of unique) if (!PROJECTFLOW_COLLECTIONS.includes(name)) throw new Error('The ProjectFlow transaction contains an unknown collection.')
    if (this.transactionScope?.active) {
      for (const name of unique) if (!this.transactionScope.collections.has(name)) throw new Error('A nested transaction cannot expand the parent collection scope.')
      const savepoint = 'pf_nested_' + Math.random().toString(36).slice(2)
      this.database.run('SAVEPOINT ' + savepoint)
      try {
        const result = await operation()
        this.database.run('RELEASE SAVEPOINT ' + savepoint)
        return result
      } catch (error) {
        this.database.run('ROLLBACK TO SAVEPOINT ' + savepoint)
        this.database.run('RELEASE SAVEPOINT ' + savepoint)
        throw error
      }
    }
    return this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      const scope: TransactionScope = { collections: new Set(unique), active: true }
      this.transactionScope = scope
      let committed = false
      try {
        const result = await operation()
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
        return result
      } catch (error) {
        if (committed) await this.restoreLastPersistedDatabase(error)
        else { try { this.database.run('ROLLBACK') } catch { /* preserve original error */ } }
        throw error
      } finally {
        scope.active = false
        this.transactionScope = undefined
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

class BrowserSqliteEntityStore<K extends ProjectFlowCollectionName> implements EntityStore<ProjectFlowEntities[K]> {
  constructor(private readonly owner: BrowserSqliteProjectFlowStore, private readonly collection: K) {}
  getById(id: string): Promise<ProjectFlowEntities[K] | undefined> { return this.owner.getRecord(this.collection, id) }
  list(options?: StoreListOptions<ProjectFlowEntities[K]>): Promise<ProjectFlowEntities[K][]> { return this.owner.listRecords(this.collection, options) }
  findMany(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K][]> { return this.list({ where }) }
  async findOne(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K] | undefined> { return (await this.list({ where, limit: 1 }))[0] }
  insert(record: ProjectFlowEntities[K]): Promise<void> { return this.owner.insertRecord(this.collection, record) }
  insertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> { return this.owner.insertManyRecords(this.collection, records) }
  upsert(record: ProjectFlowEntities[K]): Promise<void> { return this.owner.upsertRecord(this.collection, record) }
  upsertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> { return this.owner.upsertManyRecords(this.collection, records) }
  update(id: string, changes: Partial<Omit<ProjectFlowEntities[K], 'id'>>): Promise<boolean> { return this.owner.updateRecord(this.collection, id, changes) }
  remove(id: string): Promise<void> { return this.owner.removeRecord(this.collection, id) }
  removeMany(ids: readonly string[]): Promise<void> { return this.owner.removeManyRecords(this.collection, ids) }
  clear(): Promise<void> { return this.owner.clearRecords(this.collection) }
}

/** File pickers must be called from a direct user gesture (button click). */
export async function pickExistingProjectFlowSqliteFile(): Promise<ProjectFlowBrowserFileHandle> {
  const browserWindow = window as unknown as {
    showOpenFilePicker?: (options: unknown) => Promise<ProjectFlowBrowserFileHandle[]>
  }
  if (!browserWindow.showOpenFilePicker) {
    throw new Error('This browser does not support selecting a local SQLite file. Use the manual sync-package workflow or a supported Chromium desktop browser.')
  }
  const [handle] = await browserWindow.showOpenFilePicker({
    multiple: false,
    types: [{ description: 'ProjectFlow SQLite database', accept: { 'application/vnd.sqlite3': ['.sqlite', '.db'] } }],
  })
  if (!handle) throw new Error('No ProjectFlow SQLite database was selected.')
  return handle
}

export async function createProjectFlowSqliteFile(): Promise<ProjectFlowBrowserFileHandle> {
  const browserWindow = window as unknown as {
    showSaveFilePicker?: (options: unknown) => Promise<ProjectFlowBrowserFileHandle>
  }
  if (!browserWindow.showSaveFilePicker) {
    throw new Error('This browser cannot create a local SQLite file. Use a supported Chromium desktop browser.')
  }
  return browserWindow.showSaveFilePicker({
    suggestedName: 'ProjectFlow.sqlite',
    types: [{ description: 'ProjectFlow SQLite database', accept: { 'application/vnd.sqlite3': ['.sqlite'] } }],
  })
}
