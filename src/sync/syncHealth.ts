export const SYNC_WARNING_AFTER_MS = 5 * 60_000
export const SYNC_CRITICAL_AFTER_MS = 15 * 60_000

export type SyncHealthState =
  | 'not-configured'
  | 'offline'
  | 'syncing'
  | 'waiting'
  | 'pending'
  | 'up-to-date'
  | 'delayed'
  | 'attention'
  | 'critical'

export interface SyncHealthInput {
  configured: boolean
  online: boolean
  running?: boolean
  lastSuccessfulAtUtc?: string | null
  lastError?: string | null
  pendingOutgoing?: number
  pendingIncoming?: number
  nowMs?: number
}

export interface SyncHealthSnapshot {
  state: SyncHealthState
  ageMs?: number
  pendingOutgoing: number
  pendingIncoming: number
  lastSuccessfulAtUtc?: string
  message: string
}

/**
 * Derives the user-facing state from confirmed sync metadata.
 * A successful local file write is not a confirmed sync; callers should only
 * supply lastSuccessfulAtUtc after the coordinator has completed its cycle.
 */
export function deriveSyncHealth(input: SyncHealthInput): SyncHealthSnapshot {
  const pendingOutgoing = Math.max(0, Math.trunc(input.pendingOutgoing ?? 0))
  const pendingIncoming = Math.max(0, Math.trunc(input.pendingIncoming ?? 0))
  const lastSuccessfulAtUtc = input.lastSuccessfulAtUtc || undefined
  const parsed = lastSuccessfulAtUtc ? Date.parse(lastSuccessfulAtUtc) : Number.NaN
  const ageMs = Number.isFinite(parsed)
    ? Math.max(0, (input.nowMs ?? Date.now()) - parsed)
    : undefined

  if (!input.configured) {
    return { state: 'not-configured', pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'Workspace synchronisation has not been configured on this installation.' }
  }
  if (!input.online) {
    return { state: 'offline', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'You are offline. Your changes are saved locally and will synchronise when connectivity returns.' }
  }
  if (input.running) {
    return { state: 'syncing', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'ProjectFlow is exchanging changes with the shared workspace.' }
  }
  if (input.lastError) {
    return { state: 'attention', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'The latest synchronisation attempt failed. Your local changes remain saved and will be retried.' }
  }
  if (ageMs === undefined) {
    return { state: 'waiting', pendingOutgoing, pendingIncoming, message: 'The first successful synchronisation has not yet been confirmed.' }
  }
  if (ageMs >= SYNC_WARNING_AFTER_MS) {
    return { state: ageMs >= SYNC_CRITICAL_AFTER_MS ? 'critical' : 'delayed', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: ageMs >= SYNC_CRITICAL_AFTER_MS
      ? 'ProjectFlow has not confirmed a successful sync for 15 minutes or more. Other users may not have your latest changes.'
      : 'ProjectFlow has not confirmed a successful sync for more than 5 minutes. Your local changes remain saved.' }
  }
  if (pendingOutgoing > 0 || pendingIncoming > 0) {
    return { state: 'pending', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'Changes are waiting to be exchanged with the shared workspace.' }
  }
  return { state: 'up-to-date', ageMs, pendingOutgoing, pendingIncoming, lastSuccessfulAtUtc, message: 'Your workspace is synchronised.' }
}
