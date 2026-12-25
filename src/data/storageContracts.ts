import type { Employee, ResourceAllocation } from '../domain/resource'
import type { FlowRecord } from '../domain/flowRecord'
import type { Project } from '../domain/project'
import type { ProjectAssignment, WorkspaceUser } from '../domain/workspaceUser'
import type { LocalCredentialRecord } from './sqliteMigrations'

/**
 * Canonical collection inventory shared by browser and local persistence.
 * Keep this list aligned with the existing Dexie v5 schema and backup format.
 */
export const PROJECTFLOW_COLLECTIONS = [
  'projects',
  'lifecycle',
  'milestones',
  'workItems',
  'risks',
  'governance',
  'audit',
  'users',
  'memberships',
  'employees',
  'resourceAllocations',
] as const

export interface ProjectFlowEntities {
  projects: Project
  lifecycle: FlowRecord
  milestones: FlowRecord
  workItems: FlowRecord
  risks: FlowRecord
  governance: FlowRecord
  audit: FlowRecord
  users: WorkspaceUser
  memberships: ProjectAssignment
  employees: Employee
  resourceAllocations: ResourceAllocation
}

export type ProjectFlowCollectionName = keyof ProjectFlowEntities

/**
 * Equality filters are ANDed together. Adapters must use strict equality
 * semantics for the supplied values so results do not vary by storage engine.
 */
export interface StoreListOptions<T> {
  where?: Readonly<Partial<T>>
  orderBy?: keyof T
  direction?: 'asc' | 'desc'
  limit?: number
}

export interface EntityStore<T extends { id: string }> {
  getById(id: string): Promise<T | undefined>
  list(options?: StoreListOptions<T>): Promise<T[]>
  findMany(where: Readonly<Partial<T>>): Promise<T[]>
  findOne(where: Readonly<Partial<T>>): Promise<T | undefined>
  insert(record: T): Promise<void>
  insertMany(records: readonly T[]): Promise<void>
  upsert(record: T): Promise<void>
  upsertMany(records: readonly T[]): Promise<void>
  update(id: string, changes: Partial<Omit<T, 'id'>>): Promise<boolean>
  remove(id: string): Promise<void>
  removeMany(ids: readonly string[]): Promise<void>
  clear(): Promise<void>
}

export type ProjectFlowStores = {
  [K in ProjectFlowCollectionName]: EntityStore<ProjectFlowEntities[K]>
}

/**
 * Storage-neutral data boundary for ProjectFlow.
 *
 * transaction() must commit all changes to the named collections together,
 * or roll them all back if the callback fails. Implementations must preserve
 * the same contract for Dexie/IndexedDB and the local SQLite runtime.
 */
export type ProjectFlowDataStore = ProjectFlowStores & {
  transaction<T>(
    collections: readonly ProjectFlowCollectionName[],
    operation: () => Promise<T>,
  ): Promise<T>
}


/**
 * Device-local authentication credentials. This contract is intentionally
 * separate from ProjectFlowDataStore business collections, backup exports
 * and sync events.
 */
export interface ProjectFlowLocalCredentialStore {
  upsertLocalUserAndCredential(user: WorkspaceUser, credential: LocalCredentialRecord): Promise<void>
  getLocalCredentialByUsername(username: string): Promise<LocalCredentialRecord | undefined>
  getLocalCredentialByUserId(userId: string): Promise<LocalCredentialRecord | undefined>
  upsertLocalCredential(credential: LocalCredentialRecord): Promise<void>
  removeLocalCredential(userId: string): Promise<void>
}


export interface ProjectFlowLocalDeviceKeyRecord {
  hubId: string
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPublicKeySpkiBase64: string
  encryptedPrivateKeyBase64: string
  wrappingSaltBase64: string
  wrappingIvBase64: string
  wrappingIterations: number
  createdAtUtc: string
  updatedAtUtc: string
}

export interface ProjectFlowSyncIdentity {
  hubId: string
  deviceId: string
  actorId: string
  actorRole: string
  deviceName: string
}

export interface ProjectFlowPendingSyncEvent {
  event: Record<string, unknown>
  createdAtUtc: string
  exportedAtUtc?: string
}

export interface ProjectFlowSyncRecordState {
  revision: number
  deleted: boolean
  payloadHash: string
  payload?: Record<string, unknown>
  updatedAtUtc: string
}

export interface ProjectFlowTrustedSyncDevice {
  deviceId: string
  deviceName: string
  signerKeyId: string
  signingPublicKeySpkiBase64: string
  trustedAtUtc: string
}

/** Shared sync-journal contract for browser SQLite and local SQLite stores. */
export interface ProjectFlowSyncStore {
  configureSyncIdentity(identity: ProjectFlowSyncIdentity): Promise<number>
  getSyncIdentity(): Promise<ProjectFlowSyncIdentity | undefined>
  enqueueSyncEvents(events: readonly Record<string, unknown>[]): Promise<void>
  listPendingSyncEvents(limit?: number): Promise<ProjectFlowPendingSyncEvent[]>
  markSyncEventsExported(eventIds: readonly string[], exportedAtUtc?: string): Promise<void>
  acknowledgeSyncEvents(eventIds: readonly string[], acknowledgedAtUtc?: string): Promise<void>
  applyIncomingSyncEvent(event: Record<string, unknown>, packageId: string, receivedAtUtc?: string): Promise<'applied' | 'conflict' | 'duplicate'>
  applyIncomingSyncPackage(events: readonly Record<string, unknown>[], packageId: string, receivedAtUtc?: string): Promise<{ applied: number; conflict: number; duplicate: number }>
  hasSyncReceipt(eventId: string): Promise<boolean>
  recordSyncReceipt(receipt: {
    eventId: string; sourceDeviceId: string; sequence: number; packageId: string
    result: 'applied' | 'conflict' | 'rejected'; receivedAtUtc?: string
  }): Promise<boolean>
  getSyncRecordState(collection: ProjectFlowCollectionName, entityId: string): Promise<ProjectFlowSyncRecordState | undefined>
  setSyncRecordState(input: {
    collection: ProjectFlowCollectionName; entityId: string; revision: number; deleted: boolean
    payloadHash: string; payload?: Record<string, unknown>; updatedAtUtc?: string
  }): Promise<void>
  listOpenSyncConflicts(limit?: number): Promise<Array<Record<string, unknown>>>
  resolveSyncConflict(conflictId: string, resolution: 'accept-incoming' | 'keep-local' | 'manual', resolvedPayload?: Record<string, unknown>): Promise<void>
  getSyncMetadata<T = unknown>(key: string): Promise<T | undefined>
  setSyncMetadata(key: string, value: unknown): Promise<void>
  registerSyncDevice(input: {
    deviceId: string; deviceName: string; signerKeyId: string; signingPublicKeySpkiBase64: string; trustedAtUtc?: string
  }): Promise<void>
  listTrustedSyncDevices(): Promise<ProjectFlowTrustedSyncDevice[]>
  revokeSyncDevice(deviceId: string, revokedAtUtc?: string): Promise<void>
  getLocalDeviceKeyRecord(hubId: string): Promise<ProjectFlowLocalDeviceKeyRecord | undefined>
  upsertLocalDeviceKeyRecord(record: ProjectFlowLocalDeviceKeyRecord): Promise<void>
}
