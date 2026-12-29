import { useEffect, useState } from 'react'
import { AlertTriangle, Command, LoaderCircle } from 'lucide-react'
import {
  BrowserSqliteProjectFlowStore,
  openOrCreateProjectFlowBrowserSqliteFile,
} from '../data/browserSqliteProjectFlowStore'
import type { ProjectFlowBrowserFileHandle } from '../data/browserSqliteProjectFlowStore'
import { setActiveProjectFlowStore } from '../data/projectFlowRuntime'
import { initialiseLocalProjectFlowRuntime, LocalApiProjectFlowStore } from '../data/localApiProjectFlowStore'
import { dexieProjectFlowStore } from '../data/dexieProjectFlowStore'
import { createProjectFlowBackup, validateProjectFlowBackup } from '../data/projectFlowBackup'
import { PROJECTFLOW_COLLECTIONS } from '../data/storageContracts'
import { importMissingLegacyProjectFlowAccounts } from '../data/importLegacyProjectFlowAccounts'

interface Props {
  onReady: () => void
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0)

const workspaceMessageListeners = new Set<(value: string) => void>()
let browserWorkspaceInitialisation: Promise<void> | undefined

function publishWorkspaceMessage(value: string): void {
  for (const listener of workspaceMessageListeners) listener(value)
}

function initialiseBrowserWorkspaceOnce(): Promise<void> {
  if (!browserWorkspaceInitialisation) {
    browserWorkspaceInitialisation = (async () => {
      const handle = await openOrCreateProjectFlowBrowserSqliteFile()
      await prepareBrowserWorkspace(handle, publishWorkspaceMessage)
    })().catch(error => {
      browserWorkspaceInitialisation = undefined
      throw error
    })
  }
  return browserWorkspaceInitialisation
}

async function prepareBrowserWorkspace(handle: ProjectFlowBrowserFileHandle, setMessage: (value: string) => void) {
  setMessage('Opening your workspace…')
  const store = await BrowserSqliteProjectFlowStore.open(handle)
  try {
    const targetCounts = await store.getRecordCounts()
    if (total(targetCounts) === 0) {
      setMessage('Checking for existing ProjectFlow data…')
      const sourceBackup = await createProjectFlowBackup(dexieProjectFlowStore)
      const sourceCounts = sourceBackup.recordCounts
      if (total(sourceCounts) > 0) {
        setMessage('Moving your existing workspace data safely…')
        const validated = await validateProjectFlowBackup(sourceBackup)
        await store.transaction(PROJECTFLOW_COLLECTIONS, async () => {
          for (const collection of PROJECTFLOW_COLLECTIONS) {
            await store[collection].insertMany(validated.data[collection] as never[])
          }
        })
        const importedCounts = await store.getRecordCounts()
        for (const collection of PROJECTFLOW_COLLECTIONS) {
          if (importedCounts[collection] !== sourceCounts[collection]) {
            throw new Error('A data migration count did not match for ' + collection + '.')
          }
        }
        const integrity = await store.verifyIntegrity()
        if (integrity.length !== 1 || integrity[0] !== 'ok') {
          throw new Error('The workspace integrity check did not pass after migration.')
        }
      }
    }

    if (window.location.hostname.endsWith('github.io')) {
      // Reconcile the published legacy account directory on every startup.
      // The recovery importer only fills missing profiles/credentials and never
      // overwrites a credential already present in this browser's SQLite file.
      setMessage('Checking your existing ProjectFlow account…')
      const accountUrl = new URL(`${import.meta.env.BASE_URL}data/projectflow-accounts.json`, window.location.href)
      const response = await fetch(accountUrl, { cache: 'no-cache' })
      if (response.ok) {
        await importMissingLegacyProjectFlowAccounts(await response.json() as unknown, store)
      } else {
        const users = await store.users.list()
        const credentials = await Promise.all(users.map(user => store.getLocalCredentialByUserId(user.id)))
        if (!credentials.some(Boolean)) throw new Error('The existing GitHub-hosted account could not be restored because the account directory is unavailable.')
      }
    }

    const readyUsers = await store.users.list()
    const readyCredentials = await Promise.all(readyUsers.map(user => store.getLocalCredentialByUserId(user.id)))
    if (!readyCredentials.some(Boolean)) {
      throw new Error('This workspace has not been provisioned for sign-in yet. Please contact your ProjectFlow administrator.')
    }

    setActiveProjectFlowStore(store)
    return store
  } catch (error) {
    await store.close().catch(() => undefined)
    throw error
  }
}

/**
 * GitHub Pages development bootstrap. SQLite is created in browser-private
 * persistent storage; no file picker, local file path or database terminology
 * is exposed to the user. The local desktop runtime has its own setup wizard.
 */
export default function DatabaseGate({ onReady }: Props) {
  const [message, setMessage] = useState('Preparing your workspace…')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    workspaceMessageListeners.add(setMessage)
    const initialise = async () => {
      try {
        setMessage('Connecting to your local ProjectFlow service…')
        const localRuntimeReady = await initialiseLocalProjectFlowRuntime()
        if (localRuntimeReady) {
          setActiveProjectFlowStore(new LocalApiProjectFlowStore())
          if (active) onReady()
          return
        }
        setMessage('Preparing your browser workspace…')
        await initialiseBrowserWorkspaceOnce()
        if (active) onReady()
      } catch (cause) {
        console.error('ProjectFlow workspace initialisation failed.', cause)
        if (active) {
          setError(cause instanceof Error ? cause.message : 'ProjectFlow could not prepare this workspace.')
        }
      }
    }
    void initialise()
    return () => {
      active = false
      workspaceMessageListeners.delete(setMessage)
    }
  }, [onReady])

  return <main className="database-gate theme-light">
    <section className="database-gate-card database-gate-welcome">
      <div className="database-gate-mark"><Command size={25}/></div>
      <span className="eyebrow">PROJECTFLOW · DELIVERY WORKSPACE</span>
      <h1>{error ? 'Workspace setup needs attention' : 'Preparing your workspace'}</h1>
      <p>{error
        ? 'ProjectFlow could not finish preparing this browser workspace. Your existing data has not been intentionally removed. Refresh the page to retry, or contact your ProjectFlow administrator.'
        : 'We are setting things up and loading your latest available workspace data. This may take a moment.'}</p>
      {!error && <div className="database-gate-progress" role="status" aria-live="polite">
        <span className="database-gate-spinner"><LoaderCircle size={20}/></span>
        <strong>{message}</strong>
        <div className="database-gate-progress-track"><span/></div>
        <small>Your workspace is being prepared securely on this browser.</small>
      </div>}
      {error && <div className="database-gate-error" role="alert"><AlertTriangle size={16}/><span>{error}</span></div>}
    </section>
  </main>
}
