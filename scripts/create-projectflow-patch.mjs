import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

const [previousArg, currentArg, fromVersion, toVersion, platform, outputArg] = process.argv.slice(2)
if (!previousArg || !currentArg || !fromVersion || !toVersion || !platform || !outputArg) {
  throw new Error('Usage: node create-projectflow-patch.mjs <previous-payload> <current-payload> <from-version> <to-version> <windows-x64|macos-arm64> <output-folder>')
}
if (!['windows-x64', 'macos-arm64'].includes(platform)) throw new Error('Unsupported patch platform.')
const previousRoot = resolve(previousArg)
const currentRoot = resolve(currentArg)
const outputRoot = resolve(outputArg)
const payloadRoot = join(outputRoot, 'payload')

const previousMetadata = JSON.parse(await readFile(join(previousRoot, 'installed-version.json'), 'utf8'))
const currentMetadata = JSON.parse(await readFile(join(currentRoot, 'installed-version.json'), 'utf8'))
if (previousMetadata.version !== fromVersion || currentMetadata.version !== toVersion) {
  throw new Error('Baseline/current payload version metadata does not match the requested patch versions.')
}
if (previousMetadata.platform !== platform || currentMetadata.platform !== platform) {
  throw new Error('Baseline/current payload platform metadata does not match the requested patch platform.')
}

async function walk(root, folder = root) {
  const result = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) result.push(...await walk(root, path))
    else if (entry.isFile()) result.push(relative(root, path).split(sep).join('/'))
    else throw new Error('Patch payload cannot contain symlinks or special files: ' + path)
  }
  return result
}
async function hash(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}
function protectedPath(path) {
  const p = path.toLowerCase()
  return p.startsWith('data/') || p.startsWith('owner/') || p.includes('/data/')
    || p.includes('/owner/') || p.startsWith('.projectflow-update-backups/')
    || p === 'installed-version.json'
}
await rm(outputRoot, { recursive: true, force: true })
await mkdir(payloadRoot, { recursive: true })
const oldFiles = new Set(await walk(previousRoot))
const newFiles = new Set(await walk(currentRoot))
const files = []
for (const path of [...newFiles].sort()) {
  if (path.toLowerCase() === 'installed-version.json') continue
  if (protectedPath(path)) throw new Error('Application payload contains protected user data: ' + path)
  const source = join(currentRoot, path)
  const oldPath = join(previousRoot, path)
  const unchanged = oldFiles.has(path) && await hash(source) === await hash(oldPath)
  if (unchanged) continue
  if (path.startsWith('Runtime/') || path.startsWith('Resources/Runtime/')) {
    throw new Error('Bundled runtime changes require a full installer; routine application patches cannot replace the active Node.js runtime.')
  }
  const destination = join(payloadRoot, path)
  await mkdir(dirname(destination), { recursive: true })
  await cp(source, destination)
  files.push({ operation: 'put', path, sha256: await hash(source) })
}
for (const path of [...oldFiles].sort()) {
  if (path.toLowerCase() === 'installed-version.json') continue
  if (protectedPath(path)) throw new Error('Previous payload contains protected user data: ' + path)
  if (!newFiles.has(path)) {
    if (path.startsWith('Runtime/') || path.startsWith('Resources/Runtime/')) {
      throw new Error('Removing bundled runtime files requires a full installer.')
    }
    files.push({ operation: 'delete', path })
  }
}
if (!files.length) throw new Error('No application files changed; no patch is required.')
const manifest = {
  format: 'projectflow-incremental-patch',
  schemaVersion: 1,
  patchId: fromVersion + '-to-' + toVersion + '-' + platform,
  fromVersion,
  toVersion,
  platform,
  generatedAtUtc: new Date().toISOString(),
  files,
}
await writeFile(join(outputRoot, 'patch-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
process.stdout.write('Created ' + files.length + '-file delta patch for ' + platform + ': ' + outputRoot + '\n')
