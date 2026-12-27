import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const roots = []
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'projectflow-patch-test-'))
  roots.push(root)
  const install = join(root, 'install')
  const data = join(root, 'user-data')
  const patch = join(root, 'patch')
  await mkdir(install, { recursive: true })
  await mkdir(data, { recursive: true })
  await mkdir(join(patch, 'payload'), { recursive: true })
  await writeFile(join(install, 'installed-version.json'), JSON.stringify({
    product: 'ProjectFlow', version: '0.1.0', platform: 'windows-x64',
  }))
  await writeFile(join(data, 'projectflow.sqlite'), 'preserve-me')
  return { root, install, data, patch }
}
function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}
async function writeManifest(f, files) {
  await writeFile(join(f.patch, 'patch-manifest.json'), JSON.stringify({
    format: 'projectflow-incremental-patch',
    schemaVersion: 1,
    patchId: '0.1.0-to-0.1.1',
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    platform: 'windows-x64',
    files,
  }))
}
function apply(f) {
  return spawnSync(process.execPath, [
    'scripts/apply-projectflow-patch.mjs', f.patch, f.install,
  ], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, PROJECTFLOW_HOME: f.data },
  })
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('ProjectFlow incremental patch engine', () => {
  it('applies only listed files and preserves user data', async () => {
    const f = await fixture()
    const payload = 'new application build'
    await writeFile(join(f.patch, 'payload', 'App.js'), payload)
    await writeManifest(f, [{ operation: 'put', path: 'App.js', sha256: hash(payload) }])
    const result = apply(f)
    expect(result.status).toBe(0)
    expect(await readFile(join(f.install, 'App.js'), 'utf8')).toBe(payload)
    expect(await readFile(join(f.data, 'projectflow.sqlite'), 'utf8')).toBe('preserve-me')
    expect(JSON.parse(await readFile(join(f.install, 'installed-version.json'), 'utf8')).version).toBe('0.1.1')
  })

  it('rejects a patch for a different platform before changing files', async () => {
    const f = await fixture()
    const payload = 'should-not-apply'
    await writeFile(join(f.patch, 'payload', 'App.js'), payload)
    await writeManifest(f, [{ operation: 'put', path: 'App.js', sha256: hash(payload) }])
    const manifest = JSON.parse(await readFile(join(f.patch, 'patch-manifest.json'), 'utf8'))
    manifest.platform = 'macos-arm64'
    await writeFile(join(f.patch, 'patch-manifest.json'), JSON.stringify(manifest))
    const result = apply(f)
    expect(result.status).not.toBe(0)
    expect(await readFile(join(f.install, 'installed-version.json'), 'utf8')).toContain('0.1.0')
    await expect(readFile(join(f.install, 'App.js'))).rejects.toThrow()
  })

  it('rejects payload checksum mismatches before applying any file', async () => {
    const f = await fixture()
    await writeFile(join(f.patch, 'payload', 'App.js'), 'tampered')
    await writeManifest(f, [{ operation: 'put', path: 'App.js', sha256: hash('original') }])
    const result = apply(f)
    expect(result.status).not.toBe(0)
    await expect(readFile(join(f.install, 'App.js'))).rejects.toThrow()
  })

  it('rolls back earlier file changes when a later write fails', async () => {
    const f = await fixture()
    await writeFile(join(f.install, 'first.txt'), 'old')
    await writeFile(join(f.install, 'blocked'), 'this is a file')
    await writeFile(join(f.patch, 'payload', 'first.txt'), 'new')
    await mkdir(join(f.patch, 'payload', 'blocked'), { recursive: true })
    await writeFile(join(f.patch, 'payload', 'blocked', 'child.txt'), 'cannot be applied')
    await writeManifest(f, [
      { operation: 'put', path: 'first.txt', sha256: hash('new') },
      { operation: 'put', path: 'blocked/child.txt', sha256: hash('cannot be applied') },
    ])
    const result = apply(f)
    expect(result.status).not.toBe(0)
    expect(await readFile(join(f.install, 'first.txt'), 'utf8')).toBe('old')
    expect(await readFile(join(f.install, 'blocked'), 'utf8')).toBe('this is a file')
    expect(await readFile(join(f.install, 'installed-version.json'), 'utf8')).toContain('0.1.0')
  })
})

describe('ProjectFlow delta patch builder', () => {
  it('includes changed files and deletions only, excluding installed metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'projectflow-delta-test-'))
    roots.push(root)
    const previous = join(root, 'previous')
    const current = join(root, 'current')
    const output = join(root, 'output')
    await mkdir(previous, { recursive: true })
    await mkdir(current, { recursive: true })
    await writeFile(join(previous, 'installed-version.json'), JSON.stringify({ version: '0.1.0', platform: 'windows-x64' }))
    await writeFile(join(current, 'installed-version.json'), JSON.stringify({ version: '0.1.1', platform: 'windows-x64' }))
    await mkdir(join(previous, 'App'), { recursive: true })
    await mkdir(join(current, 'App'), { recursive: true })
    await writeFile(join(previous, 'App/index.html'), 'old index')
    await writeFile(join(current, 'App/index.html'), 'new index')
    await writeFile(join(previous, 'App/obsolete.js'), 'remove me')
    await writeFile(join(previous, 'App/unchanged.js'), 'same')
    await writeFile(join(current, 'App/unchanged.js'), 'same')
    const result = spawnSync(process.execPath, [
      'scripts/create-projectflow-patch.mjs', previous, current, '0.1.0', '0.1.1', 'windows-x64', output,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    expect(result.status).toBe(0)
    const manifest = JSON.parse(await readFile(join(output, 'patch-manifest.json'), 'utf8'))
    expect(manifest.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'put', path: 'App/index.html' }),
      expect.objectContaining({ operation: 'delete', path: 'App/obsolete.js' }),
    ]))
    expect(manifest.files.some(file => file.path === 'App/unchanged.js')).toBe(false)
    expect(manifest.files.some(file => file.path === 'installed-version.json')).toBe(false)
  })

  it('requires a full installer when the bundled Node runtime changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'projectflow-runtime-delta-test-'))
    roots.push(root)
    const previous = join(root, 'previous')
    const current = join(root, 'current')
    const output = join(root, 'output')
    await mkdir(join(previous, 'Runtime'), { recursive: true })
    await mkdir(join(current, 'Runtime'), { recursive: true })
    await writeFile(join(previous, 'installed-version.json'), JSON.stringify({ version: '0.1.0', platform: 'windows-x64' }))
    await writeFile(join(current, 'installed-version.json'), JSON.stringify({ version: '0.1.1', platform: 'windows-x64' }))
    await writeFile(join(previous, 'Runtime/node.exe'), 'old runtime')
    await writeFile(join(current, 'Runtime/node.exe'), 'new runtime')
    const result = spawnSync(process.execPath, [
      'scripts/create-projectflow-patch.mjs', previous, current, '0.1.0', '0.1.1', 'windows-x64', output,
    ], { cwd: process.cwd(), encoding: 'utf8' })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundled runtime changes require a full installer')
  })
})
