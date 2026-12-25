import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProjectFlowBackup, PROJECTFLOW_BACKUP_FORMAT, validateProjectFlowBackup, type ProjectFlowBackupData } from '../../src/data/projectFlowBackup'
import { PROJECTFLOW_COLLECTIONS, type ProjectFlowCollectionName, type ProjectFlowDataStore } from '../../src/data/storageContracts'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { importDexieBackupToStaging } from './importDexieBackupToStaging'

let temp = ''
function emptyData(): ProjectFlowBackupData {
  return Object.fromEntries(PROJECTFLOW_COLLECTIONS.map(name => [name, []])) as unknown as ProjectFlowBackupData
}
function dataSet(): ProjectFlowBackupData {
  const data = emptyData()
  data.projects.push({
    id: 'p1', name: 'Test project', code: 'PF-001', objective: 'Migration test',
    sponsor: 'Sponsor', deliveryOwner: 'Owner', methodology: 'Hybrid', startDate: '2026-01-01',
    targetDate: '2026-12-31', priority: 'High', status: 'Active', health: 'On Track',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  })
  data.users.push({
    id: 'u1', displayName: 'Test User', email: 'user@example.com', workspaceRole: 'Administrator',
    workspaceRoles: ['Administrator'], status: 'Active', employeeId: 'e1',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  })
  data.employees.push({
    id: 'e1', employeeCode: 'EMP-001', fullName: 'Test Employee', email: 'employee@example.com',
    department: 'Delivery', designation: 'Engineer', location: 'Chennai', skills: 'Testing',
    weeklyCapacityHours: 40, status: 'Active', createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  data.memberships.push({
    id: 'm1', projectId: 'p1', userId: 'u1', role: 'Project Manager', active: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  })
  data.resourceAllocations.push({
    id: 'ra1', employeeId: 'e1', projectId: 'p1', role: 'Project Manager',
    allocationPercent: 50, weeklyCapacityHours: 20, startDate: '2026-01-01', endDate: '2026-12-31',
    status: 'Active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  })
  data.workItems.push({
    id: 'w1', projectId: 'p1', title: 'Migration task', type: 'Task', status: 'In Progress',
    owner: 'Test Employee', dueDate: '2026-02-01', priority: 'Medium', description: 'Test record',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    customField: { preserved: true },
  })
  return data
}
function memoryStore(data: ProjectFlowBackupData): ProjectFlowDataStore {
  const stores = Object.fromEntries(PROJECTFLOW_COLLECTIONS.map(name => [name, { list: async () => data[name] }]))
  return { ...stores, transaction: async <T>(_names: readonly ProjectFlowCollectionName[], operation: () => Promise<T>): Promise<T> => operation() } as unknown as ProjectFlowDataStore
}

describe('ProjectFlow backup validation and staging import', () => {
  beforeEach(async () => { temp = await mkdtemp(join(tmpdir(), 'projectflow-migration-')) })
  afterEach(async () => { await rm(temp, { recursive: true, force: true }) })

  it('creates a versioned export with complete counts and a SHA-256 digest', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()), { exportedAtUtc: '2026-12-23T00:00:00.000Z' })
    expect(backup.format).toBe(PROJECTFLOW_BACKUP_FORMAT)
    expect(backup.formatVersion).toBe(1)
    expect(backup.recordCounts.workItems).toBe(1)
    expect(backup.payloadSha256).toMatch(/^[a-f0-9]{64}$/)
    const validated = await validateProjectFlowBackup(backup)
    expect(validated.data.workItems[0]).toMatchObject({ customField: { preserved: true } })
  })

  it('accepts the existing complete legacy v3 export', async () => {
    const legacy = { version: 3, exportedAt: '2026-12-22T00:00:00.000Z', ...dataSet() }
    const validated = await validateProjectFlowBackup(legacy)
    expect(validated.sourceFormat).toBe('legacy-v3')
    expect(validated.warnings[0]).toContain('Legacy v3')
  })

  it('rejects tampered data when its digest no longer matches', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    const tampered = structuredClone(backup)
    tampered.data.workItems[0].title = 'Tampered'
    await expect(validateProjectFlowBackup(tampered)).rejects.toThrow('SHA-256 digest')
  })

  it('rejects duplicate identifiers, unique keys and broken references', async () => {
    const data = dataSet()
    data.projects.push({ ...data.projects[0], id: 'p2' })
    data.users.push({ ...data.users[0], id: 'u2' })
    data.workItems.push({ ...data.workItems[0], id: 'w2', projectId: 'missing-project' })
    const backup = await createProjectFlowBackup(memoryStore(data))
    await expect(validateProjectFlowBackup(backup)).rejects.toThrow('duplicate code')
  })

  it('rejects missing collections rather than treating them as empty', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    const incomplete = structuredClone(backup) as unknown as Record<string, unknown>
    const body = { ...(incomplete.data as Record<string, unknown>) }
    delete body.risks
    incomplete.data = body
    await expect(validateProjectFlowBackup(incomplete)).rejects.toThrow('risks must be an array')
  })

  it('stages all collections and confirms persisted counts without activating', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    const path = join(temp, 'staging', 'projectflow.sqlite')
    const report = await importDexieBackupToStaging(backup, path)
    expect(report.status).toBe('staged')
    expect(report.activated).toBe(false)
    expect(report.sourceDexieSchemaVersion).toBe(5)
    expect(report.recordCounts).toMatchObject({ projects: 1, users: 1, workItems: 1, resourceAllocations: 1 })
    expect(report.sqliteIntegrity).toEqual(['ok'])
    const reopened = await SqliteProjectFlowStore.open({ databasePath: path })
    await expect(reopened.workItems.getById('w1')).resolves.toMatchObject({ customField: { preserved: true } })
    await reopened.close()
  })

  it('imports legacy account credentials into the staged SQLite file without dropping database roles', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    const legacyAccounts = {
      version: 1,
      kdf: 'PBKDF2-SHA-256',
      iterations: 600_000,
      accounts: [{
        username: 'project.admin',
        userId: 'u1',
        displayName: 'Legacy Admin',
        email: 'legacy@example.com',
        workspaceRole: 'PMO',
        workspaceRoles: ['PMO'],
        status: 'Active',
        salt: '00112233445566778899aabbccddeeff',
        passwordHash: 'a'.repeat(64),
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
    }
    const path = join(temp, 'accounts-staged.sqlite')
    const report = await importDexieBackupToStaging(backup, path, { legacyAccountDirectory: legacyAccounts })
    expect(report.legacyAccountImport).toMatchObject({ importedCredentials: 1, userProfilesUpdated: 1 })
    const reopened = await SqliteProjectFlowStore.open({ databasePath: path })
    await expect(reopened.users.getById('u1')).resolves.toMatchObject({
      workspaceRoles: ['Administrator', 'PMO'],
    })
    await expect(reopened.getLocalCredentialByUsername('project.admin')).resolves.toMatchObject({
      userId: 'u1', passwordIterations: 600_000,
    })
    await reopened.close()
  })

  it('stages legacy v3 exports into SQLite', async () => {
    const legacy = { version: 3, exportedAt: '2026-12-22T00:00:00.000Z', ...dataSet() }
    const path = join(temp, 'legacy.sqlite')
    const report = await importDexieBackupToStaging(legacy, path)
    expect(report.sourceFormat).toBe('legacy-v3')
    expect(report.recordCounts.projects).toBe(1)
  })

  it('refuses to overwrite an existing file', async () => {
    const path = join(temp, 'existing.sqlite')
    await writeFile(path, 'leave this file alone')
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    await expect(importDexieBackupToStaging(backup, path)).rejects.toThrow('already exists')
    await expect(readFile(path, 'utf8')).resolves.toBe('leave this file alone')
  })

  it('does not create a SQLite file for an invalid backup', async () => {
    const backup = await createProjectFlowBackup(memoryStore(dataSet()))
    const bad = structuredClone(backup)
    bad.data.resourceAllocations[0].employeeId = 'missing'
    const path = join(temp, 'bad.sqlite')
    await expect(importDexieBackupToStaging(bad, path)).rejects.toThrow('SHA-256 digest')
    await expect(access(path)).rejects.toThrow()
  })
})
