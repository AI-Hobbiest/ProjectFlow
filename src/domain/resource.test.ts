import { describe, expect, it } from 'vitest'
import { getOverlappingAllocationPercent, validateResourceAllocation, type ResourceAllocation } from './resource'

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

  it('accepts exactly 100% combined allocation and rejects over-allocation', () => {
    const rows = [allocation('a', '2026-01-01', '2026-03-31', 60)]
    expect(validateResourceAllocation({ employeeId: 'emp-1', startDate: '2026-02-01', endDate: '2026-02-28', allocationPercent: 40 }, rows)).toBeNull()
    expect(validateResourceAllocation({ employeeId: 'emp-1', startDate: '2026-02-01', endDate: '2026-02-28', allocationPercent: 41 }, rows)).toContain('101%')
  })

  it('validates real dates, positive allocation and independent employee capacity', () => {
    const rows = [allocation('a', '2026-01-01', '2026-03-31', 100)]
    expect(validateResourceAllocation({ employeeId: 'emp-1', startDate: '2026-02-30', endDate: '2026-03-01', allocationPercent: 1 }, rows)).toContain('valid allocation date')
    expect(validateResourceAllocation({ employeeId: 'emp-1', startDate: '2026-02-01', endDate: '2026-02-28', allocationPercent: 0 }, rows)).toContain('greater than 0')
    expect(validateResourceAllocation({ employeeId: 'emp-2', startDate: '2026-02-01', endDate: '2026-02-28', allocationPercent: 100 }, rows)).toBeNull()
  })

  it('ignores completed allocations and the record being edited', () => {
    const rows = [allocation('a', '2026-01-01', '2026-03-31', 80), allocation('b', '2026-01-01', '2026-03-31', 20, 'Completed')]
    expect(getOverlappingAllocationPercent('emp-1', '2026-02-01', '2026-02-28', rows, 'a')).toBe(0)
  })
})
