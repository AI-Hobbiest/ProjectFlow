import type { ProjectFlowSyncHub, SyncHubAcknowledgementRef, SyncHubPackageRef } from './syncHub'

interface SyncDirectoryHandle {
  kind?: 'directory'
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<SyncDirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<SyncFileHandle>
  entries(): AsyncIterable<[string, SyncDirectoryHandle | SyncFileHandle]>
}
interface SyncFile {
  text(): Promise<string>
  size: number
}
interface SyncWritable {
  write(data: string | BufferSource): Promise<void>
  close(): Promise<void>
  abort?(): Promise<void>
}
interface SyncFileHandle {
  kind?: 'file'
  getFile(): Promise<SyncFile>
  createWritable(options?: { keepExistingData?: boolean }): Promise<SyncWritable>
}

const MANIFEST_FILE = 'projectflow-sync-hub.pfmanifest'
const MANIFEST_FORMAT = 'projectflow-file-sync-hub'
const MANIFEST_VERSION = 1

function safeSegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error(label + ' contains unsupported characters.')
  return value
}

function isNotFound(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

async function writeImmutable(directory: SyncDirectoryHandle, fileName: string, content: string): Promise<void> {
  try {
    const existing = await directory.getFileHandle(fileName)
    const existingContent = await (await existing.getFile()).text()
    if (existingContent === content) return
    throw new Error('An immutable sync-hub file already exists with different contents: ' + fileName)
  } catch (error) {
    if (!isNotFound(error)) throw error
  }
  const handle = await directory.getFileHandle(fileName, { create: true })
  const writable = await handle.createWritable({ keepExistingData: false })
  try {
    await writable.write(content)
    await writable.close()
  } catch (error) {
    if (writable.abort) {
      try { await writable.abort() } catch { /* preserve original error */ }
    }
    throw error
  }
}

/**
 * Browser adapter for a locally synchronised SharePoint/OneDrive folder.
 * All package files are immutable, device-partitioned and ignored until fully
 * closed by the File System Access API. No live SQLite database is written here.
 */
export class BrowserDirectoryProjectFlowSyncHub implements ProjectFlowSyncHub {
  private constructor(private readonly root: SyncDirectoryHandle, private readonly hubId: string) {}

  static async open(root: SyncDirectoryHandle, expectedHubId?: string): Promise<BrowserDirectoryProjectFlowSyncHub> {
    let manifestText: string | undefined
    try {
      const manifest = await root.getFileHandle(MANIFEST_FILE)
      manifestText = await (await manifest.getFile()).text()
    } catch (error) {
      if (!isNotFound(error)) throw error
    }

    if (!manifestText) {
      if (!expectedHubId) throw new Error('This folder is not yet a ProjectFlow sync hub. Initialise it with an approved hub ID first.')
      const hubId = safeSegment(expectedHubId, 'Hub ID')
      const manifest = {
        format: MANIFEST_FORMAT,
        version: MANIFEST_VERSION,
        hubId,
        createdAtUtc: new Date().toISOString(),
      }
      await writeImmutable(root, MANIFEST_FILE, JSON.stringify(manifest))
      return new BrowserDirectoryProjectFlowSyncHub(root, hubId)
    }

    let manifest: unknown
    try { manifest = JSON.parse(manifestText) as unknown } catch { throw new Error('The ProjectFlow sync-hub manifest is damaged.') }
    if (typeof manifest !== 'object' || manifest === null
      || (manifest as Record<string, unknown>).format !== MANIFEST_FORMAT
      || (manifest as Record<string, unknown>).version !== MANIFEST_VERSION
      || typeof (manifest as Record<string, unknown>).hubId !== 'string') {
      throw new Error('The selected folder contains an unsupported ProjectFlow sync-hub manifest.')
    }
    const hubId = safeSegment(String((manifest as Record<string, unknown>).hubId), 'Hub ID')
    if (expectedHubId && expectedHubId !== hubId) throw new Error('The selected folder belongs to a different ProjectFlow sync hub.')
    return new BrowserDirectoryProjectFlowSyncHub(root, hubId)
  }

  static async pick(expectedHubId?: string): Promise<BrowserDirectoryProjectFlowSyncHub> {
    const browserWindow = window as unknown as {
      showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<SyncDirectoryHandle>
    }
    if (!browserWindow.showDirectoryPicker) {
      throw new Error('This browser cannot select a synchronised folder. Use the manual sync-package upload/download workflow.')
    }
    const root = await browserWindow.showDirectoryPicker({ mode: 'readwrite' })
    return BrowserDirectoryProjectFlowSyncHub.open(root, expectedHubId)
  }

  async getHubId(): Promise<string> {
    return this.hubId
  }

  async publishPackage(input: {sourceDeviceId:string;packageId:string;packageSequence:number;encryptedPackage:string}): Promise<SyncHubPackageRef> {
    const sourceDeviceId = safeSegment(input.sourceDeviceId, 'Device ID')
    const packageId = safeSegment(input.packageId, 'Package ID')
    if (!Number.isSafeInteger(input.packageSequence) || input.packageSequence < 1) throw new Error('Package sequence must be positive.')
    const directory = await this.root.getDirectoryHandle('packages', { create: true })
    const deviceDirectory = await directory.getDirectoryHandle(sourceDeviceId, { create: true })
    const fileName = String(input.packageSequence).padStart(12, '0') + '-' + packageId + '.pfpkg'
    await writeImmutable(deviceDirectory, fileName, input.encryptedPackage)
    return { packageId, sourceDeviceId, fileName, packageSequence: input.packageSequence }
  }

  async listPackages(excludeDeviceId?: string): Promise<SyncHubPackageRef[]> {
    const packages: SyncHubPackageRef[] = []
    let directory: SyncDirectoryHandle
    try { directory = await this.root.getDirectoryHandle('packages') }
    catch (error) { if (isNotFound(error)) return []; throw error }
    for await (const [deviceId, child] of directory.entries()) {
      if (excludeDeviceId && deviceId === excludeDeviceId) continue
      if (child.kind !== 'directory') continue
      safeSegment(deviceId, 'Device ID')
      for await (const [fileName, file] of child.entries()) {
        if (file.kind !== 'file' || !fileName.endsWith('.pfpkg')) continue
        const match = fileName.match(/^(\d+)-([A-Za-z0-9_-]{1,100})\.pfpkg$/)
        if (!match) continue
        packages.push({ sourceDeviceId: deviceId, packageSequence: Number(match[1]), packageId: match[2], fileName })
      }
    }
    return packages.sort((a,b)=>a.sourceDeviceId.localeCompare(b.sourceDeviceId)||a.packageSequence-b.packageSequence)
  }

  async readPackage(ref: SyncHubPackageRef): Promise<string> {
    safeSegment(ref.sourceDeviceId, 'Device ID')
    safeSegment(ref.packageId, 'Package ID')
    const directory = await this.root.getDirectoryHandle('packages')
    const deviceDirectory = await directory.getDirectoryHandle(ref.sourceDeviceId)
    const file = await deviceDirectory.getFileHandle(ref.fileName)
    return (await file.getFile()).text()
  }

  async publishAcknowledgement(input:{acknowledgingDeviceId:string;packageId:string;signedAcknowledgement:string}):Promise<SyncHubAcknowledgementRef>{
    const acknowledgingDeviceId=safeSegment(input.acknowledgingDeviceId,'Acknowledging device ID')
    const packageId=safeSegment(input.packageId,'Package ID')
    const directory=await this.root.getDirectoryHandle('acknowledgements',{create:true})
    const deviceDirectory=await directory.getDirectoryHandle(acknowledgingDeviceId,{create:true})
    const fileName=packageId+'.ack'
    await writeImmutable(deviceDirectory,fileName,input.signedAcknowledgement)
    return {packageId,acknowledgingDeviceId,fileName}
  }

  async listAcknowledgements(acknowledgingDeviceId:string):Promise<SyncHubAcknowledgementRef[]>{
    safeSegment(acknowledgingDeviceId,'Acknowledging device ID')
    let directory:SyncDirectoryHandle
    try{directory=await this.root.getDirectoryHandle('acknowledgements')}catch(error){if(isNotFound(error))return [];throw error}
    let deviceDirectory:SyncDirectoryHandle
    try{deviceDirectory=await directory.getDirectoryHandle(acknowledgingDeviceId)}catch(error){if(isNotFound(error))return [];throw error}
    const result:SyncHubAcknowledgementRef[]=[]
    for await(const [fileName,file] of deviceDirectory.entries()){
      if(file.kind!=='file'||!fileName.endsWith('.ack'))continue
      const packageId=fileName.slice(0,-4)
      if(/^[A-Za-z0-9_-]{1,100}$/.test(packageId))result.push({packageId,acknowledgingDeviceId,fileName})
    }
    return result
  }

  async readAcknowledgement(ref:SyncHubAcknowledgementRef):Promise<string>{
    safeSegment(ref.acknowledgingDeviceId,'Acknowledging device ID')
    safeSegment(ref.packageId,'Package ID')
    const directory=await this.root.getDirectoryHandle('acknowledgements')
    const deviceDirectory=await directory.getDirectoryHandle(ref.acknowledgingDeviceId)
    const file=await deviceDirectory.getFileHandle(ref.fileName)
    return (await file.getFile()).text()
  }
}

export async function pickProjectFlowSyncHub(expectedHubId?: string): Promise<BrowserDirectoryProjectFlowSyncHub> {
  return BrowserDirectoryProjectFlowSyncHub.pick(expectedHubId)
}
