import type { WorkspaceUser } from '../../src/domain/workspaceUser'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { open, mkdir, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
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
} from '../../src/data/storageContracts'

export { PROJECTFLOW_SQLITE_SCHEMA_VERSION as SQLITE_PROJECTFLOW_SCHEMA_VERSION } from '../../src/data/sqliteMigrations'
import { listAppliedProjectFlowMigrations, migrateProjectFlowSqliteSchema, normalizeProjectFlowUsername, type AppliedSchemaMigration, type LocalCredentialRecord } from '../../src/data/sqliteMigrations'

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


/**
 * SQLite-backed implementation of the shared ProjectFlow data-store contract.
 *
 * sql.js executes SQLite in WebAssembly memory. After each committed write,
 * this adapter exports the database and atomically replaces the local file.
 * The database is never placed in browser storage.
 */
export class SqliteProjectFlowStore implements ProjectFlowDataStore, ProjectFlowLocalCredentialStore, ProjectFlowSyncStore {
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
    migrateProjectFlowSqliteSchema(this.database, { isNewDatabase })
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
        this.captureSyncSnapshotSync()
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

  private syncMetadataValue<T>(key: string): T | undefined {
    const rows = this.database.exec(
      'SELECT metadata_value_json FROM projectflow_sync_metadata WHERE metadata_key = ?',
      [key],
    )[0]?.values ?? []
    return rows.length ? JSON.parse(String(rows[0][0])) as T : undefined
  }

  private setSyncMetadataValue(key: string, value: unknown): void {
    const json = JSON.stringify(value)
    if (json === undefined) throw new Error('Sync metadata must be JSON serialisable.')
    this.database.run(
      'INSERT INTO projectflow_sync_metadata (metadata_key, metadata_value_json) VALUES (?, ?) '
      + 'ON CONFLICT(metadata_key) DO UPDATE SET metadata_value_json = excluded.metadata_value_json',
      [key, json],
    )
  }

  /**
   * Reconciles the local business collections against the last journalled
   * snapshot. It is called before the same SQLite transaction commits, so
   * business mutations and their outbox events become durable together.
   */
  private captureSyncSnapshotSync(): number {
    const identity = this.syncMetadataValue<{
      hubId?: string
      deviceId?: string
      actorId?: string
      actorRole?: string
    }>('identity')
    if (!identity?.hubId?.trim() || !identity.deviceId?.trim() || !identity.actorId?.trim() || !identity.actorRole?.trim()) return 0

    // Seed the queue once when this device first joins. Normal transactions
    // thereafter read only IDs inserted into the queue by SQLite triggers.
    const bootstrapKey = 'sync:delta-bootstrap:' + identity.deviceId
    if (!this.syncMetadataValue<boolean>(bootstrapKey)) {
      this.database.run(
        "INSERT OR IGNORE INTO projectflow_sync_change_queue(collection,entity_id,operation) "
        + "SELECT collection,id,'upsert' FROM projectflow_entities",
      )
      this.setSyncMetadataValue(bootstrapKey, true)
    }

    const sequenceKey = 'sequence:' + identity.deviceId
    let sequence = Number(this.syncMetadataValue<number>(sequenceKey) ?? 0)
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error('The local ProjectFlow sync sequence is invalid. Sync capture was stopped.')
    }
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
          const hash = createHash('sha256').update(currentPayload).digest('hex')
          sequence += 1
          const event = {
            eventId: randomUUID(), hubId: identity.hubId, sourceDeviceId: identity.deviceId,
            sequence, actorId: identity.actorId, actorRole: identity.actorRole, occurredAtUtc: now,
            entity: collection, entityId, operation: 'upsert', baseRevision, revision,
            projectId: collection === 'projects' ? entityId : record.projectId,
            record,
          }
          this.assertSyncEvent(event)
          this.database.run(
            'INSERT INTO projectflow_sync_outbox '
            + '(event_id,source_device_id,sequence,event_json,created_at_utc) VALUES(?,?,?,?,?)',
            [event.eventId, event.sourceDeviceId, event.sequence, JSON.stringify(event), now],
          )
          this.database.run(
            'INSERT INTO projectflow_sync_record_state '
            + '(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) '
            + 'VALUES(?,?,?,0,?,?,?) ON CONFLICT(collection,entity_id) DO UPDATE SET '
            + 'revision=excluded.revision,deleted=0,payload_hash=excluded.payload_hash,'
            + 'payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
            [collection, entityId, revision, hash, currentPayload, now],
          )
          created += 1
        }
      } else if (stateRow && !wasDeleted) {
        const revision = baseRevision + 1
        const previousRecord = previousPayload ? JSON.parse(previousPayload) as Record<string, unknown> : undefined
        sequence += 1
        const event = {
          eventId: randomUUID(), hubId: identity.hubId, sourceDeviceId: identity.deviceId,
          sequence, actorId: identity.actorId, actorRole: identity.actorRole, occurredAtUtc: now,
          entity: collection, entityId, operation: 'delete', baseRevision, revision,
          projectId: collection === 'projects' ? entityId : previousRecord?.projectId,
        }
        this.assertSyncEvent(event)
        this.database.run(
          'INSERT INTO projectflow_sync_outbox '
          + '(event_id,source_device_id,sequence,event_json,created_at_utc) VALUES(?,?,?,?,?)',
          [event.eventId, event.sourceDeviceId, event.sequence, JSON.stringify(event), now],
        )
        const tombstoneHash = createHash('sha256')
          .update('deleted:' + collection + ':' + entityId + ':' + revision)
          .digest('hex')
        this.database.run(
          'UPDATE projectflow_sync_record_state SET revision=?,deleted=1,payload_hash=?,'
          + 'payload_json=NULL,updated_at_utc=? WHERE collection=? AND entity_id=?',
          [revision, tombstoneHash, now, collection, entityId],
        )
        created += 1
      }

      this.database.run(
        'DELETE FROM projectflow_sync_change_queue WHERE collection=? AND entity_id=?',
        [collection, entityId],
      )
    }
    if (created > 0) this.setSyncMetadataValue(sequenceKey, sequence)
    return created
  }

  private ensureLocalDeviceKeyTable(): void {
    this.database.exec('CREATE TABLE IF NOT EXISTS projectflow_local_migrations (version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at_utc TEXT NOT NULL)')
    this.database.exec('CREATE TABLE IF NOT EXISTS projectflow_local_device_keys (hub_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,device_name TEXT NOT NULL,signer_key_id TEXT NOT NULL,signing_public_key_spki_base64 TEXT NOT NULL,encrypted_private_key_base64 TEXT NOT NULL,wrapping_salt_base64 TEXT NOT NULL,wrapping_iv_base64 TEXT NOT NULL,wrapping_iterations INTEGER NOT NULL,created_at_utc TEXT NOT NULL,updated_at_utc TEXT NOT NULL)')
    this.database.prepare("INSERT OR IGNORE INTO projectflow_local_migrations(version,name,applied_at_utc) VALUES(1,'encrypted-device-key-vault',datetime('now'))").run()
  }

  async getLocalDeviceKeyRecord(hubId: string): Promise<ProjectFlowLocalDeviceKeyRecord | undefined> {
    this.ensureLocalDeviceKeyTable()
    const rows = this.database.exec(
      'SELECT hub_id,device_id,device_name,signer_key_id,signing_public_key_spki_base64,encrypted_private_key_base64,wrapping_salt_base64,wrapping_iv_base64,wrapping_iterations,created_at_utc,updated_at_utc FROM projectflow_local_device_keys WHERE hub_id=?',
      [hubId],
    )[0]?.values ?? []
    const row = rows[0]
    if (!row) return undefined
    return {
      hubId:String(row[0]), deviceId:String(row[1]), deviceName:String(row[2]), signerKeyId:String(row[3]),
      signingPublicKeySpkiBase64:String(row[4]), encryptedPrivateKeyBase64:String(row[5]),
      wrappingSaltBase64:String(row[6]), wrappingIvBase64:String(row[7]), wrappingIterations:Number(row[8]),
      createdAtUtc:String(row[9]), updatedAtUtc:String(row[10]),
    }
  }

  async upsertLocalDeviceKeyRecord(record: ProjectFlowLocalDeviceKeyRecord): Promise<void> {
    this.ensureLocalDeviceKeyTable()
    await this.withSyncWrite(async () => {
      this.database.run(
        'INSERT INTO projectflow_local_device_keys '
        + '(hub_id, device_id, device_name, signer_key_id, signing_public_key_spki_base64, '
        + 'encrypted_private_key_base64, wrapping_salt_base64, wrapping_iv_base64, wrapping_iterations, created_at_utc, updated_at_utc) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(hub_id) DO UPDATE SET device_id=excluded.device_id, device_name=excluded.device_name, '
        + 'signer_key_id=excluded.signer_key_id, signing_public_key_spki_base64=excluded.signing_public_key_spki_base64, '
        + 'encrypted_private_key_base64=excluded.encrypted_private_key_base64, wrapping_salt_base64=excluded.wrapping_salt_base64, '
        + 'wrapping_iv_base64=excluded.wrapping_iv_base64, wrapping_iterations=excluded.wrapping_iterations, '
        + 'updated_at_utc=excluded.updated_at_utc',
        [record.hubId, record.deviceId, record.deviceName, record.signerKeyId, record.signingPublicKeySpkiBase64,
          record.encryptedPrivateKeyBase64, record.wrappingSaltBase64, record.wrappingIvBase64, record.wrappingIterations,
          record.createdAtUtc, record.updatedAtUtc],
      )
    }, false)
  }

  async configureSyncIdentity(identity: {
    hubId: string
    deviceId: string
    actorId: string
    actorRole: string
    deviceName?: string
  }): Promise<number> {
    if (![identity.hubId, identity.deviceId, identity.actorId, identity.actorRole].every(value => value.trim())) {
      throw new Error('A sync identity requires a hub, device, actor ID and active role.')
    }
    return this.withSyncWrite(() => {
      const existing = this.syncMetadataValue<{ hubId?: string; deviceId?: string }>('identity')
      if (existing && (existing.hubId !== identity.hubId || existing.deviceId !== identity.deviceId)) {
        throw new Error('This SQLite database is already bound to a different sync hub or device. Use an explicit migration/reset process.')
      }
      this.setSyncMetadataValue('identity', {
        hubId: identity.hubId,
        deviceId: identity.deviceId,
        actorId: identity.actorId,
        actorRole: identity.actorRole,
        deviceName: identity.deviceName ?? identity.deviceId,
      })
      return existing?.deviceId ? 0 : (existing?.hubId && existing?.deviceId ? 0 : this.captureSyncSnapshotSync())
    })
  }

  async getSyncIdentity(): Promise<{ hubId: string; deviceId: string; actorId: string; actorRole: string; deviceName: string } | undefined> {
    return this.withSyncRead(() => {
      const identity = this.syncMetadataValue<{
        hubId?: string
        deviceId?: string
        actorId?: string
        actorRole?: string
        deviceName?: string
      }>('identity')
      if (!identity?.hubId || !identity.deviceId || !identity.actorId || !identity.actorRole) return undefined
      return {
        hubId: identity.hubId,
        deviceId: identity.deviceId,
        actorId: identity.actorId,
        actorRole: identity.actorRole,
        deviceName: identity.deviceName ?? identity.deviceId,
      }
    })
  }

  private async withSyncRead<T>(operation: () => T): Promise<T> {
    return this.withLock(() => {
      this.ensureOpen()
      return operation()
    })
  }

  private async withSyncWrite<T>(operation: () => T | Promise<T>, captureChanges = false): Promise<T> {
    return this.withLock(async () => {
      this.ensureOpen()
      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        const result = await operation()
        if (captureChanges) this.captureSyncSnapshotSync()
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

  private assertSyncEvent(event: Record<string, unknown>): void {
    const requiredString = (field: string) => {
      const value = event[field]
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error('A sync event requires a non-empty ' + field + '.')
      }
    }
    requiredString('eventId')
    requiredString('hubId')
    requiredString('sourceDeviceId')
    requiredString('actorId')
    requiredString('actorRole')
    requiredString('occurredAtUtc')
    requiredString('entityId')
    if (!PROJECTFLOW_COLLECTIONS.includes(event.entity as ProjectFlowCollectionName)) {
      throw new Error('A sync event contains an unsupported collection.')
    }
    if (event.operation !== 'upsert' && event.operation !== 'delete') {
      throw new Error('A sync event operation must be upsert or delete.')
    }
    if (!Number.isSafeInteger(event.sequence) || Number(event.sequence) < 1) {
      throw new Error('A sync event sequence must be a positive safe integer.')
    }
    if (!Number.isSafeInteger(event.baseRevision) || Number(event.baseRevision) < 0
      || !Number.isSafeInteger(event.revision)
      || Number(event.revision) !== Number(event.baseRevision) + 1) {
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
    } else if (event.record !== undefined) {
      throw new Error('A sync delete event must not contain a record.')
    }
  }

  async enqueueSyncEvents(events: readonly Record<string, unknown>[]): Promise<void> {
    if (events.length === 0) return
    if (events.length > 5_000) throw new Error('A sync journal batch cannot exceed 5,000 events.')
    return this.withSyncWrite(() => {
      for (const event of events) {
        this.assertSyncEvent(event)
        const eventJson = JSON.stringify(event)
        this.database.run(
          'INSERT INTO projectflow_sync_outbox '
          + '(event_id, source_device_id, sequence, event_json, created_at_utc) '
          + 'VALUES (?, ?, ?, ?, ?)',
          [
            String(event.eventId),
            String(event.sourceDeviceId),
            Number(event.sequence),
            eventJson,
            String(event.occurredAtUtc),
          ],
        )
      }
    })
  }

  async listPendingSyncEvents(limit = 5_000): Promise<Array<{
    event: Record<string, unknown>
    createdAtUtc: string
    exportedAtUtc?: string
  }>> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('A positive sync outbox limit is required.')
    const boundedLimit = Math.min(limit, 5_000)
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT event_json, created_at_utc, exported_at_utc '
        + 'FROM projectflow_sync_outbox WHERE acknowledged_at_utc IS NULL '
        + 'ORDER BY source_device_id, sequence LIMIT ?',
        [boundedLimit],
      )[0]?.values ?? []
      return rows.map(row => ({
        event: JSON.parse(String(row[0])) as Record<string, unknown>,
        createdAtUtc: String(row[1]),
        exportedAtUtc: row[2] === null || row[2] === undefined ? undefined : String(row[2]),
      }))
    })
  }

  async markSyncEventsExported(eventIds: readonly string[], exportedAtUtc = new Date().toISOString()): Promise<void> {
    if (eventIds.length === 0) return
    if (eventIds.length > 5_000) throw new Error('A sync export batch cannot exceed 5,000 events.')
    return this.withSyncWrite(() => {
      for (const eventId of eventIds) {
        if (!eventId.trim()) throw new Error('A sync event ID cannot be empty.')
        this.database.run(
          'UPDATE projectflow_sync_outbox SET exported_at_utc = ? WHERE event_id = ?',
          [exportedAtUtc, eventId],
        )
      }
    })
  }

  async acknowledgeSyncEvents(eventIds: readonly string[], acknowledgedAtUtc = new Date().toISOString()): Promise<void> {
    if (eventIds.length === 0) return
    if (eventIds.length > 5_000) throw new Error('A sync acknowledgement batch cannot exceed 5,000 events.')
    return this.withSyncWrite(() => {
      for (const eventId of eventIds) {
        if (!eventId.trim()) throw new Error('A sync event ID cannot be empty.')
        this.database.run(
          'UPDATE projectflow_sync_outbox SET acknowledged_at_utc = ? WHERE event_id = ?',
          [acknowledgedAtUtc, eventId],
        )
      }
    })
  }

  private applyIncomingSyncEventSync(
    event: Record<string, unknown>,
    packageId: string,
    receivedAtUtc: string,
  ): 'applied' | 'conflict' | 'duplicate' {
    const eventId = String(event.eventId)
    const sourceDeviceId = String(event.sourceDeviceId)
    const sequence = Number(event.sequence)
    const duplicate = this.database.exec(
      'SELECT event_id, source_device_id, sequence FROM projectflow_sync_receipts '
      + 'WHERE event_id = ? OR (source_device_id = ? AND sequence = ?)',
      [eventId, sourceDeviceId, sequence],
    )[0]?.values ?? []
    if (duplicate.length) {
      const row = duplicate[0]
      if (String(row[0]) !== eventId || String(row[1]) !== sourceDeviceId || Number(row[2]) !== sequence) {
        throw new Error('A device sequence has already been used by a different sync event.')
      }
      return 'duplicate'
    }

    const collection = event.entity as ProjectFlowCollectionName
    const entityId = String(event.entityId)
    const baseRevision = Number(event.baseRevision)
    const incomingRevision = Number(event.revision)
    const stateRows = this.database.exec(
      'SELECT revision, deleted, payload_json FROM projectflow_sync_record_state WHERE collection = ? AND entity_id = ?',
      [collection, entityId],
    )[0]?.values ?? []
    const state = stateRows[0]
    const localRevision = state ? Number(state[0]) : 0
    const localDeleted = state ? Number(state[1]) === 1 : false
    const localSnapshotJson = state && typeof state[2] === 'string' ? String(state[2]) : undefined
    const localRows = this.database.exec(
      'SELECT payload_json FROM projectflow_entities WHERE collection = ? AND id = ?',
      [collection, entityId],
    )[0]?.values ?? []
    const currentPayloadJson = typeof localRows[0]?.[0] === 'string' ? String(localRows[0][0]) : undefined
    const incomingPayload = event.operation === 'upsert' ? event.record as Record<string, unknown> : undefined
    const incomingPayloadJson = incomingPayload === undefined ? undefined : JSON.stringify(incomingPayload)
    const hasUnjournalledLocalChange = state
      ? (localDeleted ? currentPayloadJson !== undefined : currentPayloadJson !== localSnapshotJson)
      : currentPayloadJson !== undefined && currentPayloadJson !== incomingPayloadJson

    const identicalIncomingState = Boolean(state)
      && !hasUnjournalledLocalChange
      && (
        (event.operation === 'upsert' && !localDeleted
          && currentPayloadJson !== undefined && currentPayloadJson === incomingPayloadJson)
        || (event.operation === 'delete' && localDeleted && currentPayloadJson === undefined)
      )
    if (identicalIncomingState) {
      if (incomingRevision > localRevision) {
        const payloadHash = event.operation === 'upsert'
          ? createHash('sha256').update(incomingPayloadJson ?? '').digest('hex')
          : createHash('sha256').update('deleted:' + collection + ':' + entityId + ':' + incomingRevision).digest('hex')
        this.database.run(
          'UPDATE projectflow_sync_record_state SET revision=?,payload_hash=?,updated_at_utc=? WHERE collection=? AND entity_id=?',
          [incomingRevision, payloadHash, receivedAtUtc, collection, entityId],
        )
      }
      this.database.run(
        'INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) '
        + "VALUES(?,?,?,?, 'applied',?)",
        [eventId, sourceDeviceId, sequence, packageId, receivedAtUtc],
      )
      return 'duplicate'
    }

    if (localRevision !== baseRevision || hasUnjournalledLocalChange) {
      this.database.run(
        'INSERT INTO projectflow_sync_conflicts '
        + '(conflict_id,event_id,collection,entity_id,local_revision,incoming_base_revision,incoming_revision,local_payload_json,incoming_payload_json,created_at_utc) '
        + 'VALUES(?,?,?,?,?,?,?,?,?,?)',
        [randomUUID(), eventId, collection, entityId, localRevision, baseRevision, incomingRevision,
          currentPayloadJson ?? localSnapshotJson ?? null, incomingPayloadJson ?? null, receivedAtUtc],
      )
      this.database.run(
        'INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) '
        + "VALUES(?,?,?,?, 'conflict',?)",
        [eventId, sourceDeviceId, sequence, packageId, receivedAtUtc],
      )
      return 'conflict'
    }

    if (event.operation === 'upsert') {
      if (!incomingPayload || incomingPayloadJson === undefined) throw new Error('Incoming upsert event must contain a serializable record.')
      this.database.run(
        'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
        + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
        [collection, entityId, incomingPayloadJson],
      )
    } else {
      this.database.run('DELETE FROM projectflow_entities WHERE collection=? AND id=?', [collection, entityId])
    }

    // Remote changes are already journalled by their source device. Remove
    // their trigger-generated queue entry to avoid echoing them as local edits.
    this.database.run(
      'DELETE FROM projectflow_sync_change_queue WHERE collection=? AND entity_id=?',
      [collection, entityId],
    )

    const payloadHash = event.operation === 'upsert'
      ? createHash('sha256').update(incomingPayloadJson ?? '').digest('hex')
      : createHash('sha256').update('deleted:' + collection + ':' + entityId + ':' + incomingRevision).digest('hex')
    this.database.run(
      'INSERT INTO projectflow_sync_record_state '
      + '(collection,entity_id,revision,deleted,payload_hash,payload_json,updated_at_utc) VALUES(?,?,?,?,?,?,?) '
      + 'ON CONFLICT(collection,entity_id) DO UPDATE SET revision=excluded.revision,deleted=excluded.deleted, '
      + 'payload_hash=excluded.payload_hash,payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc',
      [collection, entityId, incomingRevision, event.operation === 'delete' ? 1 : 0,
        payloadHash, incomingPayloadJson ?? null, receivedAtUtc],
    )
    this.database.run(
      'INSERT INTO projectflow_sync_receipts(event_id,source_device_id,sequence,package_id,result,received_at_utc) '
      + "VALUES(?,?,?,?, 'applied',?)",
      [eventId, sourceDeviceId, sequence, packageId, receivedAtUtc],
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
    return this.withSyncWrite(() => this.applyIncomingSyncEventSync(event, packageId, receivedAtUtc))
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
    return this.withSyncWrite(() => {
      const result = { applied: 0, conflict: 0, duplicate: 0 }
      for (const event of events) {
        const outcome = this.applyIncomingSyncEventSync(event, packageId, receivedAtUtc)
        result[outcome] += 1
      }
      return result
    })
  }

  async hasSyncReceipt(eventId: string): Promise<boolean> {
    if (!eventId.trim()) throw new Error('A sync event ID cannot be empty.')
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT 1 FROM projectflow_sync_receipts WHERE event_id = ? LIMIT 1',
        [eventId],
      )[0]?.values ?? []
      return rows.length > 0
    })
  }

  async recordSyncReceipt(receipt: {
    eventId: string
    sourceDeviceId: string
    sequence: number
    packageId: string
    result: 'applied' | 'conflict' | 'rejected'
    receivedAtUtc?: string
  }): Promise<boolean> {
    if (!receipt.eventId.trim() || !receipt.sourceDeviceId.trim() || !receipt.packageId.trim()) {
      throw new Error('A sync receipt requires event, source device and package IDs.')
    }
    if (!Number.isSafeInteger(receipt.sequence) || receipt.sequence < 1) {
      throw new Error('A sync receipt sequence must be a positive safe integer.')
    }
    const receivedAtUtc = receipt.receivedAtUtc ?? new Date().toISOString()
    return this.withSyncWrite(() => {
      const existing = this.database.exec(
        'SELECT event_id, source_device_id, sequence, package_id, result '
        + 'FROM projectflow_sync_receipts WHERE event_id = ? OR (source_device_id = ? AND sequence = ?)',
        [receipt.eventId, receipt.sourceDeviceId, receipt.sequence],
      )[0]?.values ?? []
      if (existing.length) {
        const row = existing[0]
        if (String(row[0]) !== receipt.eventId || String(row[1]) !== receipt.sourceDeviceId
          || Number(row[2]) !== receipt.sequence) {
          throw new Error('A device sequence has already been used by a different sync event.')
        }
        return false
      }
      this.database.run(
        'INSERT INTO projectflow_sync_receipts '
        + '(event_id, source_device_id, sequence, package_id, result, received_at_utc) '
        + 'VALUES (?, ?, ?, ?, ?, ?)',
        [receipt.eventId, receipt.sourceDeviceId, receipt.sequence, receipt.packageId, receipt.result, receivedAtUtc],
      )
      return true
    })
  }

  async getSyncRecordState(collection: ProjectFlowCollectionName, entityId: string): Promise<{
    revision: number
    deleted: boolean
    payloadHash: string
    payload?: Record<string, unknown>
    updatedAtUtc: string
  } | undefined> {
    if (!PROJECTFLOW_COLLECTIONS.includes(collection) || !entityId.trim()) {
      throw new Error('A valid sync collection and record ID are required.')
    }
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT revision, deleted, payload_hash, payload_json, updated_at_utc '
        + 'FROM projectflow_sync_record_state WHERE collection = ? AND entity_id = ?',
        [collection, entityId],
      )[0]?.values ?? []
      if (!rows.length) return undefined
      const row = rows[0]
      return {
        revision: Number(row[0]),
        deleted: Number(row[1]) === 1,
        payloadHash: String(row[2]),
        payload: typeof row[3] === 'string' ? JSON.parse(row[3]) as Record<string, unknown> : undefined,
        updatedAtUtc: String(row[4]),
      }
    })
  }

  async setSyncRecordState(input: {
    collection: ProjectFlowCollectionName
    entityId: string
    revision: number
    deleted: boolean
    payloadHash: string
    payload?: Record<string, unknown>
    updatedAtUtc?: string
  }): Promise<void> {
    if (!PROJECTFLOW_COLLECTIONS.includes(input.collection) || !input.entityId.trim()
      || !Number.isSafeInteger(input.revision) || input.revision < 0 || !input.payloadHash.trim()) {
      throw new Error('A valid sync record state is required.')
    }
    return this.withSyncWrite(() => {
      this.database.run(
        'INSERT INTO projectflow_sync_record_state '
        + '(collection, entity_id, revision, deleted, payload_hash, payload_json, updated_at_utc) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(collection, entity_id) DO UPDATE SET '
        + 'revision = excluded.revision, deleted = excluded.deleted, payload_hash = excluded.payload_hash, '
        + 'payload_json = excluded.payload_json, updated_at_utc = excluded.updated_at_utc',
        [
          input.collection,
          input.entityId,
          input.revision,
          input.deleted ? 1 : 0,
          input.payloadHash,
          input.payload === undefined ? null : JSON.stringify(input.payload),
          input.updatedAtUtc ?? new Date().toISOString(),
        ],
      )
    })
  }

  async createSyncConflict(input: {
    conflictId: string
    eventId: string
    collection: ProjectFlowCollectionName
    entityId: string
    localRevision: number
    incomingBaseRevision: number
    incomingRevision: number
    localPayload?: Record<string, unknown>
    incomingPayload?: Record<string, unknown>
    createdAtUtc?: string
  }): Promise<void> {
    if (!input.conflictId.trim() || !input.eventId.trim() || !input.entityId.trim()
      || !PROJECTFLOW_COLLECTIONS.includes(input.collection)) {
      throw new Error('A sync conflict requires valid identifiers and a supported collection.')
    }
    return this.withSyncWrite(() => {
      this.database.run(
        'INSERT INTO projectflow_sync_conflicts '
        + '(conflict_id, event_id, collection, entity_id, local_revision, incoming_base_revision, '
        + 'incoming_revision, local_payload_json, incoming_payload_json, created_at_utc) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          input.conflictId,
          input.eventId,
          input.collection,
          input.entityId,
          input.localRevision,
          input.incomingBaseRevision,
          input.incomingRevision,
          input.localPayload === undefined ? null : JSON.stringify(input.localPayload),
          input.incomingPayload === undefined ? null : JSON.stringify(input.incomingPayload),
          input.createdAtUtc ?? new Date().toISOString(),
        ],
      )
    })
  }

  async listOpenSyncConflicts(limit = 100): Promise<Array<Record<string, unknown>>> {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('A positive sync conflict limit is required.')
    const boundedLimit = Math.min(limit, 1_000)
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT conflict_id, event_id, collection, entity_id, local_revision, incoming_base_revision, '
        + 'incoming_revision, local_payload_json, incoming_payload_json, created_at_utc, status '
        + 'FROM projectflow_sync_conflicts WHERE status = \'open\' ORDER BY created_at_utc LIMIT ?',
        [boundedLimit],
      )[0]?.values ?? []
      return rows.map(row => ({
        conflictId: String(row[0]),
        eventId: String(row[1]),
        collection: String(row[2]),
        entityId: String(row[3]),
        localRevision: Number(row[4]),
        incomingBaseRevision: Number(row[5]),
        incomingRevision: Number(row[6]),
        localPayload: typeof row[7] === 'string' ? JSON.parse(row[7]) as Record<string, unknown> : undefined,
        incomingPayload: typeof row[8] === 'string' ? JSON.parse(row[8]) as Record<string, unknown> : undefined,
        createdAtUtc: String(row[9]),
        status: String(row[10]),
      }))
    })
  }

  async resolveSyncConflict(
    conflictId: string,
    resolution: 'accept-incoming' | 'keep-local' | 'manual',
    resolvedPayload?: Record<string, unknown>,
  ): Promise<void> {
    if (!conflictId.trim()) throw new Error('A sync conflict ID cannot be empty.')
    return this.withSyncWrite(() => {
      const rows = this.database.exec(
        'SELECT collection, entity_id, local_revision, local_payload_json, incoming_payload_json '
        + 'FROM projectflow_sync_conflicts WHERE conflict_id = ? AND status = \'open\'',
        [conflictId],
      )[0]?.values ?? []
      const row = rows[0]
      if (!row) throw new Error('The sync conflict is no longer open.')

      const collection = String(row[0]) as ProjectFlowCollectionName
      const entityId = String(row[1])
      const localRevision = Number(row[2])
      const localPayloadJson = typeof row[3] === 'string' ? String(row[3]) : undefined
      const incomingPayloadJson = typeof row[4] === 'string' ? String(row[4]) : undefined
      const chosenPayload = resolution === 'accept-incoming'
        ? (incomingPayloadJson ? JSON.parse(incomingPayloadJson) as Record<string, unknown> : undefined)
        : resolution === 'manual' ? resolvedPayload : undefined

      if (resolution === 'manual' && !chosenPayload) {
        throw new Error('A manual conflict resolution requires a replacement record.')
      }
      if (chosenPayload && chosenPayload.id !== entityId) {
        throw new Error('A resolved conflict record must retain the original entity ID.')
      }

      if (resolution === 'accept-incoming' || resolution === 'manual') {
        if (chosenPayload) {
          this.database.run(
            'INSERT INTO projectflow_entities(collection, id, payload_json) VALUES(?, ?, ?) '
            + 'ON CONFLICT(collection, id) DO UPDATE SET payload_json = excluded.payload_json',
            [collection, entityId, JSON.stringify(chosenPayload)],
          )
        } else {
          this.database.run('DELETE FROM projectflow_entities WHERE collection = ? AND id = ?', [collection, entityId])
        }

        // Keep the old local snapshot as the comparison baseline. The enclosing
        // sync write then captures the chosen version as a new local revision.
        const localDeleted = !localPayloadJson
        const payloadHash = localPayloadJson
          ? createHash('sha256').update(localPayloadJson).digest('hex')
          : createHash('sha256').update('deleted:' + collection + ':' + entityId + ':' + localRevision).digest('hex')
        this.database.run(
          'INSERT INTO projectflow_sync_record_state '
          + '(collection, entity_id, revision, deleted, payload_hash, payload_json, updated_at_utc) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?) '
          + 'ON CONFLICT(collection, entity_id) DO UPDATE SET revision = excluded.revision, '
          + 'deleted = excluded.deleted, payload_hash = excluded.payload_hash, '
          + 'payload_json = excluded.payload_json, updated_at_utc = excluded.updated_at_utc',
          [collection, entityId, localRevision, localDeleted ? 1 : 0, payloadHash, localPayloadJson ?? null, new Date().toISOString()],
        )
      }

      const resolutionPayload = resolution === 'manual'
        ? resolvedPayload ?? null
        : resolution === 'accept-incoming'
          ? chosenPayload ?? null
          : localPayloadJson ? JSON.parse(localPayloadJson) : null
      this.database.run(
        'UPDATE projectflow_sync_conflicts SET status = \'resolved\', resolution_payload_json = ? '
        + 'WHERE conflict_id = ? AND status = \'open\'',
        [JSON.stringify({ resolution, payload: resolutionPayload }), conflictId],
      )
    }, resolution !== 'keep-local')
  }

  async getSyncMetadata<T = unknown>(key: string): Promise<T | undefined> {
    if (!key.trim()) throw new Error('A sync metadata key cannot be empty.')
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT metadata_value_json FROM projectflow_sync_metadata WHERE metadata_key = ?',
        [key],
      )[0]?.values ?? []
      return rows.length ? JSON.parse(String(rows[0][0])) as T : undefined
    })
  }

  async setSyncMetadata(key: string, value: unknown): Promise<void> {
    if (!key.trim()) throw new Error('A sync metadata key cannot be empty.')
    const json = JSON.stringify(value)
    if (json === undefined) throw new Error('Sync metadata must be JSON serialisable.')
    return this.withSyncWrite(() => {
      this.database.run(
        'INSERT INTO projectflow_sync_metadata (metadata_key, metadata_value_json) VALUES (?, ?) '
        + 'ON CONFLICT(metadata_key) DO UPDATE SET metadata_value_json = excluded.metadata_value_json',
        [key, json],
      )
    })
  }

  async registerSyncDevice(input: {
    deviceId: string
    deviceName: string
    signerKeyId: string
    signingPublicKeySpkiBase64: string
    trustedAtUtc?: string
  }): Promise<void> {
    if (![input.deviceId, input.deviceName, input.signerKeyId, input.signingPublicKeySpkiBase64].every(value => value.trim())) {
      throw new Error('A trusted device requires an ID, name, signing key ID and public key.')
    }
    return this.withSyncWrite(() => {
      this.database.run(
        'INSERT INTO projectflow_sync_devices '
        + '(device_id, device_name, signer_key_id, signing_public_key_spki_base64, status, trusted_at_utc) '
        + 'VALUES (?, ?, ?, ?, \'trusted\', ?)',
        [
          input.deviceId,
          input.deviceName,
          input.signerKeyId,
          input.signingPublicKeySpkiBase64,
          input.trustedAtUtc ?? new Date().toISOString(),
        ],
      )
    })
  }

  async listTrustedSyncDevices(): Promise<Array<{
    deviceId: string
    deviceName: string
    signerKeyId: string
    signingPublicKeySpkiBase64: string
    trustedAtUtc: string
  }>> {
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT device_id, device_name, signer_key_id, signing_public_key_spki_base64, trusted_at_utc '
        + 'FROM projectflow_sync_devices WHERE status = \'trusted\' ORDER BY trusted_at_utc',
      )[0]?.values ?? []
      return rows.map(row => ({
        deviceId: String(row[0]),
        deviceName: String(row[1]),
        signerKeyId: String(row[2]),
        signingPublicKeySpkiBase64: String(row[3]),
        trustedAtUtc: String(row[4]),
      }))
    })
  }

  async revokeSyncDevice(deviceId: string, revokedAtUtc = new Date().toISOString()): Promise<void> {
    if (!deviceId.trim()) throw new Error('A sync device ID cannot be empty.')
    return this.withSyncWrite(() => {
      this.database.run(
        'UPDATE projectflow_sync_devices SET status = \'revoked\', revoked_at_utc = ? '
        + 'WHERE device_id = ? AND status = \'trusted\'',
        [revokedAtUtc, deviceId],
      )
    })
  }

  /**
   * Local authentication credentials are stored in SQLite but deliberately
   * excluded from PROJECTFLOW_COLLECTIONS and every sync event/package.
   */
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
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT user_id, username, password_salt, password_hash, password_algorithm, '
        + 'password_iterations, created_at_utc, updated_at_utc '
        + 'FROM projectflow_local_credentials WHERE username_normalized = ? LIMIT 1',
        [normalized],
      )[0]?.values ?? []
      const row = rows[0]
      if (!row) return undefined
      return {
        userId: String(row[0]),
        username: String(row[1]),
        passwordSalt: String(row[2]),
        passwordHash: String(row[3]),
        passwordAlgorithm: String(row[4]) as LocalCredentialRecord['passwordAlgorithm'],
        passwordIterations: Number(row[5]),
        createdAtUtc: String(row[6]),
        updatedAtUtc: String(row[7]),
      }
    })
  }

  async getLocalCredentialByUserId(userId: string): Promise<LocalCredentialRecord | undefined> {
    if (!userId.trim()) return undefined
    return this.withSyncRead(() => {
      const rows = this.database.exec(
        'SELECT user_id, username, password_salt, password_hash, password_algorithm, '
        + 'password_iterations, created_at_utc, updated_at_utc '
        + 'FROM projectflow_local_credentials WHERE user_id = ? LIMIT 1',
        [userId],
      )[0]?.values ?? []
      const row = rows[0]
      if (!row) return undefined
      return {
        userId: String(row[0]),
        username: String(row[1]),
        passwordSalt: String(row[2]),
        passwordHash: String(row[3]),
        passwordAlgorithm: String(row[4]) as LocalCredentialRecord['passwordAlgorithm'],
        passwordIterations: Number(row[5]),
        createdAtUtc: String(row[6]),
        updatedAtUtc: String(row[7]),
      }
    })
  }

  async upsertLocalCredential(credential: LocalCredentialRecord): Promise<void> {
    const normalized = normalizeProjectFlowUsername(credential.username)
    if (!credential.userId.trim() || !normalized || !credential.passwordSalt.trim() || !credential.passwordHash.trim()) {
      throw new Error('A local credential requires a user ID, username, salt and password hash.')
    }
    if (credential.passwordAlgorithm !== 'PBKDF2-SHA-256'
      || !Number.isSafeInteger(credential.passwordIterations)
      || credential.passwordIterations < 100_000) {
      throw new Error('The local credential KDF configuration is not supported.')
    }
    await this.withSyncWrite(() => {
      this.database.run(
        'INSERT INTO projectflow_local_credentials '
        + '(user_id, username, username_normalized, password_salt, password_hash, password_algorithm, '
        + 'password_iterations, created_at_utc, updated_at_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, '
        + 'username_normalized = excluded.username_normalized, password_salt = excluded.password_salt, '
        + 'password_hash = excluded.password_hash, password_algorithm = excluded.password_algorithm, '
        + 'password_iterations = excluded.password_iterations, updated_at_utc = excluded.updated_at_utc',
        [
          credential.userId, credential.username.trim(), normalized, credential.passwordSalt,
          credential.passwordHash, credential.passwordAlgorithm, credential.passwordIterations,
          credential.createdAtUtc, credential.updatedAtUtc,
        ],
      )
    })
  }

  async removeLocalCredential(userId: string): Promise<void> {
    if (!userId.trim()) return
    await this.withSyncWrite(() => {
      this.database.run('DELETE FROM projectflow_local_credentials WHERE user_id = ?', [userId])
    })
  }

  async listSchemaMigrations(): Promise<AppliedSchemaMigration[]> {
    return this.withSyncRead(() => listAppliedProjectFlowMigrations(this.database))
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
        this.captureSyncSnapshotSync()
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
