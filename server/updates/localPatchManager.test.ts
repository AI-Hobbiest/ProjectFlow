import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyStagedProjectFlowPatch,
  stageProjectFlowPatchArchive,
} from './localPatchManager'

const roots: string[] = []
const runtimePlatform = process.platform === 'win32' && process.arch === 'x64'
  ? 'windows-x64'
  : process.platform === 'darwin' && process.arch === 'arm64' ? 'macos-arm64' : undefined

function crc32(value: Buffer): number {
  let crc = 0xffffffff
  for (const byte of value) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function makeZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const compressed = deflateRawSync(file.content)
    const checksum = crc32(file.content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(file.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x0314, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(file.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt32LE(0x81a40000, 38)
    central.writeUInt32LE(localOffset, 42)
    centralParts.push(central, name)
    localOffset += local.length + name.length + compressed.length
  }

  const centralData = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralData.length, 12)
  end.writeUInt32LE(localOffset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralData, end])
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'projectflow-in-app-update-'))
  roots.push(root)
  const appRoot = join(root, 'ProjectFlow', 'App')
  const dataRoot = join(root, 'private-data')
  await mkdir(join(appRoot, 'scripts'), { recursive: true })
  await mkdir(join(appRoot, 'dist'), { recursive: true })
  await mkdir(dataRoot, { recursive: true })
  await writeFile(join(appRoot, 'installed-version.json'), JSON.stringify({
    product: 'ProjectFlow',
    version: '1.0.0',
    platform: runtimePlatform,
  }))
  await writeFile(join(appRoot, 'scripts', 'apply-projectflow-patch.mjs'), await readFile(
    join(process.cwd(), 'scripts', 'apply-projectflow-patch.mjs'),
  ))
  await writeFile(join(dataRoot, 'workspace.sqlite'), 'preserve-this-database')
  const payload = Buffer.from('patched application bundle')
  const staticDirectoryData = Buffer.from('published account directory')
  const manifest = Buffer.from(JSON.stringify({
    format: 'projectflow-incremental-patch',
    schemaVersion: 1,
    patchId: '1.0.0-to-1.0.1',
    fromVersion: '1.0.0',
    toVersion: '1.0.1',
    platform: runtimePlatform,
    files: [
      {
        operation: 'put',
        path: 'dist/application.js',
        sha256: createHash('sha256').update(payload).digest('hex'),
      },
      {
        operation: 'put',
        path: 'dist/data/projectflow-accounts.json',
        sha256: createHash('sha256').update(staticDirectoryData).digest('hex'),
      },
    ],
  }))
  const archive = makeZip([
    { name: 'patch-manifest.json', content: manifest },
    { name: 'payload/dist/application.js', content: payload },
    { name: 'payload/dist/data/projectflow-accounts.json', content: staticDirectoryData },
  ])
  return { appRoot, dataRoot, archive }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('local in-app patch manager', () => {
  it('validates a ZIP patch, applies it, and keeps private workspace data unchanged', async () => {
    if (!runtimePlatform) return
    const f = await fixture()
    const stage = await stageProjectFlowPatchArchive(f.archive, f.appRoot)
    expect(stage.fromVersion).toBe('1.0.0')
    expect(stage.toVersion).toBe('1.0.1')
    expect(stage.platform).toBe(runtimePlatform)
    expect(stage.fileCount).toBe(2)

    const result = await applyStagedProjectFlowPatch(stage.token, f.appRoot, f.dataRoot)
    expect(result.version).toBe('1.0.1')
    expect(await readFile(join(f.appRoot, 'dist', 'application.js'), 'utf8')).toBe('patched application bundle')
    expect(await readFile(join(f.appRoot, 'dist', 'data', 'projectflow-accounts.json'), 'utf8')).toBe('published account directory')
    expect(await readFile(join(f.dataRoot, 'workspace.sqlite'), 'utf8')).toBe('preserve-this-database')
    const installed = JSON.parse(await readFile(join(f.appRoot, 'installed-version.json'), 'utf8')) as { version: string }
    expect(installed.version).toBe('1.0.1')
  })

  it('rejects a ZIP with a path traversal entry before extracting any file', async () => {
    if (!runtimePlatform) return
    const f = await fixture()
    const archive = makeZip([{ name: '../outside.txt', content: Buffer.from('nope') }])
    await expect(stageProjectFlowPatchArchive(archive, f.appRoot)).rejects.toThrow(/unsafe file path/i)
  })

  it('rejects attempts to modify a top-level private Data folder', async () => {
    if (!runtimePlatform) return
    const f = await fixture()
    const payload = Buffer.from('must never be installed into private data')
    const manifest = Buffer.from(JSON.stringify({
      format: 'projectflow-incremental-patch',
      schemaVersion: 1,
      fromVersion: '1.0.0',
      toVersion: '1.0.1',
      platform: runtimePlatform,
      files: [{
        operation: 'put',
        path: 'Data/credentials.json',
        sha256: createHash('sha256').update(payload).digest('hex'),
      }],
    }))
    const archive = makeZip([
      { name: 'patch-manifest.json', content: manifest },
      { name: 'payload/Data/credentials.json', content: payload },
    ])
    await expect(stageProjectFlowPatchArchive(archive, f.appRoot)).rejects.toThrow(/protected user data/i)
  })

  it('rejects an archive whose source version does not match the installation', async () => {
    if (!runtimePlatform) return
    const f = await fixture()
    const manifest = Buffer.from(JSON.stringify({
      format: 'projectflow-incremental-patch',
      schemaVersion: 1,
      fromVersion: '9.9.9',
      toVersion: '10.0.0',
      platform: runtimePlatform,
      files: [{ operation: 'delete', path: 'dist/old.js' }],
    }))
    const archive = makeZip([{ name: 'patch-manifest.json', content: manifest }])
    await expect(stageProjectFlowPatchArchive(archive, f.appRoot)).rejects.toThrow(/requires ProjectFlow 9\.9\.9/i)
  })
})
