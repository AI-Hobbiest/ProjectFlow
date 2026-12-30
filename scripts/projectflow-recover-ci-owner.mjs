import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync,
  pbkdf2Sync, randomBytes, sign, verify,
} from 'node:crypto'
import {
  access, copyFile, cp, mkdir, readFile, rename, rm, writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import initSqlJs from 'sql.js'
import { stdin, stdout } from 'node:process'

const BUSINESS_APPLICATION_ID = 0x50464c57
const CREDENTIAL_APPLICATION_ID = 0x50464352
const PASSWORD_ITERATIONS = 600_000
const CI_USERNAME = 'ci-owner'
const CI_DISPLAY_NAME = 'CI Owner'
const CI_EMAIL = 'ci@example.invalid'

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}
function fail(message) { throw new Error(message) }
function queryRows(database, sql, params = []) {
  return database.exec(sql, params)[0]?.values ?? []
}
function tableExists(database, table) {
  return queryRows(database, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", [table]).length > 0
}
function metadataValue(database, key) {
  const rows = queryRows(database,
    'SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key=?', [key])
  return rows.length ? String(rows[0][0]) : undefined
}
function setMetadata(database, key, value) {
  database.run(
    'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?) '
    + 'ON CONFLICT(metadata_key) DO UPDATE SET metadata_value=excluded.metadata_value',
    [key, value],
  )
}
function verifyDatabase(database, appId, label) {
  const actual = Number(database.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
  if (actual !== appId) fail(label + ' is not a recognised ProjectFlow SQLite database.')
  const integrity = database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
  if (integrity.length !== 1 || integrity[0] !== 'ok') fail(label + ' failed SQLite integrity_check.')
}
function validateAccountDirectory(input) {
  if (!input || input.version !== 1 || input.kdf !== 'PBKDF2-SHA-256'
    || !Number.isSafeInteger(input.iterations) || input.iterations < 100_000
    || !Array.isArray(input.accounts)) fail('The bundled ProjectFlow account directory is invalid.')
  const admins = input.accounts.filter(account => account?.status === 'Active'
    && (account.workspaceRoles ?? (account.workspaceRole ? [account.workspaceRole] : [])).includes('Administrator'))
  if (admins.length !== 1) fail('Recovery requires exactly one active Administrator in the bundled account directory.')
  const account = admins[0]
  for (const field of ['username', 'userId', 'displayName', 'email', 'createdAt']) {
    if (typeof account[field] !== 'string' || !account[field].trim()) fail('The bundled Administrator record is missing ' + field + '.')
  }
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(account.username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)) {
    fail('The bundled Administrator identity is invalid.')
  }
  return account
}
function validateCiIdentity(profileFile, publicPem, privatePem, credentialDb) {
  const payload = profileFile?.payload
  if (profileFile?.format !== 'projectflow-owner-profile' || profileFile.version !== 1
    || payload?.format !== 'projectflow-owner-profile' || payload.version !== 1
    || payload.username !== CI_USERNAME || payload.displayName !== CI_DISPLAY_NAME
    || payload.email !== CI_EMAIL || typeof payload.userId !== 'string' || !payload.userId.trim()
    || typeof payload.publicKeySha256 !== 'string' || typeof profileFile.signatureBase64Url !== 'string') {
    fail('The Owner profile is not the recognised CI smoke-test identity. No files were changed.')
  }
  const publicHash = createHash('sha256').update(publicPem).digest('hex')
  if (publicHash !== payload.publicKeySha256) fail('The CI Owner profile does not match its public key. No files were changed.')
  try {
    const privateKey = createPrivateKey(privatePem)
    const publicKey = createPublicKey(publicPem)
    const challenge = randomBytes(48)
    if (!verify(null, challenge, publicKey, sign(null, challenge, privateKey))) {
      fail('The CI Owner keypair does not match. No files were changed.')
    }
    if (!verify(null, Buffer.from(JSON.stringify(payload)), publicKey,
      Buffer.from(profileFile.signatureBase64Url, 'base64url'))) {
      fail('The CI Owner profile signature is invalid. No files were changed.')
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('No files were changed')) throw error
    fail('The CI Owner keypair or signed profile could not be verified. No files were changed.')
  }

  if (metadataValue(credentialDb, 'owner_user_id') !== payload.userId
    || metadataValue(credentialDb, 'owner_public_key_sha256') !== publicHash) {
    fail('The private credential database does not match the CI Owner profile. No files were changed.')
  }
  const credentials = queryRows(credentialDb,
    'SELECT user_id, username, username_normalized FROM projectflow_local_credentials')
  if (credentials.length !== 1 || String(credentials[0][0]) !== payload.userId
    || String(credentials[0][1]).toLowerCase() !== CI_USERNAME
    || String(credentials[0][2]) !== CI_USERNAME) {
    fail('The private credential database is not the expected single-account CI test database. No files were changed.')
  }
  const localDevice = metadataValue(credentialDb, 'local_device_user_id')
  if (localDevice && localDevice !== payload.userId) {
    fail('The local device identity is different from the CI Owner. No files were changed.')
  }
  return payload
}
function findUnexpectedReferences(database, oldUserId) {
  const tables = queryRows(database,
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(row => String(row[0]))
  for (const table of tables) {
    const quoted = '"' + table.replace(/"/g, '""') + '"'
    const rows = queryRows(database, 'SELECT * FROM ' + quoted)
    for (const row of rows) {
      const isExpectedCiUser = table === 'projectflow_entities'
        && String(row[0]) === 'users' && String(row[1]) === oldUserId
      const isExpectedCiCredential = table === 'projectflow_local_credentials'
        && String(row[0]) === oldUserId && String(row[1] ?? '').toLowerCase() === CI_USERNAME
      if (isExpectedCiUser || isExpectedCiCredential) continue
      if (row.some(value => typeof value === 'string' && value.includes(oldUserId))) return table
    }
  }
  return undefined
}
async function promptHidden(label) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    fail('Run Recover-ProjectFlow-Owner.cmd from a normal Windows console to enter the new password securely.')
  }
  stdout.write(label)
  return new Promise((resolvePromise, rejectPromise) => {
    let value = ''
    const onData = chunk => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\u0003') {
          stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData)
          stdout.write('\n'); rejectPromise(new Error('Owner recovery cancelled.')); return
        }
        if (character === '\r' || character === '\n') {
          stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData)
          stdout.write('\n'); resolvePromise(value); return
        }
        if (character === '\u007f' || character === '\b') value = value.slice(0, -1)
        else if (character >= ' ') value += character
      }
    }
    stdin.setRawMode(true); stdin.resume(); stdin.on('data', onData)
  })
}
async function pathExists(path) {
  try { await access(path); return true } catch { return false }
}
function readProcessCommandLine(pid) {
  if (process.platform === 'win32') {
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '(Get-CimInstance Win32_Process -Filter "ProcessId = ' + pid + '").CommandLine',
    ], { encoding: 'utf8', windowsHide: true })
    if (result.error || result.status !== 0) fail('Could not verify the process recorded in Data\\runtime.lock. No files were changed.')
    return result.stdout.trim() || undefined
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' })
  if (result.error) fail('Could not inspect the process recorded in Data/runtime.lock. No files were changed.')
  if (result.status !== 0) return undefined
  return result.stdout.trim() || undefined
}
async function stageFile(target, bytes, mode = 0o600) {
  const temporary = target + '.ci-owner-recovery.tmp'
  await rm(temporary, { force: true })
  await writeFile(temporary, bytes, { flag: 'wx', mode })
  return { target, temporary }
}

export async function recoverCiOwner({ appRoot, dataRoot, password, now = new Date().toISOString() }) {
  const app = resolve(appRoot)
  const data = resolve(dataRoot)
  const ownerDir = join(data, 'Owner')
  const businessPath = join(data, 'data', 'projectflow.sqlite')
  const credentialPath = join(data, 'data', 'security.sqlite')
  const accountPath = join(app, 'dist', 'data', 'projectflow-accounts.json')
  if (!password || password.length < 12 || password.length > 256) {
    fail('The new local ProjectFlow password must contain 12–256 characters.')
  }

  const runtimeLockPath = join(data, 'runtime.lock')
  let runtimeLockBytes
  if (await pathExists(runtimeLockPath)) {
    runtimeLockBytes = await readFile(runtimeLockPath)
    let lock
    try { lock = JSON.parse(runtimeLockBytes.toString('utf8')) } catch {
      fail('Data/runtime.lock is unreadable. Stop ProjectFlow and ask for assistance; no files were changed.')
    }
    if (!Number.isSafeInteger(lock?.pid) || lock.pid <= 0) {
      fail('Data/runtime.lock does not contain a valid process ID. No files were changed.')
    }
    const commandLine = readProcessCommandLine(lock.pid)
    if (commandLine && /dist[-\\/]local[\\/]localServer\\.js/i.test(commandLine)) {
      fail('ProjectFlow is still running. Close it normally and run Owner recovery again. No files were changed.')
    }
  }

  const [accountBytes, profileBytes, publicPem, privatePem, businessBytes, credentialBytes] = await Promise.all([
    readFile(accountPath), readFile(join(ownerDir, 'owner-profile.json')),
    readFile(join(ownerDir, 'owner-public.pem'), 'utf8'), readFile(join(ownerDir, 'owner-private.pem'), 'utf8'),
    readFile(businessPath), readFile(credentialPath),
  ])
  const account = validateAccountDirectory(JSON.parse(accountBytes.toString('utf8')))
  const profileFile = JSON.parse(profileBytes.toString('utf8'))
  const SQL = await initSqlJs()
  const businessDb = new SQL.Database(new Uint8Array(businessBytes))
  const credentialDb = new SQL.Database(new Uint8Array(credentialBytes))
  let updatedBusiness
  let updatedCredentials
  let nextPrivatePem
  let nextPublicPem
  let nextProfile
  let oldUserId
  try {
    verifyDatabase(businessDb, BUSINESS_APPLICATION_ID, 'ProjectFlow workspace')
    verifyDatabase(credentialDb, CREDENTIAL_APPLICATION_ID, 'ProjectFlow private credential store')
    if (!tableExists(businessDb, 'projectflow_entities')
      || !tableExists(credentialDb, 'projectflow_local_credentials')
      || !tableExists(credentialDb, 'projectflow_local_security_metadata')) {
      fail('The local SQLite schema is incomplete. No files were changed.')
    }

    const oldProfile = validateCiIdentity(profileFile, publicPem, privatePem, credentialDb)
    oldUserId = oldProfile.userId
    if (account.userId === oldUserId) fail('The bundled Owner ID unexpectedly matches the CI test identity. Recovery stopped safely.')

    const userRows = queryRows(businessDb,
      "SELECT id, payload_json FROM projectflow_entities WHERE collection='users'")
    const users = userRows.map(row => ({ id: String(row[0]), user: JSON.parse(String(row[1])) }))
    const admins = users.filter(({ user }) =>
      (user.workspaceRoles ?? (user.workspaceRole ? [user.workspaceRole] : [])).includes('Administrator'))
    if (admins.length !== 1 || admins[0].id !== oldUserId
      || admins[0].user.displayName !== CI_DISPLAY_NAME || admins[0].user.email !== CI_EMAIL
      || admins[0].user.status !== 'Active') {
      fail('The workspace does not contain exactly the expected CI-only Administrator. No files were changed.')
    }
    if (users.some(({ id }) => id === account.userId)) {
      fail('The real Owner account ID already exists in the local workspace. Manual reconciliation is required; no files were changed.')
    }
    const referenceTable = findUnexpectedReferences(businessDb, oldUserId)
    if (referenceTable) {
      fail('The CI test identity is referenced by existing records in ' + referenceTable
        + '. Recovery stopped to protect those records; no files were changed.')
    }

    if (tableExists(businessDb, 'projectflow_local_credentials')) {
      const rows = queryRows(businessDb, 'SELECT user_id, username FROM projectflow_local_credentials')
      if (rows.length > 1 || (rows.length === 1
        && (String(rows[0][0]) !== oldUserId || String(rows[0][1]).toLowerCase() !== CI_USERNAME))) {
        fail('The workspace already contains non-CI local credentials. Manual reconciliation is required; no files were changed.')
      }
    }

    const salt = randomBytes(16)
    const passwordHash = pbkdf2Sync(password, salt, PASSWORD_ITERATIONS, 32, 'sha256')
    const pair = generateKeyPairSync('ed25519')
    const privateKey = pair.privateKey
    const publicKey = pair.publicKey
    nextPrivatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    nextPublicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const publicKeySha256 = createHash('sha256').update(nextPublicPem).digest('hex')
    const payload = {
      format: 'projectflow-owner-profile',
      version: 1,
      userId: account.userId,
      username: account.username,
      displayName: account.displayName,
      email: account.email,
      createdAt: account.createdAt,
      updatedAt: now,
      publicKeySha256,
    }
    const signatureBase64Url = sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url')
    nextProfile = JSON.stringify({
      format: 'projectflow-owner-profile', version: 1, payload, signatureBase64Url,
    }, null, 2) + '\n'

    const oldUser = admins[0].user
    const nextUser = {
      ...oldUser,
      id: account.userId,
      displayName: account.displayName,
      email: account.email,
      workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
      status: 'Active',
      createdAt: account.createdAt,
      updatedAt: now,
    }
    businessDb.run(
      "UPDATE projectflow_entities SET id=?, payload_json=? WHERE collection='users' AND id=?",
      [account.userId, JSON.stringify(nextUser), oldUserId],
    )

    credentialDb.run(
      'UPDATE projectflow_local_credentials SET user_id=?, username=?, username_normalized=?, salt_hex=?, password_hash_hex=?, iterations=?, created_at=? WHERE user_id=?',
      [account.userId, account.username, account.username.toLowerCase(), salt.toString('hex'),
        passwordHash.toString('hex'), PASSWORD_ITERATIONS, now, oldUserId],
    )
    setMetadata(credentialDb, 'owner_user_id', account.userId)
    setMetadata(credentialDb, 'local_device_user_id', account.userId)
    setMetadata(credentialDb, 'owner_public_key_sha256', publicKeySha256)

    if (tableExists(businessDb, 'projectflow_local_credentials')) {
      const rows = queryRows(businessDb, 'SELECT user_id FROM projectflow_local_credentials')
      const columns = queryRows(businessDb, 'PRAGMA table_info(projectflow_local_credentials)').map(row => String(row[1]))
      const required = ['user_id','username','username_normalized','password_salt','password_hash','password_algorithm','password_iterations','created_at_utc','updated_at_utc']
      if (!required.every(column => columns.includes(column))) fail('The workspace credential schema is not recognised. No files were changed.')
      if (rows.length === 1) {
        businessDb.run(
          'UPDATE projectflow_local_credentials SET user_id=?, username=?, username_normalized=?, password_salt=?, password_hash=?, password_algorithm=?, password_iterations=?, created_at_utc=?, updated_at_utc=? WHERE user_id=?',
          [account.userId, account.username, account.username.toLowerCase(), salt.toString('hex'),
            passwordHash.toString('hex'), 'PBKDF2-SHA-256', PASSWORD_ITERATIONS, now, now, oldUserId],
        )
      } else if (rows.length === 0) {
        businessDb.run(
          'INSERT INTO projectflow_local_credentials (user_id,username,username_normalized,password_salt,password_hash,password_algorithm,password_iterations,created_at_utc,updated_at_utc) VALUES (?,?,?,?,?,?,?,?,?)',
          [account.userId, account.username, account.username.toLowerCase(), salt.toString('hex'),
            passwordHash.toString('hex'), 'PBKDF2-SHA-256', PASSWORD_ITERATIONS, now, now],
        )
      } else {
        fail('The workspace contains multiple local credential records. No files were changed.')
      }
    }

    verifyDatabase(businessDb, BUSINESS_APPLICATION_ID, 'Updated ProjectFlow workspace')
    verifyDatabase(credentialDb, CREDENTIAL_APPLICATION_ID, 'Updated ProjectFlow private credential store')
    updatedBusiness = Buffer.from(businessDb.export())
    updatedCredentials = Buffer.from(credentialDb.export())
  } finally {
    businessDb.close()
    credentialDb.close()
  }

  const backupRoot = join(data, 'recovery-backups', 'ci-owner-' + now.replace(/[:.]/g, '-'))
  if (await pathExists(backupRoot)) fail('A recovery backup already exists at ' + backupRoot + '.')
  await mkdir(backupRoot, { recursive: true })
  await cp(ownerDir, join(backupRoot, 'Owner'), { recursive: true, errorOnExist: true })
  await copyFile(businessPath, join(backupRoot, 'projectflow.sqlite'))
  await copyFile(credentialPath, join(backupRoot, 'security.sqlite'))
  if (runtimeLockBytes) await copyFile(runtimeLockPath, join(backupRoot, 'runtime.lock'))

  const writes = []
  try {
    writes.push(await stageFile(businessPath, updatedBusiness))
    writes.push(await stageFile(credentialPath, updatedCredentials))
    writes.push(await stageFile(join(ownerDir, 'owner-private.pem'), Buffer.from(nextPrivatePem)))
    writes.push(await stageFile(join(ownerDir, 'owner-public.pem'), Buffer.from(nextPublicPem)))
    writes.push(await stageFile(join(ownerDir, 'owner-profile.json'), Buffer.from(nextProfile)))
    for (const item of writes) await rename(item.temporary, item.target)

    const committedBusiness = new SQL.Database(new Uint8Array(await readFile(businessPath)))
    const committedCredentials = new SQL.Database(new Uint8Array(await readFile(credentialPath)))
    try {
      verifyDatabase(committedBusiness, BUSINESS_APPLICATION_ID, 'Recovered ProjectFlow workspace')
      verifyDatabase(committedCredentials, CREDENTIAL_APPLICATION_ID, 'Recovered private credential store')
      const recoveredRows = queryRows(committedBusiness,
        "SELECT id, payload_json FROM projectflow_entities WHERE collection='users' AND id=?", [account.userId])
      if (recoveredRows.length !== 1) fail('Post-recovery Owner verification failed.')
      const ownerIdentity = metadataValue(committedCredentials, 'owner_user_id')
      if (ownerIdentity !== account.userId) fail('Post-recovery Owner identity verification failed.')
      // CI previously ran the smoke test inside the package folder, leaving its runner lock behind.
      // Remove only after verifying that the recorded PID is not a ProjectFlow localServer process.
      if (runtimeLockBytes) await rm(runtimeLockPath, { force: true })
    } finally {
      committedBusiness.close()
      committedCredentials.close()
    }
  } catch (error) {
    for (const item of writes) await rm(item.temporary, { force: true }).catch(() => undefined)
    await copyFile(join(backupRoot, 'projectflow.sqlite'), businessPath).catch(() => undefined)
    await copyFile(join(backupRoot, 'security.sqlite'), credentialPath).catch(() => undefined)
    await rm(ownerDir, { recursive: true, force: true }).catch(() => undefined)
    await cp(join(backupRoot, 'Owner'), ownerDir, { recursive: true }).catch(() => undefined)
    if (runtimeLockBytes) await copyFile(join(backupRoot, 'runtime.lock'), runtimeLockPath).catch(() => undefined)
    throw new Error('Owner recovery failed; original database, Owner files and runtime lock were restored from backup. ' + (error instanceof Error ? error.message : 'Unknown error'))
  }

  // The old CI keypair is not a user identity; keep the database backups only.
  await rm(join(backupRoot, 'Owner'), { recursive: true, force: true })
  return { username: account.username, displayName: account.displayName, userId: account.userId, backupRoot, clearedStaleRuntimeLock: Boolean(runtimeLockBytes) }
}

async function main() {
  const appRoot = resolve(arg('--app-root') ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
  const dataRoot = resolve(arg('--data-root') ?? join(appRoot, '..', 'Data'))
  let password
  if (process.argv.includes('--input-stdin')) {
    let raw = ''
    for await (const chunk of stdin) raw += chunk
    const input = JSON.parse(raw)
    password = input.password
    if (password !== input.confirmation) fail('The passwords do not match.')
  } else {
    password = await promptHidden('Choose your new local ProjectFlow password (12+ characters): ')
    const confirmation = await promptHidden('Confirm the new password: ')
    if (password !== confirmation) fail('The passwords do not match.')
  }
  try {
    const result = await recoverCiOwner({ appRoot, dataRoot, password })
    password = ''
    stdout.write('\nProjectFlow Owner recovery completed successfully.\n')
    stdout.write('Owner username: ' + result.username + '\n')
    stdout.write('Display name: ' + result.displayName + '\n')
    stdout.write('Your new password is stored locally; it is not displayed or emailed.\n')
    stdout.write('Database backup: ' + result.backupRoot + '\n')
    if (result.clearedStaleRuntimeLock) stdout.write('Removed the stale CI runtime lock after confirming no ProjectFlow process was running.\n')
    stdout.write('Start ProjectFlow using Start-ProjectFlow.cmd and sign in with the new password.\n')
  } catch (error) {
    password = ''
    throw error
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    stdout.write('\nProjectFlow Owner recovery stopped: ' + (error instanceof Error ? error.message : 'operation failed') + '\n')
    process.exitCode = 1
  })
}
