import { createHash } from 'node:crypto'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const archive = resolve(process.argv[2] ?? '')
const folder = resolve(process.argv[3] ?? '')
if (!process.argv[2] || !process.argv[3]) throw new Error('Usage: node create-universal-parts-manifest.mjs <archive> <parts-folder>')
const archiveBytes = await readFile(archive)
const files = (await readdir(folder)).filter(name => /^ProjectFlow-Universal-Setup-v.+\.part\d+$/.test(name)).sort()
if (!files.length) throw new Error('No universal package parts were found.')
const parts = []
for (const file of files) {
  const path = join(folder, file)
  const bytes = await readFile(path)
  if (bytes.length > 10_000_000) throw new Error('A universal package part exceeds 10 MB: ' + file)
  parts.push({ file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
}
const manifest = {
  format: 'projectflow-universal-parts',
  archive: basename(archive),
  archiveBytes: archiveBytes.length,
  archiveSha256: createHash('sha256').update(archiveBytes).digest('hex'),
  parts,
}
await writeFile(join(folder, 'parts-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
process.stdout.write('Created checksum manifest for ' + parts.length + ' universal package parts.\n')
