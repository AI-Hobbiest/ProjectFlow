import { stdin, stdout } from 'node:process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { openProjectFlowNodeRuntime } from './runtime/projectFlowRuntime'
import { SqliteLocalCredentialStore } from './auth/sqliteLocalCredentialStore'
import { startLocalApiServer } from './api/localApi'
import { importMissingLegacyProjectFlowAccounts, validateLegacyProjectFlowAccounts } from '../src/data/importLegacyProjectFlowAccounts'
import type { NodeProjectFlowSyncConfig } from './sync/nodeProjectFlowSyncService'

function defaultProjectFlowHome(): string {
  return process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'ProjectFlow')
    : join(homedir(), '.local', 'share', 'ProjectFlow')
}

function promptSecret(label: string): Promise<string> {
  return new Promise((resolveSecret, rejectSecret) => {
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
      rejectSecret(new Error('Sync secrets must be entered in an interactive terminal or supplied through environment variables.'))
      return
    }
    stdout.write(label)
    let value = ''
    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.removeListener('data', onData)
          stdout.write('\n')
          rejectSecret(new Error('Local startup cancelled.'))
          return
        }
        if (character === '\r' || character === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.removeListener('data', onData)
          stdout.write('\n')
          resolveSecret(value)
          return
        }
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1)
        else if (character >= ' ') value += character
      }
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

async function main(): Promise<void> {
  const home = resolve(process.env.PROJECTFLOW_HOME || defaultProjectFlowHome())
  const dataDirectory = join(home, 'data')
  const staticDirectory = resolve(process.cwd(), 'dist')
  const staticInfo = await stat(staticDirectory).catch(() => undefined)
  if (!staticInfo?.isDirectory()) {
    throw new Error('The ProjectFlow web build is missing. Run "npm run build" before starting the local runtime.')
  }

  stdout.write('\nProjectFlow local runtime\n')
  stdout.write('Private data folder: ' + dataDirectory + '\n')
  stdout.write('The active SQLite file is kept outside OneDrive / SharePoint.\n')

  const runtime = await openProjectFlowNodeRuntime(join(dataDirectory, 'projectflow.sqlite'))
  const credentialStore = await SqliteLocalCredentialStore.open({
    databasePath: join(dataDirectory, 'security.sqlite'),
  })
  let api: Awaited<ReturnType<typeof startLocalApiServer>> | undefined

  try {
    // Recover the already-established ProjectFlow Owner from the same
    // account directory used by GitHub Pages. This is an idempotent recovery:
    // existing SQLite credentials are never overwritten, and no new Owner
    // identity is created when a different Owner is already present.
    const bundledAccountsPath = join(staticDirectory, 'data', 'projectflow-accounts.json')
    const bundledAccountsBytes = await readFile(bundledAccountsPath).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    })
    if (bundledAccountsBytes) {
      const directory = validateLegacyProjectFlowAccounts(JSON.parse(bundledAccountsBytes.toString('utf8')) as unknown)
      const beforeUsers = await runtime.store.users.list()
      const beforeAdmins = beforeUsers.filter(user =>
        (user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes('Administrator'),
      )
      const directoryAdmins = directory.accounts.filter(account =>
        (account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : [])).includes('Administrator'),
      )
      const ownerMatches = directoryAdmins.length === 1 && (
        beforeAdmins.length === 0
        || (beforeAdmins.length === 1 && beforeAdmins[0].id === directoryAdmins[0].userId)
      )
      if (ownerMatches) {
        const report = await importMissingLegacyProjectFlowAccounts(directory, runtime.store)
        if (report.importedCredentials > 0) {
          stdout.write('Recovered the existing ProjectFlow account into local SQLite without changing stored passwords.\\n')
        }
      }
    }

    // The workspace SQLite remains the source of truth. The legacy security
    // database is consulted only when an account has no workspace credential.
    const workspaceUsers = await runtime.store.users.list()
    const administratorUsers = workspaceUsers.filter(user =>
      (user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes('Administrator'),
    )
    if (administratorUsers.length !== 1) {
      throw new Error('The local ProjectFlow database must contain exactly one active Owner account.')
    }
    const legacyOwner = await credentialStore.getOwnerIdentity()
    const ownerUserId = administratorUsers[0].id
    if (legacyOwner && legacyOwner.userId !== ownerUserId) {
      throw new Error('The local Owner identity does not match the SharePoint SQLite workspace. No data was changed.')
    }

    const localDeviceUserId = await credentialStore.getLocalDeviceUserId() ?? ownerUserId
    const localDeviceUser = await runtime.store.users.getById(localDeviceUserId)
    const [workspaceCredential, legacyDeviceCredential] = await Promise.all([
      runtime.store.getLocalCredentialByUserId(localDeviceUserId),
      credentialStore.getByUserId(localDeviceUserId),
    ])
    if (!localDeviceUser || localDeviceUser.status !== 'Active' || (!workspaceCredential && !legacyDeviceCredential)) {
      throw new Error('The local installation account is missing, inactive, or has no credential in the workspace SQLite database.')
    }

    const savedConfig = await runtime.store.getSyncMetadata<{
      hubId:string; hubFolderPath:string; deviceName:string
    }>('sync:local-config')
    if (savedConfig) {
      let sharedSecret = process.env.PROJECTFLOW_SYNC_SECRET ?? ''
      let deviceKeySecret = process.env.PROJECTFLOW_DEVICE_KEY_SECRET ?? ''
      if (stdin.isTTY) {
        if (!sharedSecret) sharedSecret = await promptSecret('Shared ProjectFlow sync secret (hidden): ')
        if (!deviceKeySecret) deviceKeySecret = await promptSecret('This device-key unlock secret (hidden): ')
      }
      if (sharedSecret.length >= 24 && deviceKeySecret.length >= 24) {
        const config: NodeProjectFlowSyncConfig = {
          ...savedConfig,
          sharedSecret,
          deviceKeySecret,
          actorId: localDeviceUserId,
          actorRole: (localDeviceUser.workspaceRole ?? 'Viewer') as NodeProjectFlowSyncConfig['actorRole'],
          onError: error => stdout.write('[ProjectFlow sync error] ' + error.message + '\n'),
          onCycle: result => stdout.write('[ProjectFlow sync] sent ' + result.outgoingPackagesPublished
            + ', applied ' + result.eventsApplied + ', conflicts ' + result.conflictsCreated + '\n'),
        }
        await runtime.configureSync(config)
        sharedSecret = ''
        deviceKeySecret = ''
      } else {
        stdout.write('Sync is not unlocked for this run. Local workspace will open without automatic cross-device exchange; use a secure interactive terminal or environment variables to unlock it.\n')
      }
    }

    const port = Number(process.env.PROJECTFLOW_PORT || 4173)
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
      throw new Error('PROJECTFLOW_PORT must be a valid TCP port between 1024 and 65535.')
    }
    api = await startLocalApiServer({
      dataStore: runtime.store,
      credentialStore,
      lockPath: join(home, 'runtime.lock'),
      staticDirectory,
      syncService: runtime.sync,
      port,
    })

    stdout.write('\nProjectFlow is ready.\n')
    stdout.write('Open this address in any browser on this PC: ' + api.origin + '\n')
    stdout.write('All browsers connect to the same local SQLite database.\n')
    stdout.write('The local service owns the two-minute sync schedule while this process is running.\n')
    stdout.write('Press Ctrl+C in this window to stop the local runtime.\n')

    await new Promise<void>(resolveStop => {
      const stop = () => resolveStop()
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
  } finally {
    if (api) await api.close().catch(() => undefined)
    await credentialStore.close().catch(() => undefined)
    await runtime.close().catch(() => undefined)
  }
}

void main().catch(error => {
  stdout.write('\nProjectFlow local runtime could not start: '
    + (error instanceof Error ? error.message : 'Unknown error') + '\n')
  process.exitCode = 1
})
