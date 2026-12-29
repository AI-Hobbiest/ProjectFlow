import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, FileArchive, FileCheck2, RefreshCw, ShieldCheck, Upload, UploadCloud } from 'lucide-react'
import { isLocalProjectFlowRuntime, localProjectFlowRequest } from '../data/localApiProjectFlowStore'

type InstalledStatus = {
  product: string
  version: string
  platform: string
  supportsInAppUpdates: boolean
}
type PatchStage = {
  token: string
  patchId: string
  fromVersion: string
  toVersion: string
  platform: string
  fileCount: number
  expandedBytes: number
  expiresAtUtc: string
  files: string[]
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(2) + ' MB'
}

export default function PatchManagement() {
  const [installed, setInstalled] = useState<InstalledStatus | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [stage, setStage] = useState<PatchStage | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [applied, setApplied] = useState(false)

  const loadStatus = async () => {
    try {
      const value = await localProjectFlowRequest<InstalledStatus>('/api/v1/updates/status')
      setInstalled(value)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to read the local application version.')
    }
  }

  useEffect(() => { void loadStatus() }, [])

  const chooseFile = (file?: File) => {
    setSelectedFile(file ?? null)
    setStage(null)
    setError('')
    setMessage('')
    setApplied(false)
  }

  const validatePatch = async () => {
    if (!selectedFile) {
      setError('Choose a ProjectFlow patch ZIP first.')
      return
    }
    if (!selectedFile.name.toLowerCase().endsWith('.zip')) {
      setError('The selected file must be a .zip patch.')
      return
    }
    if (selectedFile.size > 30 * 1024 * 1024) {
      setError('The patch ZIP must be 30 MB or smaller.')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    setStage(null)
    try {
      const result = await localProjectFlowRequest<PatchStage>('/api/v1/updates/stage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: selectedFile,
      })
      setStage(result)
      setMessage('Patch validated. No application files have been changed.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Patch validation failed.')
    } finally {
      setBusy(false)
    }
  }

  const applyPatch = async () => {
    if (!stage || busy || applied) return
    const confirmed = window.confirm(
      'Apply ProjectFlow ' + stage.toVersion + ' now? ProjectFlow will create rollback copies of changed application files, apply the patch, and then stop. Your SQLite data, Owner identity, credentials and bundled runtime are preserved. Reopen ProjectFlow using your usual shortcut after the update.'
    )
    if (!confirmed) return
    setBusy(true)
    setError('')
    setMessage('Applying the validated patch. ProjectFlow will stop after the update.')
    try {
      await localProjectFlowRequest<{ applied: boolean; version: string; restartRequired: boolean }>(
        '/api/v1/updates/apply',
        { method: 'POST', body: JSON.stringify({ token: stage.token }) },
      )
      setApplied(true)
      setMessage(
        'Update to ProjectFlow ' + stage.toVersion
        + ' was applied. ProjectFlow is stopping now. Reopen it using your usual ProjectFlow shortcut; no patch command is needed.'
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The patch could not be applied.')
      setMessage('')
    } finally {
      setBusy(false)
    }
  }

  if (!isLocalProjectFlowRuntime()) {
    return <section className="studio-panel"><div className="studio-panel-heading"><div><span className="panel-kicker">APPLICATION MAINTENANCE</span><h2>Application updates</h2><p>In-app patch management is available from the local portable installation only.</p></div></div></section>
  }

  return <div className="patch-management">
    <div className="welcome-row">
      <div>
        <div className="eyebrow"><span className="eyebrow-dot"/> OWNER CONTROL · LOCAL INSTALLATION</div>
        <h1>Application updates</h1>
        <p className="page-subtitle">Upload and install a signed-off ProjectFlow delta patch without command-line steps.</p>
      </div>
      <button type="button" className="secondary-button" onClick={() => void loadStatus()} disabled={busy}><RefreshCw size={15}/> Refresh version</button>
    </div>

    <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading">
        <div>
          <span className="panel-kicker">INSTALLED BUILD</span>
          <h2>{installed ? 'ProjectFlow ' + installed.version : 'Reading installation details…'}</h2>
          <p>{installed ? 'Platform: ' + installed.platform : 'The local application version is being checked.'}</p>
        </div>
        <div className="role-summary">
          <ShieldCheck size={22}/>
          <span>Owner-only update access</span>
        </div>
      </div>
      <div className="profile-summary" style={{ marginTop: 16 }}>
        <div><span>INSTALLED VERSION</span><strong>{installed?.version ?? '—'}</strong></div>
        <div><span>PLATFORM</span><strong>{installed?.platform ?? '—'}</strong></div>
        <div><span>UPDATE MODE</span><strong>Delta patch</strong></div>
        <div><span>USER DATA</span><strong>Preserved</strong></div>
      </div>
    </section>

    <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading">
        <div>
          <span className="panel-kicker">STEP 1 · SELECT PATCH</span>
          <h2>Browse for a patch ZIP</h2>
          <p>Select the platform-specific ProjectFlow delta patch ZIP. Maximum upload size: 30 MB.</p>
        </div>
        <FileArchive size={23}/>
      </div>
      <label className="field full" style={{ display: 'block', marginTop: 18 }}>
        <span>ProjectFlow patch file</span>
        <input
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          disabled={busy || applied}
          onChange={event => chooseFile(event.target.files?.[0])}
          style={{ width: '100%', padding: 12, border: '1px dashed var(--line, #cbd5e1)', borderRadius: 10 }}
        />
      </label>
      {selectedFile && <div className="profile-summary" style={{ marginTop: 12 }}>
        <div><span>SELECTED FILE</span><strong>{selectedFile.name}</strong></div>
        <div><span>FILE SIZE</span><strong>{formatBytes(selectedFile.size)}</strong></div>
      </div>}
      <div className="modal-actions" style={{ justifyContent: 'flex-start', marginTop: 16 }}>
        <button type="button" className="primary-button" onClick={() => void validatePatch()} disabled={!selectedFile || busy || applied}>
          {busy && !stage ? <RefreshCw size={15}/> : <UploadCloud size={15}/>} Validate patch
        </button>
        <button type="button" className="secondary-button" onClick={() => chooseFile(undefined)} disabled={busy || applied}>Clear selection</button>
      </div>
    </section>

    {stage && <section className="studio-panel" style={{ marginBottom: 16 }}>
      <div className="studio-panel-heading">
        <div>
          <span className="panel-kicker">STEP 2 · VALIDATION PASSED</span>
          <h2>Ready to install</h2>
          <p>The manifest, platform, version transition, file paths and SHA-256 payload checks have passed.</p>
        </div>
        <FileCheck2 size={25}/>
      </div>
      <div className="profile-summary" style={{ marginTop: 16 }}>
        <div><span>VERSION TRANSITION</span><strong>{stage.fromVersion} → {stage.toVersion}</strong></div>
        <div><span>PLATFORM</span><strong>{stage.platform}</strong></div>
        <div><span>FILES IN PATCH</span><strong>{stage.fileCount}</strong></div>
        <div><span>EXPANDED SIZE</span><strong>{formatBytes(stage.expandedBytes)}</strong></div>
      </div>
      <details style={{ marginTop: 14 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Review patch file list</summary>
        <ul style={{ marginTop: 10, paddingLeft: 22 }}>
          {stage.files.map((item, index) => <li key={index} style={{ overflowWrap: 'anywhere' }}>{item}</li>)}
          {stage.fileCount > stage.files.length && <li>…and {stage.fileCount - stage.files.length} more files</li>}
        </ul>
      </details>
      <div className="inline-success" style={{ marginTop: 14 }}><CheckCircle2 size={16}/> Validation succeeded. Your workspace database and Owner data are outside the patch scope.</div>
      <div className="modal-actions" style={{ justifyContent: 'flex-start', marginTop: 16 }}>
        <button type="button" className="primary-button" onClick={() => void applyPatch()} disabled={busy || applied}>
          <Upload size={15}/> Apply update & stop ProjectFlow
        </button>
        <span className="page-subtitle">You can relaunch with the usual ProjectFlow shortcut.</span>
      </div>
    </section>}

    {error && <div className="inline-error" role="alert"><AlertCircle size={16}/> {error}</div>}
    {message && !error && <div className="inline-success" role="status"><CheckCircle2 size={16}/> {message}</div>}

    <section className="studio-panel" style={{ marginTop: 16 }}>
      <div className="studio-panel-heading">
        <div>
          <span className="panel-kicker">SAFETY & RECOVERY</span>
          <h2>What the updater protects</h2>
          <p>ProjectFlow applies only the files listed in the patch manifest.</p>
        </div>
        <ShieldCheck size={23}/>
      </div>
      <ul style={{ marginTop: 8, paddingLeft: 22 }}>
        <li>Creates rollback copies before replacing application files.</li>
        <li>Checks the exact installed version and target platform.</li>
        <li>Verifies every payload file against its SHA-256 manifest value.</li>
        <li>Rejects paths that could modify SQLite data, Owner identity, credentials or the bundled Node.js runtime.</li>
        <li>Stops ProjectFlow after a successful update. Reopen it using the normal ProjectFlow shortcut.</li>
      </ul>
    </section>
  </div>
}
