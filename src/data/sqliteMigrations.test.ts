import { describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import {
  listAppliedProjectFlowMigrations,
  migrateProjectFlowSqliteSchema,
  PROJECTFLOW_SQLITE_APPLICATION_ID,
  PROJECTFLOW_SQLITE_SCHEMA_VERSION,
} from './sqliteMigrations'

describe('ProjectFlow SQLite schema migrations', () => {
  it('creates a new database through the complete migration chain', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    const applied = migrateProjectFlowSqliteSchema(database, {
      isNewDatabase: true,
      now: () => '2026-12-25T00:00:00.000Z',
    })

    expect(database.exec('PRAGMA application_id')[0]?.values[0]?.[0]).toBe(PROJECTFLOW_SQLITE_APPLICATION_ID)
    expect(database.exec('PRAGMA user_version')[0]?.values[0]?.[0]).toBe(PROJECTFLOW_SQLITE_SCHEMA_VERSION)
    expect(applied.map(item => item.version)).toEqual([2, 3, 4])
    expect(listAppliedProjectFlowMigrations(database).map(item => item.version)).toEqual([2, 3, 4])
    expect(database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='projectflow_local_credentials'")[0]?.values).toHaveLength(1)
    expect(database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='projectflow_sync_outbox'")[0]?.values).toHaveLength(1)
    database.close()
  })

  it('tracks only changed entity IDs through transactional SQLite triggers', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    migrateProjectFlowSqliteSchema(database, { isNewDatabase: true })
    database.run('INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?)', ['projects','p-1','{"id":"p-1","name":"One"}'])
    expect(database.exec('SELECT collection,entity_id,operation FROM projectflow_sync_change_queue')[0]?.values)
      .toEqual([['projects','p-1','upsert']])
    database.run(
      'INSERT INTO projectflow_entities(collection,id,payload_json) VALUES(?,?,?) '
      + 'ON CONFLICT(collection,id) DO UPDATE SET payload_json=excluded.payload_json',
      ['projects','p-1','{"id":"p-1","name":"Two"}'],
    )
    expect(database.exec('SELECT collection,entity_id,operation FROM projectflow_sync_change_queue')[0]?.values)
      .toEqual([['projects','p-1','upsert']])
    database.run('DELETE FROM projectflow_entities WHERE collection=? AND id=?', ['projects','p-1'])
    expect(database.exec('SELECT collection,entity_id,operation FROM projectflow_sync_change_queue')[0]?.values)
      .toEqual([['projects','p-1','delete']])
    database.close()
  })

  it('upgrades a legacy v1 database without rewriting existing business records', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    database.run('PRAGMA application_id = ' + PROJECTFLOW_SQLITE_APPLICATION_ID)
    database.run('PRAGMA user_version = 1')
    database.run('CREATE TABLE projectflow_entities (collection TEXT NOT NULL, id TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY(collection,id)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_metadata (metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL) WITHOUT ROWID')
    database.run('INSERT INTO projectflow_entities(collection,id,payload_json) VALUES (?, ?, ?)', ['projects', 'p-1', JSON.stringify({ id: 'p-1', name: 'Preserve' })])

    const applied = migrateProjectFlowSqliteSchema(database, {
      isNewDatabase: false,
      now: () => '2026-12-25T00:00:00.000Z',
    })
    expect(applied.map(item => item.version)).toEqual([2, 3, 4])
    expect(database.exec("SELECT payload_json FROM projectflow_entities WHERE collection='projects' AND id='p-1'")[0]?.values[0]?.[0])
      .toBe('{"id":"p-1","name":"Preserve"}')
    expect(database.exec('PRAGMA user_version')[0]?.values[0]?.[0]).toBe(4)
    database.close()
  })

  it('upgrades an existing v2 database using the v3 and v4 additive migrations', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    database.run('PRAGMA application_id = ' + PROJECTFLOW_SQLITE_APPLICATION_ID)
    database.run('PRAGMA user_version = 2')
    database.run('CREATE TABLE projectflow_entities (collection TEXT NOT NULL, id TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY(collection,id)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_metadata (metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_outbox (event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, sequence INTEGER NOT NULL, event_json TEXT NOT NULL, created_at_utc TEXT NOT NULL, exported_at_utc TEXT, acknowledged_at_utc TEXT, UNIQUE(source_device_id,sequence)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_receipts (event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, sequence INTEGER NOT NULL, package_id TEXT NOT NULL, result TEXT NOT NULL, received_at_utc TEXT NOT NULL, UNIQUE(source_device_id,sequence)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_record_state (collection TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL, deleted INTEGER NOT NULL, payload_hash TEXT NOT NULL, payload_json TEXT, updated_at_utc TEXT NOT NULL, PRIMARY KEY(collection,entity_id)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_conflicts (conflict_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, collection TEXT NOT NULL, entity_id TEXT NOT NULL, local_revision INTEGER NOT NULL, incoming_base_revision INTEGER NOT NULL, incoming_revision INTEGER NOT NULL, local_payload_json TEXT, incoming_payload_json TEXT, created_at_utc TEXT NOT NULL, status TEXT NOT NULL, resolution_payload_json TEXT) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_devices (device_id TEXT PRIMARY KEY, device_name TEXT NOT NULL, signer_key_id TEXT NOT NULL, signing_public_key_spki_base64 TEXT NOT NULL, status TEXT NOT NULL, trusted_at_utc TEXT NOT NULL, revoked_at_utc TEXT) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_metadata (metadata_key TEXT PRIMARY KEY, metadata_value_json TEXT NOT NULL) WITHOUT ROWID')

    const applied = migrateProjectFlowSqliteSchema(database, { isNewDatabase: false })
    expect(applied.map(item => item.version)).toEqual([3, 4])
    expect(listAppliedProjectFlowMigrations(database).map(item => item.version)).toEqual([2, 3, 4])
    database.close()
  })

  it('rolls back a failed schema migration and leaves the prior version intact', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    database.run('PRAGMA application_id = ' + PROJECTFLOW_SQLITE_APPLICATION_ID)
    database.run('PRAGMA user_version = 2')
    database.run('CREATE TABLE projectflow_entities (collection TEXT NOT NULL, id TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY(collection,id)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_metadata (metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_outbox (event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, sequence INTEGER NOT NULL, event_json TEXT NOT NULL, created_at_utc TEXT NOT NULL, exported_at_utc TEXT, acknowledged_at_utc TEXT) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_receipts (event_id TEXT PRIMARY KEY, source_device_id TEXT NOT NULL, sequence INTEGER NOT NULL, package_id TEXT NOT NULL, result TEXT NOT NULL, received_at_utc TEXT NOT NULL) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_record_state (collection TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL, deleted INTEGER NOT NULL, payload_hash TEXT NOT NULL, payload_json TEXT, updated_at_utc TEXT NOT NULL, PRIMARY KEY(collection,entity_id)) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_conflicts (conflict_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, collection TEXT NOT NULL, entity_id TEXT NOT NULL, local_revision INTEGER NOT NULL, incoming_base_revision INTEGER NOT NULL, incoming_revision INTEGER NOT NULL, local_payload_json TEXT, incoming_payload_json TEXT, created_at_utc TEXT NOT NULL, status TEXT NOT NULL, resolution_payload_json TEXT) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_devices (device_id TEXT PRIMARY KEY, device_name TEXT NOT NULL, signer_key_id TEXT NOT NULL, signing_public_key_spki_base64 TEXT NOT NULL, status TEXT NOT NULL, trusted_at_utc TEXT NOT NULL, revoked_at_utc TEXT) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_sync_metadata (metadata_key TEXT PRIMARY KEY, metadata_value_json TEXT NOT NULL) WITHOUT ROWID')
    database.run('CREATE TABLE projectflow_local_credentials (user_id TEXT PRIMARY KEY) WITHOUT ROWID')

    expect(() => migrateProjectFlowSqliteSchema(database, { isNewDatabase: false })).toThrow('migration to version 3 failed')
    expect(database.exec('PRAGMA user_version')[0]?.values[0]?.[0]).toBe(2)
    expect(database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='projectflow_schema_migrations'")[0]?.values ?? []).toHaveLength(0)
    database.close()
  })

  it('refuses a database from a newer application schema', async () => {
    const SQL = await initSqlJs()
    const database = new SQL.Database()
    database.run('PRAGMA application_id = ' + PROJECTFLOW_SQLITE_APPLICATION_ID)
    database.run('PRAGMA user_version = 99')
    expect(() => migrateProjectFlowSqliteSchema(database, { isNewDatabase: false })).toThrow('newer ProjectFlow schema')
    database.close()
  })
})
