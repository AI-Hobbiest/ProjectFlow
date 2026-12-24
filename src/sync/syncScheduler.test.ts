import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SYNC_INTERVAL_MS,
  SyncScheduler,
  type SyncCycleResult,
  type SyncTrigger,
} from './syncScheduler'

const result: SyncCycleResult = {
  outgoingPackagesPublished: 1,
  incomingPackagesDiscovered: 2,
  eventsApplied: 3,
  eventsAlreadyApplied: 0,
  conflictsCreated: 0,
  pendingOutgoingPackages: 0,
  pendingIncomingPackages: 0,
}

describe('ProjectFlow sync scheduler', () => {
  afterEach(() => vi.useRealTimers())

  it('uses the agreed two-minute default interval', () => {
    expect(DEFAULT_SYNC_INTERVAL_MS).toBe(120_000)
  })

  it('starts with an immediate cycle and schedules the next cycle', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-24T08:00:00.000Z'))
    const triggers: SyncTrigger[] = []
    const scheduler = new SyncScheduler({
      run: async trigger => {
        triggers.push(trigger)
        return result
      },
    })

    scheduler.start()
    await Promise.resolve()
    await Promise.resolve()

    expect(triggers).toEqual(['startup'])
    expect(scheduler.getSnapshot()).toMatchObject({
      enabled: true,
      running: false,
      lastTrigger: 'startup',
      nextScheduledAtUtc: '2026-12-24T08:02:00.000Z',
    })

    await vi.advanceTimersByTimeAsync(120_000)
    expect(triggers).toEqual(['startup', 'interval'])
    scheduler.stop()
  })

  it('coalesces overlapping cycles so the same device does not apply concurrently', async () => {
    let release!: (value: SyncCycleResult) => void
    let calls = 0
    const scheduler = new SyncScheduler({
      run: () => {
        calls += 1
        return new Promise(resolve => { release = resolve })
      },
    })

    const first = scheduler.runNow()
    const second = scheduler.runNow()
    expect(calls).toBe(1)
    release(result)
    await expect(first).resolves.toEqual(result)
    await expect(second).resolves.toEqual(result)
  })

  it('records failures and permits a later retry', async () => {
    let calls = 0
    const scheduler = new SyncScheduler({
      run: async () => {
        calls += 1
        if (calls === 1) throw new Error('SharePoint folder unavailable')
        return result
      },
    })

    await expect(scheduler.runNow()).rejects.toThrow('SharePoint folder unavailable')
    expect(scheduler.getSnapshot()).toMatchObject({ running: false, lastError: 'SharePoint folder unavailable' })
    await expect(scheduler.runNow()).resolves.toEqual(result)
    expect(scheduler.getSnapshot()).toMatchObject({ running: false, lastError: undefined })
  })
})
