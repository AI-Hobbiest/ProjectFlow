import { describe, expect, it } from 'vitest'
import { PROJECTFLOW_COLLECTIONS } from './storageContracts'

describe('ProjectFlow persistence contract', () => {
  it('covers every collection in the current Dexie v5 schema', () => {
    expect(PROJECTFLOW_COLLECTIONS).toEqual([
      'projects',
      'lifecycle',
      'milestones',
      'workItems',
      'risks',
      'governance',
      'audit',
      'users',
      'memberships',
      'employees',
      'resourceAllocations',
    ])
  })

  it('contains no duplicate collection names', () => {
    expect(new Set(PROJECTFLOW_COLLECTIONS).size).toBe(PROJECTFLOW_COLLECTIONS.length)
  })
})
