import { describe, expect, it } from 'vitest'
import { BrowserDirectoryProjectFlowSyncHub } from './browserDirectorySyncHub'

class MemoryFileHandle {
  readonly kind = 'file' as const
  constructor(readonly name: string, private content = '') {}
  async getFile() {
    const value = this.content
    return { size: new TextEncoder().encode(value).length, text: async () => value }
  }
  async createWritable() {
    let next = ''
    return {
      write: async (value: string | BufferSource) => {
        next = typeof value === 'string' ? value : new TextDecoder().decode(value instanceof ArrayBuffer ? value : new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
      },
      close: async () => { this.content = next },
      abort: async () => { next = '' },
    }
  }
}
class MemoryDirectoryHandle {
  readonly kind = 'directory' as const
  private readonly entriesMap = new Map<string, MemoryDirectoryHandle | MemoryFileHandle>()
  constructor(readonly name = '') {}
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.entriesMap.get(name)
    if (existing instanceof MemoryDirectoryHandle) return existing
    if (existing) throw new DOMException('Not a directory','TypeMismatchError')
    if (!options?.create) throw new DOMException('Not found','NotFoundError')
    const created = new MemoryDirectoryHandle(name)
    this.entriesMap.set(name,created)
    return created
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const existing = this.entriesMap.get(name)
    if (existing instanceof MemoryFileHandle) return existing
    if (existing) throw new DOMException('Not a file','TypeMismatchError')
    if (!options?.create) throw new DOMException('Not found','NotFoundError')
    const created = new MemoryFileHandle(name)
    this.entriesMap.set(name,created)
    return created
  }
  async *entries(): AsyncIterable<[string, MemoryDirectoryHandle | MemoryFileHandle]> {
    for (const entry of this.entriesMap.entries()) yield entry
  }
}

describe('BrowserDirectoryProjectFlowSyncHub', () => {
  it('creates a hub and publishes immutable packages and acknowledgements', async () => {
    const root = new MemoryDirectoryHandle()
    const writer = await BrowserDirectoryProjectFlowSyncHub.open(root as never, 'hub-1')
    const reader = await BrowserDirectoryProjectFlowSyncHub.open(root as never, 'hub-1')
    const packageRef = await writer.publishPackage({
      sourceDeviceId:'device-a', packageId:'package-a', packageSequence:3, encryptedPackage:'ciphertext',
    })
    await expect(reader.listPackages('device-b')).resolves.toEqual([packageRef])
    await expect(reader.listPackages('device-a')).resolves.toHaveLength(0)
    await expect(reader.readPackage(packageRef)).resolves.toBe('ciphertext')
    await expect(writer.publishPackage({
      sourceDeviceId:'device-a', packageId:'package-a', packageSequence:3, encryptedPackage:'tampered',
    })).rejects.toThrow('different contents')

    const ack = await reader.publishAcknowledgement({
      acknowledgingDeviceId:'device-b', packageId:'package-a', signedAcknowledgement:'signed-ack',
    })
    await expect(writer.listAcknowledgements()).resolves.toEqual([ack])
    await expect(writer.readAcknowledgement(ack)).resolves.toBe('signed-ack')
  })

  it('rejects a different hub ID and unsafe folder segments', async () => {
    const root = new MemoryDirectoryHandle()
    await BrowserDirectoryProjectFlowSyncHub.open(root as never, 'hub-1')
    await expect(BrowserDirectoryProjectFlowSyncHub.open(root as never, 'hub-2')).rejects.toThrow('different ProjectFlow sync hub')
    const hub = await BrowserDirectoryProjectFlowSyncHub.open(root as never, 'hub-1')
    await expect(hub.publishPackage({
      sourceDeviceId:'../device', packageId:'package', packageSequence:1, encryptedPackage:'ciphertext',
    })).rejects.toThrow('unsupported characters')
  })
})
