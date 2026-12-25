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
  getLocalCredentialByUsername(username: string): Promise<LocalCredentialRecord | undefined>
  getLocalCredentialByUserId(userId: string): Promise<LocalCredentialRecord | undefined>
  upsertLocalCredential(credential: LocalCredentialRecord): Promise<void>
  removeLocalCredential(userId: string): Promise<void>
}
