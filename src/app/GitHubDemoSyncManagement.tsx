import { useEffect, useMemo, useRef, useState } from 'react'
import { Cloud, Download, RefreshCw, ShieldCheck, Upload } from 'lucide-react'
import { getActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { ProjectFlowDeviceKeyManager, deriveProjectFlowHubEncryptionKey, deriveProjectFlowHubEncryptionKeyId } from '../sync/deviceKeyVault'
import { exportProjectFlowDeviceInvitation, trustProjectFlowDevice } from '../sync/deviceTrust'
import { SqliteSyncCoordinator } from '../sync/sqliteSyncCoordinator'
import { createProjectFlowSyncAuthorizer } from '../sync/projectFlowSyncAuthorization'
import { GitHubDemoProjectFlowSyncHub } from '../sync/githubDemoSyncHub'
import { clearGitHubDemoBrowserConfig, loadGitHubDemoBrowserConfig, saveGitHubDemoBrowserConfig } from '../sync/githubDemoBrowserVault'
import type { ProjectFlowSyncHub } from '../sync/syncHub'
import type { UserRole } from '../domain/accessControl'

const OWNER = 'AI-Hobbiest'
const REPOSITORY = 'ProjectFlow'
const DATA_BRANCH = 'projectflow-demo-data'

type SyncSummary = {
  outgoingPackagesPublished:number;incomingPackagesDiscovered:number;eventsApplied:number
  eventsAlreadyApplied:number;conflictsCreated:number;pendingOutgoingPackages:number;pendingIncomingPackages:number
}
const emptySummary:SyncSummary={outgoingPackagesPublished:0,incomingPackagesDiscovered:0,eventsApplied:0,eventsAlreadyApplied:0,conflictsCreated:0,pendingOutgoingPackages:0,pendingIncomingPackages:0}

function downloadJson(fileName:string,value:unknown):void {
  const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'})
  const url=URL.createObjectURL(blob);const anchor=document.createElement('a')
  anchor.href=url;anchor.download=fileName;anchor.click();URL.revokeObjectURL(url)
}
function base64Bytes(value:string):Uint8Array{return Uint8Array.from(atob(value),character=>character.charCodeAt(0))}

/** GitHub-backed encrypted demo transport with an optional per-browser credential vault. */
export default function GitHubDemoSyncManagement({actorId,activeRole}:{actorId:string;activeRole:UserRole}) {
  const [hubId,setHubId]=useState('projectflow-demo')
  const [deviceName,setDeviceName]=useState('ProjectFlow Browser')
  const [githubToken,setGithubToken]=useState('')
  const [syncSecret,setSyncSecret]=useState('')
  const [deviceKeySecret,setDeviceKeySecret]=useState('')
  const [rememberBrowser,setRememberBrowser]=useState(true)
  const [restoring,setRestoring]=useState(true)
  const [hub,setHub]=useState<ProjectFlowSyncHub|null>(null)
  const [identity,setIdentity]=useState<Awaited<ReturnType<ProjectFlowDeviceKeyManager['getOrCreateIdentity']>>|null>(null)
  const [busy,setBusy]=useState(false);const [syncing,setSyncing]=useState(false)
  const [error,setError]=useState('');const [message,setMessage]=useState('')
  const [summary,setSummary]=useState<SyncSummary>(emptySummary);const [lastSyncAt,setLastSyncAt]=useState('')
  const coordinatorRef=useRef<SqliteSyncCoordinator|null>(null);const runningRef=useRef(false)
  const keyManager=useMemo(()=>new ProjectFlowDeviceKeyManager(),[])

  useEffect(()=>{
    let active=true
    void (async()=>{
      try{
        const saved=await loadGitHubDemoBrowserConfig()
        if(!saved||!active)return
        setHubId(saved.hubId);setDeviceName(saved.deviceName);setGithubToken(saved.githubToken)
        setSyncSecret(saved.syncSecret);setDeviceKeySecret(saved.deviceKeySecret)
        const selectedHub=await GitHubDemoProjectFlowSyncHub.connect({owner:OWNER,repository:REPOSITORY,branch:DATA_BRANCH,hubId:saved.hubId,token:saved.githubToken})
        const currentIdentity=await keyManager.getOrCreateIdentity(getActiveProjectFlowStore(),saved.hubId,saved.deviceName,saved.deviceKeySecret)
        if(!active)return
        setHub(selectedHub);setIdentity(currentIdentity)
        setMessage('This browser was recognised. GitHub demo connection restored.')
      }catch(cause){if(active)setError(cause instanceof Error?cause.message:'Unable to restore this browser connection.')}
      finally{if(active)setRestoring(false)}
    })()
    return()=>{active=false}
  },[keyManager])

  const refreshCoordinator=async()=>{
    if(!hub||!identity||!syncSecret||!actorId){coordinatorRef.current=null;return}
    const store=getActiveProjectFlowStore()
    await store.configureSyncIdentity({hubId:await hub.getHubId(),deviceId:identity.deviceId,actorId,actorRole:activeRole,deviceName:identity.deviceName})
    const key=await deriveProjectFlowHubEncryptionKey(await hub.getHubId(),syncSecret)
    const trusted=await store.listTrustedSyncDevices();const trustedKeys=new Map<string,CryptoKey>()
    for(const device of trusted)trustedKeys.set(device.signerKeyId,await crypto.subtle.importKey('spki',base64Bytes(device.signingPublicKeySpkiBase64),{name:'ECDSA',namedCurve:'P-256'},false,['verify']))
    coordinatorRef.current=new SqliteSyncCoordinator({store,hub,encryptionKey:key,encryptionKeyId:await deriveProjectFlowHubEncryptionKeyId(await hub.getHubId(),syncSecret),signingPrivateKey:identity.signingPrivateKey,signerKeyId:identity.signerKeyId,trustedSigningKeys:trustedKeys,authorizeIncomingEvent:createProjectFlowSyncAuthorizer(store)})
  }

  const runSync=async(trigger:'manual'|'interval'|'online'='manual')=>{
    if(runningRef.current||!coordinatorRef.current)return
    runningRef.current=true;setSyncing(true);setError('')
    try{const result=await coordinatorRef.current.run(trigger);setSummary(result);setLastSyncAt(new Date().toISOString());setMessage(trigger==='manual'?'GitHub synchronisation completed.':'Automatic GitHub synchronisation completed.')}
    catch(cause){setError(cause instanceof Error?cause.message:'GitHub synchronisation failed. Local changes remain queued for retry.')}
    finally{runningRef.current=false;setSyncing(false)}
  }

  useEffect(()=>{
    if(!hub||!identity||!syncSecret)return
    void refreshCoordinator().then(async()=>{
      const last=await getActiveProjectFlowStore().getSyncMetadata<string>('sync:last-successful-at-utc')
      if(last)setLastSyncAt(last)
      await runSync('online')
    }).catch(cause=>setError(cause instanceof Error?cause.message:'Unable to configure GitHub sync.'))
  },[hub,identity,syncSecret,actorId,activeRole])

  useEffect(()=>{
    if(!hub||!identity)return
    const timer=window.setInterval(()=>{if(navigator.onLine)void runSync('interval')},120000)
    const online=()=>{void runSync('online')}
    window.addEventListener('online',online)
    return()=>{window.clearInterval(timer);window.removeEventListener('online',online)}
  },[hub,identity,syncSecret,actorId,activeRole])

  const configure=async()=>{
    setBusy(true);setError('');setMessage('')
    try{
      if(!hubId.trim())throw new Error('Enter the shared ProjectFlow demo hub ID.')
      if(githubToken.trim().length<20)throw new Error('Enter a fine-grained GitHub token with repository Contents read/write access.')
      if(syncSecret.length<24||deviceKeySecret.length<24)throw new Error('The shared sync secret and local device-key secret must each contain at least 24 characters.')
      const selectedHub=await GitHubDemoProjectFlowSyncHub.connect({owner:OWNER,repository:REPOSITORY,branch:DATA_BRANCH,hubId:hubId.trim(),token:githubToken.trim()})
      const store=getActiveProjectFlowStore()
      const keyId=await deriveProjectFlowHubEncryptionKeyId(hubId.trim(),syncSecret)
      const previous=await store.getSyncMetadata<string>('sync:encryption-key-id')
      if(previous&&previous!==keyId)throw new Error('This local database is already enrolled with a different sync key. Use a new hub ID for a separate demo.')
      const currentIdentity=await keyManager.getOrCreateIdentity(store,hubId.trim(),deviceName,deviceKeySecret)
      setHub(selectedHub);setIdentity(currentIdentity)
      if(rememberBrowser){await saveGitHubDemoBrowserConfig({hubId:hubId.trim(),deviceName:currentIdentity.deviceName,githubToken:githubToken.trim(),syncSecret,deviceKeySecret})}
      else{await clearGitHubDemoBrowserConfig()}
      await store.configureSyncIdentity({hubId:await selectedHub.getHubId(),deviceId:currentIdentity.deviceId,actorId,actorRole:activeRole,deviceName:currentIdentity.deviceName})
      setMessage('GitHub demo hub connected. Import the other test device invitation before exchanging project changes.')
    }catch(cause){setError(cause instanceof Error?cause.message:'Unable to connect to the GitHub demo hub.')}
    finally{setBusy(false)}
  }

  const exportInvitation=()=>{
    if(!identity)return
    downloadJson('projectflow-device-'+identity.deviceId+'.json',exportProjectFlowDeviceInvitation(identity,hubId.trim()))
    setMessage('Public device invitation downloaded. It contains no private key or sync secret.')
  }
  const importInvitation=async(file?:File)=>{
    if(!file||!hub)return
    setBusy(true);setError('')
    try{await trustProjectFlowDevice(JSON.parse(await file.text()) as unknown,await hub.getHubId(),getActiveProjectFlowStore());setMessage('Device signing key trusted. Run Sync now to exchange events.');await refreshCoordinator()}
    catch(cause){setError(cause instanceof Error?cause.message:'Unable to trust the device invitation.')}
    finally{setBusy(false)}
  }

  return <section className="studio-panel sqlite-sync-management pf-github-sync">
    <div className="studio-panel-heading pf-github-sync-heading">
      <div>
        <span className="panel-kicker">DEMO CLOUD EXCHANGE · SQLITE SYNC</span>
        <h2><Cloud size={19}/> GitHub demo synchronisation</h2>
        <p>Connect this browser to the shared demo hub, then enrol your second device.</p>
      </div>
      <span className={hub?'status-chip approved':'status-chip'}>{hub?'Hub connected':'Setup required'}</span>
    </div>

    {!hub&&!restoring&&<div className="pf-sync-setup-layout">
      <div className="pf-sync-intro">
        <div className="pf-sync-step">01 · CONNECT THIS DEVICE</div>
        <h3>Set up the GitHub demo hub</h3>
        <p>Each browser keeps its own SQLite database. ProjectFlow exchanges encrypted, signed change packages through the dedicated <strong>{OWNER}/{REPOSITORY}</strong> repository branch <strong>{DATA_BRANCH}</strong>. This is a demo transport, not a central hosted SQLite database.</p>
      </div>

      <div className="pf-sync-form-grid">
        <label className="pf-sync-field">
          <span>Demo hub ID <small>Same on every device</small></span>
          <input value={hubId} onChange={event=>setHubId(event.target.value)} placeholder="projectflow-demo"/>
        </label>
        <label className="pf-sync-field">
          <span>Device name <small>Identify this browser</small></span>
          <input value={deviceName} onChange={event=>setDeviceName(event.target.value)} placeholder="e.g. Jai - Desktop"/>
        </label>
        <label className="pf-sync-field pf-sync-field-full">
          <span>GitHub fine-grained token <small>Repository Contents: Read and write</small></span>
          <input type="password" autoComplete="off" value={githubToken} onChange={event=>setGithubToken(event.target.value)} placeholder="Paste the token generated in GitHub"/>
          <small className="pf-sync-help">Create it in GitHub: <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Settings → Developer settings → Fine-grained tokens → Generate new token</a>. Select only <strong>{OWNER}/{REPOSITORY}</strong>, then grant <strong>Contents: Read and write</strong>.</small>
        </label>
        <label className="pf-sync-field">
          <span>Shared sync secret <small>Same on every device · 24+ characters</small></span>
          <input type="password" autoComplete="new-password" value={syncSecret} onChange={event=>setSyncSecret(event.target.value)} placeholder="Create your own long random secret"/>
        </label>
        <label className="pf-sync-field">
          <span>Local device-key unlock secret <small>Unique to this device · 24+ characters</small></span>
          <input type="password" autoComplete="new-password" value={deviceKeySecret} onChange={event=>setDeviceKeySecret(event.target.value)} placeholder="Create a different secret for this device"/>
        </label>
      </div>

      <label className="pf-sync-field pf-sync-remember"><span><input type="checkbox" checked={rememberBrowser} onChange={event=>setRememberBrowser(event.target.checked)}/> Remember this browser</span><small>Credentials are encrypted in this browser profile. They are not uploaded to GitHub.</small></label>
      <div className="pf-sync-actions-row">
        <button type="button" className="primary-button" disabled={busy||!actorId} onClick={()=>void configure()}><ShieldCheck size={15}/> {busy?'Connecting…':'Connect GitHub demo hub'}</button>
        <span>{rememberBrowser?'This browser will restore its connection automatically. The second device must be enrolled separately.':'Credentials will not be retained after this session.'}</span>
      </div>
    </div>}

    {restoring&&!hub&&<div className="database-gate-message">Checking for this browser’s saved GitHub demo connection…</div>}
    {hub&&identity&&<div className="sqlite-sync-connected pf-sync-connected">
      <div className="sqlite-sync-device"><ShieldCheck size={18}/><div><strong>{identity.deviceName}</strong><small>{identity.deviceId}</small></div><span className="status-chip approved">Trusted locally</span></div>
      <div className="sqlite-sync-actions">
        <button type="button" className="secondary-button" onClick={exportInvitation}><Download size={14}/> Export device invitation</button>
        <label className="secondary-button sqlite-sync-import"><Upload size={14}/> Trust another device<input type="file" accept=".json,application/json" disabled={busy} onChange={event=>void importInvitation(event.target.files?.[0])}/></label>
        <button type="button" className="primary-button" disabled={syncing||busy} onClick={()=>void runSync('manual')}><RefreshCw size={14}/> {syncing?'Synchronising…':'Sync now'}</button>
      </div>
      <button type="button" className="secondary-button" disabled={busy||syncing} onClick={()=>void (async()=>{await clearGitHubDemoBrowserConfig();setHub(null);setIdentity(null);setGithubToken('');setSyncSecret('');setDeviceKeySecret('');setMessage('Saved browser connection cleared. This browser can now be enrolled again.');coordinatorRef.current=null})()}>Forget this browser connection</button>
      <div className="sqlite-sync-metrics">
        <div><strong>{summary.pendingOutgoingPackages}</strong><span>Pending outgoing events</span></div><div><strong>{summary.incomingPackagesDiscovered}</strong><span>Incoming packages found</span></div><div><strong>{summary.eventsApplied}</strong><span>Events applied</span></div><div><strong>{summary.conflictsCreated}</strong><span>Conflicts created</span></div>
      </div>
      <small>Active role: {activeRole} · Automatic polling every 2 minutes while this page is open.</small>
      {lastSyncAt&&<small>Last successful sync: {new Date(lastSyncAt).toLocaleString()}</small>}
    </div>}

    {message&&<div className="database-gate-message success">{message}</div>}
    {error&&<div className="database-gate-error">{error}</div>}
    <div className="pf-sync-security">
      <div className="pf-sync-security-icon"><ShieldCheck size={17}/></div>
      <div><strong>Demo-only security boundary</strong><p>GitHub stores encrypted, signed delta packages and acknowledgements, not a live SQLite file. The repository is public, so filenames and commit metadata are visible. Use sample data only. Never enter real project, corporate, customer or personal information. Use a dedicated, narrowly scoped token and revoke it when the demo is finished.</p></div>
    </div>
  </section>
}