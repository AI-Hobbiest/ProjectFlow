import Dexie, { type Table } from 'dexie'
import type { Project, ProjectInput } from '../domain/project'
import type { ProjectRepository } from './projectRepository'

class ProjectFlowDatabase extends Dexie {
  projects!: Table<Project, string>
  constructor() {
    super('projectflow-local')
    this.version(1).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
    })
  }
}

const database = new ProjectFlowDatabase()

export class DexieProjectRepository implements ProjectRepository {
  async list(includeArchived = false): Promise<Project[]> {
    const rows = await database.projects.orderBy('updatedAt').reverse().toArray()
    return includeArchived ? rows : rows.filter(project => project.status !== 'Archived')
  }

  getById(id: string) {
    return database.projects.get(id)
  }

  async create(input: ProjectInput): Promise<Project> {
    const now = new Date().toISOString()
    const project: Project = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
    await database.projects.add(project)
    return project
  }

  async update(id: string, input: ProjectInput): Promise<Project> {
    const existing = await database.projects.get(id)
    if (!existing) throw new Error('Project not found')
    const project: Project = { ...existing, ...input, id, updatedAt: new Date().toISOString() }
    await database.projects.put(project)
    return project
  }

  async archive(id: string): Promise<void> {
    const project = await database.projects.get(id)
    if (!project) throw new Error('Project not found')
    const now = new Date().toISOString()
    await database.projects.put({ ...project, status: 'Archived', archivedAt: now, updatedAt: now })
  }
}

export const projectRepository: ProjectRepository = new DexieProjectRepository()
