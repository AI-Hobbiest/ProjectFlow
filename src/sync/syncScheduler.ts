export const DEFAULT_SYNC_INTERVAL_MS = 120_000

export type SyncTrigger = 'startup' | 'interval' | 'manual' | 'online' | 'file-change'

export interface SyncCycleResult {
  outgoingPackagesPublished: number
  incomingPackagesDiscovered: number
  eventsApplied: number
  eventsAlreadyApplied: number
  conflictsCreated: number
  pendingOutgoingPackages: number
  pendingIncomingPackages: number
}

export interface SyncCycleRunner {
  run(trigger: SyncTrigger): Promise<SyncCycleResult>
}

export interface SyncSchedulerSnapshot {
  enabled: boolean
  running: boolean
  lastTrigger?: SyncTrigger
  lastStartedAtUtc?: string
  lastCompletedAtUtc?: string
  nextScheduledAtUtc?: string
  lastResult?: SyncCycleResult
  lastError?: string
}

export type SyncSchedulerListener = (snapshot: Readonly<SyncSchedulerSnapshot>) => void

/**
 * User-level scheduler for ProjectFlow's shared sync protocol.
 *
 * It runs only while the owning application/Sync Manager process is alive.
 * It does not install a Windows service or promise background execution after
 * the application has been closed or suspended by the browser.
 */
export class SyncScheduler {
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight: Promise<SyncCycleResult> | undefined
  private readonly listeners = new Set<SyncSchedulerListener>()
  private snapshot: SyncSchedulerSnapshot = { enabled: false, running: false }

  constructor(
    private readonly runner: SyncCycleRunner,
    private readonly intervalMs = DEFAULT_SYNC_INTERVAL_MS,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
      throw new Error('The sync interval must be at least one second.')
    }
  }

  getSnapshot(): Readonly<SyncSchedulerSnapshot> {
    return { ...this.snapshot, lastResult: this.snapshot.lastResult ? { ...this.snapshot.lastResult } : undefined }
  }

  subscribe(listener: SyncSchedulerListener): () => void {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.snapshot.enabled) return
    this.update({ enabled: true })
    void this.run('startup').catch(() => undefined)
    this.scheduleNext()
    this.timer = setInterval(() => {
      void this.run('interval').catch(() => undefined)
      this.scheduleNext()
    }, this.intervalMs)
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.update({ enabled: false, nextScheduledAtUtc: undefined })
  }

  runNow(): Promise<SyncCycleResult> {
    return this.run('manual')
  }

  notifyOnline(): Promise<SyncCycleResult> {
    if (!this.snapshot.enabled) return Promise.reject(new Error('Automatic synchronisation is not enabled.'))
    return this.run('online')
  }

  notifyFileChange(): Promise<SyncCycleResult> {
    if (!this.snapshot.enabled) return Promise.reject(new Error('Automatic synchronisation is not enabled.'))
    return this.run('file-change')
  }

  private run(trigger: SyncTrigger): Promise<SyncCycleResult> {
    if (this.inFlight) return this.inFlight

    const startedAtUtc = this.now().toISOString()
    this.update({
      running: true,
      lastTrigger: trigger,
      lastStartedAtUtc: startedAtUtc,
      lastError: undefined,
    })

    const execution = this.runner.run(trigger)
      .then(result => {
        this.update({
          running: false,
          lastCompletedAtUtc: this.now().toISOString(),
          lastResult: result,
          lastError: undefined,
        })
        return result
      })
      .catch(error => {
        const message = error instanceof Error ? error.message : 'Unknown synchronisation error.'
        this.update({
          running: false,
          lastCompletedAtUtc: this.now().toISOString(),
          lastError: message,
        })
        throw error
      })
      .finally(() => {
        if (this.inFlight === execution) this.inFlight = undefined
      })

    this.inFlight = execution
    return execution
  }

  private scheduleNext(): void {
    if (this.snapshot.enabled) {
      this.update({ nextScheduledAtUtc: new Date(this.now().getTime() + this.intervalMs).toISOString() })
    }
  }

  private update(patch: Partial<SyncSchedulerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    const current = this.getSnapshot()
    this.listeners.forEach(listener => listener(current))
  }
}
