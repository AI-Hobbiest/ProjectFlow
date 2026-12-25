import { describe, expect, it } from 'vitest'
import {
  deriveSyncHealth,
  SYNC_CRITICAL_AFTER_MS,
  SYNC_WARNING_AFTER_MS,
} from './syncHealth'

const nowMs = Date.parse('2026-12-25T12:00:00.000Z')

describe('ProjectFlow sync health', () => {
  it('does not report an unconfigured workspace as delayed', () => {
    expect(deriveSyncHealth({ configured: false, online: true, nowMs }).state).toBe('not-configured')
  })

  it('reports offline immediately while preserving pending counts', () => {
    expect(deriveSyncHealth({
      configured: true, online: false, pendingOutgoing: 4, lastSuccessfulAtUtc: '2026-12-25T11:59:00.000Z', nowMs,
    })).toMatchObject({ state: 'offline', pendingOutgoing: 4 })
  })

  it('uses the five-minute warning and fifteen-minute attention thresholds', () => {
    expect(SYNC_WARNING_AFTER_MS).toBe(300_000)
    expect(SYNC_CRITICAL_AFTER_MS).toBe(900_000)
    expect(deriveSyncHealth({
      configured: true, online: true, lastSuccessfulAtUtc: new Date(nowMs - SYNC_WARNING_AFTER_MS + 1).toISOString(), nowMs,
    }).state).toBe('up-to-date')
    expect(deriveSyncHealth({
      configured: true, online: true, lastSuccessfulAtUtc: new Date(nowMs - SYNC_WARNING_AFTER_MS).toISOString(), nowMs,
    }).state).toBe('delayed')
    expect(deriveSyncHealth({
      configured: true, online: true, lastSuccessfulAtUtc: new Date(nowMs - SYNC_CRITICAL_AFTER_MS).toISOString(), nowMs,
    }).state).toBe('critical')
  })

  it('prioritises active sync and then reported failures over pending counts', () => {
    const base = {
      configured: true, online: true, pendingOutgoing: 2,
      lastSuccessfulAtUtc: '2026-12-25T11:59:00.000Z', nowMs,
    }
    expect(deriveSyncHealth({ ...base, running: true }).state).toBe('syncing')
    expect(deriveSyncHealth({ ...base, lastError: 'folder unavailable' }).state).toBe('attention')
    expect(deriveSyncHealth(base).state).toBe('pending')
  })

  it('reports up-to-date only after a confirmed successful cycle with no pending events', () => {
    expect(deriveSyncHealth({
      configured: true, online: true, lastSuccessfulAtUtc: '2026-12-25T11:59:00.000Z', nowMs,
    }).state).toBe('up-to-date')
  })

  it('handles a missing or invalid successful-sync timestamp as waiting', () => {
    expect(deriveSyncHealth({ configured: true, online: true, nowMs }).state).toBe('waiting')
    expect(deriveSyncHealth({ configured: true, online: true, lastSuccessfulAtUtc: 'invalid', nowMs }).state).toBe('waiting')
  })
})
