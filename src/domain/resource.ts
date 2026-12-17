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

/** Returns the percentage already committed during any overlap with the proposed date range. */
export function getOverlappingAllocationPercent(
  employeeId: string,
  startDate: string,
  endDate: string,
  allocations: readonly ResourceAllocation[],
  excludeAllocationId?: string,
): number {
  return allocations
    .filter(item => item.employeeId === employeeId
      && item.id !== excludeAllocationId
      && item.status !== 'Completed'
      && item.startDate <= endDate
      && item.endDate >= startDate)
    .reduce((sum, item) => sum + item.allocationPercent, 0)
}
