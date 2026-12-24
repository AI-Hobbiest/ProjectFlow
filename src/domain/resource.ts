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

export interface ResourceAllocationDraft {
  employeeId: string
  allocationPercent: number
  startDate: string
  endDate: string
}

/** Validates a new or edited allocation against peak overlapping capacity. */
export function validateResourceAllocation(
  draft: ResourceAllocationDraft,
  allocations: readonly ResourceAllocation[],
  excludeAllocationId?: string,
): string | null {
  if (!draft.employeeId) return 'Select an employee.'
  const validDate = (value: string) => /^\\d{4}-\\d{2}-\\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value))
    && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value
  if (!validDate(draft.startDate) || !validDate(draft.endDate) || draft.endDate < draft.startDate) {
    return 'Enter a valid allocation date range.'
  }
  if (!Number.isFinite(draft.allocationPercent) || draft.allocationPercent <= 0 || draft.allocationPercent > 100) {
    return 'Allocation must be greater than 0% and no more than 100%.'
  }
  const occupied = getOverlappingAllocationPercent(
    draft.employeeId, draft.startDate, draft.endDate, allocations, excludeAllocationId,
  )
  const total = occupied + draft.allocationPercent
  if (total > 100) {
    return `This allocation would take the employee to ${total}% during the selected period. Available capacity is ${Math.max(0, 100 - occupied)}%.`
  }
  return null
}
