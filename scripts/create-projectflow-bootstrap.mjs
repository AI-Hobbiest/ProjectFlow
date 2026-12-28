import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import initSqlJs from 'sql.js'

const APP_ID = 0x50464c57
const FORMAT = 'projectflow-bootstrap'
const VERSION = 1

function arg(name) {
  const i = process.argv.indexOf(name)
  return i < 0 ? undefined : process.argv[i + 1]
}
function hash(bytes) { return createHash('sha256').update(bytes).digest('hex') }
function required(value, name) {
  if (!value) throw new Error('Missing required argument ' + name + '.')
  return resolve(value)
}

async function main() {
  const databasePath = required(arg('--database'), '--database')
  const profilePath = required(arg('--owner-profile'), '--owner-profile')
  const publicKeyPath = required(arg('--owner-public-key'), '--owner-public-key')
  const privateKeyPath = required(arg('--owner-private-key'), '--owner-private-key')
  const output = required(arg('--output'), '--output')
  let [database, profileBytes, publicKeyBytes, privateKeyBytes] = await Promise.all([
    readFile(databasePath), readFile(profilePath), readFile(publicKeyPath), readFile(privateKeyPath),
  ])
  let profile
  try { profile = JSON.parse(profileBytes.toString('utf8')) } catch { throw new Error('Owner profile is not valid JSON.') }
  const payload = profile?.payload
  if (profile?.format !== 'projectflow-owner-profile' || profile.version !== 1
    || payload?.format !== 'projectflow-owner-profile' || payload.version !== 1
    || typeof payload.userId !== 'string' || !payload.userId.trim()
    || typeof payload.publicKeySha256 !== 'string'
    || typeof profile.signatureBase64Url !== 'string') {
    throw new Error('Owner profile is incomplete or uses an unsupported format.')
  }
  const publicPem = publicKeyBytes.toString('utf8')
  if (hash(Buffer.from(publicPem)) !== payload.publicKeySha256) throw new Error('Owner public key does not match the Owner profile.')
  if (!verify(null, Buffer.from(JSON.stringify(payload)), createPublicKey(publicPem), Buffer.from(profile.signatureBase64Url, 'base64url'))) {
    throw new Error('Owner profile signature verification failed.')
  }

  const SQL = await initSqlJs()
  const db = new SQL.Database(new Uint8Array(database))
  try {
    const appId = Number(db.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
    if (appId !== APP_ID) throw new Error('Source file is not a ProjectFlow business database.')
    const integrity = db.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error('Source database integrity check failed.')
    const users = db.exec("SELECT id, payload_json FROM projectflow_entities WHERE collection = 'users'")[0]?.values ?? []
    const ownerRows = users.filter(row => String(row[0]) === payload.userId)
    if (ownerRows.length !== 1) throw new Error('Source database does not contain the signed Owner identity.')
    const admins = users.filter(row => {
      const user = JSON.parse(String(row[1]))
      const roles = Array.isArray(user.workspaceRoles) ? user.workspaceRoles : [user.workspaceRole]
      return roles.includes('Administrator')
    })
    if (admins.length !== 1 || String(admins[0][0]) !== payload.userId) {
      throw new Error('Source database must contain exactly one Administrator, matching the signed Owner.')
    }
    // Bootstrap is a clean workspace seed, never a clone of the Owner device's sync identity or journal.
    for (const table of [
      'projectflow_sync_metadata', 'projectflow_sync_change_queue', 'projectflow_sync_outbox',
      'projectflow_sync_record_state', 'projectflow_sync_receipts', 'projectflow_sync_conflicts',
      'projectflow_sync_devices', 'projectflow_local_device_keys',
    ]) {
      try { db.run('DELETE FROM ' + table) } catch { /* Older schema versions may not have created this table. */ }
    }
    try { db.run(\"DELETE FROM projectflow_metadata WHERE metadata_key LIKE 'sync:%' OR metadata_key LIKE 'device:%'\") } catch { /* Legacy metadata table is optional. */ }
    database = Buffer.from(db.export())
  } finally { db.close() }

  const workspaceId = arg('--workspace-id')
  if (!workspaceId?.trim()) throw new Error('Pass --workspace-id with the stable workspace identifier.')
  await mkdir(output, { recursive: true })
  const files = {
    'projectflow.sqlite': database,
    'owner-profile.json': profileBytes,
    'owner-public.pem': publicKeyBytes,
  }
  for (const [name, bytes] of Object.entries(files)) {
    const destination = join(output, name)
    try { await stat(destination); throw new Error('Refusing to overwrite existing bootstrap file: ' + destination) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code !== 'ENOENT') throw error
      if (!(error instanceof Error) || !('code' in error)) throw error
    }
    await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 })
  }
  const manifest = {
    format: FORMAT,
    version: VERSION,
    workspaceId: workspaceId.trim(),
    createdAt: new Date().toISOString(),
    ownerUserId: payload.userId,
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [
      name, { bytes: bytes.length, sha256: hash(bytes) },
    ])),
  }
  manifest.signatureBase64Url = sign(null, Buffer.from(JSON.stringify(manifest)), createPrivateKey(privateKeyBytes)).toString('base64url')
  await writeFile(join(output, 'bootstrap-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  process.stdout.write('Validated ProjectFlow bootstrap snapshot created at ' + output + '.\n')
  process.stdout.write('Copy this folder to the SharePoint bootstrap location. Never include security.sqlite or owner-private.pem.\n')
}

main().catch(error => {
  process.stderr.write('ProjectFlow bootstrap publisher: ' + (error instanceof Error ? error.message : 'operation failed') + '\n')
  process.exitCode = 1
})
