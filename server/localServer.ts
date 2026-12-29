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
    // Restore the single established Owner from the bundled legacy directory
    // when this installation's business SQLite is missing the original record.
    // Existing profiles and password hashes are preserved by the recovery importer.
    const bundledAccountsPath = join(staticDirectory, 'data', 'projectflow-accounts.json')
    const bundledAccountsBytes = await readFile(bundledAccountsPath).catch(error => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    })
    const legacyOwnerIdentity = await credentialStore.getOwnerIdentity()
    if (bundledAccountsBytes) {
      const accountDirectory = validateLegacyProjectFlowAccounts(JSON.parse(bundledAccountsBytes.toString('utf8')) as unknown)
      const beforeUsers = await runtime.store.users.list()
      const beforeAdmins = beforeUsers.filter(user =>
        (user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes('Administrator'),
      )
      const directoryAdmins = accountDirectory.accounts.filter(account =>
        (account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : [])).includes('Administrator'),
      )
      const directoryOwner = directoryAdmins.length === 1 ? directoryAdmins[0] : undefined
      const ownerMatches = Boolean(directoryOwner)
        && (!legacyOwnerIdentity || legacyOwnerIdentity.userId === directoryOwner!.userId)
        && (beforeAdmins.length === 0
          || (beforeAdmins.length === 1 && beforeAdmins[0].id === directoryOwner!.userId))
      if (ownerMatches && directoryOwner) {
        const legacyOwnerCredential = await credentialStore.getByUserId(directoryOwner.userId)
        // When an older local security.sqlite already has the Owner password,
        // move that exact digest into the workspace SQLite rather than replacing
        // it with the published fallback digest.
        const recoveryDirectory = legacyOwnerCredential
          ? {
              ...accountDirectory,
              iterations: legacyOwnerCredential.iterations,
              accounts: accountDirectory.accounts.map(account => account.userId === directoryOwner.userId
                ? {
                    ...account,
                    username: legacyOwnerCredential.username,
                    salt: legacyOwnerCredential.saltHex,
                    passwordHash: legacyOwnerCredential.passwordHashHex,
                  }
                : account),
            }
          : accountDirectory
        const report = await importMissingLegacyProjectFlowAccounts(recoveryDirectory, runtime.store)
        if (report.importedCredentials > 0) {
          stdout.write('Recovered the existing ProjectFlow Owner account into local SQLite without replacing stored passwords.\n')
        }
      }
    }

    const workspaceUsers = await runtime.store.users.list()
    const administratorUsers = workspaceUsers.filter(user =>
      (user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes('Administrator'),
    )
    if (administratorUsers.length !== 1 || administratorUsers[0].status !== 'Active') {
      throw new Error('The local ProjectFlow SQLite workspace must contain exactly one active Administrator Owner. No data was changed.')
    }
    const ownerUserId = administratorUsers[0].id
    if (legacyOwnerIdentity && legacyOwnerIdentity.userId !== ownerUserId) {
      throw new Error('The local Owner identity does not match the workspace SQLite account. No data was changed.')
    }
    const [workspaceOwnerCredential, legacyOwnerCredential] = await Promise.all([
      runtime.store.getLocalCredentialByUserId(ownerUserId),
      credentialStore.getByUserId(ownerUserId),
    ])
    if (!workspaceOwnerCredential && !legacyOwnerCredential) {
      throw new Error('The existing ProjectFlow Owner has no local SQLite credential. The workspace was left unchanged.')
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
          actorId: ownerUserId,
          actorRole: 'Administrator',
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
      projectFlowDataDirectory: dataDirectory,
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
