import { useEffect, useMemo, useRef, useState } from 'react'
import { Cloud, Download, FolderOpen, RefreshCw, ShieldCheck, Upload } from 'lucide-react'
import { getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { BrowserDirectoryProjectFlowSyncHub } from '../sync/browserDirectorySyncHub'
import { ProjectFlowDeviceKeyManager } from '../sync/deviceKeyVault'
import { deriveProjectFlowHubEncryptionKey, deriveProjectFlowHubEncryptionKeyId } from '../sync/deviceKeyVault'
import { trustProjectFlowDevice, exportProjectFlowDeviceInvitation } from '../sync/deviceTrust'
import { SqliteSyncCoordinator } from '../sync/sqliteSyncCoordinator'
import { createProjectFlowSyncAuthorizer } from '../sync/projectFlowSyncAuthorization'
import type { UserRole } from '../domain/accessControl'

interface Props {
  actorId: string
  activeRole: UserRole
}

type SyncSummary = {
  outgoingPackagesPublished: number
  incomingPackagesDiscovered: number
  eventsApplied: number
  eventsAlreadyApplied: number
  conflictsCreated: number
  pendingOutgoingPackages: number
  pendingIncomingPackages: number
}

const emptySummary: SyncSummary = {
  outgoingPackagesPublished: 0, incomingPackagesDiscovered: 0,
  eventsApplied: 0, eventsAlreadyApplied: 0, conflictsCreated: 0,
  pendingOutgoingPackages: 0, pendingIncomingPackages: 0,
}

function downloadText(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

function base64Bytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0))
}

export default function SyncManagement({ actorId, activeRole }: Props) {
  const [hubId, setHubId] = useState('')
  const [deviceName, setDeviceName] = useState('ProjectFlow Browser')
  const [syncSecret, setSyncSecret] = useState('')
  const [deviceKeySecret, setDeviceKeySecret] = useState('')
  const [hub, setHub] = useState<BrowserDirectoryProjectFlowSyncHub | null>(null)
  const [identity, setIdentity] = useState<Awaited<ReturnType<ProjectFlowDeviceKeyManager['getOrCreateIdentity']>> | null>(null)
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [summary, setSummary] = useState<SyncSummary>(emptySummary)
  const [lastSyncAt, setLastSyncAt] = useState('')
  const coordinatorRef = useRef<SqliteSyncCoordinator | null>(null)
  const runningRef = useRef(false)
  const keyManager = useMemo(() => new ProjectFlowDeviceKeyManager(), [])

  const refreshCoordinator = async () => {
    if (!hub || !identity || !syncSecret || !deviceKeySecret || !actorId) {
      coordinatorRef.current = null
      return
    }
    const store = getActiveProjectFlowStore()
    await store.configureSyncIdentity({
      hubId: await hub.getHubId(),
      deviceId: identity.deviceId,
      actorId,
      actorRole: activeRole,
      deviceName: identity.deviceName,
    })
    const key = await deriveProjectFlowHubEncryptionKey(await hub.getHubId(), syncSecret)
    const trusted = await store.listTrustedSyncDevices()
    const trustedKeys = new Map<string, CryptoKey>()
    for (const device of trusted) {
      trustedKeys.set(device.signerKeyId, await crypto.subtle.importKey(
        'spki', base64Bytes(device.signingPublicKeySpkiBase64),
        { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
      ))
    }
    coordinatorRef.current = new SqliteSyncCoordinator({
      store,
      hub,
      encryptionKey: key,
      encryptionKeyId: await deriveProjectFlowHubEncryptionKeyId(await hub.getHubId(), syncSecret),
      signingPrivateKey: identity.signingPrivateKey,
      signerKeyId: identity.signerKeyId,
      trustedSigningKeys: trustedKeys,
      authorizeIncomingEvent: createProjectFlowSyncAuthorizer(store),
    })
  }

  useEffect(() => {
    if (hub && identity && syncSecret) {
      void refreshCoordinator()
        .then(() => {
          const store = getActiveProjectFlowStore()
          return store.getSyncMetadata<string>('sync:last-successful-at-utc')
        })
        .then(last => {
          if (last) setLastSyncAt(last)
          return runSync('online')
        })
        .catch(cause => setError(cause instanceof Error ? cause.message : 'Unable to configure the sync coordinator.'))
    }
    // Role changes must stamp subsequent events using the newly selected context.
  }, [hub, identity, syncSecret, deviceKeySecret, actorId, activeRole])

  useEffect(() => {
    if (!coordinatorRef.current) return
    const timer = window.setInterval(() => {
      if (navigator.onLine) void runSync('interval')
    }, 120_000)
    const onOnline = () => { void runSync('online') }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) void runSync('online')
    }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [hub, identity, syncSecret, deviceKeySecret, actorId, activeRole])

  const runSync = async (trigger: 'manual' | 'interval' | 'online' = 'manual') => {
    if (runningRef.current || !coordinatorRef.current) return
    runningRef.current = true
    setSyncing(true); setError('')
    try {
      const result = await coordinatorRef.current.run(trigger)
      setSummary(result)
      setLastSyncAt(new Date().toISOString())
      setMessage(trigger === 'manual' ? 'Synchronisation completed.' : 'Automatic synchronisation completed.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Synchronisation failed. Pending events were retained for retry.')
    } finally {
      runningRef.current = false
      setSyncing(false)
    }
  }

  const configure = async () => {
    setBusy(true); setError(''); setMessage('')
    try {
      if (!hubId.trim()) throw new Error('Enter the approved ProjectFlow sync hub ID.')
      if (syncSecret.length < 24) throw new Error('The shared sync secret must contain at least 24 characters.')
      if (deviceKeySecret.length < 24) throw new Error('The local device-key unlock secret must contain at least 24 characters.')
      const selectedHub = await BrowserDirectoryProjectFlowSyncHub.pick(hubId.trim())
      const store = getActiveProjectFlowStore()
      const nextKeyId = await deriveProjectFlowHubEncryptionKeyId(hubId.trim(), syncSecret)
      const previousKeyId = await store.getSyncMetadata<string>('sync:encryption-key-id')
      if (previousKeyId && previousKeyId !== nextKeyId) throw new Error('This hub already has packages encrypted with another key. Do not change its secret in place; hub-key rotation must create a new hub ID and empty sync folder, then re-enrol every remaining device.')
      const currentIdentity = await keyManager.getOrCreateIdentity(store, hubId.trim(), deviceName, deviceKeySecret)
      setHub(selectedHub)
      setIdentity(currentIdentity)
      await store.configureSyncIdentity({
        hubId: await selectedHub.getHubId(),
        deviceId: currentIdentity.deviceId,
        actorId,
        actorRole: activeRole,
        deviceName: currentIdentity.deviceName,
      })
      setMessage('Sync folder and device identity configured. Import invitations for other trusted ProjectFlow devices.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to configure the sync hub.')
    } finally { setBusy(false) }
  }

  const exportInvitation = () => {
    if (!identity || !hub) return
    const invitation = exportProjectFlowDeviceInvitation(identity, hubId.trim())
    downloadText('projectflow-device-' + identity.deviceId + '.json', JSON.stringify(invitation, null, 2))
    setMessage('Public device invitation downloaded. Share it with an administrator of another trusted installation; it contains no private key or sync secret.')
  }

  const importInvitation = async (file?: File) => {
    if (!file || !hub) return
    setBusy(true); setError('')
    try {
      const value = JSON.parse(await file.text()) as unknown
      await trustProjectFlowDevice(value, await hub.getHubId(), getActiveProjectFlowStore())
      setMessage('Device signing key trusted. Run synchronisation to exchange events with this device.')
      await refreshCoordinator()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to trust the device invitation.')
    } finally { setBusy(false) }
  }

  return <section className="studio-panel sqlite-sync-management">
    <div className="studio-panel-heading">
      <div><span className="panel-kicker">SQLITE · MULTI-DEVICE DATA EXCHANGE</span><h2><Cloud size={18}/> SharePoint / OneDrive synchronisation</h2></div>
      <span className="status-chip">{hub ? 'Hub connected' : 'Not configured'}</span>
    </div>
    {!hub && <div className="sqlite-sync-setup">
      <p>Each ProjectFlow installation keeps its own SQLite database. This screen connects the current browser database to an immutable encrypted package folder in your locally synchronised SharePoint / OneDrive directory. Never select a live SQLite database from the shared folder.</p>
      <label>Sync hub ID<input value={hubId} onChange={event=>setHubId(event.target.value)} placeholder="e.g. projectflow-workspace"/></label>
      <label>Device name<input value={deviceName} onChange={event=>setDeviceName(event.target.value)} placeholder="e.g. Jai Browser"/></label>
      <label>Shared sync secret<input type="password" autoComplete="new-password" value={syncSecret} onChange={event=>setSyncSecret(event.target.value)} placeholder="Same secret on every trusted device; at least 24 characters"/></label>
      <label>Local device-key unlock secret<input type="password" autoComplete="new-password" value={deviceKeySecret} onChange={event=>setDeviceKeySecret(event.target.value)} placeholder="At least 24 characters; unique to this device"/></label>
      <button type="button" className="primary-button" disabled={busy || !actorId} onClick={()=>void configure()}><FolderOpen size={15}/> Select sync folder and configure device</button>
    </div>}
    {hub && identity && <div className="sqlite-sync-connected">
      <div className="sqlite-sync-device"><ShieldCheck size={18}/><div><strong>{identity.deviceName}</strong><small>{identity.deviceId}</small></div><span className="status-chip approved">Trusted locally</span></div>
      <div className="sqlite-sync-actions">
        <button type="button" className="secondary-button" onClick={exportInvitation}><Download size={14}/> Export device invitation</button>
        <label className="secondary-button sqlite-sync-import"><Upload size={14}/> Trust another device<input type="file" accept=".json,application/json" disabled={busy} onChange={event=>void importInvitation(event.target.files?.[0])}/></label>
        <button type="button" className="primary-button" disabled={syncing || busy} onClick={()=>void runSync('manual')}><RefreshCw size={14}/> {syncing ? 'Synchronising…' : 'Sync now'}</button>
      </div>
      <label>Shared sync secret<input type="password" autoComplete="new-password" value={syncSecret} onChange={event=>setSyncSecret(event.target.value)} placeholder="Enter hub secret to unlock local device key and derive sync key"/></label>
      <div className="sqlite-sync-metrics">
        <div><strong>{summary.pendingOutgoingPackages}</strong><span>Pending outgoing events</span></div>
        <div><strong>{summary.incomingPackagesDiscovered}</strong><span>Incoming packages found</span></div>
        <div><strong>{summary.eventsApplied}</strong><span>Events applied</span></div>
        <div><strong>{summary.conflictsCreated}</strong><span>Conflicts created</span></div>
      </div>
      <small>Selected active role: {activeRole} · Automatic sync interval: 2 minutes while this application is open.</small>
      {lastSyncAt && <small>Last successful sync: {new Date(lastSyncAt).toLocaleString()}</small>}
    </div>}
    {message && <div className="database-gate-message success">{message}</div>}
    {error && <div className="database-gate-error">{error}</div>}
    <div className="database-gate-note"><strong>Security and data boundaries</strong><span>Only encrypted business-data event packages, public device invitations and signed acknowledgements are placed in the hub folder. Password credentials and private signing keys never enter sync packages. The private signing key is stored encrypted in a local-only SQLite table and is excluded from sync. The local device-key unlock secret and the shared hub secret are separate. Incoming events are checked against the source device, active user, active role, project assignment and collection/action policy.</span><span>Browser folder permission may need to be re-authorised after a browser restart. The local runtime uses the Node folder adapter; this screen configures the browser adapter only.</span></div>
  </section>
}
