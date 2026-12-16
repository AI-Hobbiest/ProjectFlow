import type { Project, ProjectInput } from '../domain/project'

export interface ProjectRepository {
  list(includeArchived?: boolean): Promise<Project[]>
  getById(id: string): Promise<Project | undefined>
  create(input: ProjectInput): Promise<Project>
  update(id: string, input: ProjectInput): Promise<Project>
  archive(id: string): Promise<void>
}
