import { describe, expect, it } from 'vitest'
import { getOverlappingAllocationPercent, type ResourceAllocation } from './resource'

const allocation = (id: string, startDate: string, endDate: string, allocationPercent: number, status: ResourceAllocation['status'] = 'Active'): ResourceAllocation => ({
  id, employeeId: 'emp-1', projectId: 'project-1', role: 'Engineer',
  allocationPercent, weeklyCapacityHours: allocationPercent * 0.4,
  startDate, endDate, status, createdAt: '', updatedAt: '',
})

describe('resource allocation capacity', () => {
  it('adds allocations that overlap the proposed period', () => {
    const rows = [allocation('a', '2026-01-01', '2026-03-31', 40), allocation('b', '2026-02-01', '2026-02-28', 30)]
    expect(getOverlappingAllocationPercent('emp-1', '2026-02-10', '2026-02-20', rows)).toBe(70)
  })

  it('does not count allocations outside the proposed period', () => {
    const rows = [allocation('a', '2026-01-01', '2026-01-31', 60), allocation('b', '2026-03-01', '2026-03-31', 40)]
    expect(getOverlappingAllocationPercent('emp-1', '2026-02-01', '2026-02-28', rows)).toBe(0)
  })

  it('uses peak simultaneous capacity instead of summing non-overlapping allocations', () => {
    const rows = [
      allocation('a', '2026-01-01', '2026-01-10', 50),
      allocation('b', '2026-01-11', '2026-01-20', 50),
    ]
    expect(getOverlappingAllocationPercent('emp-1', '2026-01-01', '2026-01-20', rows)).toBe(50)
  })

  it('ignores completed allocations and the record being edited', () => {
    const rows = [allocation('a', '2026-01-01', '2026-03-31', 80), allocation('b', '2026-01-01', '2026-03-31', 20, 'Completed')]
    expect(getOverlappingAllocationPercent('emp-1', '2026-02-01', '2026-02-28', rows, 'a')).toBe(0)
  })
})
