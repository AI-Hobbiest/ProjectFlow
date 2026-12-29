import { createHash } from 'node:crypto'
import { access, copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const PATCH_ROOT = resolve(process.argv[2] ?? '')
const INSTALL_ROOT = resolve(process.argv[3] ?? '')
const DATA_ROOT = process.env.PROJECTFLOW_HOME
  ? resolve(process.env.PROJECTFLOW_HOME)
  : ''
const manifestPath = join(PATCH_ROOT, 'patch-manifest.json')
const backupRoot = join(INSTALL_ROOT, '.projectflow-update-backups')
const VERSION_FILE = join(INSTALL_ROOT, 'installed-version.json')

function fail(message) {
  throw new Error(message)
}

function isInside(parent, candidate) {
  const relativePath = relative(parent, candidate)
  return relativePath !== '' && relativePath !== '..'
    && !relativePath.startsWith('..' + sep) && !isAbsolute(relativePath)
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.startsWith('/')
    || value.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('Patch contains an unsafe file path.')
  }
  const lower = value.toLowerCase()
  if (lower.startsWith('data/') || lower.startsWith('owner/') || lower.startsWith('.projectflow-update-backups/')
    || lower === 'installed-version.json' || lower.startsWith('runtime/')
    || lower.startsWith('resources/runtime/')) {
    fail('Patch attempted to modify protected user data or installer metadata.')
  }
  return value
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

async function main() {
  if (!process.argv[2] || !process.argv[3]) {
    fail('Usage: node apply-projectflow-patch.mjs <patch-folder> <installation-folder>')
  }
  if (!await exists(manifestPath)) fail('Patch manifest is missing.')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (manifest.format !== 'projectflow-incremental-patch' || manifest.schemaVersion !== 1
    || !/^\d+\.\d+\.\d+/.test(manifest.fromVersion ?? '')
    || !/^\d+\.\d+\.\d+/.test(manifest.toVersion ?? '')
    || manifest.fromVersion === manifest.toVersion
    || !['windows-x64', 'macos-arm64'].includes(manifest.platform)
    || !Array.isArray(manifest.files) || manifest.files.length < 1) {
    fail('Patch manifest is invalid or unsupported.')
  }

  const installed = JSON.parse(await readFile(VERSION_FILE, 'utf8'))
  if (installed.version !== manifest.fromVersion) {
    fail('This patch requires ProjectFlow ' + manifest.fromVersion + ', but this installation is ' + installed.version + '.')
  }
  if (installed.platform !== manifest.platform) {
    fail('This patch is for ' + manifest.platform + ', not the installed platform ' + installed.platform + '.')
  }
  const dataRoot = DATA_ROOT || resolve(INSTALL_ROOT, '..', '..', 'ProjectFlow-UserData')
  if (isInside(INSTALL_ROOT, dataRoot) || isInside(dataRoot, INSTALL_ROOT)) {
    fail('The user data directory must remain separate from the application installation.')
  }

  const entries = []
  const seen = new Set()
  for (const item of manifest.files) {
    const relative = safeRelativePath(item.path)
    if (seen.has(relative) || !['put', 'delete'].includes(item.operation)) fail('Patch file list contains a duplicate or unsupported operation.')
    seen.add(relative)
    const source = resolve(PATCH_ROOT, 'payload', relative)
    const target = resolve(INSTALL_ROOT, relative)
    if (!isInside(PATCH_ROOT, source) || !isInside(INSTALL_ROOT, target)) fail('Patch path escaped its allowed folder.')
    if (item.operation === 'put') {
      if (!/^[a-f0-9]{64}$/i.test(item.sha256 ?? '')) fail('Patch file hash is invalid: ' + relative)
      if (!await exists(source)) fail('Patch payload is missing: ' + relative)
      const sourceInfo = await lstat(source)
      if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile()) fail('Patch payload must be a regular file: ' + relative)
      if ((await sha256(source)).toLowerCase() !== item.sha256.toLowerCase()) fail('Patch payload checksum failed: ' + relative)
    } else if (await exists(source)) {
      fail('Delete operation unexpectedly contains a payload file: ' + relative)
    }

    // Validate every destination (including deletes) before the first write.
    let parent = dirname(target)
    while (isInside(INSTALL_ROOT, parent)) {
      if (await exists(parent)) {
        const parentInfo = await lstat(parent)
        if (parentInfo.isSymbolicLink()) fail('Installation path contains a symbolic link: ' + relative)
        if (!parentInfo.isDirectory()) fail('Installation path parent is not a directory: ' + relative)
      }
      parent = dirname(parent)
    }
    if (await exists(target)) {
      const targetInfo = await lstat(target)
      if (targetInfo.isSymbolicLink()) fail('Refusing to modify a symbolic link: ' + relative)
      if (!targetInfo.isFile()) fail('Patch target must be a regular file: ' + relative)
    }
    entries.push({ relative, operation: item.operation, source, target })
  }

  const backupDir = join(backupRoot, new Date().toISOString().replace(/[:.]/g, '-'))
  await mkdir(backupDir, { recursive: true })
  const backedUp = []
  try {
    for (const entry of entries) {
      if (await exists(entry.target)) {
        const backup = join(backupDir, entry.relative)
        await mkdir(dirname(backup), { recursive: true })
        await copyFile(entry.target, backup)
        backedUp.push({ target: entry.target, backup })
      } else {
        backedUp.push({ target: entry.target, backup: null })
      }
    }

    for (const entry of entries) {
      if (entry.operation === 'delete') {
        await rm(entry.target, { force: true })
      } else {
        await mkdir(dirname(entry.target), { recursive: true })
        const temporary = entry.target + '.projectflow-update.tmp'
        await copyFile(entry.source, temporary)
        await rename(temporary, entry.target)
      }
    }

    const nextVersion = {
      product: 'ProjectFlow',
      version: manifest.toVersion,
      platform: manifest.platform,
      installedAt: new Date().toISOString(),
      patchId: manifest.patchId ?? manifest.toVersion,
    }
    const tempVersion = VERSION_FILE + '.tmp'
    await writeFile(tempVersion, JSON.stringify(nextVersion, null, 2) + '\n', 'utf8')
    await rename(tempVersion, VERSION_FILE)
  } catch (error) {
    const rollbackErrors = []
    for (const item of backedUp.reverse()) {
      try {
        if (item.backup) {
          await mkdir(dirname(item.target), { recursive: true })
          await copyFile(item.backup, item.target)
        } else {
          // A failed later write may have a non-directory ancestor. In that case
          // there is no created target to remove; do not abort restoration of
          // earlier files.
          await rm(item.target, { force: true }).catch(rollbackError => {
            if (!['ENOENT', 'ENOTDIR'].includes(rollbackError?.code)) throw rollbackError
          })
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError instanceof Error ? rollbackError.message : String(rollbackError))
      }
    }
    const rollbackStatus = rollbackErrors.length
      ? ' Rollback also reported: ' + rollbackErrors.join('; ')
      : ' Original application files were restored.'
    throw new Error('Patch failed.' + rollbackStatus + ' ' + (error instanceof Error ? error.message : 'Unknown error'))
  }

  process.stdout.write('ProjectFlow updated to ' + manifest.toVersion + '. User data was not modified.\n')
  process.stdout.write('Rollback files retained at ' + backupDir + '\n')
}

main().catch(error => {
  process.stderr.write('ProjectFlow patch not applied: ' + (error instanceof Error ? error.message : 'Unknown error') + '\n')
  process.exitCode = 1
})
