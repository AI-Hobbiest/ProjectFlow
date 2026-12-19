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

/** Returns the peak simultaneous allocation during the proposed date range. */
export function getOverlappingAllocationPercent(
  employeeId: string,
  startDate: string,
  endDate: string,
  allocations: readonly ResourceAllocation[],
  excludeAllocationId?: string,
): number {
  const overlapping = allocations.filter(item => item.employeeId === employeeId
    && item.id !== excludeAllocationId
    && item.status !== 'Completed'
    && item.startDate <= endDate
    && item.endDate >= startDate)

  // Peak capacity can only increase when an allocation starts. Include the
  // proposed start to account for allocations that began before this period.
  const candidateDates = new Set([
    startDate,
    ...overlapping.map(item => item.startDate < startDate ? startDate : item.startDate),
  ])

  return [...candidateDates].reduce((peak, date) => {
    const simultaneous = overlapping
      .filter(item => item.startDate <= date && item.endDate >= date)
      .reduce((sum, item) => sum + item.allocationPercent, 0)
    return Math.max(peak, simultaneous)
  }, 0)
}
