import Dexie, { type Table } from 'dexie'
import type { Project, ProjectInput } from '../domain/project'
import type { WorkspaceUser, ProjectAssignment } from '../domain/workspaceUser'
import type { Employee, ResourceAllocation } from '../domain/resource'
import type { ProjectRepository } from './projectRepository'

export interface FlowRecord { id:string; projectId:string; title:string; type:string; status:string; owner:string; dueDate:string; priority:string; description:string; createdAt:string; updatedAt:string; [key:string]:unknown }

class ProjectFlowDatabase extends Dexie {
  projects!: Table<Project, string>
  lifecycle!: Table<FlowRecord, string>
  milestones!: Table<FlowRecord, string>
  workItems!: Table<FlowRecord, string>
  risks!: Table<FlowRecord, string>
  governance!: Table<FlowRecord, string>
  audit!: Table<FlowRecord, string>
  users!: Table<WorkspaceUser, string>
  memberships!: Table<ProjectAssignment, string>
  employees!: Table<Employee, string>
  resourceAllocations!: Table<ResourceAllocation, string>
  constructor() {
    super('projectflow-local')
    this.version(1).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
    })
    this.version(2).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
      lifecycle: 'id, projectId, type, status, dueDate, updatedAt',
      workItems: 'id, projectId, type, status, priority, dueDate, updatedAt',
      risks: 'id, projectId, status, priority, dueDate, updatedAt',
      governance: 'id, projectId, type, status, dueDate, updatedAt',
      audit: 'id, projectId, type, createdAt',
    })
    this.version(3).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
      lifecycle: 'id, projectId, type, status, dueDate, updatedAt',
      milestones: 'id, projectId, type, status, dueDate, updatedAt',
      workItems: 'id, projectId, type, status, priority, dueDate, updatedAt',
      risks: 'id, projectId, status, priority, dueDate, updatedAt',
      governance: 'id, projectId, type, status, dueDate, updatedAt',
      audit: 'id, projectId, type, createdAt',
    })
    this.version(4).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
      lifecycle: 'id, projectId, type, status, dueDate, updatedAt',
      milestones: 'id, projectId, type, status, dueDate, updatedAt',
      workItems: 'id, projectId, type, status, priority, dueDate, updatedAt',
      risks: 'id, projectId, status, priority, dueDate, updatedAt',
      governance: 'id, projectId, type, status, dueDate, updatedAt',
      audit: 'id, projectId, type, createdAt',
      users: 'id, &email, displayName, status, workspaceRole',
      memberships: 'id, projectId, userId, role, active, [projectId+userId]',
    })
    this.version(5).stores({
      projects: 'id, code, name, methodology, status, priority, targetDate, updatedAt, archivedAt',
      lifecycle: 'id, projectId, type, status, dueDate, updatedAt',
      milestones: 'id, projectId, type, status, dueDate, updatedAt',
      workItems: 'id, projectId, type, status, priority, dueDate, updatedAt',
      risks: 'id, projectId, status, priority, dueDate, updatedAt',
      governance: 'id, projectId, type, status, dueDate, updatedAt',
      audit: 'id, projectId, type, createdAt',
      users: 'id, &email, displayName, status, workspaceRole',
      memberships: 'id, projectId, userId, role, active, [projectId+userId]',
      employees: 'id, &employeeCode, &email, fullName, department, status',
      resourceAllocations: 'id, employeeId, projectId, status, startDate, endDate, [employeeId+projectId]',
    })
  }
}

export const database = new ProjectFlowDatabase()

export class DexieProjectRepository implements ProjectRepository {
  async list(includeArchived = false): Promise<Project[]> {
    const rows = await database.projects.orderBy('updatedAt').reverse().toArray()
    return includeArchived ? rows : rows.filter(project => project.status !== 'Archived')
  }

  getById(id: string) {
    return database.projects.get(id)
  }

  private async ensureUniqueCode(code: string, exceptId?: string): Promise<void> {
    const duplicate = await database.projects.where('code').equals(code).first()
    if (duplicate && duplicate.id !== exceptId) throw new Error('That project code is already in use. Choose a unique code.')
  }

  async create(input: ProjectInput): Promise<Project> {
    await this.ensureUniqueCode(input.code.trim().toUpperCase())
    const now = new Date().toISOString()
    const project: Project = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now }
    await database.projects.add(project)
    return project
  }

  async update(id: string, input: ProjectInput): Promise<Project> {
    const existing = await database.projects.get(id)
    if (!existing) throw new Error('Project not found')
    await this.ensureUniqueCode(input.code.trim().toUpperCase(), id)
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
