import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, describe, expect, it } from 'vitest'

const root = process.cwd()
const ownerUtility = join(root, 'scripts/projectflow-owner.mjs')
const publisher = join(root, 'scripts/create-projectflow-bootstrap.mjs')
const importer = join(root, 'scripts/projectflow-bootstrap.mjs')
const enrolment = join(root, 'scripts/projectflow-enrolment.mjs')
let temporaryRoot

function run(script, args, input) {
  return execFileSync(process.execPath, [script, ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

afterEach(async () => {
  if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true })
  temporaryRoot = undefined
})

describe('single-Owner bootstrap and non-Owner enrolment', () => {
  it('publishes a signed clean snapshot and enrols a regular user without copying Owner credentials', async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), 'projectflow-bootstrap-test-'))
    const ownerDir = join(temporaryRoot, 'owner', 'Owner')
    const ownerData = join(temporaryRoot, 'owner', 'data')
    const bootstrapDir = join(temporaryRoot, 'sharepoint-bootstrap')
    const joinedRoot = join(temporaryRoot, 'joined')
    const joinedData = join(joinedRoot, 'data')
    const invitationPath = join(temporaryRoot, 'regular-user-invitation.json')
    await mkdir(ownerDir, { recursive: true })

    run(ownerUtility, ['keygen', '--key-dir', ownerDir])
    const ownerInput = JSON.stringify({
      username: 'workspace-owner',
      displayName: 'Workspace Owner',
      email: 'owner@example.invalid',
      password: 'Owner-Test-Password-2026!',
      confirmation: 'Owner-Test-Password-2026!',
    })
    run(ownerUtility, ['provision', '--key-dir', ownerDir, '--data-dir', ownerData, '--input-stdin'], ownerInput)

    const databasePath = join(ownerData, 'projectflow.sqlite')
    const SQL = await initSqlJs()
    const db = new SQL.Database(new Uint8Array(await readFile(databasePath)))
    const now = new Date().toISOString()
    const regularUser = {
      id: 'regular-user-001',
      displayName: 'Regular User',
      email: 'regular@example.invalid',
      workspaceRole: 'Project Manager',
      workspaceRoles: ['Project Manager'],
      status: 'Active',
      createdAt: now,
      updatedAt: now,
    }
    db.run(
      'INSERT INTO projectflow_entities (collection, id, payload_json) VALUES (?, ?, ?)',
      ['users', regularUser.id, JSON.stringify(regularUser)],
    )
    db.run('CREATE TABLE projectflow_sync_metadata (metadata_key TEXT PRIMARY KEY, metadata_value_json TEXT)')
    db.run('INSERT INTO projectflow_sync_metadata VALUES (?, ?)', ['test-sync-secret', 'must-not-be-copied'])
    db.run('CREATE TABLE projectflow_local_device_keys (hub_id TEXT PRIMARY KEY, device_id TEXT NOT NULL)')
    db.run('INSERT INTO projectflow_local_device_keys VALUES (?, ?)', ['test-hub', 'owner-device'])
    await writeFile(databasePath, Buffer.from(db.export()))
    db.close()

    const workspaceId = 'test-workspace-001'
    run(publisher, [
      '--database', databasePath,
      '--owner-profile', join(ownerDir, 'owner-profile.json'),
      '--owner-public-key', join(ownerDir, 'owner-public.pem'),
      '--owner-private-key', join(ownerDir, 'owner-private.pem'),
      '--workspace-id', workspaceId,
      '--output', bootstrapDir,
    ])
    const sourceAfterPublish = new SQL.Database(new Uint8Array(await readFile(databasePath)))
    const publishedSnapshot = new SQL.Database(new Uint8Array(await readFile(join(bootstrapDir, 'projectflow.sqlite'))))
    try {
      expect(sourceAfterPublish.exec('SELECT COUNT(*) FROM projectflow_sync_metadata')[0].values[0][0]).toBe(1)
      expect(publishedSnapshot.exec('SELECT COUNT(*) FROM projectflow_sync_metadata')[0].values[0][0]).toBe(0)
      expect(publishedSnapshot.exec('SELECT COUNT(*) FROM projectflow_local_device_keys')[0].values[0][0]).toBe(0)
    } finally {
      sourceAfterPublish.close()
      publishedSnapshot.close()
    }

    run(enrolment, [
      'invite',
      '--key-dir', ownerDir,
      '--database', databasePath,
      '--workspace-id', workspaceId,
      '--user-id', regularUser.id,
      '--output', invitationPath,
    ])

    run(importer, ['--source', bootstrapDir, '--data-dir', joinedData])
    const userInput = JSON.stringify({
      password: 'Regular-User-Password-2026!',
      confirmation: 'Regular-User-Password-2026!',
    })
    run(enrolment, [
      'enrol',
      '--bootstrap-dir', join(joinedRoot, 'Owner'),
      '--invitation', invitationPath,
      '--data-dir', joinedData,
    ], userInput)

    const credentials = new SQL.Database(new Uint8Array(await readFile(join(joinedData, 'security.sqlite'))))
    try {
      const ownerId = String(credentials.exec("SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key = 'owner_user_id'")[0].values[0][0])
      const deviceUserId = String(credentials.exec("SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key = 'local_device_user_id'")[0].values[0][0])
      const accountCount = Number(credentials.exec('SELECT COUNT(*) FROM projectflow_local_credentials')[0].values[0][0])
      expect(ownerId).not.toBe(regularUser.id)
      expect(deviceUserId).toBe(regularUser.id)
      expect(accountCount).toBe(1)
    } finally {
      credentials.close()
    }

    expect(await readFile(join(joinedRoot, 'Owner', 'owner-public.pem'), 'utf8')).toContain('PUBLIC KEY')
    await expect(readFile(join(joinedRoot, 'Owner', 'owner-private.pem'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(joinedData, 'security.sqlite'))).resolves.toBeTruthy()
  }, 30_000)
})
