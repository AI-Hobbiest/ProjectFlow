import { createHash, createPrivateKey, createPublicKey, pbkdf2Sync, randomBytes, sign, verify } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import initSqlJs from 'sql.js'

const BUSINESS_APP_ID = 0x50464c57
const CREDENTIAL_APP_ID = 0x50464352
const ITERATIONS = 600_000

function arg(name) { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
function hash(value) { return createHash('sha256').update(value).digest('hex') }
function required(name) { const value = arg(name); if (!value) throw new Error('Missing ' + name + '.'); return resolve(value) }
function rows(db, sql, params = []) { return db.exec(sql, params)[0]?.values ?? [] }
async function exists(path) { try { await stat(path); return true } catch (e) { if (e?.code === 'ENOENT') return false; throw e } }

async function loadIdentity(folder) {
  const profile = JSON.parse(await readFile(join(folder, 'owner-profile.json'), 'utf8'))
  const publicPem = await readFile(join(folder, 'owner-public.pem'), 'utf8')
  const payload = profile?.payload
  if (profile?.format !== 'projectflow-owner-profile' || profile.version !== 1
    || payload?.format !== 'projectflow-owner-profile' || payload.version !== 1
    || payload.publicKeySha256 !== hash(Buffer.from(publicPem))
    || typeof profile.signatureBase64Url !== 'string'
    || !verify(null, Buffer.from(JSON.stringify(payload)), createPublicKey(publicPem), Buffer.from(profile.signatureBase64Url, 'base64url'))) {
    throw new Error('The bootstrap Owner identity is invalid or its signature cannot be verified.')
  }
  return { profile, payload, publicPem }
}

async function openBusiness(path) {
  const SQL = await initSqlJs()
  const db = new SQL.Database(new Uint8Array(await readFile(path)))
  const appId = Number(db.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
  const integrity = db.exec('PRAGMA integrity_check')[0]?.values.map(r => String(r[0])) ?? []
  if (appId !== BUSINESS_APP_ID || integrity.length !== 1 || integrity[0] !== 'ok') {
    db.close()
    throw new Error('The local workspace SQLite database is invalid.')
  }
  return { SQL, db }
}

async function createInvitation() {
  const keyDir = required('--key-dir')
  const databasePath = required('--database')
  const workspaceId = arg('--workspace-id')
  const userId = arg('--user-id')
  const days = Number(arg('--expires-in-days') ?? '7')
  if (!workspaceId?.trim() || !userId?.trim()) throw new Error('Pass --workspace-id and --user-id.')
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('Invitation expiry must be between 1 and 30 days.')
  const { payload: owner, publicPem } = await loadIdentity(keyDir)
  const privatePem = await readFile(join(keyDir, 'owner-private.pem'), 'utf8')
  const privateKey = createPrivateKey(privatePem)
  const db = await openBusiness(databasePath)
  let user
  try {
    const found = rows(db.db, "SELECT payload_json FROM projectflow_entities WHERE collection = 'users' AND id = ?", [userId])
    if (found.length !== 1) throw new Error('The invited user must already exist in the workspace.')
    user = JSON.parse(String(found[0][0]))
    if (user.id !== userId || user.status !== 'Active') throw new Error('Only active workspace users can be invited.')
    const roles = Array.isArray(user.workspaceRoles) ? user.workspaceRoles : [user.workspaceRole]
    if (userId !== owner.userId && roles.includes('Administrator')) throw new Error('Administrator is reserved for the single Owner.')
    if (!userId || !user.email) throw new Error('The workspace user record is incomplete.')
  } finally { db.db.close() }
  const now = Date.now()
  const invitationPayload = {
    format: 'projectflow-user-enrolment',
    version: 1,
    workspaceId: workspaceId.trim(),
    ownerUserId: owner.userId,
    userId: user.id,
    username: String(user.username || user.email).trim(),
    displayName: String(user.displayName || '').trim(),
    email: String(user.email).trim().toLowerCase(),
    workspaceRoles: Array.isArray(user.workspaceRoles) ? user.workspaceRoles : [user.workspaceRole],
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + days * 86_400_000).toISOString(),
    nonce: randomBytes(24).toString('base64url'),
    ownerPublicKeySha256: owner.publicKeySha256,
  }
  const signatureBase64Url = sign(null, Buffer.from(JSON.stringify(invitationPayload)), privateKey).toString('base64url')
  const output = resolve(arg('--output') ?? 'projectflow-enrolment.json')
  await writeFile(output, JSON.stringify({ format: 'projectflow-user-enrolment', version: 1, payload: invitationPayload, signatureBase64Url }, null, 2), { flag: 'wx', mode: 0o600 })
  process.stdout.write('Owner-signed single-user enrolment invitation created: ' + output + '\n')
}

async function enrol() {
  const bootstrapDir = required('--bootstrap-dir')
  const invitationPath = required('--invitation')
  const dataDir = required('--data-dir')
  const profile = await loadIdentity(bootstrapDir)
  const manifest = JSON.parse(await readFile(join(bootstrapDir, 'bootstrap-manifest.json'), 'utf8'))
  if (manifest?.format !== 'projectflow-bootstrap' || manifest.version !== 1 || typeof manifest.workspaceId !== 'string') {
    throw new Error('The local bootstrap manifest is missing or invalid.')
  }
  const { signatureBase64Url: manifestSignature, ...manifestPayload } = manifest
  if (typeof manifestSignature !== 'string'
    || !verify(null, Buffer.from(JSON.stringify(manifestPayload)), createPublicKey(profile.publicPem), Buffer.from(manifestSignature, 'base64url'))) {
    throw new Error('The SharePoint bootstrap manifest signature is invalid.')
  }
  const localBusinessBytes = await readFile(join(dataDir, 'projectflow.sqlite'))
  const expectedDatabase = manifest.files?.['projectflow.sqlite']
  if (!expectedDatabase || localBusinessBytes.length !== expectedDatabase.bytes || hash(localBusinessBytes) !== expectedDatabase.sha256) {
    throw new Error('The local workspace database no longer matches the signed bootstrap snapshot. Restore the original bootstrap before enrolment.')
  }
  const invitation = JSON.parse(await readFile(invitationPath, 'utf8'))
  const p = invitation?.payload
  if (invitation?.format !== 'projectflow-user-enrolment' || invitation.version !== 1
    || p?.format !== 'projectflow-user-enrolment' || p.version !== 1
    || p.ownerUserId !== profile.payload.userId
    || p.workspaceId !== manifest.workspaceId
    || p.ownerPublicKeySha256 !== profile.payload.publicKeySha256
    || !verify(null, Buffer.from(JSON.stringify(p)), createPublicKey(profile.publicPem), Buffer.from(invitation.signatureBase64Url ?? '', 'base64url'))) {
    throw new Error('The enrolment invitation is invalid or was not signed by this workspace Owner.')
  }
  if (Date.parse(p.expiresAt) <= Date.now()) throw new Error('The enrolment invitation has expired.')
  if (typeof p.nonce !== 'string' || p.nonce.length < 20 || !p.userId || !p.username) throw new Error('The enrolment invitation is incomplete.')
  const databasePath = join(dataDir, 'projectflow.sqlite')
  const credentialPath = join(dataDir, 'security.sqlite')
  if (!await exists(databasePath)) throw new Error('Workspace bootstrap must be imported before user enrolment.')
  if (await exists(credentialPath)) throw new Error('A local credential database already exists. Refusing to overwrite it.')
  const input = await new Promise((resolvePromise, reject) => {
    let content = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => { content += chunk })
    process.stdin.on('end', () => { try { resolvePromise(JSON.parse(content)) } catch { reject(new Error('Invalid secure credential input.')) } })
    process.stdin.on('error', reject)
  })
  const password = String(input.password ?? '')
  const confirmation = String(input.confirmation ?? '')
  if (password.length < 12 || password.length > 256 || password !== confirmation) throw new Error('Choose matching local passwords of 12–256 characters.')
  const { db } = await openBusiness(databasePath)
  try {
    const found = rows(db, "SELECT payload_json FROM projectflow_entities WHERE collection = 'users' AND id = ?", [p.userId])
    if (found.length !== 1) throw new Error('The invited user is not present in this workspace snapshot.')
    const user = JSON.parse(String(found[0][0]))
    const roles = Array.isArray(user.workspaceRoles) ? user.workspaceRoles : [user.workspaceRole]
    if (user.status !== 'Active' || String(user.email).toLowerCase() !== p.email
      || JSON.stringify(roles) !== JSON.stringify(p.workspaceRoles)) {
      throw new Error('The workspace user or assigned role has changed since this invitation was issued. Ask the Owner for a new invitation.')
    }
    if (p.userId !== p.ownerUserId && roles.includes('Administrator')) throw new Error('A non-Owner cannot enrol with Administrator privileges.')
  } finally { db.close() }

  const SQL = await initSqlJs()
  const credentials = new SQL.Database()
  try {
    credentials.run('PRAGMA application_id = ' + CREDENTIAL_APP_ID)
    credentials.run('PRAGMA user_version = 1')
    credentials.run('CREATE TABLE projectflow_local_credentials (user_id TEXT PRIMARY KEY NOT NULL, username TEXT NOT NULL, username_normalized TEXT NOT NULL UNIQUE, salt_hex TEXT NOT NULL, password_hash_hex TEXT NOT NULL, iterations INTEGER NOT NULL, created_at TEXT NOT NULL) WITHOUT ROWID')
    credentials.run('CREATE TABLE projectflow_local_security_metadata (metadata_key TEXT PRIMARY KEY NOT NULL, metadata_value TEXT NOT NULL) WITHOUT ROWID')
    const salt = randomBytes(16)
    const digest = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256')
    const createdAt = new Date().toISOString()
    credentials.run('INSERT INTO projectflow_local_credentials VALUES (?, ?, ?, ?, ?, ?, ?)', [
      p.userId, p.username, p.username.trim().toLocaleLowerCase('en-US'), salt.toString('hex'), digest.toString('hex'), ITERATIONS, createdAt,
    ])
    credentials.run('INSERT INTO projectflow_local_security_metadata VALUES (?, ?)', ['owner_user_id', p.ownerUserId])
    credentials.run('INSERT INTO projectflow_local_security_metadata VALUES (?, ?)', ['owner_public_key_sha256', p.ownerPublicKeySha256])
    credentials.run('INSERT INTO projectflow_local_security_metadata VALUES (?, ?)', ['local_device_user_id', p.userId])
    await mkdir(dataDir, { recursive: true })
    const temporaryCredentialPath = credentialPath + '.enrolment.tmp'
    try {
      await writeFile(temporaryCredentialPath, credentials.export(), { flag: 'wx', mode: 0o600 })
      await rename(temporaryCredentialPath, credentialPath)
    } catch (error) {
      await rm(temporaryCredentialPath, { force: true }).catch(() => undefined)
      throw error
    }
  } finally { credentials.close() }
  process.stdout.write('This installation is enrolled for ' + p.displayName + ' (' + p.userId + '). The workspace Owner was not recreated.\n')
}

const command = process.argv[2]
;(command === 'invite' ? createInvitation() : command === 'enrol' ? enrol() : Promise.reject(new Error('Use invite or enrol.')))
  .catch(error => { process.stderr.write('ProjectFlow enrolment: ' + (error instanceof Error ? error.message : 'operation failed') + '\n'); process.exitCode = 1 })
