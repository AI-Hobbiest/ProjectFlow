import { access, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { PROJECTFLOW_COLLECTIONS, type ProjectFlowCollectionName } from '../../src/data/storageContracts'
import { validateProjectFlowBackup, type ValidatedProjectFlowBackup } from '../../src/data/projectFlowBackup'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { importLegacyProjectFlowAccounts, type LegacyAccountImportReport } from './importLegacyProjectFlowAccounts'

export interface StagedDexieImportReport {
  status: 'staged'
  databasePath: string
  sourceFormat: ValidatedProjectFlowBackup['sourceFormat']
  sourceApplicationVersion: string
  sourceDexieSchemaVersion: number
  sourceExportedAtUtc: string
  recordCounts: Record<ProjectFlowCollectionName, number>
  sqliteIntegrity: string[]
  relationshipChecks: { passed: true; checkedCollectionCount: number }
  legacyAccountImport?: LegacyAccountImportReport
  activated: false
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

/**
 * Creates a new staging SQLite database from a validated Dexie export.
 * Existing files are refused; the source database is never modified and
 * activation is deliberately left to a later, explicit migration gate.
 */
export async function importDexieBackupToStaging(
  input: unknown,
  requestedStagingPath: string,
  options: { legacyAccountDirectory?: unknown } = {},
): Promise<StagedDexieImportReport> {
  if (!requestedStagingPath.trim()) throw new Error('A staging SQLite database path is required.')
  const validated = await validateProjectFlowBackup(input)
  const databasePath = resolve(requestedStagingPath)
  if (await exists(databasePath)) throw new Error('The staging SQLite file already exists. Choose a new path; existing data was not changed.')

  await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 })
  let store: SqliteProjectFlowStore | undefined
  let createdByThisCall = false

  try {
    store = await SqliteProjectFlowStore.open({ databasePath, createNew: true })
    createdByThisCall = true

    await store.transaction(PROJECTFLOW_COLLECTIONS, async () => {
      for (const collection of PROJECTFLOW_COLLECTIONS) {
        await store![collection].insertMany(validated.data[collection] as never[])
      }
    })

    const legacyAccountImport = options.legacyAccountDirectory === undefined
      ? undefined
      : await importLegacyProjectFlowAccounts(options.legacyAccountDirectory, store)

    const importedCounts = await store.getRecordCounts()
    for (const collection of PROJECTFLOW_COLLECTIONS) {
      if (importedCounts[collection] !== validated.recordCounts[collection]) {
        throw new Error('Staged record count mismatch for "' + collection + '".')
      }
    }

    const sqliteIntegrity = await store.verifyIntegrity()
    if (sqliteIntegrity.length !== 1 || sqliteIntegrity[0] !== 'ok') {
      throw new Error('SQLite integrity check failed: ' + sqliteIntegrity.join('; '))
    }

    await store.close()
    store = undefined

    return {
      status: 'staged',
      databasePath,
      sourceFormat: validated.sourceFormat,
      sourceApplicationVersion: validated.source.applicationVersion,
      sourceDexieSchemaVersion: validated.source.schemaVersion,
      sourceExportedAtUtc: validated.exportedAtUtc,
      recordCounts: importedCounts,
      sqliteIntegrity,
      relationshipChecks: { passed: true, checkedCollectionCount: PROJECTFLOW_COLLECTIONS.length },
      legacyAccountImport,
      activated: false,
    }
  } catch (error) {
    if (store) {
      try { await store.close() } catch { /* Preserve the first failure. */ }
    }
    if (createdByThisCall) {
      try { await rm(databasePath, { force: true }) } catch { /* Best-effort cleanup of this staged file. */ }
    }
    throw error
  }
}
