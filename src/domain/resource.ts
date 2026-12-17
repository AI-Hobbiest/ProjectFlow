export type EmployeeStatus = 'Active' | 'Inactive'

export interface Employee {
  id: string
  employeeCode: string
  fullName: string
  email: string
  department: string
  designation: string
  location: string
  skills: string
  weeklyCapacityHours: number
  status: EmployeeStatus
  createdAt: string
  updatedAt: string
}

export type ResourceAllocationStatus = 'Planned' | 'Active' | 'Completed'

export interface ResourceAllocation {
  id: string
  employeeId: string
  projectId: string
  role: string
  allocationPercent: number
  weeklyCapacityHours: number
  startDate: string
  endDate: string
  status: ResourceAllocationStatus
  createdAt: string
  updatedAt: string
}
