import { projectRoles, workspaceRoles } from '../domain/accessControl'
import { PROJECTFLOW_COLLECTIONS, type ProjectFlowCollectionName, type ProjectFlowDataStore, type ProjectFlowEntities } from './storageContracts'

export const PROJECTFLOW_BACKUP_FORMAT = 'projectflow-backup' as const
export const PROJECTFLOW_BACKUP_FORMAT_VERSION = 1
export const PROJECTFLOW_APPLICATION_VERSION = '0.1.0'
export const PROJECTFLOW_DEXIE_SCHEMA_VERSION = 5

export type ProjectFlowBackupData = { [K in ProjectFlowCollectionName]: ProjectFlowEntities[K][] }
export type ProjectFlowRecordCounts = Record<ProjectFlowCollectionName, number>

export interface ProjectFlowBackupEnvelope {
  format: typeof PROJECTFLOW_BACKUP_FORMAT
  formatVersion: typeof PROJECTFLOW_BACKUP_FORMAT_VERSION
  exportedAtUtc: string
  source: { applicationVersion: string; persistence: 'Dexie'; schemaVersion: number }
  recordCounts: ProjectFlowRecordCounts
  payloadSha256: string
  data: ProjectFlowBackupData
}

export interface ValidatedProjectFlowBackup {
  sourceFormat: 'projectflow-backup-v1' | 'legacy-v3'
  formatVersion: number
  exportedAtUtc: string
  source: { applicationVersion: string; persistence: 'Dexie'; schemaVersion: number }
  recordCounts: ProjectFlowRecordCounts
  data: ProjectFlowBackupData
  payloadSha256?: string
  warnings: string[]
}

export class ProjectFlowBackupValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super('ProjectFlow backup validation failed: ' + issues.join(' '))
    this.name = 'ProjectFlowBackupValidationError'
  }
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (isRow(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  return value
}

async function digest(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SHA-256 is unavailable.')
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(value)))
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), item => item.toString(16).padStart(2, '0')).join('')
}

function countsOf(data: ProjectFlowBackupData): ProjectFlowRecordCounts {
  return Object.fromEntries(PROJECTFLOW_COLLECTIONS.map(name => [name, data[name].length])) as ProjectFlowRecordCounts
}

export async function createProjectFlowBackup(
  store: ProjectFlowDataStore,
  options: { exportedAtUtc?: string; applicationVersion?: string } = {},
): Promise<ProjectFlowBackupEnvelope> {
  const entries = await Promise.all(PROJECTFLOW_COLLECTIONS.map(async name => [name, await store[name].list()] as const))
  const data = Object.fromEntries(entries) as ProjectFlowBackupData
  const base: Omit<ProjectFlowBackupEnvelope, 'payloadSha256'> = {
    format: PROJECTFLOW_BACKUP_FORMAT,
    formatVersion: PROJECTFLOW_BACKUP_FORMAT_VERSION,
    exportedAtUtc: options.exportedAtUtc ?? new Date().toISOString(),
    source: {
      applicationVersion: options.applicationVersion ?? PROJECTFLOW_APPLICATION_VERSION,
      persistence: 'Dexie' as const,
      schemaVersion: PROJECTFLOW_DEXIE_SCHEMA_VERSION,
    },
    recordCounts: countsOf(data),
    data,
  }
  return { ...base, payloadSha256: await digest(base) }
}

function validateShape(collection: ProjectFlowCollectionName, row: Row, path: string, issues: string[]): void {
  const required = (fields: string[]) => fields.forEach(field => {
    if (!nonEmpty(row[field])) issues.push(path + '.' + field + ' is required.')
  })
  const strings = (fields: string[]) => fields.forEach(field => {
    if (typeof row[field] !== 'string') issues.push(path + '.' + field + ' must be a string.')
  })

  if (collection === 'projects') {
    required(['id', 'name', 'code', 'methodology', 'status', 'priority', 'startDate', 'targetDate', 'createdAt', 'updatedAt'])
    strings(['objective', 'sponsor', 'deliveryOwner', 'health'])
    if (!['Waterfall', 'Agile', 'Hybrid'].includes(String(row.methodology))) issues.push(path + '.methodology is unsupported.')
    return
  }
  if (['lifecycle', 'milestones', 'workItems', 'risks', 'governance', 'audit'].includes(collection)) {
    required(['id', 'projectId', 'title', 'type', 'status', 'createdAt', 'updatedAt'])
    strings(['owner', 'dueDate', 'priority', 'description'])
    return
  }
  if (collection === 'users') {
    required(['id', 'displayName', 'email', 'status', 'createdAt', 'updatedAt'])
    if (!String(row.email).includes('@')) issues.push(path + '.email must be valid.')
    if (!['Active', 'Inactive'].includes(String(row.status))) issues.push(path + '.status is unsupported.')
    if (row.workspaceRole !== null && row.workspaceRole !== undefined
      && !workspaceRoles.includes(row.workspaceRole as typeof workspaceRoles[number])) issues.push(path + '.workspaceRole is unsupported.')
    if (row.workspaceRoles !== undefined && (!Array.isArray(row.workspaceRoles)
      || row.workspaceRoles.some(role => !workspaceRoles.includes(role as typeof workspaceRoles[number])))) issues.push(path + '.workspaceRoles contains an unsupported role.')
    if (row.employeeId !== undefined && row.employeeId !== null && typeof row.employeeId !== 'string') issues.push(path + '.employeeId must be a string.')
    return
  }
  if (collection === 'memberships') {
    required(['id', 'projectId', 'userId', 'role', 'createdAt', 'updatedAt'])
    if (!projectRoles.includes(row.role as typeof projectRoles[number])) issues.push(path + '.role is unsupported.')
    if (row.active !== undefined && typeof row.active !== 'boolean') issues.push(path + '.active must be a boolean.')
    return
  }
  if (collection === 'employees') {
    required(['id', 'employeeCode', 'fullName', 'email', 'status', 'createdAt', 'updatedAt'])
    strings(['department', 'designation', 'location', 'skills'])
    if (!String(row.email).includes('@')) issues.push(path + '.email must be valid.')
    if (!['Active', 'Inactive'].includes(String(row.status))) issues.push(path + '.status is unsupported.')
    if (!finite(row.weeklyCapacityHours) || row.weeklyCapacityHours < 0) issues.push(path + '.weeklyCapacityHours must be non-negative.')
    return
  }
  if (collection === 'resourceAllocations') {
    required(['id', 'employeeId', 'projectId', 'role', 'startDate', 'endDate', 'status', 'createdAt', 'updatedAt'])
    if (!finite(row.allocationPercent) || row.allocationPercent < 0 || row.allocationPercent > 100) issues.push(path + '.allocationPercent must be between 0 and 100.')
    if (!finite(row.weeklyCapacityHours) || row.weeklyCapacityHours < 0) issues.push(path + '.weeklyCapacityHours must be non-negative.')
    if (!['Planned', 'Active', 'Completed'].includes(String(row.status))) issues.push(path + '.status is unsupported.')
  }
}

function validateData(input: unknown, issues: string[]): ProjectFlowBackupData {
  if (!isRow(input)) {
    issues.push('data must be an object with every ProjectFlow collection.')
    return Object.fromEntries(PROJECTFLOW_COLLECTIONS.map(name => [name, []])) as unknown as ProjectFlowBackupData
  }

  const unknown = Object.keys(input).filter(key => !PROJECTFLOW_COLLECTIONS.includes(key as ProjectFlowCollectionName))
  if (unknown.length) issues.push('Unsupported collection(s): ' + unknown.join(', ') + '.')

  const data = {} as ProjectFlowBackupData
  for (const collection of PROJECTFLOW_COLLECTIONS) {
    const rows = input[collection]
    if (!Array.isArray(rows)) {
      issues.push('data.' + collection + ' must be an array; missing collections are not assumed empty.')
      data[collection] = [] as never
      continue
    }
    const ids = new Set<string>()
    rows.forEach((row, index) => {
      const path = 'data.' + collection + '[' + index + ']'
      if (!isRow(row)) {
        issues.push(path + ' must be a record object.')
        return
      }
      validateShape(collection, row, path, issues)
      if (nonEmpty(row.id)) {
        if (ids.has(row.id)) issues.push('data.' + collection + ' contains duplicate ID "' + row.id + '".')
        ids.add(row.id)
      }
    })
    data[collection] = rows as never
  }
  return data
}

function validateRelationships(data: ProjectFlowBackupData, issues: string[]): void {
  const ids = (rows: unknown[]) => new Set(rows.filter(isRow).map(row => row.id).filter(nonEmpty))
  const projects = ids(data.projects as unknown[])
  const users = ids(data.users as unknown[])
  const employees = ids(data.employees as unknown[])

  for (const collection of ['lifecycle', 'milestones', 'workItems', 'risks', 'governance', 'audit'] as const) {
    for (const row of data[collection] as unknown[]) {
      if (isRow(row) && !projects.has(row.projectId as string)) issues.push('data.' + collection + ' record "' + String(row.id) + '" references missing project "' + String(row.projectId) + '".')
    }
  }
  for (const row of data.memberships as unknown[]) {
    if (!isRow(row)) continue
    if (!projects.has(row.projectId as string)) issues.push('data.memberships record "' + String(row.id) + '" references missing project "' + String(row.projectId) + '".')
    if (!users.has(row.userId as string)) issues.push('data.memberships record "' + String(row.id) + '" references missing user "' + String(row.userId) + '".')
  }
  for (const row of data.users as unknown[]) {
    if (isRow(row) && row.employeeId && !employees.has(row.employeeId as string)) issues.push('data.users record "' + String(row.id) + '" references missing employee "' + String(row.employeeId) + '".')
  }
  for (const row of data.resourceAllocations as unknown[]) {
    if (!isRow(row)) continue
    if (!projects.has(row.projectId as string)) issues.push('data.resourceAllocations record "' + String(row.id) + '" references missing project "' + String(row.projectId) + '".')
    if (!employees.has(row.employeeId as string)) issues.push('data.resourceAllocations record "' + String(row.id) + '" references missing employee "' + String(row.employeeId) + '".')
  }
}

function validateUniqueKeys(data: ProjectFlowBackupData, issues: string[]): void {
  const specs = [
    ['projects', 'code', (v: string) => v.trim().toUpperCase()],
    ['users', 'email', (v: string) => v.trim().toLowerCase()],
    ['employees', 'employeeCode', (v: string) => v.trim().toLowerCase()],
    ['employees', 'email', (v: string) => v.trim().toLowerCase()],
  ] as const
  for (const [collection, field, normalize] of specs) {
    const seen = new Set<string>()
    for (const value of data[collection] as unknown[]) {
      if (!isRow(value) || typeof value[field] !== 'string') continue
      const key = normalize(value[field] as string)
      if (seen.has(key)) issues.push('data.' + collection + ' contains a duplicate ' + field + ' value "' + key + '".')
      seen.add(key)
    }
  }
}

function validateTimestamp(value: unknown, name: string, issues: string[]): string {
  if (!nonEmpty(value) || Number.isNaN(Date.parse(value))) {
    issues.push(name + ' must be a valid date/time string.')
    return ''
  }
  return value
}

export async function validateProjectFlowBackup(input: unknown): Promise<ValidatedProjectFlowBackup> {
  if (!isRow(input)) throw new ProjectFlowBackupValidationError(['The backup root must be a JSON object.'])

  const issues: string[] = []
  let sourceFormat: ValidatedProjectFlowBackup['sourceFormat']
  let formatVersion: number
  let exportedAtUtc: string
  let source: ValidatedProjectFlowBackup['source']
  let dataInput: unknown
  let countsInput: unknown = null
  let payloadSha256: string | undefined
  let hashContent: Row | undefined

  if (input.format === PROJECTFLOW_BACKUP_FORMAT) {
    sourceFormat = 'projectflow-backup-v1'
    formatVersion = Number(input.formatVersion)
    if (formatVersion !== PROJECTFLOW_BACKUP_FORMAT_VERSION) issues.push('Unsupported ProjectFlow backup format version.')
    exportedAtUtc = validateTimestamp(input.exportedAtUtc, 'exportedAtUtc', issues)
    if (!isRow(input.source)) {
      issues.push('source metadata is required.')
      source = { applicationVersion: '', persistence: 'Dexie', schemaVersion: 0 }
    } else {
      source = {
        applicationVersion: nonEmpty(input.source.applicationVersion) ? input.source.applicationVersion : '',
        persistence: 'Dexie',
        schemaVersion: Number(input.source.schemaVersion),
      }
      if (!source.applicationVersion) issues.push('source.applicationVersion is required.')
      if (input.source.persistence !== 'Dexie') issues.push('source.persistence must be Dexie.')
      if (!Number.isInteger(source.schemaVersion) || source.schemaVersion < 1) issues.push('source.schemaVersion must be a positive integer.')
    }
    dataInput = input.data
    countsInput = input.recordCounts
    if (!nonEmpty(input.payloadSha256) || !/^[a-f0-9]{64}$/i.test(input.payloadSha256)) {
      issues.push('payloadSha256 must be a SHA-256 hex digest.')
    } else {
      payloadSha256 = input.payloadSha256.toLowerCase()
      const { payloadSha256: ignored, ...rest } = input
      void ignored
      hashContent = rest
    }
    const allowed = ['format', 'formatVersion', 'exportedAtUtc', 'source', 'recordCounts', 'payloadSha256', 'data']
    const unknown = Object.keys(input).filter(key => !allowed.includes(key))
    if (unknown.length) issues.push('Unsupported backup root field(s): ' + unknown.join(', ') + '.')
  } else if (input.version === 3) {
    sourceFormat = 'legacy-v3'
    formatVersion = 3
    exportedAtUtc = validateTimestamp(input.exportedAt, 'exportedAt', issues)
    source = { applicationVersion: 'unknown-legacy-v3', persistence: 'Dexie', schemaVersion: PROJECTFLOW_DEXIE_SCHEMA_VERSION }
    const legacy: Row = {}
    for (const collection of PROJECTFLOW_COLLECTIONS) legacy[collection] = input[collection]
    const allowed = new Set(['version', 'exportedAt', ...PROJECTFLOW_COLLECTIONS])
    const unknown = Object.keys(input).filter(key => !allowed.has(key))
    if (unknown.length) issues.push('Unsupported legacy backup root field(s): ' + unknown.join(', ') + '.')
    dataInput = legacy
  } else {
    throw new ProjectFlowBackupValidationError(['Expected ProjectFlow backup v1 or the existing legacy v3 JSON export.'])
  }

  const data = validateData(dataInput, issues)
  const recordCounts = countsOf(data)
  if (countsInput !== null) {
    if (!isRow(countsInput)) issues.push('recordCounts must include all 11 collection counts.')
    else {
      for (const collection of PROJECTFLOW_COLLECTIONS) {
        const count = countsInput[collection]
        if (!Number.isInteger(count) || Number(count) < 0) issues.push('recordCounts.' + collection + ' must be a non-negative integer.')
        else if (Number(count) !== recordCounts[collection]) issues.push('recordCounts.' + collection + ' does not match the data array.')
      }
      const unknown = Object.keys(countsInput).filter(key => !PROJECTFLOW_COLLECTIONS.includes(key as ProjectFlowCollectionName))
      if (unknown.length) issues.push('recordCounts contains unsupported keys: ' + unknown.join(', ') + '.')
    }
  }

  validateUniqueKeys(data, issues)
  validateRelationships(data, issues)

  if (source.schemaVersion !== PROJECTFLOW_DEXIE_SCHEMA_VERSION) {
    issues.push('Dexie schema version ' + source.schemaVersion + ' is not supported; expected ' + PROJECTFLOW_DEXIE_SCHEMA_VERSION + '.')
  }

  if (hashContent && payloadSha256) {
    if (await digest(hashContent) !== payloadSha256) issues.push('The backup SHA-256 digest does not match its contents.')
  }
  if (issues.length) throw new ProjectFlowBackupValidationError(issues)

  return {
    sourceFormat,
    formatVersion,
    exportedAtUtc,
    source,
    recordCounts,
    data,
    ...(payloadSha256 ? { payloadSha256 } : {}),
    warnings: sourceFormat === 'legacy-v3'
      ? ['Legacy v3 backup accepted using the current Dexie v5 schema; the legacy format has no digest or source application metadata.']
      : [],
  }
}
