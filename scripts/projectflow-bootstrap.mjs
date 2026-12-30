import { createHash, createPublicKey, verify } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import initSqlJs from 'sql.js'

const BUSINESS_APPLICATION_ID = 0x50464c57
const MANIFEST_FORMAT = 'projectflow-bootstrap'
const MANIFEST_VERSION = 1

function argument(name) {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function fail(message) {
  throw new Error(message)
}

async function readRequired(path, label) {
  try { return await readFile(path) } catch { fail('Bootstrap is missing ' + label + ': ' + path) }
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== MANIFEST_FORMAT || manifest.version !== MANIFEST_VERSION) {
    fail('Unsupported or invalid ProjectFlow bootstrap manifest.')
  }
  if (typeof manifest.workspaceId !== 'string' || !manifest.workspaceId.trim()) fail('Bootstrap workspace ID is missing.')
  if (!manifest.files || typeof manifest.files !== 'object') fail('Bootstrap file manifest is missing.')
  for (const name of ['projectflow.sqlite', 'owner-profile.json', 'owner-public.pem']) {
    const entry = manifest.files[name]
    if (!entry || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0
      || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      fail('Bootstrap manifest has an invalid entry for ' + name + '.')
    }
  }
}

async function validateOwnerProfile(profileBytes, publicKeyBytes) {
  let profile
  try { profile = JSON.parse(profileBytes.toString('utf8')) } catch { fail('Owner profile is not valid JSON.') }
  const payload = profile?.payload
  if (profile?.format !== 'projectflow-owner-profile' || profile.version !== 1
    || payload?.format !== 'projectflow-owner-profile' || payload.version !== 1
    || typeof payload.userId !== 'string' || !payload.userId.trim()
    || typeof payload.username !== 'string' || !payload.username.trim()
    || typeof payload.publicKeySha256 !== 'string'
    || typeof profile.signatureBase64Url !== 'string') {
    fail('Owner profile has an unsupported or incomplete format.')
  }
  const publicPem = publicKeyBytes.toString('utf8')
  if (sha256(Buffer.from(publicPem)) !== payload.publicKeySha256) fail('Owner public key does not match the signed Owner profile.')
  let valid = false
  try {
    valid = verify(null, Buffer.from(JSON.stringify(payload)), createPublicKey(publicPem),
      Buffer.from(profile.signatureBase64Url, 'base64url'))
  } catch { valid = false }
  if (!valid) fail('Owner profile signature verification failed.')
  return payload
}

async function validateBusinessDatabase(SQL, bytes, ownerUserId) {
  const database = new SQL.Database(new Uint8Array(bytes))
  try {
    const appId = Number(database.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
    if (appId !== BUSINESS_APPLICATION_ID) fail('The bootstrap file is not a ProjectFlow business SQLite database.')
    const integrity = database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
    if (integrity.length !== 1 || integrity[0] !== 'ok') fail('Bootstrap SQLite integrity check failed.')
    const rows = database.exec(
      "SELECT id, payload_json FROM projectflow_entities WHERE collection = 'users' AND id = ?",
      [ownerUserId],
    )[0]?.values ?? []
    if (rows.length !== 1) fail('The bootstrap database does not contain the signed Owner identity.')
    const owner = JSON.parse(String(rows[0][1]))
    const roles = Array.isArray(owner.workspaceRoles) ? owner.workspaceRoles : [owner.workspaceRole]
    if (!roles.includes('Administrator') || owner.status !== 'Active') fail('The signed Owner is not an active Administrator in the bootstrap database.')
    const duplicateAdmins = database.exec(
      "SELECT payload_json FROM projectflow_entities WHERE collection = 'users'",
    )[0]?.values ?? []
    const adminIds = duplicateAdmins.filter(row => {
      const user = JSON.parse(String(row[0]))
      const rolesForUser = Array.isArray(user.workspaceRoles) ? user.workspaceRoles : [user.workspaceRole]
      return rolesForUser.includes('Administrator')
    })
    if (adminIds.length !== 1) fail('Bootstrap must contain exactly one Administrator identity.')
  } finally {
    database.close()
  }
}

async function bootstrap() {
  const source = resolve(argument('--source') ?? '')
  const dataDir = resolve(argument('--data-dir') ?? '')
  if (source === resolve('.') || !argument('--source')) fail('Pass --source pointing to the synchronised SharePoint bootstrap folder.')
  if (!argument('--data-dir')) fail('Pass --data-dir pointing to this installation\'s private local data folder.')
  const manifestBytes = await readRequired(join(source, 'bootstrap-manifest.json'), 'bootstrap-manifest.json')
  let manifest
  try { manifest = JSON.parse(manifestBytes.toString('utf8')) } catch { fail('Bootstrap manifest is not valid JSON.') }
  validateManifest(manifest)

  const files = {}
  for (const name of ['projectflow.sqlite', 'owner-profile.json', 'owner-public.pem']) {
    const bytes = await readRequired(join(source, name), name)
    const expected = manifest.files[name]
    if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) fail('Bootstrap integrity verification failed for ' + name + '.')
    files[name] = bytes
  }
  const owner = await validateOwnerProfile(files['owner-profile.json'], files['owner-public.pem'])
  const { signatureBase64Url, ...signedManifest } = manifest
  let manifestSignatureValid = false
  try {
    manifestSignatureValid = typeof signatureBase64Url === 'string'
      && verify(null, Buffer.from(JSON.stringify(signedManifest)), createPublicKey(files['owner-public.pem'].toString('utf8')), Buffer.from(signatureBase64Url, 'base64url'))
  } catch { manifestSignatureValid = false }
  if (!manifestSignatureValid) fail('Bootstrap manifest Owner signature verification failed.')
  if (manifest.ownerUserId !== owner.userId) fail('Bootstrap manifest Owner identity does not match the signed Owner profile.')
  const SQL = await initSqlJs()
  await validateBusinessDatabase(SQL, files['projectflow.sqlite'], owner.userId)

  const businessPath = join(dataDir, 'projectflow.sqlite')
  const ownerDir = join(dirname(dataDir), 'Owner')
  const profilePath = join(ownerDir, 'owner-profile.json')
  const publicKeyPath = join(ownerDir, 'owner-public.pem')
  const manifestPath = join(ownerDir, 'bootstrap-manifest.json')
  const privateKeyPath = join(ownerDir, 'owner-private.pem')
  const credentialsPath = join(dataDir, 'security.sqlite')
  for (const target of [businessPath, credentialsPath, profilePath, publicKeyPath, manifestPath, privateKeyPath]) {
    try { await stat(target); fail('Refusing to overwrite existing local ProjectFlow data: ' + target) } catch (error) {
      if (error instanceof Error && 'code' in error && error.code !== 'ENOENT') throw error
      if (!(error instanceof Error) || !('code' in error)) throw error
    }
  }

  await mkdir(dataDir, { recursive: true })
  await mkdir(ownerDir, { recursive: true })
  const staged = []
  try {
    for (const [name, target] of [
      ['projectflow.sqlite', businessPath],
      ['owner-profile.json', profilePath],
      ['owner-public.pem', publicKeyPath],
      ['bootstrap-manifest.json', manifestPath],
    ]) {
      const temporary = target + '.bootstrap.tmp'
      await writeFile(temporary, name === 'bootstrap-manifest.json' ? manifestBytes : files[name], { flag: 'wx', mode: 0o600 })
      staged.push({ temporary, target })
    }
    for (const item of staged) await rename(item.temporary, item.target)
  } catch (error) {
    for (const item of staged) {
      await rm(item.temporary, { force: true }).catch(() => undefined)
      await rm(item.target, { force: true }).catch(() => undefined)
    }
    throw error
  }
  process.stdout.write('ProjectFlow workspace bootstrap validated and copied locally.\n')
  process.stdout.write('Workspace: ' + manifest.workspaceId + '\n')
  process.stdout.write('Owner identity: ' + owner.userId + '\n')
  process.stdout.write('The SharePoint snapshot was not modified. Local files are now independent.\n')
}

bootstrap().catch(error => {
  process.stderr.write('ProjectFlow bootstrap: ' + (error instanceof Error ? error.message : 'operation failed') + '\n')
  process.exitCode = 1
})
