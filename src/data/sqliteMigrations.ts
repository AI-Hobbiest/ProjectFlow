import type { Database } from 'sql.js'

export const PROJECTFLOW_SQLITE_APPLICATION_ID = 0x50464c57
export const PROJECTFLOW_SQLITE_SCHEMA_VERSION = 4

export interface AppliedSchemaMigration {
  version: number
  migrationKey: string
  checksum: string
  appliedAtUtc: string
}

type Migration = {
  version: number
  key: string
  checksum: string
  apply: (database: Database) => void
}

function pragmaNumber(database: Database, pragma: string): number {
  const value = database.exec('PRAGMA ' + pragma)[0]?.values[0]?.[0]
  return typeof value === 'number' ? value : Number(value ?? 0)
}

function createBaseSchema(database: Database): void {
  const allowedCollections = [
    'projects', 'lifecycle', 'milestones', 'workItems', 'risks', 'governance',
    'audit', 'users', 'memberships', 'employees', 'resourceAllocations',
  ].map(name => "'" + name + "'").join(', ')
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_entities ('
    + 'collection TEXT NOT NULL CHECK (collection IN (' + allowedCollections + ')), '
    + 'id TEXT NOT NULL CHECK (length(id) > 0), '
    + 'payload_json TEXT NOT NULL CHECK (json_valid(payload_json)), '
    + 'PRIMARY KEY (collection, id)'
    + ') WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_metadata ('
    + 'metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL'
    + ') WITHOUT ROWID',
  )
}

function createSyncSchema(database: Database): void {
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_outbox ('
    + 'event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, '
    + 'sequence INTEGER NOT NULL CHECK (sequence > 0), event_json TEXT NOT NULL, '
    + 'created_at_utc TEXT NOT NULL, exported_at_utc TEXT, acknowledged_at_utc TEXT, '
    + 'UNIQUE (source_device_id, sequence)) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_receipts ('
    + 'event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, '
    + 'sequence INTEGER NOT NULL CHECK (sequence > 0), package_id TEXT NOT NULL, '
    + "result TEXT NOT NULL CHECK (result IN ('applied', 'conflict', 'rejected')), "
    + 'received_at_utc TEXT NOT NULL, UNIQUE (source_device_id, sequence)) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_record_state ('
    + 'collection TEXT NOT NULL, entity_id TEXT NOT NULL, '
    + 'revision INTEGER NOT NULL CHECK (revision >= 0), '
    + 'deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)), '
    + 'payload_hash TEXT NOT NULL, payload_json TEXT, updated_at_utc TEXT NOT NULL, '
    + 'PRIMARY KEY (collection, entity_id)) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_conflicts ('
    + 'conflict_id TEXT PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, '
    + 'collection TEXT NOT NULL, entity_id TEXT NOT NULL, local_revision INTEGER NOT NULL, '
    + 'incoming_base_revision INTEGER NOT NULL, incoming_revision INTEGER NOT NULL, '
    + 'local_payload_json TEXT, incoming_payload_json TEXT, created_at_utc TEXT NOT NULL, '
    + "status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')), "
    + 'resolution_payload_json TEXT) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_devices ('
    + 'device_id TEXT PRIMARY KEY, device_name TEXT NOT NULL, signer_key_id TEXT NOT NULL UNIQUE, '
    + 'signing_public_key_spki_base64 TEXT NOT NULL, '
    + "status TEXT NOT NULL CHECK (status IN ('trusted', 'revoked')), "
    + 'trusted_at_utc TEXT NOT NULL, revoked_at_utc TEXT) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_metadata ('
    + 'metadata_key TEXT PRIMARY KEY, metadata_value_json TEXT NOT NULL'
    + ') WITHOUT ROWID',
  )
}

function migrateToVersion2(database: Database): void {
  createSyncSchema(database)
}

function migrateToVersion3(database: Database): void {
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_schema_migrations ('
    + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
    + 'migration_key TEXT NOT NULL UNIQUE, checksum TEXT NOT NULL, '
    + 'applied_at_utc TEXT NOT NULL'
    + ') WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_local_credentials ('
    + 'user_id TEXT PRIMARY KEY CHECK (length(user_id) > 0), '
    + 'username TEXT NOT NULL, username_normalized TEXT NOT NULL UNIQUE, '
    + 'password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, '
    + "password_algorithm TEXT NOT NULL DEFAULT 'PBKDF2-SHA-256' "
    + "CHECK (password_algorithm = 'PBKDF2-SHA-256'), "
    + 'password_iterations INTEGER NOT NULL CHECK (password_iterations >= 100000), '
    + 'created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL'
    + ') WITHOUT ROWID',
  )
  database.run('CREATE INDEX IF NOT EXISTS idx_projectflow_local_credentials_username ON projectflow_local_credentials(username_normalized)')
  database.run(
    'INSERT OR IGNORE INTO projectflow_schema_migrations '
    + '(version, migration_key, checksum, applied_at_utc) VALUES '
    + "(2, 'legacy-sync-journal-v2', 'pre-ledger-schema-v2', datetime('now'))",
  )
}

function migrateToVersion4(database: Database): void {
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_sync_change_queue ('
    + 'collection TEXT NOT NULL, entity_id TEXT NOT NULL, '
    + "operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')), "
    + 'PRIMARY KEY (collection, entity_id)) WITHOUT ROWID',
  )
  database.run(
    "CREATE TRIGGER IF NOT EXISTS projectflow_entities_sync_insert "
    + "AFTER INSERT ON projectflow_entities BEGIN "
    + "INSERT INTO projectflow_sync_change_queue(collection, entity_id, operation) "
    + "VALUES(NEW.collection, NEW.id, 'upsert') "
    + "ON CONFLICT(collection, entity_id) DO UPDATE SET operation=excluded.operation; END",
  )
  database.run(
    "CREATE TRIGGER IF NOT EXISTS projectflow_entities_sync_update "
    + "AFTER UPDATE OF payload_json ON projectflow_entities BEGIN "
    + "INSERT INTO projectflow_sync_change_queue(collection, entity_id, operation) "
    + "VALUES(NEW.collection, NEW.id, 'upsert') "
    + "ON CONFLICT(collection, entity_id) DO UPDATE SET operation=excluded.operation; END",
  )
  database.run(
    "CREATE TRIGGER IF NOT EXISTS projectflow_entities_sync_delete "
    + "AFTER DELETE ON projectflow_entities BEGIN "
    + "INSERT INTO projectflow_sync_change_queue(collection, entity_id, operation) "
    + "VALUES(OLD.collection, OLD.id, 'delete') "
    + "ON CONFLICT(collection, entity_id) DO UPDATE SET operation=excluded.operation; END",
  )
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 2,
    key: 'sync-journal-v2',
    checksum: 'projectflow-sync-journal-v2-2026-12',
    apply: migrateToVersion2,
  },
  {
    version: 3,
    key: 'local-credentials-and-migration-ledger-v3',
    checksum: 'projectflow-local-credentials-v3-2026-12',
    apply: migrateToVersion3,
  },
  {
    version: 4,
    key: 'transaction-level-delta-capture-v4',
    checksum: 'projectflow-delta-capture-v4-2026-12',
    apply: migrateToVersion4,
  },
]

/**
 * Applies additive ProjectFlow SQLite migrations sequentially.
 * The caller persists the resulting database only after this function returns.
 * If any migration fails, the in-memory transaction is rolled back and the
 * original on-disk database remains untouched.
 */
export function migrateProjectFlowSqliteSchema(
  database: Database,
  options: { isNewDatabase: boolean; now?: () => string },
): AppliedSchemaMigration[] {
  const applicationId = pragmaNumber(database, 'application_id')
  if (options.isNewDatabase) {
    if (applicationId !== 0) throw new Error('The target file is not an empty ProjectFlow database.')
    database.run('PRAGMA application_id = ' + PROJECTFLOW_SQLITE_APPLICATION_ID)
    createBaseSchema(database)
    database.run('PRAGMA user_version = 1')
  } else if (applicationId !== PROJECTFLOW_SQLITE_APPLICATION_ID) {
    throw new Error('The selected SQLite file is not a ProjectFlow database. It has been left unchanged.')
  }

  let currentVersion = pragmaNumber(database, 'user_version')
  if (currentVersion > PROJECTFLOW_SQLITE_SCHEMA_VERSION) {
    throw new Error(
      'This database was created by a newer ProjectFlow schema (' + currentVersion
      + '). Update the application before opening it.',
    )
  }

  if (!options.isNewDatabase && currentVersion === 0) {
    createBaseSchema(database)
    database.run('PRAGMA user_version = 1')
    currentVersion = 1
  }

  const applied: AppliedSchemaMigration[] = []
  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue
    database.run('BEGIN IMMEDIATE')
    try {
      migration.apply(database)
      database.run('PRAGMA user_version = ' + migration.version)
      if (migration.version >= 3) {
        const appliedAtUtc = options.now?.() ?? new Date().toISOString()
        database.run(
          'INSERT OR REPLACE INTO projectflow_schema_migrations '
          + '(version, migration_key, checksum, applied_at_utc) VALUES ('
          + migration.version + ', '
          + "'" + migration.key + "', '" + migration.checksum + "', '" + appliedAtUtc.replaceAll("'", "''") + "')",
        )
      }
      database.run('COMMIT')
      applied.push({
        version: migration.version,
        migrationKey: migration.key,
        checksum: migration.checksum,
        appliedAtUtc: options.now?.() ?? new Date().toISOString(),
      })
      currentVersion = migration.version
    } catch (error) {
      try { database.run('ROLLBACK') } catch { /* Preserve original migration error. */ }
      throw new Error('ProjectFlow SQLite migration to version ' + migration.version + ' failed: ' + String(error))
    }
  }

  const requiredTables = new Set(
    database.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values.map(row => String(row[0])) ?? [],
  )
  const required = [
    'projectflow_entities',
    'projectflow_metadata',
    'projectflow_sync_outbox',
    'projectflow_sync_receipts',
    'projectflow_sync_record_state',
    'projectflow_sync_conflicts',
    'projectflow_sync_devices',
    'projectflow_sync_metadata',
    'projectflow_schema_migrations',
    'projectflow_local_credentials',
    'projectflow_sync_change_queue',
  ]
  if (required.some(table => !requiredTables.has(table))) {
    throw new Error('The ProjectFlow SQLite database is missing required tables. No repair was attempted.')
  }
  const requiredTriggers = new Set([
    'projectflow_entities_sync_insert',
    'projectflow_entities_sync_update',
    'projectflow_entities_sync_delete',
  ])
  const installedTriggers = new Set(
    database.exec("SELECT name FROM sqlite_master WHERE type = 'trigger'")[0]?.values.map(row => String(row[0])) ?? [],
  )
  if ([...requiredTriggers].some(trigger => !installedTriggers.has(trigger))) {
    throw new Error('The ProjectFlow SQLite database is missing transaction-level delta tracking. No repair was attempted.')
  }
  if (pragmaNumber(database, 'application_id') !== PROJECTFLOW_SQLITE_APPLICATION_ID
    || pragmaNumber(database, 'user_version') !== PROJECTFLOW_SQLITE_SCHEMA_VERSION) {
    throw new Error('The ProjectFlow SQLite database did not reach the expected schema version.')
  }
  return applied
}

export function listAppliedProjectFlowMigrations(database: Database): AppliedSchemaMigration[] {
  const tableExists = database.exec(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projectflow_schema_migrations'",
  )[0]?.values.length
  if (!tableExists) return []
  const rows = database.exec(
    'SELECT version, migration_key, checksum, applied_at_utc '
    + 'FROM projectflow_schema_migrations ORDER BY version',
  )[0]?.values ?? []
  return rows.map(row => ({
    version: Number(row[0]),
    migrationKey: String(row[1]),
    checksum: String(row[2]),
    appliedAtUtc: String(row[3]),
  }))
}

export interface LocalCredentialRecord {
  userId: string
  username: string
  passwordSalt: string
  passwordHash: string
  passwordAlgorithm: 'PBKDF2-SHA-256'
  passwordIterations: number
  createdAtUtc: string
  updatedAtUtc: string
}

export function normalizeProjectFlowUsername(username: string): string {
  return username.trim().normalize('NFKC').toLocaleLowerCase('en-US')
}
