import { useState } from 'react'
import { Database, FilePlus2, FolderOpen, ShieldCheck, Upload, UserPlus } from 'lucide-react'
import { BrowserSqliteProjectFlowStore, createProjectFlowSqliteFile, pickExistingProjectFlowSqliteFile } from '../data/browserSqliteProjectFlowStore'
import { setActiveProjectFlowStore } from '../data/projectFlowRuntime'
import type { WorkspaceUser } from '../domain/workspaceUser'
import { setLocalPassword } from '../auth/auth'
import { dexieProjectFlowStore } from '../data/dexieProjectFlowStore'
import { createProjectFlowBackup, validateProjectFlowBackup } from '../data/projectFlowBackup'
import { PROJECTFLOW_COLLECTIONS } from '../data/storageContracts'
import { importLegacyProjectFlowAccounts } from '../data/importLegacyProjectFlowAccounts'

interface Props {
  onReady: () => void
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0)

export default function DatabaseGate({ onReady }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [databaseName, setDatabaseName] = useState('')
  const [openedStore, setOpenedStore] = useState<BrowserSqliteProjectFlowStore | null>(null)
  const [setupMode, setSetupMode] = useState<'select' | 'import-accounts' | 'bootstrap-admin'>('select')
  const [bootstrapName, setBootstrapName] = useState('')
  const [bootstrapEmail, setBootstrapEmail] = useState('')
  const [bootstrapUsername, setBootstrapUsername] = useState('')
  const [bootstrapPassword, setBootstrapPassword] = useState('')

  const connect = async (handle: Awaited<ReturnType<typeof pickExistingProjectFlowSqliteFile>>) => {
    setBusy(true)
    setError('')
    setMessage('Opening and validating SQLite…')
    let store: BrowserSqliteProjectFlowStore | undefined
    try {
      store = await BrowserSqliteProjectFlowStore.open(handle)
      const targetCounts = await store.getRecordCounts()
      if (total(targetCounts) === 0) {
        // One-time in-browser migration from the existing Dexie v5 data.
        const sourceBackup = await createProjectFlowBackup(dexieProjectFlowStore)
        const sourceCounts = sourceBackup.recordCounts
        if (total(sourceCounts) > 0) {
          const validated = await validateProjectFlowBackup(sourceBackup)
          await store.transaction(PROJECTFLOW_COLLECTIONS, async () => {
            for (const collection of PROJECTFLOW_COLLECTIONS) {
              await store![collection].insertMany(validated.data[collection] as never[])
            }
          })
          const importedCounts = await store.getRecordCounts()
          for (const collection of PROJECTFLOW_COLLECTIONS) {
            if (importedCounts[collection] !== sourceCounts[collection]) {
              throw new Error('Dexie migration count mismatch for ' + collection + '. The selected SQLite database was not activated.')
            }
          }
          const integrity = await store.verifyIntegrity()
          if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error('SQLite integrity check failed after Dexie migration.')
          setMessage('Migrated existing browser data into SQLite. The original Dexie database remains untouched as a rollback source.')
        }
      }

      setActiveProjectFlowStore(store)
      setOpenedStore(store)
      setDatabaseName(handle.name)
      const users = await store.users.list()
      const localCredentials = await Promise.all(users.map(user => store!.getLocalCredentialByUserId(user.id)))
      if (localCredentials.some(Boolean)) {
        setMessage('SQLite is ready. Existing local credentials were verified; login will use this database.')
        onReady()
      } else if (users.length) {
        setMessage('SQLite data is ready. Import the old account directory once to migrate local credentials, or enrol an existing administrator on this device.')
        setSetupMode('import-accounts')
      } else {
        setMessage('SQLite is ready. Import the old account directory or create the first administrator for this new database.')
        setSetupMode('bootstrap-admin')
      }
      setBusy(false)
    } catch (cause) {
      if (store) { try { await store.close() } catch { /* preserve the original migration error */ } }
      setError(cause instanceof Error ? cause.message : 'Unable to open the selected SQLite database.')
      setBusy(false)
    }
  }

  const importLegacyFile = async (file?: File) => {
    if (!openedStore || !file) return
    setBusy(true); setError(''); setMessage('Validating and importing legacy accounts into SQLite…')
    try {
      const legacy = JSON.parse(await file.text()) as unknown
      const report = await importLegacyProjectFlowAccounts(legacy, openedStore)
      const users = await openedStore.users.list()
      const credentials = await Promise.all(users.map(user => openedStore!.getLocalCredentialByUserId(user.id)))
      if (!credentials.some(Boolean)) throw new Error('The account file imported, but no active local login was created.')
      setMessage('Imported ' + report.importedCredentials + ' local credentials. Existing credentials were preserved. JSON will not be used for subsequent login.')
      onReady()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to import the legacy account file.')
    } finally { setBusy(false) }
  }

  const createFirstAdministrator = async () => {
    if (!openedStore) return
    setError(''); setMessage('')
    if (!bootstrapName.trim() || !bootstrapEmail.includes('@') || !bootstrapUsername.trim() || bootstrapPassword.length < 12) {
      setError('Enter a name, valid email, username and password of at least 12 characters.')
      return
    }
    setBusy(true)
    try {
      const existingUsers = await openedStore.users.list()
      if (existingUsers.length) throw new Error('The database already contains user profiles. Import the legacy accounts or use an existing administrator enrolment; the first-admin bootstrap is only for an empty identity store.')
      const now = new Date().toISOString()
      const user: WorkspaceUser = {
        id: crypto.randomUUID(), displayName: bootstrapName.trim(), email: bootstrapEmail.trim().toLowerCase(),
        workspaceRole: 'Administrator', workspaceRoles: ['Administrator'], status: 'Active',
        createdAt: now, updatedAt: now,
      }
      await openedStore.users.insert(user)
      try { await setLocalPassword(user.id, bootstrapUsername.trim(), bootstrapPassword) }
      catch (cause) { await openedStore.users.remove(user.id); throw cause }
      setMessage('First administrator and local login created in SQLite.')
      onReady()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to create the first administrator.')
    } finally { setBusy(false) }
  }

  const openExisting = async () => {
    try {
      setBusy(true); setError(''); setMessage('')
      const handle = await pickExistingProjectFlowSqliteFile()
      await connect(handle)
    } catch (cause) {
      setBusy(false)
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : 'Unable to select a SQLite file.')
      }
    }
  }

  const createNew = async () => {
    try {
      setBusy(true); setError(''); setMessage('')
      const handle = await createProjectFlowSqliteFile()
      await connect(handle)
    } catch (cause) {
      setBusy(false)
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : 'Unable to create a SQLite file.')
      }
    }
  }

  return <main className="database-gate theme-light">
    <section className="database-gate-card">
      <div className="database-gate-mark"><Database size={25}/></div>
      <span className="eyebrow">PROJECTFLOW · SQLITE DATA REPOSITORY</span>
      <h1>Open your workspace database</h1>
      <p>ProjectFlow now uses a real SQLite file as its persistent data store. Select the database for this installation or create a new one.</p>
      {setupMode === 'select' && <div className="database-gate-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={() => void openExisting()}><FolderOpen size={16}/> Open existing SQLite</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void createNew()}><FilePlus2 size={16}/> Create new SQLite</button>
      </div>}
      {setupMode === 'import-accounts' && openedStore && <div className="database-gate-setup">
        <h2>Import legacy local credentials</h2>
        <p>Select the previously published <code>projectflow-accounts.json</code> file. It is read once and migrated into SQLite; ProjectFlow will not use it for login after this step.</p>
        <label className="database-gate-file"><Upload size={16}/> Choose legacy account file<input type="file" accept=".json,application/json" disabled={busy} onChange={event=>void importLegacyFile(event.target.files?.[0])}/></label>
        <a href="https://github.com/AI-Hobbiest/ProjectFlow/blob/main/public/data/projectflow-accounts.json?raw=1" target="_blank" rel="noreferrer">Download the legacy account file from the current production repository</a>
      </div>}
      {setupMode === 'bootstrap-admin' && openedStore && <div className="database-gate-setup">
        <h2>Create the first administrator</h2>
        <p>This option is available only when the SQLite identity store is empty.</p>
        <label>Full name<input value={bootstrapName} onChange={event=>setBootstrapName(event.target.value)} placeholder="Administrator name"/></label>
        <label>Email<input type="email" value={bootstrapEmail} onChange={event=>setBootstrapEmail(event.target.value)} placeholder="admin@example.com"/></label>
        <label>Username<input value={bootstrapUsername} onChange={event=>setBootstrapUsername(event.target.value)} placeholder="Local login username"/></label>
        <label>Password (12+ characters)<input type="password" value={bootstrapPassword} onChange={event=>setBootstrapPassword(event.target.value)} placeholder="Set a strong password"/></label>
        <button type="button" className="primary-button" disabled={busy} onClick={()=>void createFirstAdministrator()}><UserPlus size={16}/> Create administrator</button>
        <button type="button" className="text-button" onClick={()=>setSetupMode('select')}>Back</button>
      </div>}
      {busy && <div className="database-gate-message"><span className="database-gate-spinner"/>{message || 'Preparing SQLite…'}</div>}
      {!busy && message && <div className="database-gate-message success"><ShieldCheck size={15}/>{message}</div>}
      {error && <div className="database-gate-error">{error}</div>}
      <div className="database-gate-note">
        <strong>Data safety</strong>
        <span>The database stays in your chosen local file. It is never opened directly from OneDrive or SharePoint. Synchronisation uses separate encrypted packages.</span>
        <span>On first use, existing Dexie data is copied into SQLite without deleting the original. Legacy account JSON must be explicitly imported once; sign-in reads SQLite only. Password credentials remain local to this device.</span>
      </div>
      {databaseName && <small>Active database: {databaseName}</small>}
    </section>
  </main>
}
