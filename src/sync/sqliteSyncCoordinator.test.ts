import { describe, expect, it } from 'vitest'
import initSqlJs from 'sql.js'
import { BrowserSqliteProjectFlowStore, type ProjectFlowBrowserFileHandle, type ProjectFlowBrowserWritable } from '../data/browserSqliteProjectFlowStore'
import type { ProjectFlowSyncHub, SyncHubAcknowledgementRef, SyncHubPackageRef } from './syncHub'
import { SqliteSyncCoordinator } from './sqliteSyncCoordinator'

class TestSqliteHandle implements ProjectFlowBrowserFileHandle {
  readonly name: string
  bytes = new Uint8Array()
  constructor(name: string) { this.name = name }
  async queryPermission() { return 'granted' as PermissionState }
  async getFile() {
    const copy = this.bytes.slice()
    return { size: copy.length, arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) }
  }
  async createWritable(): Promise<ProjectFlowBrowserWritable> {
    let next = new Uint8Array()
    return {
      write: async data => {
        if (data instanceof ArrayBuffer) next = new Uint8Array(data.slice(0))
        else {
          const view = data as ArrayBufferView
          next = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
        }
      },
      close: async () => { this.bytes = next },
      abort: async () => { next = new Uint8Array() },
    }
  }
}

class MemoryProjectFlowHub implements ProjectFlowSyncHub {
  private readonly packages = new Map<string, { ref: SyncHubPackageRef; content: string }>()
  private readonly acknowledgements = new Map<string, { ref: SyncHubAcknowledgementRef; content: string }>()
  constructor(private readonly hubId: string) {}
  async getHubId() { return this.hubId }
  async publishPackage(input: {sourceDeviceId:string;packageId:string;packageSequence:number;encryptedPackage:string}) {
    const fileName = String(input.packageSequence).padStart(12,'0') + '-' + input.packageId + '.pfpkg'
    const ref = { sourceDeviceId: input.sourceDeviceId, packageId: input.packageId, packageSequence: input.packageSequence, fileName }
    const key = input.sourceDeviceId + '/' + fileName
    const existing = this.packages.get(key)
    if (existing && existing.content !== input.encryptedPackage) throw new Error('immutable package collision')
    this.packages.set(key, { ref, content: input.encryptedPackage })
    return ref
  }
  async listPackages(excludeDeviceId?: string) {
    return [...this.packages.values()].map(x=>x.ref).filter(x=>x.sourceDeviceId!==excludeDeviceId)
  }
  async readPackage(ref: SyncHubPackageRef) {
    const found = this.packages.get(ref.sourceDeviceId + '/' + ref.fileName)
    if (!found) throw new Error('package missing')
    return found.content
  }
  async publishAcknowledgement(input: {acknowledgingDeviceId:string;packageId:string;signedAcknowledgement:string}) {
    const fileName = input.packageId + '.ack'
    const ref = { packageId: input.packageId, acknowledgingDeviceId: input.acknowledgingDeviceId, fileName }
    const key = input.acknowledgingDeviceId + '/' + fileName
    const existing = this.acknowledgements.get(key)
    if (existing && existing.content !== input.signedAcknowledgement) throw new Error('immutable acknowledgement collision')
    this.acknowledgements.set(key, { ref, content: input.signedAcknowledgement })
    return ref
  }
  async listAcknowledgements() { return [...this.acknowledgements.values()].map(x=>x.ref) }
  async readAcknowledgement(ref: SyncHubAcknowledgementRef) {
    const found = this.acknowledgements.get(ref.acknowledgingDeviceId + '/' + ref.fileName)
    if (!found) throw new Error('acknowledgement missing')
    return found.content
  }
}

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

describe('SQLite sync coordinator across two independent databases', () => {
  it('publishes, verifies, applies and acknowledges changes between two SQLite installations', async () => {
    const SQL = await initSqlJs()
    const storeA = await BrowserSqliteProjectFlowStore.open(new TestSqliteHandle('device-a.sqlite'), { sqlJs: SQL })
    const storeB = await BrowserSqliteProjectFlowStore.open(new TestSqliteHandle('device-b.sqlite'), { sqlJs: SQL })
    const hub = new MemoryProjectFlowHub('projectflow-test-hub')
    const signerA = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign','verify'])
    const signerB = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign','verify'])
    const encryptionKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt','decrypt'])
    const signerAPublic = toBase64(await crypto.subtle.exportKey('spki', signerA.publicKey))
    const signerBPublic = toBase64(await crypto.subtle.exportKey('spki', signerB.publicKey))
    const trustedA = await crypto.subtle.importKey('spki', Uint8Array.from(atob(signerAPublic), c=>c.charCodeAt(0)), {name:'ECDSA',namedCurve:'P-256'}, false, ['verify'])
    const trustedB = await crypto.subtle.importKey('spki', Uint8Array.from(atob(signerBPublic), c=>c.charCodeAt(0)), {name:'ECDSA',namedCurve:'P-256'}, false, ['verify'])

    await storeA.configureSyncIdentity({ hubId:'projectflow-test-hub', deviceId:'device-a', actorId:'user-a', actorRole: 'Administrator' })
    await storeB.configureSyncIdentity({ hubId:'projectflow-test-hub', deviceId:'device-b', actorId:'user-b', actorRole: 'Administrator' })
    await storeA.registerSyncDevice({ deviceId:'device-b', deviceName:'Device B', signerKeyId:'signer-b', signingPublicKeySpkiBase64:signerBPublic })
    await storeB.registerSyncDevice({ deviceId:'device-a', deviceName:'Device A', signerKeyId:'signer-a', signingPublicKeySpkiBase64:signerAPublic })

    const project = {
      id:'shared-project', name:'Shared by SQLite sync', code:'SYNC-001', objective:'Two database sync test',
      sponsor:'', deliveryOwner:'Owner', methodology:'Hybrid' as const, startDate:'2026-01-01',
      targetDate:'2026-12-31', priority:'High' as const, status:'Active' as const, health:'Not Assessed' as const,
      createdAt:'2026-12-25T00:00:00.000Z', updatedAt:'2026-12-25T00:00:00.000Z',
    }
    await storeA.projects.insert(project)

    const coordinatorA = new SqliteSyncCoordinator({
      store:storeA, hub, encryptionKey, encryptionKeyId:'shared-key',
      signingPrivateKey:signerA.privateKey, signerKeyId:'signer-a',
      trustedSigningKeys:new Map([['signer-b',trustedB]]),
      authorizeIncomingEvent:async()=>true,
    })
    const coordinatorB = new SqliteSyncCoordinator({
      store:storeB, hub, encryptionKey, encryptionKeyId:'shared-key',
      signingPrivateKey:signerB.privateKey, signerKeyId:'signer-b',
      trustedSigningKeys:new Map([['signer-a',trustedA]]),
      authorizeIncomingEvent:async(event,device)=>event.sourceDeviceId===device.deviceId&&event.actorId==='user-a',
    })

    const published = await coordinatorA.run('manual')
    expect(published.outgoingPackagesPublished).toBe(1)
    expect(await storeA.listPendingSyncEvents()).toHaveLength(1)

    const received = await coordinatorB.run('manual')
    expect(received.incomingPackagesDiscovered).toBe(1)
    expect(received.eventsApplied).toBe(1)
    await expect(storeB.projects.getById(project.id)).resolves.toEqual(project)

    await coordinatorA.run('manual')
    await expect(storeA.listPendingSyncEvents()).resolves.toHaveLength(0)
    expect(await hub.listAcknowledgements()).toHaveLength(1)

    await storeA.close()
    await storeB.close()
  })

  it('fails closed if no incoming-event authorization policy is supplied', async () => {
    const SQL = await initSqlJs()
    const store = await BrowserSqliteProjectFlowStore.open(new TestSqliteHandle('device.sqlite'), { sqlJs: SQL })
    await expect(Promise.resolve().then(() => new SqliteSyncCoordinator({
      store, hub:new MemoryProjectFlowHub('hub'), encryptionKey:{} as CryptoKey,
      encryptionKeyId:'key', signingPrivateKey:{} as CryptoKey, signerKeyId:'signer',
      trustedSigningKeys:new Map(),
    } as never))).rejects.toThrow()
    await store.close()
  })
})
