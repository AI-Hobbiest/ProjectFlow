import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Cloud, CloudOff, RefreshCw, WifiOff } from 'lucide-react'
import { getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { deriveSyncHealth, type SyncHealthSnapshot } from '../sync/syncHealth'

const initialHealth = deriveSyncHealth({ configured: false, online: true })

function dateLabel(value?: string): string {
  if (!value) return 'Not yet confirmed'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not yet confirmed' : date.toLocaleString()
}

function statusLabel(snapshot: SyncHealthSnapshot): string {
  switch (snapshot.state) {
    case 'not-configured': return 'Sync setup pending'
    case 'offline': return 'Offline'
    case 'syncing': return 'Syncing…'
    case 'waiting': return 'Awaiting first sync'
    case 'pending': return 'Changes pending'
    case 'up-to-date': return 'Up to date'
    case 'delayed': return 'Sync delayed'
    case 'attention': return 'Sync needs attention'
    case 'critical': return 'Sync overdue'
  }
}

function StatusIcon({ state }: { state: SyncHealthSnapshot['state'] }) {
  if (state === 'offline') return <WifiOff size={15}/>
  if (state === 'delayed' || state === 'attention' || state === 'critical') return <AlertTriangle size={15}/>
  if (state === 'syncing') return <RefreshCw size={15} className="sync-health-spin"/>
  if (state === 'up-to-date') return <CheckCircle2 size={15}/>
  if (state === 'not-configured' || state === 'waiting') return <Cloud size={15}/>
  return <CloudOff size={15}/>
}

/** A lightweight, workspace-wide view of confirmed sync health. */
export default function SyncHealthIndicator() {
  const [health, setHealth] = useState<SyncHealthSnapshot>(initialHealth)
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const store = getActiveProjectFlowStore()
        const [identity, lastSuccessfulAtUtc, lastError, running, pending, lastCycle] = await Promise.all([
          store.getSyncIdentity(),
          store.getSyncMetadata<string>('sync:last-successful-at-utc'),
          store.getSyncMetadata<{ message?: string } | null>('sync:last-error'),
          store.getSyncMetadata<{ startedAtUtc?: string } | null>('sync:running'),
          store.listPendingSyncEvents(5000),
          store.getSyncMetadata<{ pendingIncomingPackages?: number }>('sync:last-cycle-result'),
        ])
        const runningSince = running?.startedAtUtc ? Date.parse(running.startedAtUtc) : Number.NaN
        const isRunning = Number.isFinite(runningSince) && Date.now() - runningSince < 10 * 60_000
        const snapshot = deriveSyncHealth({
          configured: Boolean(identity),
          online: typeof navigator === 'undefined' ? online : navigator.onLine,
          running: isRunning,
          lastSuccessfulAtUtc,
          lastError: lastError?.message ?? null,
          pendingOutgoing: pending.length,
          pendingIncoming: lastCycle?.pendingIncomingPackages ?? 0,
        })
        if (active) setHealth(snapshot)
      } catch {
        // Startup races are expected while the active SQLite store is opening.
      }
    }
    const onOnline = () => { setOnline(true); void refresh() }
    const onOffline = () => { setOnline(false); setHealth(current => deriveSyncHealth({
      configured: current.state !== 'not-configured',
      online: false,
      lastSuccessfulAtUtc: current.lastSuccessfulAtUtc,
      pendingOutgoing: current.pendingOutgoing,
      pendingIncoming: current.pendingIncoming,
    })) }
    const onVisibility = () => { if (document.visibilityState === 'visible') void refresh() }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15_000)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [online])

  return <div className="sync-health-wrap">
    <button
      type="button"
      className={`sync-health-trigger sync-health-${health.state}`}
      onClick={() => setOpen(value => !value)}
      aria-expanded={open}
      aria-label={`Workspace sync status: ${statusLabel(health)}`}
      title={health.message}
    >
      <StatusIcon state={health.state}/>
      <span>{statusLabel(health)}</span>
    </button>
    {open && <section className="sync-health-popover" role="status" aria-live="polite">
      <div className="sync-health-popover-heading">
        <strong>{statusLabel(health)}</strong>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close sync status">×</button>
      </div>
      <p>{health.message}</p>
      <dl>
        <div><dt>Last successful sync cycle</dt><dd>{dateLabel(health.lastSuccessfulAtUtc)}</dd></div>
        <div><dt>Outgoing changes waiting</dt><dd>{health.pendingOutgoing >= 5000 ? '5,000+' : health.pendingOutgoing}</dd></div>
        <div><dt>Incoming packages waiting</dt><dd>{health.pendingIncoming}</dd></div>
      </dl>
      <small>Your work is saved locally. ProjectFlow will retry automatically when connectivity returns. A successful local folder exchange does not itself prove that OneDrive has uploaded the package or that another device has applied it.</small>
    </section>}
  </div>
}
