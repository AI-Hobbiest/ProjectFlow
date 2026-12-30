import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import initSqlJs from 'sql.js'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'

const APPLICATION_ID = 0x50464c57
const CREDENTIAL_APPLICATION_ID = 0x50464352
const PASSWORD_ITERATIONS = 600_000
const DEFAULT_KEY_DIR = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'ProjectFlow', 'Owner')
  : join(homedir(), '.projectflow-owner')

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function usage() {
  stdout.write([
    'ProjectFlow local Owner utility',
    '',
    'Generate the one-time Owner keypair (run this yourself, on your own Windows account):',
    '  node scripts/projectflow-owner.mjs keygen [--key-dir <private-local-folder>]',
    '',
    'Provision your single Owner account (run before starting the local API):',
    '  node scripts/projectflow-owner.mjs provision --data-dir <ProjectFlow-local-data-folder> [--key-dir <private-local-folder>]',
    '',
    'The private key is your ownership proof. Do not place it in the repository, OneDrive, or a shared folder.',
  ].join('\n') + '\n')
}

async function writeNewPrivateFile(path, content) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function keygen(keyDir) {
  await mkdir(keyDir, { recursive: true, mode: 0o700 })
  const privatePath = join(keyDir, 'owner-private.pem')
  const publicPath = join(keyDir, 'owner-public.pem')
  try {
    await stat(privatePath)
    throw new Error('An Owner private key already exists. Refusing to overwrite it.')
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error).code !== 'ENOENT') throw error
    if (!(error instanceof Error) || !('code' in error)) throw error
  }
  try {
    await stat(publicPath)
    throw new Error('An Owner public key already exists. Refusing to overwrite it.')
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error).code !== 'ENOENT') throw error
    if (!(error instanceof Error) || !('code' in error)) throw error
  }

  const pair = generateKeyPairSync('ed25519')
  const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  await writeNewPrivateFile(privatePath, privatePem)
  try {
    await writeNewPrivateFile(publicPath, publicPem)
  } catch (error) {
    try { await unlink(privatePath) } catch { /* Preserve the original write error. */ }
    throw error
  }

  stdout.write('Owner keypair created in your local Windows user profile.\n')
  stdout.write('Private key: ' + privatePath + '\n')
  stdout.write('Public key:  ' + publicPath + '\n')
  stdout.write('Keep the private key protected. It is never uploaded or sent to the API.\n')
}

function promptText(rl, label) {
  return rl.question(label)
}

function promptHidden(label) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
      rejectPromise(new Error('Owner provisioning requires an interactive terminal for hidden password entry.'))
      return
    }
    stdout.write(label)
    let value = ''
    const onData = chunk => {
      const text = chunk.toString('utf8')
      for (const character of text) {
        if (character === '\u0003') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.removeListener('data', onData)
          stdout.write('\n')
          rejectPromise(new Error('Owner provisioning cancelled.'))
          return
        }
        if (character === '\r' || character === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.removeListener('data', onData)
          stdout.write('\n')
          resolvePromise(value)
          return
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (character >= ' ') value += character
      }
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

async function readDatabase(SQL, path, expectedApplicationId, create) {
  let bytes
  try {
    bytes = new Uint8Array(await readFile(path))
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
  }
  const database = bytes ? new SQL.Database(bytes) : new SQL.Database()
  const appId = Number(database.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
  if (bytes) {
    if (appId !== expectedApplicationId) {
      database.close()
      throw new Error('Refusing to open a database with an unexpected ProjectFlow application ID: ' + path)
    }
  } else {
    database.run('PRAGMA application_id = ' + expectedApplicationId)
    create(database)
  }
  const integrity = database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
  if (integrity.length !== 1 || integrity[0] !== 'ok') {
    database.close()
    throw new Error('Database integrity check failed: ' + path)
  }
  return database
}

function createBusinessSchema(database) {
  const collections = [
    'projects', 'lifecycle', 'milestones', 'workItems', 'risks', 'governance',
    'audit', 'users', 'memberships', 'employees', 'resourceAllocations',
  ].map(name => "'" + name + "'").join(', ')
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_entities ('
    + 'collection TEXT NOT NULL CHECK (collection IN (' + collections + ')), '
    + 'id TEXT NOT NULL CHECK (length(id) > 0), '
    + 'payload_json TEXT NOT NULL, '
    + 'PRIMARY KEY (collection, id)) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_metadata ('
    + 'metadata_key TEXT PRIMARY KEY, metadata_value TEXT NOT NULL) WITHOUT ROWID',
  )
  database.run('PRAGMA user_version = 1')
}

function createCredentialSchema(database) {
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_local_credentials ('
    + 'user_id TEXT PRIMARY KEY NOT NULL, username TEXT NOT NULL, '
    + 'username_normalized TEXT NOT NULL UNIQUE, salt_hex TEXT NOT NULL, '
    + 'password_hash_hex TEXT NOT NULL, iterations INTEGER NOT NULL, '
    + 'created_at TEXT NOT NULL) WITHOUT ROWID',
  )
  database.run(
    'CREATE TABLE IF NOT EXISTS projectflow_local_security_metadata ('
    + 'metadata_key TEXT PRIMARY KEY NOT NULL, metadata_value TEXT NOT NULL) WITHOUT ROWID',
  )
  database.run('PRAGMA user_version = 1')
}

function queryRows(database, sql, params = []) {
  return database.exec(sql, params)[0]?.values ?? []
}

async function saveAtomically(path, bytes) {
  const temporary = path + '.' + randomBytes(12).toString('hex') + '.owner.tmp'
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, path)
  } catch (error) {
    if (handle) {
      try { await handle.close() } catch { /* Preserve original error. */ }
    }
    try { await unlink(temporary) } catch { /* Temporary file may not exist. */ }
    throw error
  }
}

async function provision(keyDir, dataDir) {
  if (!dataDir) throw new Error('Pass --data-dir pointing to the local ProjectFlow data folder.')
  const privatePath = join(keyDir, 'owner-private.pem')
  const publicPath = join(keyDir, 'owner-public.pem')
  const privatePem = await readFile(privatePath, 'utf8')
  const publicPem = await readFile(publicPath, 'utf8')

  // Prove the private key matches the locally held public key before any account is written.
  const privateKey = createPrivateKey(privatePem)
  const publicKey = createPublicKey(publicPem)
  const challenge = randomBytes(64)
  const proof = sign(null, challenge, privateKey)
  if (!verify(null, challenge, publicKey, proof)) {
    throw new Error('Owner private/public keys do not match. No changes were made.')
  }
  const publicKeySha256 = createHash('sha256').update(publicPem).digest('hex')

  const ownerProfilePath = join(keyDir, 'owner-profile.json')
  let importedOwnerProfile
  try {
    const profileFile = JSON.parse(await readFile(ownerProfilePath, 'utf8'))
    const payload = profileFile?.payload
    if (profileFile?.format !== 'projectflow-owner-profile' || profileFile.version !== 1
      || !payload || payload.format !== 'projectflow-owner-profile' || payload.version !== 1
      || payload.publicKeySha256 !== publicKeySha256
      || typeof payload.userId !== 'string' || !payload.userId.trim()
      || typeof payload.username !== 'string' || !payload.username.trim()
      || typeof payload.displayName !== 'string' || !payload.displayName.trim()
      || typeof payload.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)
      || typeof payload.createdAt !== 'string' || Number.isNaN(Date.parse(payload.createdAt))
      || typeof payload.updatedAt !== 'string' || Number.isNaN(Date.parse(payload.updatedAt))
      || typeof profileFile.signatureBase64Url !== 'string') {
      throw new Error('The copied Owner profile package is invalid or belongs to a different Owner keypair.')
    }
    const signature = Buffer.from(profileFile.signatureBase64Url, 'base64url')
    if (!verify(null, Buffer.from(JSON.stringify(payload)), publicKey, signature)) {
      throw new Error('The copied Owner profile package signature is invalid.')
    }
    importedOwnerProfile = payload
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      importedOwnerProfile = undefined
    } else {
      throw error
    }
  }

  let username
  let displayName
  let email
  let password
  const inputFromStdin = process.argv.includes('--input-stdin')
    ? await new Promise((resolvePromise, rejectPromise) => {
      let content = ''
      stdin.setEncoding('utf8')
      stdin.on('data', chunk => { content += chunk })
      stdin.on('end', () => {
        try { resolvePromise(JSON.parse(content)) } catch { rejectPromise(new Error('The secure setup input was invalid.')) }
      })
      stdin.on('error', rejectPromise)
    })
    : undefined
  if (importedOwnerProfile) {
    username = importedOwnerProfile.username
    displayName = importedOwnerProfile.displayName
    email = importedOwnerProfile.email
    stdout.write('Using the copied, signed ProjectFlow Owner identity. Only this installation password will be created here.\\n')
  } else if (inputFromStdin) {
    username = String(inputFromStdin.username ?? '').trim()
    displayName = String(inputFromStdin.displayName ?? '').trim()
    email = String(inputFromStdin.email ?? '').trim().toLowerCase()
  } else {
    const rl = createInterface({ input: stdin, output: stdout })
    try {
      stdout.write('\\nProvision the one and only ProjectFlow Owner.\\n')
      username = (await promptText(rl, 'Owner username: ')).trim()
      displayName = (await promptText(rl, 'Your display name: ')).trim()
      email = (await promptText(rl, 'Your email: ')).trim().toLowerCase()
    } finally {
      rl.close()
    }
  }
  password = inputFromStdin?.password ?? await promptHidden('Choose this installation password (12+ characters): ')
  const confirmation = inputFromStdin?.confirmation ?? await promptHidden('Confirm password: ')
  if (password !== confirmation) throw new Error('Passwords do not match.')
  if (password.length < 12 || password.length > 256) throw new Error('Password must contain between 12 and 256 characters.')
  if (username.length < 3 || username.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
    throw new Error('Username must be 3–64 characters and use letters, numbers, dot, underscore or hyphen.')
  }
  if (!displayName || displayName.length > 120) throw new Error('Display name is required and must be at most 120 characters.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('A valid email address is required.')

  const dataPath = resolve(dataDir)
  await mkdir(dataPath, { recursive: true, mode: 0o700 })
  const businessPath = join(dataPath, 'projectflow.sqlite')
  const credentialPath = join(dataPath, 'security.sqlite')
  const SQL = await initSqlJs()
  const businessDb = await readDatabase(SQL, businessPath, APPLICATION_ID, createBusinessSchema)
  const credentialDb = await readDatabase(SQL, credentialPath, CREDENTIAL_APPLICATION_ID, createCredentialSchema)

  try {
    if (Number(queryRows(credentialDb, 'SELECT COUNT(*) FROM projectflow_local_credentials')[0]?.[0] ?? 0) !== 0
      || queryRows(credentialDb, "SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key = 'owner_user_id'").length) {
      throw new Error('A ProjectFlow Owner has already been provisioned. Ownership transfer is not supported.')
    }

    const duplicateUsername = queryRows(
      credentialDb,
      'SELECT user_id FROM projectflow_local_credentials WHERE username_normalized = ?',
      [username.toLocaleLowerCase('en-US')],
    )
    if (duplicateUsername.length) throw new Error('That username is already registered.')

    const userRows = queryRows(businessDb, "SELECT id, payload_json FROM projectflow_entities WHERE collection = 'users'")
    const decodedUsers = userRows.map(row => ({ id:String(row[0]), data:JSON.parse(String(row[1])) }))
    const matchingUser = importedOwnerProfile
      ? decodedUsers.find(row => row.id === importedOwnerProfile.userId)
      : decodedUsers.find(row => String(row.data.email ?? '').toLowerCase() === email)
    if (importedOwnerProfile) {
      const emailMatch = decodedUsers.find(row => String(row.data.email ?? '').toLowerCase() === email)
      if (emailMatch && emailMatch.id !== importedOwnerProfile.userId) {
        throw new Error('This local database already contains a different user with the Owner email address.')
      }
      if (matchingUser && String(matchingUser.data.email ?? '').toLowerCase() !== email) {
        throw new Error('The copied Owner identity does not match the local business profile.')
      }
    }
    const userId = importedOwnerProfile?.userId ?? matchingUser?.id ?? randomUUID()
    const now = new Date().toISOString()
    const createdAt = importedOwnerProfile?.createdAt ?? matchingUser?.data?.createdAt ?? now
    const updatedAt = importedOwnerProfile?.updatedAt ?? now
    const user = {
      ...(matchingUser?.data ?? {}),
      id: userId,
      displayName,
      email,
      workspaceRole: 'Administrator',
      workspaceRoles: ['Administrator'],
      status: 'Active',
      createdAt,
      updatedAt,
    }
    if (!importedOwnerProfile) {
      const payload = {
        format:'projectflow-owner-profile',
        version:1,
        userId,
        username,
        displayName,
        email,
        createdAt,
        updatedAt,
        publicKeySha256,
      }
      const signatureBase64Url = sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64url')
      await writeNewPrivateFile(ownerProfilePath, JSON.stringify({
        format:'projectflow-owner-profile',
        version:1,
        payload,
        signatureBase64Url,
      }, null, 2))
    }

    const salt = randomBytes(16)
    const passwordHash = pbkdf2Sync(password, salt, PASSWORD_ITERATIONS, 32, 'sha256')

    businessDb.run(
      'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?) '
      + 'ON CONFLICT(collection, id) DO UPDATE SET payload_json = excluded.payload_json',
      ['users', userId, JSON.stringify(user)],
    )
    credentialDb.run(
      'INSERT INTO projectflow_local_credentials '
      + '(user_id, username, username_normalized, salt_hex, password_hash_hex, iterations, created_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, username, username.toLocaleLowerCase('en-US'), salt.toString('hex'), passwordHash.toString('hex'), PASSWORD_ITERATIONS, now],
    )
    credentialDb.run(
      'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?)',
      ['owner_user_id', userId],
    )
    credentialDb.run(
      'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?)',
      ['local_device_user_id', userId],
    )
    credentialDb.run(
      'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?)',
      ['owner_public_key_sha256', publicKeySha256],
    )

    await saveAtomically(businessPath, businessDb.export())
    await saveAtomically(credentialPath, credentialDb.export())
    stdout.write('\nOwner successfully provisioned.\n')
    stdout.write('Owner username: ' + username + '\n')
    stdout.write('Owner user ID:  ' + userId + '\n')
    stdout.write('Administrator creation via HTTP is disabled. No other account may receive this role.\n')
    stdout.write('Keep your Owner private key protected for future recovery; never put it in OneDrive or the repository.\n')
  } finally {
    businessDb.close()
    credentialDb.close()
    password = ''
  }
}

async function main() {
  const command = process.argv[2]
  const keyDir = resolve(arg('--key-dir') ?? DEFAULT_KEY_DIR)
  if (command === 'keygen') return keygen(keyDir)
  if (command === 'provision') return provision(keyDir, arg('--data-dir'))
  usage()
  if (command !== '--help' && command !== '-h' && command !== undefined) {
    throw new Error('Unknown ProjectFlow Owner utility command: ' + command)
  }
}

main().catch(error => {
  stdout.write('ProjectFlow Owner utility: ' + (error instanceof Error ? error.message : 'operation failed') + '\n')
  process.exitCode = 1
})
