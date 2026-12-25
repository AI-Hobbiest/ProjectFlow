import { link, mkdir, open, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import type { ProjectFlowSyncHub, SyncHubAcknowledgementRef, SyncHubPackageRef } from '../../src/sync/syncHub'

const MANIFEST_FILE = 'projectflow-sync-hub.pfmanifest'
const MANIFEST_FORMAT = 'projectflow-file-sync-hub'
const MANIFEST_VERSION = 1

function segment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error(label + ' contains unsupported characters.')
  return value
}

async function readImmutable(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

/** Node adapter for a local OneDrive/SharePoint-synchronised folder. */
export class NodeDirectoryProjectFlowSyncHub implements ProjectFlowSyncHub {
  private constructor(private readonly root: string, private readonly hubId: string) {}

  static async open(rootPath: string, expectedHubId?: string): Promise<NodeDirectoryProjectFlowSyncHub> {
    const root = resolve(rootPath)
    await mkdir(root, { recursive: true })
    const manifestPath = join(root, MANIFEST_FILE)
    let manifestText: string | undefined
    try { manifestText = await readFile(manifestPath, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    if (!manifestText) {
      if (!expectedHubId) throw new Error('The selected folder is not an existing ProjectFlow sync hub. Supply an approved hub ID to initialise it.')
      const hubId = segment(expectedHubId, 'Hub ID')
      const manifest = {
        format: MANIFEST_FORMAT, version: MANIFEST_VERSION,
        hubId, createdAtUtc: new Date().toISOString(),
      }
      const temporary = join(root, '.pfmanifest-' + randomUUID() + '.tmp')
      await writeFile(temporary, JSON.stringify(manifest), { flag: 'wx' })
      try { await link(temporary, manifestPath) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      } finally { await unlink(temporary).catch(() => undefined) }
      manifestText = await readFile(manifestPath, 'utf8')
    }

    let manifest: unknown
    try { manifest = JSON.parse(manifestText) as unknown } catch { throw new Error('The ProjectFlow sync-hub manifest is damaged.') }
    if (typeof manifest !== 'object' || manifest === null
      || (manifest as Record<string, unknown>).format !== MANIFEST_FORMAT
      || (manifest as Record<string, unknown>).version !== MANIFEST_VERSION
      || typeof (manifest as Record<string, unknown>).hubId !== 'string') {
      throw new Error('The selected folder contains an unsupported ProjectFlow sync-hub manifest.')
    }
    const hubId = segment(String((manifest as Record<string, unknown>).hubId), 'Hub ID')
    if (expectedHubId && expectedHubId !== hubId) throw new Error('The selected folder belongs to a different ProjectFlow sync hub.')
    return new NodeDirectoryProjectFlowSyncHub(root, hubId)
  }

  async getHubId(): Promise<string> { return this.hubId }

  private async writeImmutable(path: string, content: string): Promise<void> {
    await mkdir(resolve(path, '..'), { recursive: true })
    const temporary = join(resolve(path, '..'), '.' + basename(path) + '.' + randomUUID() + '.tmp')
    const handle = await open(temporary, 'wx')
    try {
      await handle.writeFile(content, 'utf8')
      await handle.sync()
    } finally { await handle.close() }

    try {
      await link(temporary, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const existing = await readImmutable(path)
      if (existing !== content) throw new Error('An immutable sync-hub file already exists with different contents: ' + basename(path))
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  async publishPackage(input: {sourceDeviceId:string;packageId:string;packageSequence:number;encryptedPackage:string}): Promise<SyncHubPackageRef> {
    const deviceId = segment(input.sourceDeviceId, 'Device ID')
    const packageId = segment(input.packageId, 'Package ID')
    if (!Number.isSafeInteger(input.packageSequence) || input.packageSequence < 1) throw new Error('Package sequence must be positive.')
    const fileName = String(input.packageSequence).padStart(12, '0') + '-' + packageId + '.pfpkg'
    const path = join(this.root, 'packages', deviceId, fileName)
    await this.writeImmutable(path, input.encryptedPackage)
    return { packageId, sourceDeviceId: deviceId, fileName, packageSequence: input.packageSequence }
  }

  async listPackages(excludeDeviceId?: string): Promise<SyncHubPackageRef[]> {
    const base = join(this.root, 'packages')
    let devices
    try { devices = await readdir(base, { withFileTypes: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    const result: SyncHubPackageRef[] = []
    for (const device of devices) {
      if (!device.isDirectory() || device.name === excludeDeviceId) continue
      const deviceId = segment(device.name, 'Device ID')
      for (const entry of await readdir(join(base, device.name), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.pfpkg')) continue
        const match = entry.name.match(/^(\d+)-([A-Za-z0-9_-]{1,100})\.pfpkg$/)
        if (!match) continue
        result.push({ sourceDeviceId: deviceId, packageSequence: Number(match[1]), packageId: match[2], fileName: entry.name })
      }
    }
    return result.sort((a,b)=>a.sourceDeviceId.localeCompare(b.sourceDeviceId)||a.packageSequence-b.packageSequence)
  }

  async readPackage(ref: SyncHubPackageRef): Promise<string> {
    const deviceId = segment(ref.sourceDeviceId, 'Device ID')
    segment(ref.packageId, 'Package ID')
    const expectedName = String(ref.packageSequence).padStart(12, '0') + '-' + ref.packageId + '.pfpkg'
    if (ref.fileName !== expectedName) throw new Error('The sync package reference contains an invalid filename.')
    return readImmutable(join(this.root, 'packages', deviceId, expectedName))
  }

  async publishAcknowledgement(input: {acknowledgingDeviceId:string;packageId:string;signedAcknowledgement:string}): Promise<SyncHubAcknowledgementRef> {
    const deviceId = segment(input.acknowledgingDeviceId, 'Acknowledging device ID')
    const packageId = segment(input.packageId, 'Package ID')
    const fileName = packageId + '.ack'
    await this.writeImmutable(join(this.root, 'acknowledgements', deviceId, fileName), input.signedAcknowledgement)
    return { packageId, acknowledgingDeviceId: deviceId, fileName }
  }

  async listAcknowledgements(): Promise<SyncHubAcknowledgementRef[]> {
    const base = join(this.root, 'acknowledgements')
    let devices
    try { devices = await readdir(base, { withFileTypes: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    const result: SyncHubAcknowledgementRef[] = []
    for (const device of devices) {
      if (!device.isDirectory()) continue
      const deviceId = segment(device.name, 'Acknowledging device ID')
      for (const entry of await readdir(join(base, device.name), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.ack')) continue
        const packageId = entry.name.slice(0, -4)
        if (/^[A-Za-z0-9_-]{1,100}$/.test(packageId)) result.push({ packageId, acknowledgingDeviceId: deviceId, fileName: entry.name })
      }
    }
    return result
  }

  async readAcknowledgement(ref: SyncHubAcknowledgementRef): Promise<string> {
    const deviceId = segment(ref.acknowledgingDeviceId, 'Acknowledging device ID')
    const packageId = segment(ref.packageId, 'Package ID')
    if (ref.fileName !== packageId + '.ack') throw new Error('The acknowledgement reference contains an invalid filename.')
    return readImmutable(join(this.root, 'acknowledgements', deviceId, ref.fileName))
  }
}
