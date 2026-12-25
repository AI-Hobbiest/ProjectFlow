import type { WorkspaceUser } from '../domain/workspaceUser'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import {
  PROJECTFLOW_COLLECTIONS,
  type EntityStore,
  type ProjectFlowCollectionName,
  type ProjectFlowDataStore,
  type ProjectFlowLocalCredentialStore,
  type ProjectFlowLocalDeviceKeyRecord,
  type ProjectFlowSyncStore,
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
export class BrowserSqliteProjectFlowStore implements ProjectFlowDataStore, ProjectFlowLocalCredentialStore, ProjectFlowSyncStore {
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
        await this.captureSyncSnapshot()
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

  private syncMetadataValue<T>(key: string): T | undefined {
    const row = this.database.exec(
      'SELECT metadata_value_json FROM projectflow_sync_metadata WHERE metadata_key = ?',
      [key],
    )[0]?.values[0]
    return row ? JSON.parse(String(row[0])) as T : undefined
  }

  private setSyncMetadataValue(key: string, value: unknown): void {
    const json = JSON.stringify(value)
    if (json === undefined) throw new Error('Sync metadata must be JSON serialisable.')
    this.database.run(
      'INSERT INTO projectflow_sync_metadata(metadata_key,metadata_value_json) VALUES(?,?) '
      + 'ON CONFLICT(metadata_key) DO UPDATE SET metadata_value_json=excluded.metadata_value_json',
      [key, json],
    )
  }

  private async sha256(value: string): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  }

  private assertSyncEvent(event: Record<string, unknown>): void {
    const requiredString = (field: string) => {
      if (typeof event[field] !== 'string' || !(event[field] as string).trim()) {
        throw new Error('A sync event requires a non-empty ' + field + '.')
      }
    }
    for (const field of ['eventId','hubId','sourceDeviceId','actorId','actorRole','occurredAtUtc','entityId']) requiredString(field)
    if (!PROJECTFLOW_COLLECTIONS.includes(event.entity as ProjectFlowCollectionName)) throw new Error('A sync event contains an unsupported collection.')
    if (event.operation !== 'upsert' && event.operation !== 'delete') throw new Error('A sync event operation must be upsert or delete.')
    if (!Number.isSafeInteger(event.sequence) || Number(event.sequence) < 1) throw new Error('A sync event sequence must be a positive safe integer.')
    if (!Number.isSafeInteger(event.baseRevision) || Number(event.baseRevision) < 0
      || !Number.isSafeInteger(event.revision) || Number(event.revision) !== Number(event.baseRevision) + 1) {
      throw new Error('A sync event must advance exactly one record revision.')
    }
    const projectScopedCollections = new Set(['lifecycle','milestones','workItems','risks','governance','audit','resourceAllocations'])
    if (projectScopedCollections.has(String(event.entity)) && (typeof event.projectId !== 'string' || !event.projectId.trim())) {
      throw new Error('A project-scoped sync event must include its project ID.')
    }
    if (event.entity === 'projects' && event.projectId !== event.entityId) {
      throw new Error('A project sync event must be scoped to its own project ID.')
    }
    if (event.entity !== 'projects' && event.projectId !== undefined && typeof event.projectId !== 'string') {
      throw new Error('A sync event project ID must be a string when provided.')
    }
    if (event.operation === 'upsert') {
      const record = event.record
      if (typeof record !== 'object' || record === null || Array.isArray(record)
        || (record as Record<string, unknown>).id !== event.entityId) {
        throw new Error('A sync upsert must contain a record whose ID matches entityId.')
      }
      const recordProjectId = (record as Record<string, unknown>).projectId
      if (typeof recordProjectId === 'string' && event.projectId !== recordProjectId) {
        throw new Error('A sync event project scope must match the projectId stored in its record.')
      }
    } else if (event.record !== undefined) throw new Error('A sync delete event must not contain a record.')
  }

  private async captureSyncSnapshot(): Promise<number> {
    const identity = this.syncMetadataValue<{hubId?:string;deviceId?:string;actorId?:string;actorRole?:string}>('identity')
    if (!identity?.hubId || !identity.deviceId || !identity.actorId || !identity.actorRole) return 0

    // The only full-table pass is the one-time device bootstrap. Normal writes
    // are captured by SQLite triggers into this indexed, transaction-local queue.
    const bootstrapKey = 'sync:delta-bootstrap:' + identity.deviceId
    if (!this.syncMetadataValue<boolean>(bootstrapKey)) {
      this.database.run(
        "INSERT OR IGNORE INTO projectflow_sync_change_queue(collection,entity_id,operation) "
        + "SELECT collection,id,'upsert' FROM projectflow_entities",
      )
      this.setSyncMetadataValue(bootstrapKey, true)
    }

    const sequenceKey = 'device-sequence:' + identity.deviceId
    let sequence = Number(this.syncMetadataValue<number>(sequenceKey) ?? 0)
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('The SQLite sync device sequence is invalid.')
    const changes = this.database.exec(
      'SELECT collection,entity_id FROM projectflow_sync_change_queue ORDER BY collection,entity_id',
    )[0]?.values ?? []
    const now = new Date().toISOString()
    let created = 0

    for (const change of changes) {
      const collection = String(change[0]) as ProjectFlowCollectionName
      const entityId = String(change[1])
      if (!PROJECTFLOW_COLLECTIONS.includes(collection)) throw new Error('The SQLite delta queue contains an unsupported collection.')
      const currentRow = this.database.exec(
        'SELECT payload_json FROM projectflow_entities WHERE collection=? AND id=?',
        [collection, entityId],
      )[0]?.values[0]
      const currentPayload = typeof currentRow?.[0] === 'string' ? String(currentRow[0]) : undefined
      const stateRow = this.database.exec(
        'SELECT revision,deleted,payload_json FROM projectflow_sync_record_state WHERE collection=? AND entity_id=?',
        [collection, entityId],
      )[0]?.values[0]
      const baseRevision = stateRow ? Number(stateRow[0]) : 0
      const wasDeleted = stateRow ? Number(stateRow[1]) === 1 : false
      const previousPayload = stateRow && typeof stateRow[2] === 'string' ? String(stateRow[2]) : undefined

      if (currentPayload !== undefined) {
        if (!stateRow || wasDeleted || previousPayload !== currentPayload) {
          const revision = baseRevision + 1
          const record = JSON.parse(currentPayload) as Record<string, unknown>
          sequence += 1
          const event: Record<string, unknown> = {
            eventId: crypto.randomUUID(), hubId: identity.hubId, sourceDeviceId: identity.deviceId,
            sequence, actorId: identity.actorId, actorRole: identity.actorRole, occurredAtUtc: now,
            entity: collection, entityId, operation: 'upsert', baseRevision, revision,
            projectId: collection === 'projects' ? entityId : record.projectId as string | undefined,
            record,
          }
          this.assertSyncEvent(event)
          this.database.run(
            'INSERT INTO projectflow_sync_outbox(event_id,source_device_id,sequence,event_json,created_at_utc) VALUES(?,?,?,?,?)',
            [String(event.eventId), String(event.sourceDeviceId), Number(event.sequence), JSON.stringify(event), now],
          )
          this.database.run(
            'INSERT INTO projectflow_sync_record_state(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) '
            + 'VALUES(?,?,?,0,?,?,?) ON CONFLICT(collection,entity_id) DO UPDATE SET '
            + 'revision=excluded.revision,deleted=0,payload_hash=excluded.payload_hash,payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
            [collection, entityId, revision, await this.sha256(currentPayload), currentPayload, now],
          )
          created += 1
        }
      } else if (stateRow && !wasDeleted) {
        const revision = baseRevision + 1
        const previousRecord = previousPayload ? JSON.parse(previousPayload) as Record<string, unknown> : undefined
        sequence += 1
        const event: Record<string, unknown> = {
          eventId: crypto.randomUUID(), hubId: identity.hubId, sourceDeviceId: identity.deviceId,
          sequence, actorId: identity.actorId, actorRole: identity.actorRole, occurredAtUtc: now,
          entity: collection, entityId, operation: 'delete', baseRevision, revision,
          projectId: collection === 'projects' ? entityId : previousRecord?.projectId as string | undefined,
        }
        this.assertSyncEvent(event)
        this.database.run(
          'INSERT INTO projectflow_sync_outbox(event_id,source_device_id,sequence,event_json,created_at_utc) VALUES(?,?,?,?,?)',
          [String(event.eventId), String(event.sourceDeviceId), Number(event.sequence), JSON.stringify(event), now],
        )
        this.database.run(
          'UPDATE projectflow_sync_record_state SET revision=?,deleted=1,payload_hash=?,payload_json=NULL,updated_at_utc=? '
          + 'WHERE collection=? AND entity_id=?',
          [revision, await this.sha256('deleted:' + collection + ':' + entityId + ':' + revision), now, collection, entityId],
        )
        created += 1
      }

      this.database.run(
        'DELETE FROM projectflow_sync_change_queue WHERE collection=? AND entity_id=?',
        [collection, entityId],
      )
    }
    if (created) this.setSyncMetadataValue(sequenceKey, sequence)
    return created
  }

  private async withSyncRead<T>(operation: () => T): Promise<T> {
    return this.withLock(() => { this.ensureOpen(); return operation() })
  }

  private async withSyncWrite<T>(operation: () => T | Promise<T>, captureChanges = false): Promise<T> {
    return this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        const result = await operation()
        if (captureChanges) await this.captureSyncSnapshot()
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
        return result
      } catch (error) {
        if (committed) await this.restoreLastPersistedDatabase(error)
        else { try { this.database.run('ROLLBACK') } catch { /* preserve original error */ } }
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

  async upsertLocalUserAndCredential(user: WorkspaceUser, credential: LocalCredentialRecord): Promise<void> {
    if (!user.id || user.id !== credential.userId) throw new Error('The local credential user ID must match the SQLite user profile.')
    const normalized = normalizeProjectFlowUsername(credential.username)
    if (!normalized || !credential.passwordSalt.trim() || !credential.passwordHash.trim()) throw new Error('A local credential requires a username, salt and password hash.')
    if (credential.passwordAlgorithm !== 'PBKDF2-SHA-256' || !Number.isSafeInteger(credential.passwordIterations) || credential.passwordIterations < 100_000) {
      throw new Error('The local credential KDF configuration is not supported.')
    }
    await this.withSyncWrite(async () => {
      this.database.run(
        'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
        + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
        ['users', user.id, JSON.stringify(user)],
      )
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
    }, true)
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

  private ensureLocalDeviceKeyTable(): void {
    this.database.run('CREATE TABLE IF NOT EXISTS projectflow_local_migrations (version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at_utc TEXT NOT NULL)')
    this.database.run('CREATE TABLE IF NOT EXISTS projectflow_local_device_keys (hub_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,device_name TEXT NOT NULL,signer_key_id TEXT NOT NULL,signing_public_key_spki_base64 TEXT NOT NULL,encrypted_private_key_base64 TEXT NOT NULL,wrapping_salt_base64 TEXT NOT NULL,wrapping_iv_base64 TEXT NOT NULL,wrapping_iterations INTEGER NOT NULL,created_at_utc TEXT NOT NULL,updated_at_utc TEXT NOT NULL)')
    this.database.run("INSERT OR IGNORE INTO projectflow_local_migrations(version,name,applied_at_utc) VALUES(1,'encrypted-device-key-vault',datetime('now'))")
  }

  async getLocalDeviceKeyRecord(hubId: string): Promise<ProjectFlowLocalDeviceKeyRecord | undefined> {
    this.ensureLocalDeviceKeyTable()
    const row = this.database.exec('SELECT hub_id,device_id,device_name,signer_key_id,signing_public_key_spki_base64,encrypted_private_key_base64,wrapping_salt_base64,wrapping_iv_base64,wrapping_iterations,created_at_utc,updated_at_utc FROM projectflow_local_device_keys WHERE hub_id=?',[hubId])[0]?.values[0]
    if (!row) return undefined
    return { hubId:String(row[0]),deviceId:String(row[1]),deviceName:String(row[2]),signerKeyId:String(row[3]),
      signingPublicKeySpkiBase64:String(row[4]),encryptedPrivateKeyBase64:String(row[5]),wrappingSaltBase64:String(row[6]),
      wrappingIvBase64:String(row[7]),wrappingIterations:Number(row[8]),createdAtUtc:String(row[9]),updatedAtUtc:String(row[10]) }
  }

  async upsertLocalDeviceKeyRecord(record: ProjectFlowLocalDeviceKeyRecord): Promise<void> {
    this.ensureLocalDeviceKeyTable()
    await this.withSyncWrite(async () => {
      this.database.run('INSERT INTO projectflow_local_device_keys(hub_id,device_id,device_name,signer_key_id,signing_public_key_spki_base64,encrypted_private_key_base64,wrapping_salt_base64,wrapping_iv_base64,wrapping_iterations,created_at_utc,updated_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(hub_id) DO UPDATE SET device_id=excluded.device_id,device_name=excluded.device_name,signer_key_id=excluded.signer_key_id,signing_public_key_spki_base64=excluded.signing_public_key_spki_base64,encrypted_private_key_base64=excluded.encrypted_private_key_base64,wrapping_salt_base64=excluded.wrapping_salt_base64,wrapping_iv_base64=excluded.wrapping_iv_base64,wrapping_iterations=excluded.wrapping_iterations,updated_at_utc=excluded.updated_at_utc',
        [record.hubId,record.deviceId,record.deviceName,record.signerKeyId,record.signingPublicKeySpkiBase64,record.encryptedPrivateKeyBase64,record.wrappingSaltBase64,record.wrappingIvBase64,record.wrappingIterations,record.createdAtUtc,record.updatedAtUtc])
    }, false)
  }

  async configureSyncIdentity(identity: {hubId:string;deviceId:string;actorId:string;actorRole:string;deviceName?:string}): Promise<number> {
    if (![identity.hubId,identity.deviceId,identity.actorId,identity.actorRole].every(value=>value.trim())) throw new Error('A sync identity requires a hub, device, actor and active role.')
    return this.withSyncWrite(async()=>{
      const existing=this.syncMetadataValue<{hubId?:string;deviceId?:string}>('identity')
      if(existing&&(existing.hubId!==identity.hubId||existing.deviceId!==identity.deviceId)) throw new Error('This SQLite database is already bound to a different sync hub or device.')
      this.setSyncMetadataValue('identity',{hubId:identity.hubId,deviceId:identity.deviceId,actorId:identity.actorId,actorRole:identity.actorRole,deviceName:identity.deviceName??identity.deviceId})
      return existing?.deviceId ? 0 : (existing?.hubId && existing?.deviceId ? 0 : this.captureSyncSnapshot())
    })
  }

  async getSyncIdentity(): Promise<{hubId:string;deviceId:string;actorId:string;actorRole:string;deviceName:string}|undefined> {
    return this.withSyncRead(()=>{
      const value=this.syncMetadataValue<{hubId?:string;deviceId?:string;actorId?:string;actorRole?:string;deviceName?:string}>('identity')
      return value?.hubId&&value.deviceId&&value.actorId&&value.actorRole?{hubId:value.hubId,deviceId:value.deviceId,actorId:value.actorId,actorRole:value.actorRole,deviceName:value.deviceName??value.deviceId}:undefined
    })
  }

  async enqueueSyncEvents(events: readonly Record<string,unknown>[]): Promise<void> {
    if(!events.length)return
    if(events.length>5000)throw new Error('A sync journal batch cannot exceed 5,000 events.')
    await this.withSyncWrite(()=>{
      for(const event of events){
        this.assertSyncEvent(event)
        this.database.run('INSERT INTO projectflow_sync_outbox(event_id,source_device_id,sequence,event_json,created_at_utc) VALUES(?,?,?,?,?)',
          [String(event.eventId),String(event.sourceDeviceId),Number(event.sequence),JSON.stringify(event),String(event.occurredAtUtc)])
      }
    })
  }

  async listPendingSyncEvents(limit=5000): Promise<Array<{event:Record<string,unknown>;createdAtUtc:string;exportedAtUtc?:string}>> {
    if(!Number.isSafeInteger(limit)||limit<1)throw new Error('A positive sync outbox limit is required.')
    return this.withSyncRead(()=>{
      const rows=this.database.exec('SELECT event_json,created_at_utc,exported_at_utc FROM projectflow_sync_outbox WHERE acknowledged_at_utc IS NULL ORDER BY source_device_id,sequence LIMIT ?',[Math.min(limit,5000)])[0]?.values??[]
      return rows.map(row=>({event:JSON.parse(String(row[0])) as Record<string,unknown>,createdAtUtc:String(row[1]),exportedAtUtc:row[2]==null?undefined:String(row[2])}))
    })
  }

  async markSyncEventsExported(eventIds:readonly string[],exportedAtUtc=new Date().toISOString()):Promise<void>{
    if(!eventIds.length)return
    if(eventIds.length>5000)throw new Error('A sync export batch cannot exceed 5,000 events.')
    await this.withSyncWrite(()=>{for(const id of eventIds){if(!id.trim())throw new Error('A sync event ID cannot be empty.');this.database.run('UPDATE projectflow_sync_outbox SET exported_at_utc=? WHERE event_id=?',[exportedAtUtc,id])}})
  }

  async acknowledgeSyncEvents(eventIds:readonly string[],acknowledgedAtUtc=new Date().toISOString()):Promise<void>{
    if(!eventIds.length)return
    if(eventIds.length>5000)throw new Error('A sync acknowledgement batch cannot exceed 5,000 events.')
    await this.withSyncWrite(()=>{for(const id of eventIds){if(!id.trim())throw new Error('A sync event ID cannot be empty.');this.database.run('UPDATE projectflow_sync_outbox SET acknowledged_at_utc=? WHERE event_id=?',[acknowledgedAtUtc,id])}})
  }

  private async applyIncomingSyncEventInTransaction(
    event: Record<string, unknown>,
    packageId: string,
    receivedAtUtc: string,
  ): Promise<'applied' | 'conflict' | 'duplicate'> {
    const eventId = String(event.eventId)
    const source = String(event.sourceDeviceId)
    const sequence = Number(event.sequence)
    const duplicate = this.database.exec(
      'SELECT event_id,source_device_id,sequence FROM projectflow_sync_receipts WHERE event_id=? OR (source_device_id=? AND sequence=?)',
      [eventId, source, sequence],
    )[0]?.values ?? []
    if (duplicate.length) {
      const row = duplicate[0]
      if (String(row[0]) !== eventId || String(row[1]) !== source || Number(row[2]) !== sequence) {
        throw new Error('A device sequence has already been used by a different sync event.')
      }
      return 'duplicate'
    }

    const collection = event.entity as ProjectFlowCollectionName
    const entityId = String(event.entityId)
    const baseRevision = Number(event.baseRevision)
    const incomingRevision = Number(event.revision)
    const state = this.database.exec(
      'SELECT revision,deleted,payload_json FROM projectflow_sync_record_state WHERE collection=? AND entity_id=?',
      [collection, entityId],
    )[0]?.values[0]
    const localRevision = state ? Number(state[0]) : 0
    const localDeleted = state ? Number(state[1]) === 1 : false
    const snapshot = state && typeof state[2] === 'string' ? String(state[2]) : undefined
    const current = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection=? AND id=?',
      [collection, entityId],
    )[0]?.values[0]?.[0]
    const currentJson = typeof current === 'string' ? String(current) : undefined
    const incoming = event.operation === 'upsert' ? event.record as Record<string, unknown> : undefined
    const incomingJson = incoming === undefined ? undefined : JSON.stringify(incoming)
    const unjournalled = state
      ? (localDeleted ? currentJson !== undefined : currentJson !== snapshot)
      : currentJson !== undefined && currentJson !== incomingJson

    const identicalIncomingState = Boolean(state)
      && !unjournalled
      && (
        (event.operation === 'upsert' && !localDeleted
          && currentJson !== undefined && currentJson === incomingJson)
        || (event.operation === 'delete' && localDeleted && currentJson === undefined)
      )
    if (identicalIncomingState) {
      if (incomingRevision > localRevision) {
        const payloadHash = event.operation === 'upsert'
          ? await this.sha256(incomingJson ?? '')
          : await this.sha256('deleted:' + collection + ':' + entityId + ':' + incomingRevision)
        this.database.run(
          'UPDATE projectflow_sync_record_state SET revision=?,payload_hash=?,updated_at_utc=? WHERE collection=? AND entity_id=?',
          [incomingRevision, payloadHash, receivedAtUtc, collection, entityId],
        )
      }
      this.database.run(
        "INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) VALUES(?,?,?,?, 'applied',?)",
        [eventId, source, sequence, packageId, receivedAtUtc],
      )
      return 'duplicate'
    }

    if (localRevision !== baseRevision || unjournalled) {
      this.database.run(
        'INSERT INTO projectflow_sync_conflicts(conflict_id,event_id,collection,entity_id,local_revision,incoming_base_revision,incoming_revision,local_payload_json,incoming_payload_json,created_at_utc) VALUES(?,?,?,?,?,?,?,?,?,?)',
        [crypto.randomUUID(), eventId, collection, entityId, localRevision, baseRevision, incomingRevision,
          currentJson ?? snapshot ?? null, incomingJson ?? null, receivedAtUtc],
      )
      this.database.run(
        "INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) VALUES(?,?,?,?, 'conflict',?)",
        [eventId, source, sequence, packageId, receivedAtUtc],
      )
      return 'conflict'
    }

    if (event.operation === 'upsert') {
      if (!incoming || incomingJson === undefined) throw new Error('Incoming upsert event must contain a record.')
      this.database.run(
        'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
        + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
        [collection, entityId, incomingJson],
      )
    } else {
      this.database.run('DELETE FROM projectflow_entities WHERE collection=? AND id=?', [collection, entityId])
    }

    // Incoming remote changes are already represented by their source event;
    // discard the local trigger entry so they are never echoed back as new edits.
    this.database.run(
      'DELETE FROM projectflow_sync_change_queue WHERE collection=? AND entity_id=?',
      [collection, entityId],
    )

    const hash = await this.sha256(event.operation === 'upsert'
      ? incomingJson ?? ''
      : 'deleted:' + collection + ':' + entityId + ':' + incomingRevision)
    this.database.run(
      'INSERT INTO projectflow_sync_record_state(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) VALUES(?,?,?,?,?,?,?) '
      + 'ON CONFLICT(collection,entity_id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,payload_hash=excluded.payload_hash,payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
      [collection, entityId, incomingRevision, event.operation === 'delete' ? 1 : 0, hash, incomingJson ?? null, receivedAtUtc],
    )
    this.database.run(
      "INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) VALUES(?,?,?,?, 'applied',?)",
      [eventId, source, sequence, packageId, receivedAtUtc],
    )
    return 'applied'
  }

  async applyIncomingSyncEvent(
    event: Record<string, unknown>,
    packageId: string,
    receivedAtUtc = new Date().toISOString(),
  ): Promise<'applied' | 'conflict' | 'duplicate'> {
    this.assertSyncEvent(event)
    if (!packageId.trim()) throw new Error('An incoming sync event requires a package ID.')
    return this.withSyncWrite(() => this.applyIncomingSyncEventInTransaction(event, packageId, receivedAtUtc))
  }

  async applyIncomingSyncPackage(
    events: readonly Record<string, unknown>[],
    packageId: string,
    receivedAtUtc = new Date().toISOString(),
  ): Promise<{ applied: number; conflict: number; duplicate: number }> {
    if (!packageId.trim()) throw new Error('An incoming sync package requires a package ID.')
    if (events.length > 5_000) throw new Error('An incoming sync package cannot contain more than 5,000 events.')
    const eventIds = new Set<string>()
    const sequences = new Set<number>()
    let sourceDeviceId = ''
    let hubId = ''
    for (const event of events) {
      this.assertSyncEvent(event)
      if (eventIds.has(String(event.eventId)) || sequences.has(Number(event.sequence))) {
        throw new Error('A sync package cannot contain duplicate event IDs or device sequences.')
      }
      if (sourceDeviceId && sourceDeviceId !== String(event.sourceDeviceId)) throw new Error('A sync package must contain events from one source device.')
      if (hubId && hubId !== String(event.hubId)) throw new Error('A sync package must contain events from one hub.')
      sourceDeviceId = String(event.sourceDeviceId)
      hubId = String(event.hubId)
      eventIds.add(String(event.eventId))
      sequences.add(Number(event.sequence))
    }
    return this.withSyncWrite(async () => {
      const result = { applied: 0, conflict: 0, duplicate: 0 }
      for (const event of events) {
        const outcome = await this.applyIncomingSyncEventInTransaction(event, packageId, receivedAtUtc)
        result[outcome] += 1
      }
      return result
    })
  }

  async hasSyncReceipt(eventId:string):Promise<boolean>{
    if(!eventId.trim())throw new Error('A sync event ID cannot be empty.')
    return this.withSyncRead(()=> (this.database.exec('SELECT 1 FROM projectflow_sync_receipts WHERE event_id=? LIMIT 1',[eventId])[0]?.values??[]).length>0)
  }

  async recordSyncReceipt(receipt:{eventId:string;sourceDeviceId:string;sequence:number;packageId:string;result:'applied'|'conflict'|'rejected';receivedAtUtc?:string}):Promise<boolean>{
    if(!receipt.eventId.trim()||!receipt.sourceDeviceId.trim()||!receipt.packageId.trim()||!Number.isSafeInteger(receipt.sequence)||receipt.sequence<1)throw new Error('A valid sync receipt is required.')
    return this.withSyncWrite(()=>{
      const existing=this.database.exec('SELECT event_id,source_device_id,sequence FROM projectflow_sync_receipts WHERE event_id=? OR (source_device_id=? AND sequence=?)',[receipt.eventId,receipt.sourceDeviceId,receipt.sequence])[0]?.values??[]
      if(existing.length){const row=existing[0];if(String(row[0])!==receipt.eventId||String(row[1])!==receipt.sourceDeviceId||Number(row[2])!==receipt.sequence)throw new Error('A device sequence has already been used by a different sync event.');return false}
      this.database.run('INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) VALUES(?,?,?,?,?,?)',[receipt.eventId,receipt.sourceDeviceId,receipt.sequence,receipt.packageId,receipt.result,receipt.receivedAtUtc??new Date().toISOString()])
      return true
    })
  }

  async getSyncRecordState(collection:ProjectFlowCollectionName,entityId:string):Promise<{revision:number;deleted:boolean;payloadHash:string;payload?:Record<string,unknown>;updatedAtUtc:string}|undefined>{
    if(!PROJECTFLOW_COLLECTIONS.includes(collection)||!entityId.trim())throw new Error('A valid sync collection and record ID are required.')
    return this.withSyncRead(()=>{
      const row=this.database.exec('SELECT revision,deleted,payload_hash,payload_json,updated_at_utc FROM projectflow_sync_record_state WHERE collection=? AND entity_id=?',[collection,entityId])[0]?.values[0]
      return row?{revision:Number(row[0]),deleted:Number(row[1])===1,payloadHash:String(row[2]),payload:typeof row[3]==='string'?JSON.parse(String(row[3])) as Record<string,unknown>:undefined,updatedAtUtc:String(row[4])}:undefined
    })
  }

  async setSyncRecordState(input:{collection:ProjectFlowCollectionName;entityId:string;revision:number;deleted:boolean;payloadHash:string;payload?:Record<string,unknown>;updatedAtUtc?:string}):Promise<void>{
    if(!PROJECTFLOW_COLLECTIONS.includes(input.collection)||!input.entityId.trim()||!Number.isSafeInteger(input.revision)||input.revision<0||!input.payloadHash.trim())throw new Error('A valid sync record state is required.')
    await this.withSyncWrite(()=>this.database.run('INSERT INTO projectflow_sync_record_state(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) VALUES(?,?,?,?,?,?,?) ON CONFLICT(collection,entity_id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,payload_hash=excluded.payload_hash,payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
      [input.collection,input.entityId,input.revision,input.deleted?1:0,input.payloadHash,input.payload===undefined?null:JSON.stringify(input.payload),input.updatedAtUtc??new Date().toISOString()]))
  }

  async listOpenSyncConflicts(limit=100):Promise<Array<Record<string,unknown>>>{
    if(!Number.isSafeInteger(limit)||limit<1)throw new Error('A positive sync conflict limit is required.')
    return this.withSyncRead(()=>{
      const rows=this.database.exec("SELECT conflict_id,event_id,collection,entity_id,local_revision,incoming_base_revision,incoming_revision,local_payload_json,incoming_payload_json,created_at_utc,status FROM projectflow_sync_conflicts WHERE status='open' ORDER BY created_at_utc LIMIT ?",[Math.min(limit,1000)])[0]?.values??[]
      return rows.map(row=>({conflictId:String(row[0]),eventId:String(row[1]),collection:String(row[2]),entityId:String(row[3]),localRevision:Number(row[4]),incomingBaseRevision:Number(row[5]),incomingRevision:Number(row[6]),localPayload:typeof row[7]==='string'?JSON.parse(String(row[7])):undefined,incomingPayload:typeof row[8]==='string'?JSON.parse(String(row[8])):undefined,createdAtUtc:String(row[9]),status:String(row[10])}))
    })
  }

  async resolveSyncConflict(conflictId:string,resolution:'accept-incoming'|'keep-local'|'manual',resolvedPayload?:Record<string,unknown>):Promise<void>{
    if(!conflictId.trim())throw new Error('A sync conflict ID cannot be empty.')
    await this.withSyncWrite(async()=>{
      const row=this.database.exec("SELECT collection,entity_id,local_revision,incoming_revision,local_payload_json,incoming_payload_json FROM projectflow_sync_conflicts WHERE conflict_id=? AND status='open'",[conflictId])[0]?.values[0]
      if(!row)throw new Error('The sync conflict is no longer open.')
      const collection=String(row[0]) as ProjectFlowCollectionName, entityId=String(row[1]), localRevision=Number(row[2])
      const localPayloadJson=typeof row[4]==='string'?String(row[4]):undefined
      const payload=resolution==='accept-incoming'?(typeof row[5]==='string'?JSON.parse(String(row[5])) as Record<string,unknown>:undefined):resolution==='manual'?resolvedPayload:undefined
      if(resolution==='manual'&&!payload)throw new Error('A manual conflict resolution requires a replacement record.')
      if(resolution==='accept-incoming'||resolution==='manual'){
        if(payload)this.database.run('INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',[collection,entityId,JSON.stringify(payload)])
        else this.database.run('DELETE FROM projectflow_entities WHERE collection=? AND id=?',[collection,entityId])
        const localDeleted=!localPayloadJson
        const localHash=localPayloadJson?await this.sha256(localPayloadJson):await this.sha256('deleted:'+collection+':'+entityId+':'+localRevision)
        this.database.run('INSERT INTO projectflow_sync_record_state(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) VALUES(?,?,?,?,?,?,?) ON CONFLICT(collection,entity_id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted,payload_hash=excluded.payload_hash,payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
          [collection,entityId,localRevision,localDeleted?1:0,localHash,localPayloadJson??null,new Date().toISOString()])
      }
      this.database.run("UPDATE projectflow_sync_conflicts SET status='resolved',resolution_payload_json=? WHERE conflict_id=?",[JSON.stringify({resolution,payload:resolvedPayload??null}),conflictId])
    }, resolution !== 'keep-local')
  }

  async getSyncMetadata<T=unknown>(key:string):Promise<T|undefined>{
    if(!key.trim())throw new Error('A sync metadata key cannot be empty.')
    return this.withSyncRead(()=>this.syncMetadataValue<T>(key))
  }

  async setSyncMetadata(key:string,value:unknown):Promise<void>{
    if(!key.trim())throw new Error('A sync metadata key cannot be empty.')
    await this.withSyncWrite(()=>this.setSyncMetadataValue(key,value))
  }

  async registerSyncDevice(input:{deviceId:string;deviceName:string;signerKeyId:string;signingPublicKeySpkiBase64:string;trustedAtUtc?:string}):Promise<void>{
    if(![input.deviceId,input.deviceName,input.signerKeyId,input.signingPublicKeySpkiBase64].every(value=>value.trim()))throw new Error('A trusted device requires an ID, name, signing key ID and public key.')
    await this.withSyncWrite(()=>this.database.run('INSERT INTO projectflow_sync_devices(device_id,device_name,signer_key_id,signing_public_key_spki_base64,status,trusted_at_utc) VALUES(?,?,?,?,?,?)',
      [input.deviceId,input.deviceName,input.signerKeyId,input.signingPublicKeySpkiBase64,'trusted',input.trustedAtUtc??new Date().toISOString()]))
  }

  async listTrustedSyncDevices():Promise<Array<{deviceId:string;deviceName:string;signerKeyId:string;signingPublicKeySpkiBase64:string;trustedAtUtc:string}>>{
    return this.withSyncRead(()=>{
      const rows=this.database.exec("SELECT device_id,device_name,signer_key_id,signing_public_key_spki_base64,trusted_at_utc FROM projectflow_sync_devices WHERE status='trusted' ORDER BY trusted_at_utc")[0]?.values??[]
      return rows.map(row=>({deviceId:String(row[0]),deviceName:String(row[1]),signerKeyId:String(row[2]),signingPublicKeySpkiBase64:String(row[3]),trustedAtUtc:String(row[4])}))
    })
  }

  async revokeSyncDevice(deviceId:string,revokedAtUtc=new Date().toISOString()):Promise<void>{
    if(!deviceId.trim())throw new Error('A sync device ID cannot be empty.')
    await this.withSyncWrite(()=>this.database.run("UPDATE projectflow_sync_devices SET status='revoked',revoked_at_utc=? WHERE device_id=? AND status='trusted'",[revokedAtUtc,deviceId]))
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
        await this.captureSyncSnapshot()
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


/**
 * Opens or creates the browser's origin-private ProjectFlow database.
 * This is intended for the GitHub Pages development/test build: each browser
 * profile keeps its own database, without exposing a file picker to users.
 */
export async function openOrCreateProjectFlowBrowserSqliteFile(
  storageManager?: {
    getDirectory(): Promise<{
      getFileHandle(name: string, options: { create: boolean }): Promise<unknown>
    }>
  },
): Promise<ProjectFlowBrowserFileHandle> {
  const manager = storageManager ?? (navigator.storage as unknown as {
    getDirectory?: () => Promise<{
      getFileHandle(name: string, options: { create: boolean }): Promise<unknown>
    }>
  })
  if (typeof manager.getDirectory !== 'function') {
    throw new Error('This browser does not support persistent private workspace storage. Please use a current version of Chrome, Edge, Firefox or Safari.')
  }
  const root = await manager.getDirectory()
  const handle = await root.getFileHandle('ProjectFlow.sqlite', { create: true })
  return handle as ProjectFlowBrowserFileHandle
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
