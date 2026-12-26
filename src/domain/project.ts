export type ProjectType = 'Implementation / Transformation' | 'Testing' | 'Production Management / AMS' | 'Client-Managed / T&M'
export const projectTypes: readonly ProjectType[] = ['Implementation / Transformation', 'Testing', 'Production Management / AMS', 'Client-Managed / T&M']
export type EngagementModel = 'Not Specified' | 'Client-Managed / T&M'
export const engagementModels: readonly EngagementModel[] = ['Not Specified', 'Client-Managed / T&M']
export const DEFAULT_ENGAGEMENT_MODEL: EngagementModel = 'Not Specified'
export function normalizeEngagementModel(value: unknown): EngagementModel {
  return engagementModels.includes(value as EngagementModel) ? value as EngagementModel : DEFAULT_ENGAGEMENT_MODEL
}
export const DEFAULT_PROJECT_TYPE: ProjectType = 'Implementation / Transformation'
export function normalizeProjectType(value: unknown): ProjectType {
  return projectTypes.includes(value as ProjectType) ? value as ProjectType : DEFAULT_PROJECT_TYPE
}

export type Methodology = 'Waterfall' | 'Agile' | 'Hybrid'
export type ProjectStatus = 'Proposed' | 'Active' | 'On Hold' | 'Completed' | 'Archived'
export type ProjectPriority = 'Critical' | 'High' | 'Medium' | 'Low'
export type ProjectHealth = 'On Track' | 'At Risk' | 'Delayed' | 'Not Assessed'

export interface Project {
  id: string
  name: string
  code: string
  objective: string
  sponsor: string
  deliveryOwner: string
  projectType?: ProjectType
  engagementModel?: EngagementModel
  methodology: Methodology
  startDate: string
  targetDate: string
  priority: ProjectPriority
  status: ProjectStatus
  health: ProjectHealth
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export type ProjectInput = Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'archivedAt'>
