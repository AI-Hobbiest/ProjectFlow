import { useState } from 'react'
import { Database, FilePlus2, FolderOpen, ShieldCheck } from 'lucide-react'
import { BrowserSqliteProjectFlowStore, createProjectFlowSqliteFile, pickExistingProjectFlowSqliteFile } from '../data/browserSqliteProjectFlowStore'
import { setActiveProjectFlowStore } from '../data/projectFlowRuntime'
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

      // The old public directory is read only as a one-time migration source.
      // Login itself is now SQLite-only and does not request this file.
      const users = await store.users.list()
      const usersMissingLocalCredentials = await Promise.all(users.map(async user => ({
        user,
        credential: await store!.getLocalCredentialByUserId(user.id),
      })))
      if (usersMissingLocalCredentials.some(item => !item.credential)) {
        try {
          const legacyUrl = new URL('data/projectflow-accounts.json', document.baseURI)
          const response = await fetch(legacyUrl, { cache: 'no-store' })
          if (response.ok) {
            const report = await importLegacyProjectFlowAccounts(await response.json(), store)
            if (report.importedCredentials || report.userProfilesCreated) {
              setMessage('SQLite is ready. Imported ' + report.importedCredentials + ' local credentials from the legacy account directory. ' + report.userProfilesCreated + ' user profiles were created.')
            }
          }
        } catch (cause) {
          setError('SQLite opened, but some users do not yet have a local credential. An administrator must enrol those users on this device. ' + (cause instanceof Error ? cause.message : ''))
        }
      }

      setActiveProjectFlowStore(store)
      setDatabaseName(handle.name)
      onReady()
    } catch (cause) {
      if (store) { try { await store.close() } catch { /* preserve the original migration error */ } }
      setError(cause instanceof Error ? cause.message : 'Unable to open the selected SQLite database.')
      setBusy(false)
    }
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
      <div className="database-gate-actions">
        <button type="button" className="primary-button" disabled={busy} onClick={() => void openExisting()}><FolderOpen size={16}/> Open existing SQLite</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void createNew()}><FilePlus2 size={16}/> Create new SQLite</button>
      </div>
      {busy && <div className="database-gate-message"><span className="database-gate-spinner"/>{message || 'Preparing SQLite…'}</div>}
      {!busy && message && <div className="database-gate-message success"><ShieldCheck size={15}/>{message}</div>}
      {error && <div className="database-gate-error">{error}</div>}
      <div className="database-gate-note">
        <strong>Data safety</strong>
        <span>The database stays in your chosen local file. It is never opened directly from OneDrive or SharePoint. Synchronisation uses separate encrypted packages.</span>
        <span>On first use, existing Dexie data is copied into SQLite without deleting the original. The legacy account file is used only for one-time credential migration; sign-in reads SQLite.</span>
      </div>
      {databaseName && <small>Active database: {databaseName}</small>}
    </section>
  </main>
}
