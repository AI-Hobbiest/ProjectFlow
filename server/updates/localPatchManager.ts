import { createHash, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { inflateRawSync } from 'node:zlib'
import { spawnSync } from 'node:child_process'
import {
  access, mkdir, mkdtemp, readFile, rm, writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'

const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024
const MAX_TOTAL_EXPANDED_BYTES = 180 * 1024 * 1024
const MAX_FILE_EXPANDED_BYTES = 80 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 2500
const STAGE_TTL_MS = 30 * 60 * 1000

type PatchOperation = {
  path: string
  operation: 'put' | 'delete'
  sha256?: string
}
type PatchManifest = {
  format: string
  schemaVersion: number
  patchId?: string
  fromVersion: string
  toVersion: string
  platform: 'windows-x64' | 'macos-arm64'
  generatedAtUtc?: string
  files: PatchOperation[]
}
type StagedPatch = {
  root: string
  expiresAt: number
  manifest: PatchManifest
  installedVersion: string
  expandedBytes: number
}
export type PatchStageSummary = {
  token: string
  patchId: string
  fromVersion: string
  toVersion: string
  platform: string
  fileCount: number
  expandedBytes: number
  expiresAtUtc: string
  files: string[]
}
export type PatchApplyResult = {
  version: string
  output: string
}

const stagedPatches = new Map<string, StagedPatch>()

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
  }
  return value >>> 0
})

function crc32(value: Buffer): number {
  let crc = 0xffffffff
  for (const byte of value) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function safeArchivePath(value: string): string {
  if (!value || value.includes('\\') || value.startsWith('/') || /^[a-zA-Z]:/.test(value)
    || value.includes('\0') || value.split('/').some(part => part === '..' || part === '.')) {
    throw new Error('The patch ZIP contains an unsafe file path.')
  }
  const normalized = value.replace(/\/+$/, '')
  if (!normalized || normalized.split('/').some(part => !part)) {
    throw new Error('The patch ZIP contains an invalid file path.')
  }
  return normalized
}

function isProtectedInstallPath(value: string): boolean {
  const lower = value.toLowerCase()
  // Private installation data is not under App; protect only top-level legacy
  // data/owner folders, not public static files such as dist/data/*.json.
  return lower.startsWith('data/') || lower.startsWith('owner/')
    || lower.startsWith('.projectflow-update-backups/')
    || lower === 'installed-version.json'
    || lower.startsWith('runtime/')
    || lower.startsWith('resources/runtime/')
}

function currentPlatform(): PatchManifest['platform'] {
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos-arm64'
  throw new Error('In-app patching is supported only on Windows x64 and Apple Silicon macOS portable installations.')
}

function findEndOfCentralDirectory(archive: Buffer): number {
  const minimum = Math.max(0, archive.length - 22 - 0xffff)
  for (let offset = archive.length - 22; offset >= minimum; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      const commentLength = archive.readUInt16LE(offset + 20)
      if (offset + 22 + commentLength === archive.length) return offset
    }
  }
  throw new Error('The selected file is not a valid ZIP archive.')
}

function extractZipEntries(archive: Buffer): Map<string, Buffer> {
  if (archive.length < 22 || archive.length > MAX_ARCHIVE_BYTES) {
    throw new Error('The patch ZIP must be between 22 bytes and 30 MB.')
  }
  const endOffset = findEndOfCentralDirectory(archive)
  const diskNumber = archive.readUInt16LE(endOffset + 4)
  const centralDisk = archive.readUInt16LE(endOffset + 6)
  const entriesOnDisk = archive.readUInt16LE(endOffset + 8)
  const entryCount = archive.readUInt16LE(endOffset + 10)
  const centralSize = archive.readUInt32LE(endOffset + 12)
  const centralOffset = archive.readUInt32LE(endOffset + 16)
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount
    || entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('Multi-volume and ZIP64 patch archives are not supported.')
  }
  if (entryCount < 1 || entryCount > MAX_ARCHIVE_ENTRIES
    || centralOffset + centralSize > endOffset) {
    throw new Error('The patch ZIP directory is invalid or contains too many files.')
  }

  const entries = new Map<string, Buffer>()
  const foldedNames = new Set<string>()
  let pointer = centralOffset
  let expandedTotal = 0
  for (let index = 0; index < entryCount; index += 1) {
    if (pointer + 46 > archive.length || archive.readUInt32LE(pointer) !== 0x02014b50) {
      throw new Error('The patch ZIP central directory is damaged.')
    }
    const madeBy = archive.readUInt16LE(pointer + 4)
    const flags = archive.readUInt16LE(pointer + 8)
    const method = archive.readUInt16LE(pointer + 10)
    const expectedCrc = archive.readUInt32LE(pointer + 16)
    const compressedSize = archive.readUInt32LE(pointer + 20)
    const expandedSize = archive.readUInt32LE(pointer + 24)
    const nameLength = archive.readUInt16LE(pointer + 28)
    const extraLength = archive.readUInt16LE(pointer + 30)
    const commentLength = archive.readUInt16LE(pointer + 32)
    const diskStart = archive.readUInt16LE(pointer + 34)
    const externalAttributes = archive.readUInt32LE(pointer + 38)
    const localOffset = archive.readUInt32LE(pointer + 42)
    const recordEnd = pointer + 46 + nameLength + extraLength + commentLength
    if (recordEnd > archive.length || diskStart !== 0
      || compressedSize === 0xffffffff || expandedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('The patch ZIP contains an unsupported or damaged directory entry.')
    }
    if ((flags & 0x0001) !== 0 || ![0, 8].includes(method)) {
      throw new Error('The patch ZIP is encrypted or uses an unsupported compression method.')
    }

    const rawName = archive.toString('utf8', pointer + 46, pointer + 46 + nameLength)
    const isDirectory = rawName.endsWith('/')
    const name = safeArchivePath(rawName)
    if (isDirectory) {
      pointer = recordEnd
      continue
    }
    const foldedName = name.toLowerCase()
    if (foldedNames.has(foldedName)) throw new Error('The patch ZIP contains duplicate file entries.')
    foldedNames.add(foldedName)
    const createdOnUnix = (madeBy >>> 8) === 3
    const unixMode = externalAttributes >>> 16
    const unixType = unixMode & 0xf000
    if (createdOnUnix && unixType !== 0 && unixType !== 0x8000) {
      throw new Error('The patch ZIP contains a symbolic link or a non-regular file.')
    }
    if (expandedSize > MAX_FILE_EXPANDED_BYTES) {
      throw new Error('A patch file is larger than the supported safety limit.')
    }
    expandedTotal += expandedSize
    if (expandedTotal > MAX_TOTAL_EXPANDED_BYTES) {
      throw new Error('The expanded patch is larger than the supported safety limit.')
    }

    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('The patch ZIP contains an invalid local file header.')
    }
    const localNameLength = archive.readUInt16LE(localOffset + 26)
    const localExtraLength = archive.readUInt16LE(localOffset + 28)
    const localName = archive.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength)
    if (localName !== rawName) throw new Error('The patch ZIP local and central file names do not match.')
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    const dataEnd = dataOffset + compressedSize
    if (dataOffset < 0 || dataEnd > archive.length) throw new Error('The patch ZIP contains a truncated file.')

    const compressed = archive.subarray(dataOffset, dataEnd)
    let expanded: Buffer
    try {
      expanded = method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: MAX_FILE_EXPANDED_BYTES })
    } catch {
      throw new Error('A patch ZIP file could not be decompressed safely.')
    }
    if (expanded.length !== expandedSize || crc32(expanded) !== expectedCrc) {
      throw new Error('A patch ZIP file failed its integrity check.')
    }
    entries.set(name, expanded)
    pointer = recordEnd
  }
  if (pointer !== centralOffset + centralSize) {
    throw new Error('The patch ZIP central directory length is inconsistent.')
  }
  return entries
}

function validateManifest(
  input: unknown,
  installed: { version: string; platform: string },
  entries: Map<string, Buffer>,
): PatchManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('The patch manifest must contain a JSON object.')
  }
  const manifest = input as PatchManifest
  if (manifest.format !== 'projectflow-incremental-patch' || manifest.schemaVersion !== 1
    || !/^\d+\.\d+\.\d+$/.test(manifest.fromVersion ?? '')
    || !/^\d+\.\d+\.\d+$/.test(manifest.toVersion ?? '')
    || manifest.fromVersion === manifest.toVersion
    || !['windows-x64', 'macos-arm64'].includes(manifest.platform)
    || !Array.isArray(manifest.files) || manifest.files.length < 1
    || manifest.files.length > MAX_ARCHIVE_ENTRIES) {
    throw new Error('The patch manifest is invalid or uses an unsupported format.')
  }
  if (manifest.fromVersion !== installed.version) {
    throw new Error('This patch requires ProjectFlow ' + manifest.fromVersion
      + ', but this installation is ' + installed.version + '.')
  }
  const platform = currentPlatform()
  if (manifest.platform !== platform || installed.platform !== platform) {
    throw new Error('This patch targets ' + manifest.platform + '; this installation is ' + platform + '.')
  }

  const seen = new Set<string>()
  const referencedPayload = new Set<string>()
  for (const item of manifest.files) {
    if (!item || typeof item !== 'object') throw new Error('The patch manifest contains an invalid file entry.')
    const path = safeArchivePath(item.path)
    if (isProtectedInstallPath(path)) {
      throw new Error('The patch attempts to modify protected user data or the bundled runtime.')
    }
    const folded = path.toLowerCase()
    if (seen.has(folded) || !['put', 'delete'].includes(item.operation)) {
      throw new Error('The patch contains a duplicate path or unsupported file operation.')
    }
    seen.add(folded)
    const payloadName = 'payload/' + path
    if (item.operation === 'put') {
      if (!/^[a-f0-9]{64}$/i.test(item.sha256 ?? '')) throw new Error('The SHA-256 value is invalid for ' + path + '.')
      const bytes = entries.get(payloadName)
      if (!bytes) throw new Error('The patch is missing its payload file: ' + path + '.')
      const hash = createHash('sha256').update(bytes).digest('hex')
      if (hash.toLowerCase() !== item.sha256!.toLowerCase()) {
        throw new Error('The payload checksum did not match for ' + path + '.')
      }
      referencedPayload.add(payloadName)
    } else if (entries.has(payloadName)) {
      throw new Error('A delete operation unexpectedly includes payload bytes for ' + path + '.')
    }
  }
  for (const name of entries.keys()) {
    if (name !== 'patch-manifest.json' && !name.startsWith('payload/')) {
      throw new Error('The patch ZIP contains an unexpected file: ' + name + '.')
    }
    if (name.startsWith('payload/') && !referencedPayload.has(name)) {
      throw new Error('The patch ZIP contains an unlisted payload file: ' + name + '.')
    }
  }
  return manifest
}

async function cleanupExpiredStages(): Promise<void> {
  const now = Date.now()
  for (const [token, staged] of stagedPatches) {
    if (staged.expiresAt <= now) {
      stagedPatches.delete(token)
      await rm(staged.root, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

export async function getProjectFlowPatchStatus(appRoot: string) {
  const versionPath = join(resolve(appRoot), 'installed-version.json')
  if (!await pathExists(versionPath)) {
    throw new Error('This portable installation does not include update metadata. Install the update-management bootstrap package first.')
  }
  const installed = JSON.parse(await readFile(versionPath, 'utf8')) as { version?: string; platform?: string }
  return {
    product: 'ProjectFlow',
    version: String(installed.version ?? 'Unknown'),
    platform: String(installed.platform ?? 'Unknown'),
    supportsInAppUpdates: true,
  }
}

export async function stageProjectFlowPatchArchive(
  archive: Buffer,
  appRoot: string,
): Promise<PatchStageSummary> {
  await cleanupExpiredStages()
  for (const [existingToken, existingStage] of stagedPatches) {
    stagedPatches.delete(existingToken)
    await rm(existingStage.root, { recursive: true, force: true }).catch(() => undefined)
  }
  const root = resolve(appRoot)
  const installed = await getProjectFlowPatchStatus(root)
  const entries = extractZipEntries(archive)
  const manifestBytes = entries.get('patch-manifest.json')
  if (!manifestBytes) throw new Error('The ZIP must contain patch-manifest.json at its root.')
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new Error('The patch manifest is not valid JSON.')
  }
  const manifest = validateManifest(rawManifest, installed, entries)
  const expandedBytes = [...entries.values()].reduce((sum, value) => sum + value.length, 0)
  const stageRoot = await mkdtemp(join(tmpdir(), 'projectflow-staged-patch-'))
  try {
    for (const [name, bytes] of entries) {
      const destination = resolve(stageRoot, name)
      const relativePath = relative(stageRoot, destination)
      if (!relativePath || relativePath === '..' || relativePath.startsWith('..' + sep) || isAbsolute(relativePath)) {
        throw new Error('The extracted patch contains a path outside its staging folder.')
      }
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, bytes, { flag: 'wx' })
    }
    const token = randomUUID()
    const expiresAt = Date.now() + STAGE_TTL_MS
    stagedPatches.set(token, { root: stageRoot, expiresAt, manifest, installedVersion: installed.version, expandedBytes })
    return {
      token,
      patchId: manifest.patchId ?? (manifest.fromVersion + '-to-' + manifest.toVersion),
      fromVersion: manifest.fromVersion,
      toVersion: manifest.toVersion,
      platform: manifest.platform,
      fileCount: manifest.files.length,
      expandedBytes,
      expiresAtUtc: new Date(expiresAt).toISOString(),
      files: manifest.files.slice(0, 30).map(item => item.operation.toUpperCase() + ' · ' + item.path),
    }
  } catch (error) {
    await rm(stageRoot, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function applyStagedProjectFlowPatch(
  token: string,
  appRoot: string,
  dataRoot: string,
): Promise<PatchApplyResult> {
  await cleanupExpiredStages()
  const staged = stagedPatches.get(token)
  if (!staged) throw new Error('The staged patch has expired or is no longer available. Upload it again.')
  const root = resolve(appRoot)
  const script = join(root, 'scripts', 'apply-projectflow-patch.mjs')
  if (!await pathExists(script) || !await pathExists(join(root, 'installed-version.json'))) {
    throw new Error('The local patch engine is missing. No application files were changed.')
  }
  const result = spawnSync(process.execPath, [script, staged.root, root], {
    cwd: root,
    env: { ...process.env, PROJECTFLOW_HOME: resolve(dataRoot) },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
  })
  if (result.error) throw new Error('The patch engine could not start: ' + result.error.message)
  if (result.status !== 0) {
    const details = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    throw new Error(details || 'The patch engine rejected the update. The existing application was retained.')
  }
  stagedPatches.delete(token)
  await rm(staged.root, { recursive: true, force: true }).catch(() => undefined)
  return {
    version: staged.manifest.toVersion,
    output: [result.stdout, result.stderr].filter(Boolean).join('\n').trim(),
  }
}
