import type { ProjectFlowSyncStore, ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import type { EncryptedSyncPackage, SyncChangeEvent } from './syncProtocol'
import {
  decryptSyncPackage,
  encryptSyncPackage,
  signSyncAcknowledgement,
  verifySyncAcknowledgement,
} from './syncProtocol'
import type { ProjectFlowSyncHub, SyncHubPackageRef } from './syncHub'
import type { SyncCycleResult, SyncCycleRunner, SyncTrigger } from './syncScheduler'

export interface SqliteSyncCoordinatorOptions {
  store: ProjectFlowSyncStore
  hub: ProjectFlowSyncHub
  encryptionKey: CryptoKey
  encryptionKeyId: string
  signingPrivateKey: CryptoKey
  signerKeyId: string
  trustedSigningKeys: ReadonlyMap<string, CryptoKey> | Readonly<Record<string, CryptoKey>>
  /**
   * Must validate the event actor's identity, active role, project membership,
   * collection access and operation rights. No default-allow policy exists.
   */
  authorizeIncomingEvent: (event: SyncChangeEvent, trustedDevice: ProjectFlowTrustedSyncDevice) => Promise<boolean>
  now?: () => string
  cryptoProvider?: Crypto
}

interface OutboundPackageIndexEntry {
  packageId: string
  packageSequence: number
  eventIds: string[]
  sourceDeviceId: string
}

interface PendingOutboundPackage {
  ref: OutboundPackageIndexEntry
  serializedPackage: string
}

const OUTBOUND_INDEX_KEY = 'sync:outbound-package-index'
const PENDING_OUTBOUND_KEY = 'sync:pending-outbound-package'
const INCOMING_ACK_PREFIX = 'sync:incoming-ack:'
const MAX_PACKAGE_ESTIMATED_BYTES = 700 * 1024 // Keep GitHub Contents API payloads below its 1 MB response threshold.

function cryptoProviderOf(options: SqliteSyncCoordinatorOptions): Crypto {
  const provider = options.cryptoProvider ?? globalThis.crypto
  if (!provider?.subtle || !provider.randomUUID) throw new Error('Web Crypto with secure random support is required for ProjectFlow sync.')
  return provider
}

function isOutboundEntry(value: unknown): value is OutboundPackageIndexEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.packageId === 'string'
    && typeof row.packageSequence === 'number'
    && typeof row.sourceDeviceId === 'string'
    && Array.isArray(row.eventIds)
    && row.eventIds.every(id => typeof id === 'string')
}

function eventSize(event: SyncChangeEvent): number {
  return new TextEncoder().encode(JSON.stringify(event)).byteLength
}

export class SqliteSyncCoordinator implements SyncCycleRunner {
  private readonly now: () => string
  private readonly crypto: Crypto

  constructor(private readonly options: SqliteSyncCoordinatorOptions) {
    if (typeof options.authorizeIncomingEvent !== 'function') {
      throw new Error('ProjectFlow sync requires an explicit incoming-event authorization policy.')
    }
    this.now = options.now ?? (() => new Date().toISOString())
    this.crypto = cryptoProviderOf(options)
  }

  async run(trigger: SyncTrigger): Promise<SyncCycleResult> {
    void trigger
    const attemptedAt = this.now()
    await this.options.store.setSyncMetadata('sync:last-attempt-at-utc', attemptedAt)
    await this.options.store.setSyncMetadata('sync:running', { startedAtUtc: attemptedAt })
    try {
      const identity = await this.options.store.getSyncIdentity()
      if (!identity || !identity.actorRole) throw new Error('Configure the SQLite sync hub, device, actor and active role before starting synchronisation.')
      const hubId = await this.options.hub.getHubId()
      if (identity.hubId !== hubId) throw new Error('The selected SharePoint/OneDrive sync folder belongs to a different ProjectFlow hub.')

      const result: SyncCycleResult = {
        outgoingPackagesPublished: 0,
        incomingPackagesDiscovered: 0,
        eventsApplied: 0,
        eventsAlreadyApplied: 0,
        conflictsCreated: 0,
        pendingOutgoingPackages: 0,
        pendingIncomingPackages: 0,
      }

      await this.processAcknowledgements(identity.deviceId)
      result.outgoingPackagesPublished = await this.publishOutgoing(identity)
      const incoming = await this.options.hub.listPackages(identity.deviceId)
      result.incomingPackagesDiscovered = incoming.length
      for (const ref of incoming) {
        const counts = await this.receiveIncomingPackage(ref, identity.deviceId)
        result.eventsApplied += counts.applied
        result.eventsAlreadyApplied += counts.duplicate
        result.conflictsCreated += counts.conflict
      }
      result.pendingOutgoingPackages = (await this.options.store.listPendingSyncEvents()).length
      const remainingIncoming = await this.options.hub.listPackages(identity.deviceId)
      let pendingIncoming = 0
      for (const ref of remainingIncoming) {
        if (!await this.loadExistingAcknowledgement(ref.packageId)) pendingIncoming += 1
      }
      result.pendingIncomingPackages = pendingIncoming

      const completedAt = this.now()
      await this.options.store.setSyncMetadata('sync:last-successful-at-utc', completedAt)
      await this.options.store.setSyncMetadata('sync:last-cycle-result', result)
      await this.options.store.setSyncMetadata('sync:last-error', null)
      await this.options.store.setSyncMetadata('sync:running', null)
      return result
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Unknown synchronisation error.'
      await this.options.store.setSyncMetadata('sync:last-error', {
        atUtc: this.now(),
        message,
      }).catch(() => undefined)
      await this.options.store.setSyncMetadata('sync:running', null).catch(() => undefined)
      throw cause
    }
  }


  private async loadOutboundIndex(): Promise<OutboundPackageIndexEntry[]> {
    const stored = await this.options.store.getSyncMetadata<unknown[]>(OUTBOUND_INDEX_KEY) ?? []
    if (!Array.isArray(stored) || !stored.every(isOutboundEntry)) throw new Error('The SQLite outgoing package index is damaged.')
    return stored
  }

  private async saveOutboundIndex(entries: OutboundPackageIndexEntry[]): Promise<void> {
    await this.options.store.setSyncMetadata(OUTBOUND_INDEX_KEY, entries)
  }

  private async publishPendingPackage(identity: {deviceId:string}): Promise<number> {
    const pending = await this.options.store.getSyncMetadata<PendingOutboundPackage>(PENDING_OUTBOUND_KEY)
    if (!pending) return 0
    const index = await this.loadOutboundIndex()
    if (!index.some(item => item.packageId === pending.ref.packageId)) {
      index.push(pending.ref)
      await this.saveOutboundIndex(index)
    }
    const currentSequence = Number(await this.options.store.getSyncMetadata<number>('sync:package-sequence') ?? 0)
    if (!Number.isSafeInteger(currentSequence) || currentSequence < 0) throw new Error('The SQLite package sequence is invalid.')
    if (pending.ref.packageSequence > currentSequence) {
      await this.options.store.setSyncMetadata('sync:package-sequence', pending.ref.packageSequence)
    }
    const published = await this.options.hub.publishPackage({
      sourceDeviceId: identity.deviceId,
      packageId: pending.ref.packageId,
      packageSequence: pending.ref.packageSequence,
      encryptedPackage: pending.serializedPackage,
    })
    if (published.packageId !== pending.ref.packageId || published.sourceDeviceId !== identity.deviceId) {
      throw new Error('The sync hub returned a different identity for the published package.')
    }
    await this.options.store.markSyncEventsExported(pending.ref.eventIds, this.now())
    await this.options.store.setSyncMetadata(PENDING_OUTBOUND_KEY, null)
    return 1
  }

  private async publishOutgoing(identity: {hubId:string;deviceId:string;actorId:string}): Promise<number> {
    let published = await this.publishPendingPackage(identity)
    const pending = await this.options.store.listPendingSyncEvents()
    const candidates = pending
      .filter(item => !item.exportedAtUtc)
      .map(item => item.event as unknown as SyncChangeEvent)
    if (!candidates.length) return published

    let packageSequence = Number(await this.options.store.getSyncMetadata<number>('sync:package-sequence') ?? 0)
    if (!Number.isSafeInteger(packageSequence) || packageSequence < 0) throw new Error('The SQLite package sequence is invalid.')
    const chunks: SyncChangeEvent[][] = []
    let current: SyncChangeEvent[] = []
    let bytes = 0
    for (const event of candidates) {
      const size = eventSize(event)
      if (current.length && (current.length >= 5_000 || bytes + size > MAX_PACKAGE_ESTIMATED_BYTES)) {
        chunks.push(current); current = []; bytes = 0
      }
      current.push(event); bytes += size
    }
    if (current.length) chunks.push(current)

    for (const events of chunks) {
      packageSequence += 1
      const packageId = this.crypto.randomUUID()
      const encrypted: EncryptedSyncPackage = await encryptSyncPackage({
        formatVersion: 2,
        hubId: identity.hubId,
        sourceDeviceId: identity.deviceId,
        createdAtUtc: this.now(),
        events,
      }, {
        encryptionKey: this.options.encryptionKey,
        encryptionKeyId: this.options.encryptionKeyId,
        signingPrivateKey: this.options.signingPrivateKey,
        signerKeyId: this.options.signerKeyId,
        packageSequence,
        packageId,
        createdAtUtc: this.now(),
        cryptoProvider: this.crypto,
      })
      const ref: OutboundPackageIndexEntry = {
        packageId,
        packageSequence,
        eventIds: events.map(event => event.eventId),
        sourceDeviceId: identity.deviceId,
      }
      await this.options.store.setSyncMetadata(PENDING_OUTBOUND_KEY, {
        ref,
        serializedPackage: JSON.stringify(encrypted),
      } satisfies PendingOutboundPackage)
      const index = await this.loadOutboundIndex()
      index.push(ref)
      await this.saveOutboundIndex(index)
      await this.options.store.setSyncMetadata('sync:package-sequence', packageSequence)
      published += await this.publishPendingPackage(identity)
    }
    return published
  }

  private async processAcknowledgements(deviceId: string): Promise<void> {
    const refs = await this.options.hub.listAcknowledgements()
    const index = await this.loadOutboundIndex()
    const trusted = await this.options.store.listTrustedSyncDevices()
    const remaining: OutboundPackageIndexEntry[] = []
    for (const entry of index) {
      let acknowledged = false
      for (const ref of refs.filter(item => item.packageId === entry.packageId)) {
        if (ref.acknowledgingDeviceId === deviceId) continue
        const trustedDevice = trusted.find(item => item.deviceId === ref.acknowledgingDeviceId)
        if (!trustedDevice) continue
        const raw = await this.options.hub.readAcknowledgement(ref)
        const ack = await verifySyncAcknowledgement(raw, {
          trustedSigningKeys: this.options.trustedSigningKeys,
          expectedHubId: await this.options.hub.getHubId(),
          cryptoProvider: this.crypto,
        })
        if (ack.signerKeyId !== trustedDevice.signerKeyId
          || ack.acknowledgingDeviceId !== trustedDevice.deviceId
          || ack.packageId !== entry.packageId
          || ack.sourceDeviceId !== deviceId) {
          throw new Error('A sync acknowledgement does not match the trusted device and outbound package.')
        }
        const allowed = new Set(entry.eventIds)
        if (ack.eventIds.some(eventId => !allowed.has(eventId))
          || ack.eventIds.length !== entry.eventIds.length) {
          throw new Error('A sync acknowledgement must cover exactly the event IDs included in the original package.')
        }
        await this.options.store.acknowledgeSyncEvents(ack.eventIds, ack.acknowledgedAtUtc)
        await this.options.store.setSyncMetadata('sync:last-acknowledgement:' + ack.packageId, {
          acknowledgingDeviceId: ack.acknowledgingDeviceId,
          appliedCount: ack.appliedCount,
          conflictCount: ack.conflictCount,
          duplicateCount: ack.duplicateCount,
          acknowledgedAtUtc: ack.acknowledgedAtUtc,
        })
        acknowledged = ack.eventIds.length === entry.eventIds.length
        if (acknowledged) break
      }
      if (!acknowledged) remaining.push(entry)
    }
    await this.saveOutboundIndex(remaining)
  }

  private async loadExistingAcknowledgement(packageId: string): Promise<string | undefined> {
    return this.options.store.getSyncMetadata<string>(INCOMING_ACK_PREFIX + packageId)
  }

  private async receiveIncomingPackage(
    ref: SyncHubPackageRef,
    localDeviceId: string,
  ): Promise<{applied:number;conflict:number;duplicate:number}> {
    const existingAck = await this.loadExistingAcknowledgement(ref.packageId)
    if (existingAck) {
      await this.options.hub.publishAcknowledgement({
        acknowledgingDeviceId: localDeviceId,
        packageId: ref.packageId,
        signedAcknowledgement: existingAck,
      })
      return { applied: 0, conflict: 0, duplicate: 0 }
    }

    const trusted = await this.options.store.listTrustedSyncDevices()
    const trustedDevice = trusted.find(item => item.deviceId === ref.sourceDeviceId)
    if (!trustedDevice) throw new Error('The sync package was published by an untrusted or revoked device: ' + ref.sourceDeviceId)
    const serialized = await this.options.hub.readPackage(ref)
    const decoded = await decryptSyncPackage(serialized, {
      encryptionKey: this.options.encryptionKey,
      trustedSigningKeys: this.options.trustedSigningKeys,
      expectedHubId: await this.options.hub.getHubId(),
      cryptoProvider: this.crypto,
    })
    if (decoded.header.sourceDeviceId !== ref.sourceDeviceId
      || decoded.header.packageId !== ref.packageId
      || decoded.header.signature.signerKeyId !== trustedDevice.signerKeyId) {
      throw new Error('The encrypted sync package header does not match its trusted source device.')
    }
    for (const event of decoded.payload.events) {
      if (event.sourceDeviceId !== trustedDevice.deviceId
        || !await this.options.authorizeIncomingEvent(event, trustedDevice)) {
        throw new Error('Incoming sync event was rejected by the active identity, role or project-scope authorization policy.')
      }
    }

    const counts = await this.options.store.applyIncomingSyncPackage(
      decoded.payload.events as unknown as Record<string, unknown>[],
      ref.packageId,
      this.now(),
    )
    const eventIds = decoded.payload.events.map(event => event.eventId)
    const acknowledgement = await signSyncAcknowledgement({
      hubId: decoded.header.hubId,
      packageId: decoded.header.packageId,
      sourceDeviceId: decoded.header.sourceDeviceId,
      acknowledgingDeviceId: localDeviceId,
      eventIds,
      appliedCount: counts.applied,
      conflictCount: counts.conflict,
      duplicateCount: counts.duplicate,
      acknowledgedAtUtc: this.now(),
    }, {
      signingPrivateKey: this.options.signingPrivateKey,
      signerKeyId: this.options.signerKeyId,
      cryptoProvider: this.crypto,
    })
    const serializedAck = JSON.stringify(acknowledgement)
    await this.options.store.setSyncMetadata(INCOMING_ACK_PREFIX + ref.packageId, serializedAck)
    await this.options.hub.publishAcknowledgement({
      acknowledgingDeviceId: localDeviceId,
      packageId: ref.packageId,
      signedAcknowledgement: serializedAck,
    })
    return counts
  }
}
