import { DEFAULT_ENGAGEMENT_MODEL, DEFAULT_PROJECT_TYPE, normalizeEngagementModel, normalizeProjectType, type Project, type ProjectInput } from '../domain/project'
import type { ProjectRepository } from './projectRepository'
import type {
  EntityStore,
  ProjectFlowCollectionName,
  ProjectFlowDataStore,
  ProjectFlowEntities,
  ProjectFlowLocalCredentialStore,
  ProjectFlowSyncStore,
  StoreListOptions,
} from './storageContracts'

let activeStore: ProjectFlowDataStore & ProjectFlowLocalCredentialStore & ProjectFlowSyncStore | undefined

export function setActiveProjectFlowStore(
  store: ProjectFlowDataStore & ProjectFlowLocalCredentialStore & ProjectFlowSyncStore,
): void {
  activeStore = store
}

export function clearActiveProjectFlowStore(): void {
  activeStore = undefined
}

export function getActiveProjectFlowStore(): ProjectFlowDataStore & ProjectFlowLocalCredentialStore & ProjectFlowSyncStore {
  if (!activeStore) throw new Error('ProjectFlow SQLite has not been opened. Select your SQLite database before using the workspace.')
  return activeStore
}

function entityProxy<K extends ProjectFlowCollectionName>(collection: K): EntityStore<ProjectFlowEntities[K]> {
  const methods: Array<keyof EntityStore<ProjectFlowEntities[K]>> = [
    'getById', 'list', 'findMany', 'findOne', 'insert', 'insertMany',
    'upsert', 'upsertMany', 'update', 'remove', 'removeMany', 'clear',
  ]
  const proxy = Object.fromEntries(methods.map(method => [
    method,
    (...args: unknown[]) => {
      const store = getActiveProjectFlowStore()[collection] as unknown as Record<string, (...values: unknown[]) => unknown>
      return store[method as string](...args)
    },
  ]))
  return proxy as unknown as EntityStore<ProjectFlowEntities[K]>
}

const collections = [
  'projects', 'lifecycle', 'milestones', 'workItems', 'risks', 'governance',
  'audit', 'users', 'memberships', 'employees', 'resourceAllocations',
] as const satisfies readonly ProjectFlowCollectionName[]

/** Storage-neutral application boundary. All UI modules use this proxy. */
export const projectFlowStore: ProjectFlowDataStore = {
  ...Object.fromEntries(collections.map(name => [name, entityProxy(name)])) as {
    [K in ProjectFlowCollectionName]: EntityStore<ProjectFlowEntities[K]>
  },
  transaction<T>(names: readonly ProjectFlowCollectionName[], operation: () => Promise<T>): Promise<T> {
    return getActiveProjectFlowStore().transaction(names, operation)
  },
}

export const projectRepository: ProjectRepository = {
  async list(includeArchived = false): Promise<Project[]> {
    const rows = await projectFlowStore.projects.list({ orderBy: 'updatedAt', direction: 'desc' })
    const normalized = rows.map(project => ({ ...project, projectType: normalizeProjectType(project.projectType), engagementModel: normalizeEngagementModel(project.engagementModel) }))
    return includeArchived ? normalized : normalized.filter(project => project.status !== 'Archived')
  },
  getById(id: string) {
    return projectFlowStore.projects.getById(id).then(project => project ? { ...project, projectType: normalizeProjectType(project.projectType), engagementModel: normalizeEngagementModel(project.engagementModel) } : undefined)
  },
  async create(input: ProjectInput): Promise<Project> {
    const code = input.code.trim().toUpperCase()
    const duplicate = await projectFlowStore.projects.findOne({ code })
    if (duplicate) throw new Error('That project code is already in use. Choose a unique code.')
    const now = new Date().toISOString()
    const project: Project = { ...input, projectType: normalizeProjectType(input.projectType ?? DEFAULT_PROJECT_TYPE), engagementModel: normalizeEngagementModel(input.engagementModel ?? DEFAULT_ENGAGEMENT_MODEL), code, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
    await projectFlowStore.projects.insert(project)
    return project
  },
  async update(id: string, input: ProjectInput): Promise<Project> {
    const existing = await projectFlowStore.projects.getById(id)
    if (!existing) throw new Error('Project not found')
    const code = input.code.trim().toUpperCase()
    const duplicate = await projectFlowStore.projects.findOne({ code })
    if (duplicate && duplicate.id !== id) throw new Error('That project code is already in use. Choose a unique code.')
    const project: Project = { ...existing, ...input, projectType: normalizeProjectType(input.projectType ?? existing.projectType), engagementModel: normalizeEngagementModel(input.engagementModel ?? existing.engagementModel), code, id, updatedAt: new Date().toISOString() }
    await projectFlowStore.projects.upsert(project)
    return project
  },
  async archive(id: string): Promise<void> {
    const project = await projectFlowStore.projects.getById(id)
    if (!project) throw new Error('Project not found')
    const now = new Date().toISOString()
    await projectFlowStore.projects.upsert({ ...project, status: 'Archived', archivedAt: now, updatedAt: now })
  },
}

export async function activeStoreRecordCounts(): Promise<Record<ProjectFlowCollectionName, number>> {
  const counts = Object.fromEntries(await Promise.all(collections.map(async name => [name, (await projectFlowStore[name].list()).length]))) as Record<ProjectFlowCollectionName, number>
  return counts
}

export type { StoreListOptions }
