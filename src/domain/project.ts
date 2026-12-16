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
