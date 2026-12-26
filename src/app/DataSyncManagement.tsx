import { useState } from 'react'
import { Cloud, FolderOpen } from 'lucide-react'
import SyncManagement from './SyncManagement'
import GitHubDemoSyncManagement from './GitHubDemoSyncManagement'
import type { UserRole } from '../domain/accessControl'

/** Keeps the established local-folder sync and adds the GitHub-only demo path. */
export default function DataSyncManagement({actorId,activeRole}:{actorId:string;activeRole:UserRole}) {
  const [mode,setMode]=useState<'github'|'folder'>('github')
  return <div className="data-sync-management">
    <div className="sqlite-sync-actions" role="group" aria-label="Synchronisation transport">
      <button type="button" className={mode==='github'?'primary-button':'secondary-button'} onClick={()=>setMode('github')}><Cloud size={14}/> GitHub demo</button>
      <button type="button" className={mode==='folder'?'primary-button':'secondary-button'} onClick={()=>setMode('folder')}><FolderOpen size={14}/> OneDrive / SharePoint</button>
    </div>
    {mode==='github'?<GitHubDemoSyncManagement actorId={actorId} activeRole={activeRole}/>:<SyncManagement actorId={actorId} activeRole={activeRole}/>}
  </div>
}
