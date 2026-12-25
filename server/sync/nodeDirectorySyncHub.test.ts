import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NodeDirectoryProjectFlowSyncHub } from './nodeDirectorySyncHub'

let root = ''
describe('NodeDirectoryProjectFlowSyncHub', () => {
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'projectflow-sync-hub-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('initialises a hub manifest and exchanges immutable packages and acknowledgements', async () => {
    const writer = await NodeDirectoryProjectFlowSyncHub.open(root, 'hub-1')
    const reader = await NodeDirectoryProjectFlowSyncHub.open(root, 'hub-1')
    await expect(reader.getHubId()).resolves.toBe('hub-1')

    const packageRef = await writer.publishPackage({
      sourceDeviceId: 'device-a', packageId: 'package-a', packageSequence: 1,
      encryptedPackage: 'signed-and-encrypted-package',
    })
    await expect(writer.listPackages('device-a')).resolves.toHaveLength(0)
    await expect(reader.listPackages('device-b')).resolves.toEqual([packageRef])
    await expect(reader.readPackage(packageRef)).resolves.toBe('signed-and-encrypted-package')
    await expect(writer.publishPackage({
      sourceDeviceId: 'device-a', packageId: 'package-a', packageSequence: 1,
      encryptedPackage: 'signed-and-encrypted-package',
    })).resolves.toEqual(packageRef)
    await expect(writer.publishPackage({
      sourceDeviceId: 'device-a', packageId: 'package-a', packageSequence: 1,
      encryptedPackage: 'tampered-package',
    })).rejects.toThrow('different contents')

    const ackRef = await reader.publishAcknowledgement({
      acknowledgingDeviceId: 'device-b', packageId: 'package-a', signedAcknowledgement: 'signed-ack',
    })
    await expect(writer.listAcknowledgements()).resolves.toEqual([ackRef])
    await expect(writer.readAcknowledgement(ackRef)).resolves.toBe('signed-ack')
    const manifest = JSON.parse(await readFile(join(root, 'projectflow-sync-hub.pfmanifest'), 'utf8'))
    expect(manifest).toMatchObject({ format:'projectflow-file-sync-hub', version:1, hubId:'hub-1' })
  })

  it('refuses a folder bound to a different hub and rejects path traversal', async () => {
    await NodeDirectoryProjectFlowSyncHub.open(root, 'hub-1')
    await expect(NodeDirectoryProjectFlowSyncHub.open(root, 'hub-2')).rejects.toThrow('different ProjectFlow sync hub')
    const hub = await NodeDirectoryProjectFlowSyncHub.open(root, 'hub-1')
    await expect(hub.publishPackage({
      sourceDeviceId:'../device', packageId:'package', packageSequence:1, encryptedPackage:'ciphertext',
    })).rejects.toThrow('unsupported characters')
  })
})
