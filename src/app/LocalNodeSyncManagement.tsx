import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Cloud, Download, FolderOpen, RefreshCw, ShieldCheck, Upload, Wifi } from 'lucide-react'
import { localProjectFlowRequest } from '../data/localApiProjectFlowStore'
import type { UserRole } from '../domain/accessControl'

interface LocalSyncConfig {
  hubId: string
  hubFolderPath: string
  deviceName: string
}

interface LocalSyncStatus {
  configured: boolean
  identity?: { hubId:string;deviceId:string;actorId:string;actorRole:string;deviceName:string }
  lastSuccessfulAtUtc?: string | null
  lastError?: { message?:string;atUtc?:string } | null
  lastCycle?: {
    outgoingPackagesPublished:number
    incomingPackagesDiscovered:number
    eventsApplied:number
    eventsAlreadyApplied:number
    conflictsCreated:number
    pendingOutgoingPackages:number
    pendingIncomingPackages:number
  } | null
  running?: { startedAtUtc?:string } | null
  pendingOutgoing: number
  savedConfig?: LocalSyncConfig | null
  serviceRunning: boolean
}

interface TrustedDevice {
  deviceId:string
  deviceName:string
  signerKeyId:string
  trustedAtUtc:string
}

const emptyStatus:LocalSyncStatus = {
  configured:false,pendingOutgoing:0,serviceRunning:false,
}

function downloadJson(fileName:string,value:unknown):void {
  const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'})
  const url=URL.createObjectURL(blob)
  const anchor=document.createElement('a')
  anchor.href=url;anchor.download=fileName;anchor.click()
  URL.revokeObjectURL(url)
}

function dateText(value?:string|null):string {
  if(!value)return 'Not yet confirmed'
  const date=new Date(value)
  return Number.isNaN(date.getTime())?'Not yet confirmed':date.toLocaleString()
}

/** Admin-only control surface for the Node-owned, background sync service. */
export default function LocalNodeSyncManagement({actorId,activeRole}:{actorId:string;activeRole:UserRole}) {
  const [status,setStatus]=useState<LocalSyncStatus>(emptyStatus)
  const [devices,setDevices]=useState<TrustedDevice[]>([])
  const [hubId,setHubId]=useState('')
  const [hubFolderPath,setHubFolderPath]=useState('')
  const [deviceName,setDeviceName]=useState('ProjectFlow Work Laptop')
  const [sharedSecret,setSharedSecret]=useState('')
  const [deviceKeySecret,setDeviceKeySecret]=useState('')
  const [busy,setBusy]=useState(false)
  const [syncing,setSyncing]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')

  const refresh=async()=>{
    const next=await localProjectFlowRequest<LocalSyncStatus>('/api/v1/sync/status')
    setStatus(next)
    if(next.savedConfig){
      setHubId(current=>current||next.savedConfig?.hubId||'')
      setHubFolderPath(current=>current||next.savedConfig?.hubFolderPath||'')
      setDeviceName(current=>current==='ProjectFlow Work Laptop'?(next.savedConfig?.deviceName||current):current)
    }
    if(next.configured){
      const trusted=await localProjectFlowRequest<TrustedDevice[]>('/api/v1/sync/devices')
      setDevices(trusted)
    }
  }

  useEffect(()=>{
    let active=true
    const load=async()=>{
      try{await refresh()}catch(cause){if(active)setError(cause instanceof Error?cause.message:'Unable to read local sync status.')}
    }
    void load()
    const timer=window.setInterval(()=>{void load()},15000)
    return()=>{active=false;window.clearInterval(timer)}
  },[])

  const selectFolder=async()=>{
    setBusy(true);setError('');setMessage('')
    try{
      const result=await localProjectFlowRequest<{cancelled:boolean;folderPath?:string}>('/api/v1/sync/select-folder',{method:'POST',body:JSON.stringify({})})
      if(!result.cancelled&&result.folderPath){setHubFolderPath(result.folderPath);setMessage('Folder selected. Complete the remaining sync settings to finish setup.')}
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to open the Windows folder picker.')}
    finally{setBusy(false)}
  }

  const configure=async()=>{
    setBusy(true);setError('');setMessage('')
    try{
      if(!hubId.trim())throw new Error('Enter a sync hub ID.')
      if(!hubFolderPath.trim())throw new Error('Enter the path of your locally synchronised OneDrive / SharePoint folder.')
      if(sharedSecret.length<24||deviceKeySecret.length<24)throw new Error('Both secrets must contain at least 24 characters.')
      await localProjectFlowRequest('/api/v1/sync/configure',{
        method:'POST',
        body:JSON.stringify({hubId:hubId.trim(),hubFolderPath:hubFolderPath.trim(),deviceName,sharedSecret,deviceKeySecret}),
      })
      setSharedSecret('');setDeviceKeySecret('')
      setMessage('The local sync service is configured. It will exchange encrypted change packages every two minutes while ProjectFlow is running.')
      await refresh()
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to configure local sync.')}
    finally{setBusy(false)}
  }

  const syncNow=async()=>{
    setSyncing(true);setError('');setMessage('')
    try{
      await localProjectFlowRequest('/api/v1/sync/run',{method:'POST',body:JSON.stringify({})})
      setMessage('Manual synchronisation cycle completed.')
      await refresh()
    }catch(cause){setError(cause instanceof Error?cause.message:'Manual synchronisation failed.')}
    finally{setSyncing(false)}
  }

  const exportInvitation=async()=>{
    try{
      const result=await localProjectFlowRequest<{invitation:unknown}>('/api/v1/sync/invitation')
      downloadJson('projectflow-device-invitation.json',result.invitation)
      setMessage('Public device invitation exported. Transfer this JSON file to the other trusted ProjectFlow installation.')
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to export device invitation.')}
  }

  const importInvitation=async(file?:File)=>{
    if(!file)return
    setBusy(true);setError('')
    try{
      const invitation=JSON.parse(await file.text()) as unknown
      await localProjectFlowRequest('/api/v1/sync/devices',{method:'POST',body:JSON.stringify({invitation})})
      setMessage('Device invitation accepted. The Node sync service refreshed its trusted signing keys.')
      await refresh()
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to trust the device invitation.')}
    finally{setBusy(false)}
  }

  const revokeDevice=async(deviceId:string)=>{
    if(!confirm('Revoke this trusted device? It will no longer be allowed to exchange signed sync packages.'))return
    try{
      await localProjectFlowRequest('/api/v1/sync/devices/'+encodeURIComponent(deviceId),{method:'DELETE',body:JSON.stringify({})})
      setMessage('Device revoked.')
      await refresh()
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to revoke device.')}
  }

  const isOwner=activeRole==='Administrator'
  return <section className="studio-panel local-node-sync">
    <div className="studio-panel-heading">
      <div><span className="panel-kicker">LOCAL SQLITE · BACKGROUND SYNCHRONISATION</span><h2><Cloud size={18}/> Shared workspace sync</h2></div>
      <span className={`status-chip ${status.configured?'approved':'in-review'}`}>{status.configured?'Configured':'Setup required'}</span>
    </div>
    <p>Each installation keeps its active SQLite database locally on that PC. Select a folder that is already synchronised by OneDrive / SharePoint; ProjectFlow places only encrypted change packages and signed acknowledgements in that folder. Never select the active SQLite data folder.</p>

    {!status.configured&&<div className="local-node-sync-setup">
      <label>Sync hub ID<input value={hubId} onChange={e=>setHubId(e.target.value)} placeholder="e.g. projectflow-workspace"/></label>
      <label>Shared OneDrive folder</label>
      <div className="local-node-sync-folder-picker"><input aria-label="Selected OneDrive folder path" value={hubFolderPath} onChange={e=>setHubFolderPath(e.target.value)} placeholder="Select a folder inside your synced OneDrive folder"/><button type="button" className="secondary-button" disabled={busy||!isOwner} onClick={()=>void selectFolder()}><FolderOpen size={15}/> Browse</button></div>
      <small>Choose a folder inside the OneDrive location shown in Windows File Explorer. Select the same shared folder on every PC. ProjectFlow writes encrypted sync packages here, never the active SQLite database.</small>
      <label>Device name<input value={deviceName} onChange={e=>setDeviceName(e.target.value)} placeholder="e.g. Work Laptop"/></label>
      <label>Shared sync secret<input type="password" autoComplete="new-password" value={sharedSecret} onChange={e=>setSharedSecret(e.target.value)} placeholder="Same secret on every trusted device (24+ characters)"/></label>
      <label>Local device-key unlock secret<input type="password" autoComplete="new-password" value={deviceKeySecret} onChange={e=>setDeviceKeySecret(e.target.value)} placeholder="Unique to this device (24+ characters)"/></label>
      <button type="button" className="primary-button" disabled={busy||!isOwner||!actorId} onClick={()=>void configure()}><FolderOpen size={15}/> Configure local sync folder</button>
    </div>}

    {status.configured&&<div className="local-node-sync-connected">
      <div className="sqlite-sync-device"><ShieldCheck size={18}/><div><strong>{status.identity?.deviceName||status.savedConfig?.deviceName||'ProjectFlow device'}</strong><small>{status.identity?.deviceId||'Device identity is being restored'}</small></div><span className="status-chip approved">Local device</span></div>
      <div className="local-node-sync-grid">
        <div><span>Last successful cycle</span><strong>{dateText(status.lastSuccessfulAtUtc)}</strong></div>
        <div><span>Outgoing events waiting</span><strong>{status.pendingOutgoing}</strong></div>
        <div><span>Last cycle applied</span><strong>{status.lastCycle?.eventsApplied??0}</strong></div>
        <div><span>Conflicts detected</span><strong>{status.lastCycle?.conflictsCreated??0}</strong></div>
      </div>
      <p className="page-subtitle"><Wifi size={14}/> The sync scheduler runs in the local Node service every two minutes. It continues while this browser is closed, provided the ProjectFlow local runtime process remains running.</p>
      <div className="sqlite-sync-actions">
        <button type="button" className="primary-button" disabled={syncing||busy} onClick={()=>void syncNow()}><RefreshCw size={14}/> {syncing?'Synchronising…':'Sync now'}</button>
        <button type="button" className="secondary-button" onClick={()=>void exportInvitation()}><Download size={14}/> Export device invitation</button>
        <label className="secondary-button sqlite-sync-import"><Upload size={14}/> Trust another device<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>void importInvitation(e.target.files?.[0])}/></label>
      </div>
      <div className="local-node-sync-devices">
        <strong>Trusted devices</strong>
        {devices.length===0?<p className="page-subtitle">No other devices have been trusted yet. Export this device invitation and import it on another ProjectFlow installation, then import that device’s invitation here.</p>:devices.map(device=><div className="local-node-sync-device" key={device.deviceId}><div><strong>{device.deviceName}</strong><small>{device.deviceId} · trusted {dateText(device.trustedAtUtc)}</small></div>{isOwner&&<button type="button" className="text-button" onClick={()=>void revokeDevice(device.deviceId)}>Revoke</button>}</div>)}
      </div>
    </div>}

    {status.lastError?.message&&<div className="database-gate-error"><AlertTriangle size={15}/>{status.lastError.message}</div>}
    {message&&<div className="database-gate-message success"><CheckCircle2 size={15}/>{message}</div>}
    {error&&<div className="database-gate-error" role="alert">{error}</div>}
    <div className="database-gate-note"><strong>Security and reliability</strong><span>Both secrets stay in the local runtime process and are not written to the shared folder. Public device invitations contain no private key or password. The OneDrive / SharePoint folder is an exchange hub, never the live database. A completed local cycle does not guarantee that OneDrive has uploaded the package or that another PC has applied it; incoming receipts and subsequent sync cycles confirm peer exchange.</span></div>
  </section>
}
