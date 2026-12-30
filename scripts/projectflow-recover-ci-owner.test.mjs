import { execFileSync } from 'node:child_process'
import { pbkdf2Sync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, describe, expect, it } from 'vitest'
import { recoverCiOwner } from './projectflow-recover-ci-owner.mjs'

const root = process.cwd()
const ownerUtility = join(root, 'scripts/projectflow-owner.mjs')
const roots = []

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), 'projectflow-ci-owner-recovery-'))
  roots.push(temporary)
  const appRoot = join(temporary, 'ProjectFlow', 'App')
  const dataRoot = join(temporary, 'ProjectFlow', 'Data')
  const ownerDir = join(dataRoot, 'Owner')
  const businessDir = join(dataRoot, 'data')
  await mkdir(join(appRoot, 'dist', 'data'), { recursive: true })
  await mkdir(ownerDir, { recursive: true })
  await mkdir(businessDir, { recursive: true })

  const account = {
    username: 'Jayaprakash.G',
    userId: 'platform-admin-jayaprakash-g',
    displayName: 'Jayaprakash G',
    email: 'platform-admin@projectflow.local',
    workspaceRole: 'Administrator',
    status: 'Active',
    salt: '0123456789abcdef0123456789abcdef',
    passwordHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    createdAt: '2026-12-17T19:09:54.136Z',
  }
  await writeFile(join(appRoot, 'dist', 'data', 'projectflow-accounts.json'), JSON.stringify({
    version: 1, kdf: 'PBKDF2-SHA-256', iterations: 600_000, accounts: [account],
  }))
  // Simulate the stale CI runner lock accidentally included in the old portable package.
  await writeFile(join(dataRoot, 'runtime.lock'), JSON.stringify({ pid: 99999999, startedAt: '2026-12-29T18:27:54.214Z', nonce: 'ci-smoke-test-lock' }))

  execFileSync(process.execPath, [ownerUtility, 'keygen', '--key-dir', ownerDir], { cwd: root })
  const input = JSON.stringify({
    username: 'ci-owner',
    displayName: 'CI Owner',
    email: 'ci@example.invalid',
    password: 'CI-Only-Test-Password-2026!',
    confirmation: 'CI-Only-Test-Password-2026!',
  })
  execFileSync(process.execPath, [
    ownerUtility, 'provision', '--key-dir', ownerDir,
    '--data-dir', businessDir, '--input-stdin',
  ], { cwd: root, input, encoding: 'utf8' })

  const SQL = await initSqlJs()
  const businessPath = join(businessDir, 'projectflow.sqlite')
  const business = new SQL.Database(new Uint8Array(await readFile(businessPath)))
  try {
    business.run(
      "INSERT INTO projectflow_entities (collection,id,payload_json) VALUES ('projects','keep-project',?)",
      [JSON.stringify({ id: 'keep-project', name: 'Preserve this project record' })],
    )
    business.run(
      'CREATE TABLE projectflow_local_credentials ('
      + 'user_id TEXT PRIMARY KEY, username TEXT NOT NULL, username_normalized TEXT NOT NULL UNIQUE, '
      + 'password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, password_algorithm TEXT NOT NULL, '
      + 'password_iterations INTEGER NOT NULL, created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL)',
    )
    const ci = JSON.parse(await readFile(join(ownerDir, 'owner-profile.json'), 'utf8')).payload
    business.run(
      'INSERT INTO projectflow_local_credentials VALUES (?,?,?,?,?,?,?,?,?)',
      [ci.userId,'ci-owner','ci-owner','old-salt','old-hash','PBKDF2-SHA-256',600_000,ci.createdAt,ci.createdAt],
    )
    await writeFile(businessPath, Buffer.from(business.export()))
  } finally {
    business.close()
  }
  return { appRoot, dataRoot, ownerDir, businessPath, businessDir, account }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('ProjectFlow CI Owner recovery', () => {
  it('replaces only the exact CI test Owner and preserves unrelated workspace data', async () => {
    const f = await fixture()
    const oldPrivateKey = await readFile(join(f.ownerDir, 'owner-private.pem'), 'utf8')
    const result = await recoverCiOwner({
      appRoot: f.appRoot,
      dataRoot: f.dataRoot,
      password: 'A-New-Local-Owner-Password-2026!',
      now: '2026-12-30T12:00:00.000Z',
    })
    expect(result.username).toBe(f.account.username)
    expect(result.userId).toBe(f.account.userId)

    const SQL = await initSqlJs()
    const business = new SQL.Database(new Uint8Array(await readFile(f.businessPath)))
    const credentials = new SQL.Database(new Uint8Array(await readFile(join(f.businessDir, 'security.sqlite'))))
    try {
      const user = JSON.parse(String(business.exec(
        "SELECT payload_json FROM projectflow_entities WHERE collection='users' AND id=?",
        [f.account.userId],
      )[0].values[0][0]))
      expect(user.displayName).toBe(f.account.displayName)
      expect(user.email).toBe(f.account.email)
      expect(user.workspaceRoles).toEqual(['Administrator'])

      const project = JSON.parse(String(business.exec(
        "SELECT payload_json FROM projectflow_entities WHERE collection='projects' AND id='keep-project'",
      )[0].values[0][0]))
      expect(project.name).toBe('Preserve this project record')

      const workspaceCredential = business.exec(
        'SELECT username, password_salt, password_hash, password_iterations FROM projectflow_local_credentials WHERE user_id=?',
        [f.account.userId],
      )[0].values[0]
      expect(String(workspaceCredential[0])).toBe(f.account.username)
      const workspaceDigest = pbkdf2Sync('A-New-Local-Owner-Password-2026!', Buffer.from(String(workspaceCredential[1]), 'hex'),
        Number(workspaceCredential[3]), 32, 'sha256').toString('hex')
      expect(workspaceDigest).toBe(String(workspaceCredential[2]))

      const legacyCredential = credentials.exec(
        'SELECT user_id, username, password_hash_hex, salt_hex FROM projectflow_local_credentials',
      )[0].values[0]
      expect(String(legacyCredential[0])).toBe(f.account.userId)
      expect(String(legacyCredential[1])).toBe(f.account.username)
      const legacyDigest = pbkdf2Sync('A-New-Local-Owner-Password-2026!', Buffer.from(String(legacyCredential[3]), 'hex'),
        600_000, 32, 'sha256').toString('hex')
      expect(legacyDigest).toBe(String(legacyCredential[2]))
      const ownerId = String(credentials.exec(
        "SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key='owner_user_id'",
      )[0].values[0][0])
      expect(ownerId).toBe(f.account.userId)
    } finally {
      business.close()
      credentials.close()
    }

    const profileFile = JSON.parse(await readFile(join(f.ownerDir, 'owner-profile.json'), 'utf8'))
    expect(profileFile.payload.username).toBe(f.account.username)
    expect(profileFile.payload.userId).toBe(f.account.userId)
    expect(await readFile(join(f.ownerDir, 'owner-private.pem'), 'utf8')).not.toBe(oldPrivateKey)
    expect(await readFile(join(result.backupRoot, 'projectflow.sqlite'))).toBeTruthy()
    expect(await readFile(join(result.backupRoot, 'security.sqlite'))).toBeTruthy()
    await expect(readFile(join(f.dataRoot, 'runtime.lock'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(result.backupRoot, 'runtime.lock'), 'utf8')).toContain('ci-smoke-test-lock')
    await expect(readFile(join(result.backupRoot, 'Owner', 'owner-private.pem'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses recovery if another workspace record refers to the CI identity', async () => {
    const f = await fixture()
    const profile = JSON.parse(await readFile(join(f.ownerDir, 'owner-profile.json'), 'utf8'))
    const SQL = await initSqlJs()
    const business = new SQL.Database(new Uint8Array(await readFile(f.businessPath)))
    try {
      business.run(
        "INSERT INTO projectflow_entities (collection,id,payload_json) VALUES ('audit','ci-reference',?)",
        [JSON.stringify({ id: 'ci-reference', actorId: profile.payload.userId })],
      )
      await writeFile(f.businessPath, Buffer.from(business.export()))
    } finally { business.close() }

    const beforeBusiness = await readFile(f.businessPath)
    const beforeCredentials = await readFile(join(f.businessDir, 'security.sqlite'))
    await expect(recoverCiOwner({
      appRoot: f.appRoot, dataRoot: f.dataRoot, password: 'A-New-Local-Owner-Password-2026!',
    })).rejects.toThrow(/referenced by existing records/i)
    expect(await readFile(f.businessPath)).toEqual(beforeBusiness)
    expect(await readFile(join(f.businessDir, 'security.sqlite'))).toEqual(beforeCredentials)
  })

  it('refuses an Owner identity that is not the exact CI smoke-test profile', async () => {
    const f = await fixture()
    const profilePath = join(f.ownerDir, 'owner-profile.json')
    const profile = JSON.parse(await readFile(profilePath, 'utf8'))
    profile.payload.username = 'someone-else'
    await writeFile(profilePath, JSON.stringify(profile))
    await expect(recoverCiOwner({
      appRoot: f.appRoot, dataRoot: f.dataRoot, password: 'A-New-Local-Owner-Password-2026!',
    })).rejects.toThrow(/not the recognised CI smoke-test identity/i)
  })
})
