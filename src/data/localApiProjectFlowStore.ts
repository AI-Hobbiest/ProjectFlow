import type {
  EntityStore,
  ProjectFlowCollectionName,
  ProjectFlowDataStore,
  ProjectFlowEntities,
  ProjectFlowLocalCredentialStore,
  ProjectFlowSyncStore,
  StoreListOptions,
} from './storageContracts'
import type { LocalCredentialRecord } from './sqliteMigrations'
import type { WorkspaceUser } from '../domain/workspaceUser'

type Mutation = {
  collection: ProjectFlowCollectionName
  action: 'insert' | 'upsert' | 'update' | 'remove'
  record?: Record<string, unknown>
  id?: string
  changes?: Record<string, unknown>
}

let localRuntime = false
let activeRole = 'Administrator'
let csrfToken = ''

export function isLocalProjectFlowRuntime(): boolean {
  return localRuntime
}

export function setLocalProjectFlowRole(role: string): void {
  activeRole = role
}

export function setLocalProjectFlowCsrfToken(value: string): void {
  csrfToken = value
}

export async function localProjectFlowRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase()
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  headers.set('x-projectflow-active-role', activeRole)
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (!['GET','HEAD','OPTIONS'].includes(method) && csrfToken) headers.set('x-projectflow-csrf', csrfToken)
  const response = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const body = await response.json().catch(() => ({})) as { error?: string } & T
  if (!response.ok) {
    if (response.status === 401) csrfToken = ''
    throw new Error(body.error || ('Local ProjectFlow request failed (' + response.status + ').'))
  }
  return body
}

export async function initialiseLocalProjectFlowRuntime(): Promise<boolean> {
  try {
    const response = await fetch('/api/v1/health', { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) return false
    const body = await response.json() as { status?: string; localOnly?: boolean }
    if (body.status !== 'ok' || body.localOnly !== true) return false
    localRuntime = true
    return true
  } catch {
    return false
  }
}

export async function listLocalCredentialSummaries(): Promise<Array<{userId:string;username:string}>> {
  return localProjectFlowRequest('/api/v1/local-credentials')
}

function matches<T>(record: T, where?: Readonly<Partial<T>>): boolean {
  if (!where) return true
  return Object.entries(where).every(([key, value]) => (record as Record<string, unknown>)[key] === value)
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0
  if (left === undefined || left === null) return -1
  if (right === undefined || right === null) return 1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  return String(left).localeCompare(String(right))
}

class LocalApiEntityStore<K extends ProjectFlowCollectionName> implements EntityStore<ProjectFlowEntities[K]> {
  constructor(private readonly owner: LocalApiProjectFlowStore, private readonly collection: K) {}

  async getById(id: string): Promise<ProjectFlowEntities[K] | undefined> {
    const result = await localProjectFlowRequest<{record?:ProjectFlowEntities[K]} | {error:string}>(
      '/api/v1/collections/' + this.collection + '/' + encodeURIComponent(id),
    ).catch(error => {
      if (error instanceof Error && error.message.toLowerCase().includes('does not exist')) return {} as {record?:ProjectFlowEntities[K]}
      throw error
    })
    const remote = (result as {record?:ProjectFlowEntities[K]}).record
    return this.owner.overlay(this.collection, remote ? [remote] : [], id)[0]
  }

  async list(options: StoreListOptions<ProjectFlowEntities[K]> = {}): Promise<ProjectFlowEntities[K][]> {
    const result = await localProjectFlowRequest<{records:ProjectFlowEntities[K][]}>('/api/v1/collections/' + this.collection)
    let rows = this.owner.overlay(this.collection, result.records)
    rows = rows.filter(row => matches(row, options.where))
    if (options.orderBy) {
      const key = String(options.orderBy)
      rows = [...rows].sort((a,b)=>compareValues(
        (a as unknown as Record<string,unknown>)[key],
        (b as unknown as Record<string,unknown>)[key],
      ))
      if (options.direction === 'desc') rows.reverse()
    }
    if (options.limit !== undefined) rows = rows.slice(0, Math.max(0, Math.trunc(options.limit)))
    return rows
  }

  async findMany(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K][]> {
    return (await this.list()).filter(row => matches(row, where))
  }

  async findOne(where: Readonly<Partial<ProjectFlowEntities[K]>>): Promise<ProjectFlowEntities[K] | undefined> {
    return (await this.findMany(where))[0]
  }

  async insert(record: ProjectFlowEntities[K]): Promise<void> {
    await this.owner.mutate({ collection:this.collection, action:'insert', record:record as unknown as Record<string,unknown> })
  }

  async insertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> {
    await this.owner.mutateMany(records.map(record=>({
      collection:this.collection,action:'insert' as const,record:record as unknown as Record<string,unknown>,
    })))
  }

  async upsert(record: ProjectFlowEntities[K]): Promise<void> {
    await this.owner.mutate({ collection:this.collection, action:'upsert', record:record as unknown as Record<string,unknown> })
  }

  async upsertMany(records: readonly ProjectFlowEntities[K][]): Promise<void> {
    await this.owner.mutateMany(records.map(record=>({
      collection:this.collection,action:'upsert' as const,record:record as unknown as Record<string,unknown>,
    })))
  }

  async update(id: string, changes: Partial<Omit<ProjectFlowEntities[K], 'id'>>): Promise<boolean> {
    const existing = await this.getById(id)
    if (!existing) return false
    await this.owner.mutate({
      collection:this.collection,
      action:'update',
      id,
      changes:changes as Record<string,unknown>,
    })
    return true
  }

  async remove(id: string): Promise<void> {
    await this.owner.mutate({ collection:this.collection, action:'remove', id })
  }

  async removeMany(ids: readonly string[]): Promise<void> {
    await this.owner.mutateMany(ids.map(id=>({collection:this.collection,action:'remove' as const,id})))
  }

  async clear(): Promise<void> {
    throw new Error('Bulk clear is disabled in the shared local runtime. Use explicit, authorised record removals.')
  }
}

/**
 * Browser adapter for the local Node runtime. The browser never opens the
 * SQLite file; all reads and atomic writes go through the secured loopback API.
 */
export class LocalApiProjectFlowStore
implements ProjectFlowDataStore, ProjectFlowLocalCredentialStore, ProjectFlowSyncStore {
  readonly projects = new LocalApiEntityStore(this, 'projects')
  readonly lifecycle = new LocalApiEntityStore(this, 'lifecycle')
  readonly milestones = new LocalApiEntityStore(this, 'milestones')
  readonly workItems = new LocalApiEntityStore(this, 'workItems')
  readonly risks = new LocalApiEntityStore(this, 'risks')
  readonly governance = new LocalApiEntityStore(this, 'governance')
  readonly audit = new LocalApiEntityStore(this, 'audit')
  readonly users = new LocalApiEntityStore(this, 'users')
  readonly memberships = new LocalApiEntityStore(this, 'memberships')
  readonly employees = new LocalApiEntityStore(this, 'employees')
  readonly resourceAllocations = new LocalApiEntityStore(this, 'resourceAllocations')

  private transactionState?: { collections:Set<ProjectFlowCollectionName>; operations:Mutation[]; nesting:number }

  private pendingFor(collection: ProjectFlowCollectionName): Mutation[] {
    return this.transactionState?.operations.filter(item => item.collection === collection) ?? []
  }

  overlay<K extends ProjectFlowCollectionName>(
    collection: K,
    source: ProjectFlowEntities[K][],
    singleId?: string,
  ): ProjectFlowEntities[K][] {
    const rows = new Map(source.map(row => [row.id, row]))
    for (const operation of this.pendingFor(collection)) {
      const id = operation.id ?? String(operation.record?.id ?? '')
      if (operation.action === 'remove') rows.delete(id)
      else if (operation.action === 'insert' || operation.action === 'upsert') {
        if (operation.record) rows.set(String(operation.record.id), operation.record as ProjectFlowEntities[K])
      } else if (operation.action === 'update') {
        const current = rows.get(id)
        if (current) rows.set(id, { ...current, ...operation.changes, id } as ProjectFlowEntities[K])
      }
    }
    const all = [...rows.values()]
    return singleId ? all.filter(row => row.id === singleId) : all
  }

  async mutate(operation: Mutation): Promise<void> {
    await this.mutateMany([operation])
  }

  async mutateMany(operations: Mutation[]): Promise<void> {
    if (!operations.length) return
    if (operations.length > 1000) throw new Error('A single local write batch cannot exceed 1,000 operations.')
    if (this.transactionState) {
      for (const operation of operations) {
        if (!this.transactionState.collections.has(operation.collection)) {
          throw new Error('The local API transaction attempted to write an undeclared collection.')
        }
      }
      this.transactionState.operations.push(...operations)
      return
    }
    await localProjectFlowRequest('/api/v1/transactions', {
      method:'POST',
      body:JSON.stringify({operations}),
    })
  }

  async transaction<T>(
    collections: readonly ProjectFlowCollectionName[],
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!collections.length) throw new Error('A ProjectFlow transaction must include at least one collection.')
    const names = new Set(collections)
    if (this.transactionState) {
      for (const name of names) if (!this.transactionState.collections.has(name)) {
        throw new Error('A nested transaction cannot expand the parent collection scope.')
      }
      const point = this.transactionState.operations.length
      this.transactionState.nesting += 1
      try {
        const result = await operation()
        this.transactionState.nesting -= 1
        return result
      } catch (error) {
        this.transactionState.operations.splice(point)
        this.transactionState.nesting -= 1
        throw error
      }
    }

    const state = { collections:names, operations:[] as Mutation[], nesting:0 }
    this.transactionState = state
    try {
      const result = await operation()
      if (state.operations.length) {
        if (state.operations.length > 1000) throw new Error('A local API transaction cannot exceed 1,000 operations.')
        await localProjectFlowRequest('/api/v1/transactions', {
          method:'POST',
          body:JSON.stringify({operations:state.operations}),
        })
      }
      return result
    } finally {
      this.transactionState = undefined
    }
  }

  async upsertLocalUserAndCredential(user: WorkspaceUser, credential: LocalCredentialRecord): Promise<void> {
    await localProjectFlowRequest('/api/v1/local-users',{
      method:'POST',
      body:JSON.stringify({user,credential}),
    })
  }
  async getLocalCredentialByUsername(_username:string):Promise<LocalCredentialRecord|undefined> { return undefined }
  async getLocalCredentialByUserId(_userId:string):Promise<LocalCredentialRecord|undefined> { return undefined }
  async upsertLocalCredential(credential:LocalCredentialRecord):Promise<void> {
    await localProjectFlowRequest('/api/v1/local-credentials',{method:'POST',body:JSON.stringify(credential)})
  }
  async removeLocalCredential(userId:string):Promise<void> {
    await localProjectFlowRequest('/api/v1/local-credentials',{method:'DELETE',body:JSON.stringify({userId})})
  }

  async configureSyncIdentity():Promise<number> { throw new Error('Local sync identity is owned by the Node runtime.') }
  async getSyncIdentity():Promise<{hubId:string;deviceId:string;actorId:string;actorRole:string;deviceName:string}|undefined> {
    const status=await localProjectFlowRequest<{identity?:{hubId:string;deviceId:string;actorId:string;actorRole:string;deviceName:string}}>('/api/v1/sync/status')
    return status.identity
  }
  async enqueueSyncEvents():Promise<void> { throw new Error('Local sync events are captured by the Node SQLite store.') }
  async listPendingSyncEvents(limit=5000):Promise<Array<{event:Record<string,unknown>;createdAtUtc:string;exportedAtUtc?:string}>> {
    const status=await localProjectFlowRequest<{pendingOutgoing:number}>('/api/v1/sync/status')
    return Array.from({length:Math.min(status.pendingOutgoing,Math.max(0,limit))},()=>({event:{},createdAtUtc:''}))
  }
  async markSyncEventsExported():Promise<void> { throw new Error('The Node sync service owns outgoing package publication.') }
  async acknowledgeSyncEvents():Promise<void> { throw new Error('The Node sync service owns incoming package acknowledgements.') }
  async applyIncomingSyncEvent():Promise<'applied'|'conflict'|'duplicate'> { throw new Error('The Node sync service owns incoming event application.') }
  async applyIncomingSyncPackage():Promise<{applied:number;conflict:number;duplicate:number}> { throw new Error('The Node sync service owns incoming package application.') }
  async hasSyncReceipt():Promise<boolean> { return false }
  async recordSyncReceipt():Promise<boolean> { throw new Error('The Node sync service owns sync receipts.') }
  async getSyncRecordState():Promise<undefined> { return undefined }
  async setSyncRecordState():Promise<void> { throw new Error('The Node sync service owns record revision state.') }
  async listOpenSyncConflicts():Promise<Array<Record<string,unknown>>> {
    const status=await localProjectFlowRequest<{lastCycle?:{conflictsCreated:number}}>('/api/v1/sync/status')
    return status.lastCycle?.conflictsCreated ? [{count:status.lastCycle.conflictsCreated}] : []
  }
  async resolveSyncConflict():Promise<void> { throw new Error('Conflict resolution is administered by the local runtime sync service.') }
  async getSyncMetadata<T=unknown>(key:string):Promise<T|undefined> {
    const status=await localProjectFlowRequest<Record<string,unknown>>('/api/v1/sync/status')
    const values:Record<string,unknown>={
      'sync:last-successful-at-utc':status.lastSuccessfulAtUtc,
      'sync:last-error':status.lastError,
      'sync:last-cycle-result':status.lastCycle,
      'sync:running':status.running,
    }
    return values[key] as T|undefined
  }
  async setSyncMetadata():Promise<void> { throw new Error('Local sync metadata is owned by the Node runtime.') }
  async registerSyncDevice():Promise<void> { throw new Error('Local device trust is administered by the Node runtime.') }
  async listTrustedSyncDevices():Promise<Array<{deviceId:string;deviceName:string;signerKeyId:string;signingPublicKeySpkiBase64:string;trustedAtUtc:string}>> {
    return localProjectFlowRequest('/api/v1/sync/devices')
  }
  async revokeSyncDevice(deviceId:string):Promise<void> {
    await localProjectFlowRequest('/api/v1/sync/devices/'+encodeURIComponent(deviceId),{method:'DELETE'})
  }
  async getLocalDeviceKeyRecord():Promise<undefined> { return undefined }
  async upsertLocalDeviceKeyRecord():Promise<void> { throw new Error('The local Node runtime owns private device keys.') }
}
