import { PROJECTFLOW_COLLECTIONS, type ProjectFlowCollectionName } from '../data/storageContracts'

export const PROJECTFLOW_SYNC_FORMAT = 'projectflow-sync-package' as const
export const PROJECTFLOW_SYNC_VERSION = 2 as const
export const MAX_SYNC_PACKAGE_BYTES = 10 * 1024 * 1024
export const MAX_SYNC_EVENTS_PER_PACKAGE = 5_000

export type SyncOperation = 'upsert' | 'delete'

export interface SyncChangeEvent {
  eventId: string
  hubId: string
  sourceDeviceId: string
  sequence: number
  actorId: string
  actorRole: string
  projectId?: string
  occurredAtUtc: string
  entity: ProjectFlowCollectionName
  entityId: string
  operation: SyncOperation
  baseRevision: number
  revision: number
  record?: Record<string, unknown>
}

export interface SyncPackagePayload {
  formatVersion: typeof PROJECTFLOW_SYNC_VERSION
  hubId: string
  sourceDeviceId: string
  createdAtUtc: string
  events: SyncChangeEvent[]
}

export interface SyncPackageHeader {
  format: typeof PROJECTFLOW_SYNC_FORMAT
  version: typeof PROJECTFLOW_SYNC_VERSION
  packageId: string
  hubId: string
  sourceDeviceId: string
  packageSequence: number
  createdAtUtc: string
  encryption: {
    algorithm: 'AES-256-GCM'
    keyId: string
    ivBase64: string
  }
  signature: {
    algorithm: 'ECDSA-P256-SHA256'
    signerKeyId: string
  }
}

export interface EncryptedSyncPackage {
  header: SyncPackageHeader
  ciphertextBase64: string
  signatureBase64: string
}

export interface SyncPackageEncryptionOptions {
  encryptionKey: CryptoKey
  encryptionKeyId: string
  signingPrivateKey: CryptoKey
  signerKeyId: string
  packageSequence: number
  packageId?: string
  createdAtUtc?: string
  cryptoProvider?: Crypto
}

export interface SyncPackageDecryptionOptions {
  encryptionKey: CryptoKey
  trustedSigningKeys: ReadonlyMap<string, CryptoKey> | Readonly<Record<string, CryptoKey>>
  expectedHubId: string
  cryptoProvider?: Crypto
}

export interface SyncPackageAcknowledgement {
  format: 'projectflow-sync-acknowledgement'
  version: typeof PROJECTFLOW_SYNC_VERSION
  hubId: string
  packageId: string
  sourceDeviceId: string
  acknowledgingDeviceId: string
  eventIds: string[]
  appliedCount: number
  conflictCount: number
  duplicateCount: number
  acknowledgedAtUtc: string
  signerKeyId: string
  signatureBase64: string
}
export interface SyncAcknowledgementSigningOptions {
  signingPrivateKey: CryptoKey
  signerKeyId: string
  cryptoProvider?: Crypto
}
export interface SyncAcknowledgementVerificationOptions {
  trustedSigningKeys: ReadonlyMap<string, CryptoKey> | Readonly<Record<string, CryptoKey>>
  expectedHubId: string
  cryptoProvider?: Crypto
}
export interface DecodedSyncPackage {
  header: SyncPackageHeader
  payload: SyncPackagePayload
}

const collectionNames = new Set<string>(PROJECTFLOW_COLLECTIONS)
const forbiddenCredentialFields = new Set([
  'password',
  'passwordhash',
  'passworddigest',
  'salt',
  'privatekey',
  'privatekeypem',
  'signingprivatekey',
  'encryptionkey',
  'credential',
  'credentials',
  'credentialhash',
  'refreshtoken',
  'accesstoken',
  'secret',
  'secretkey',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(path + ' must be a non-empty string.')
  }
}

function requireUtcDate(value: unknown, path: string): asserts value is string {
  requireString(value, path)
  if (!Number.isFinite(Date.parse(value)) || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !value.endsWith('Z')) {
    throw new Error(path + ' must be an ISO-8601 UTC date-time.')
  }
}

function assertNoCredentials(value: unknown, path = 'payload'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoCredentials(item, path + '[' + index + ']'))
    return
  }
  if (!isRecord(value)) return

  for (const [key, child] of Object.entries(value)) {
    if (forbiddenCredentialFields.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
      throw new Error(path + '.' + key + ' is not permitted in a synchronisation package.')
    }
    assertNoCredentials(child, path + '.' + key)
  }
}

/** Stable JSON representation used for encryption AAD and digital signatures. */
export function canonicalSyncJson(value: unknown): string {
  const normalize = (input: unknown, path: string): unknown => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new Error(path + ' contains a non-finite number.')
      return input
    }
    if (Array.isArray(input)) return input.map((item, index) => normalize(item, path + '[' + index + ']'))
    if (isRecord(input)) {
      const prototype = Object.getPrototypeOf(input)
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(path + ' must contain plain JSON objects only.')
      }
      return Object.fromEntries(
        Object.keys(input).sort().map(key => [key, normalize(input[key], path + '.' + key)]),
      )
    }
    throw new Error(path + ' contains a value that cannot be represented in JSON.')
  }

  return JSON.stringify(normalize(value, 'value'))
}

function validateEvent(value: unknown, index: number, payload: SyncPackagePayload): asserts value is SyncChangeEvent {
  const path = 'payload.events[' + index + ']'
  if (!isRecord(value)) throw new Error(path + ' must be an object.')

  requireString(value.eventId, path + '.eventId')
  requireString(value.hubId, path + '.hubId')
  requireString(value.sourceDeviceId, path + '.sourceDeviceId')
  requireString(value.actorId, path + '.actorId')
  requireString(value.actorRole, path + '.actorRole')
  requireString(value.entityId, path + '.entityId')
  requireUtcDate(value.occurredAtUtc, path + '.occurredAtUtc')

  if (value.hubId !== payload.hubId) throw new Error(path + '.hubId does not match the package hub.')
  if (value.sourceDeviceId !== payload.sourceDeviceId) throw new Error(path + '.sourceDeviceId does not match the package source.')
  if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1) {
    throw new Error(path + '.sequence must be a positive safe integer.')
  }
  if (!collectionNames.has(String(value.entity))) throw new Error(path + '.entity is unsupported.')
  const projectScopedCollections = new Set(['lifecycle','milestones','workItems','risks','governance','audit','resourceAllocations'])
  if (value.entity === 'projects' && value.projectId !== value.entityId) throw new Error(path + '.projectId must match the project ID.')
  if (projectScopedCollections.has(String(value.entity))) requireString(value.projectId, path + '.projectId')
  if (value.operation !== 'upsert' && value.operation !== 'delete') {
    throw new Error(path + '.operation must be upsert or delete.')
  }
  if (!Number.isSafeInteger(value.baseRevision) || Number(value.baseRevision) < 0) {
    throw new Error(path + '.baseRevision must be a non-negative safe integer.')
  }
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) !== Number(value.baseRevision) + 1) {
    throw new Error(path + '.revision must be exactly one greater than baseRevision.')
  }

  if (value.operation === 'upsert') {
    if (!isRecord(value.record)) throw new Error(path + '.record is required for an upsert.')
    if (value.record.id !== value.entityId) throw new Error(path + '.record.id must match entityId.')
    if (typeof value.record.projectId === 'string' && value.record.projectId !== value.projectId) {
      throw new Error(path + '.projectId must match the projectId in the record.')
    }
  } else if (value.record !== undefined) {
    throw new Error(path + '.record must be omitted for a delete event.')
  }

  assertNoCredentials(value, path)
}

export function validateSyncPayload(value: unknown): SyncPackagePayload {
  if (!isRecord(value)) throw new Error('The synchronisation payload must be an object.')
  if (value.formatVersion !== PROJECTFLOW_SYNC_VERSION) throw new Error('The synchronisation payload version is not supported.')
  requireString(value.hubId, 'payload.hubId')
  requireString(value.sourceDeviceId, 'payload.sourceDeviceId')
  requireUtcDate(value.createdAtUtc, 'payload.createdAtUtc')
  if (!Array.isArray(value.events)) throw new Error('payload.events must be an array.')
  if (value.events.length > MAX_SYNC_EVENTS_PER_PACKAGE) {
    throw new Error('The package contains too many events. Split it into smaller packages.')
  }

  const eventIds = new Set<string>()
  const sequences = new Set<number>()
  value.events.forEach((event, index) => {
    validateEvent(event, index, value as unknown as SyncPackagePayload)
    if (eventIds.has(event.eventId)) throw new Error('Duplicate eventId: ' + event.eventId)
    if (sequences.has(event.sequence)) throw new Error('Duplicate device sequence: ' + event.sequence)
    eventIds.add(event.eventId)
    sequences.add(event.sequence)
  })

  return value as unknown as SyncPackagePayload
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function fromBase64(value: string, label: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error(label + ' is not valid Base64.')
  }
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw new Error(label + ' is not valid Base64.')
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

function getTrustedKey(
  keys: ReadonlyMap<string, CryptoKey> | Readonly<Record<string, CryptoKey>>,
  keyId: string,
): CryptoKey | undefined {
  if (typeof (keys as ReadonlyMap<string, CryptoKey>).get === 'function') {
    return (keys as ReadonlyMap<string, CryptoKey>).get(keyId)
  }
  return (keys as Readonly<Record<string, CryptoKey>>)[keyId]
}
function validateEncryptionKey(key: CryptoKey, usage: 'encrypt' | 'decrypt'): void {
  const algorithm = key.algorithm as AesKeyAlgorithm
  if (key.type !== 'secret' || algorithm.name !== 'AES-GCM' || algorithm.length !== 256 || !key.usages.includes(usage)) {
    throw new Error('A 256-bit AES-GCM key with ' + usage + ' permission is required.')
  }
}

function validateSigningKey(key: CryptoKey, usage: 'sign' | 'verify'): void {
  const algorithm = key.algorithm as EcKeyAlgorithm
  if (algorithm.name !== 'ECDSA' || algorithm.namedCurve !== 'P-256' || !key.usages.includes(usage)) {
    throw new Error('An ECDSA P-256 key with ' + usage + ' permission is required.')
  }
}

function signatureInput(header: SyncPackageHeader, ciphertextBase64: string): Uint8Array {
  return new TextEncoder().encode(canonicalSyncJson({ header, ciphertextBase64 }))
}

function validateHeader(value: unknown): asserts value is SyncPackageHeader {
  if (!isRecord(value)) throw new Error('The synchronisation package header is missing.')
  if (value.format !== PROJECTFLOW_SYNC_FORMAT || value.version !== PROJECTFLOW_SYNC_VERSION) {
    throw new Error('The synchronisation package format or version is not supported.')
  }
  requireString(value.packageId, 'header.packageId')
  requireString(value.hubId, 'header.hubId')
  requireString(value.sourceDeviceId, 'header.sourceDeviceId')
  requireUtcDate(value.createdAtUtc, 'header.createdAtUtc')
  if (!Number.isSafeInteger(value.packageSequence) || Number(value.packageSequence) < 1) {
    throw new Error('header.packageSequence must be a positive safe integer.')
  }
  if (!isRecord(value.encryption) || value.encryption.algorithm !== 'AES-256-GCM') {
    throw new Error('The synchronisation package encryption algorithm is not supported.')
  }
  requireString(value.encryption.keyId, 'header.encryption.keyId')
  requireString(value.encryption.ivBase64, 'header.encryption.ivBase64')
  if (!isRecord(value.signature) || value.signature.algorithm !== 'ECDSA-P256-SHA256') {
    throw new Error('The synchronisation package signature algorithm is not supported.')
  }
  requireString(value.signature.signerKeyId, 'header.signature.signerKeyId')
}

function getCrypto(provider?: Crypto): Crypto {
  const result = provider ?? globalThis.crypto
  if (!result?.subtle || !result.getRandomValues) throw new Error('Web Crypto is unavailable in this environment.')
  return result
}

function acknowledgementSignatureInput(value: Omit<SyncPackageAcknowledgement, 'signatureBase64'>): Uint8Array {
  return new TextEncoder().encode(canonicalSyncJson(value))
}

export async function signSyncAcknowledgement(
  input: Omit<SyncPackageAcknowledgement, 'format' | 'version' | 'signerKeyId' | 'signatureBase64'>,
  options: SyncAcknowledgementSigningOptions,
): Promise<SyncPackageAcknowledgement> {
  const provider = getCrypto(options.cryptoProvider)
  requireString(input.hubId, 'acknowledgement.hubId')
  requireString(input.packageId, 'acknowledgement.packageId')
  requireString(input.sourceDeviceId, 'acknowledgement.sourceDeviceId')
  requireString(input.acknowledgingDeviceId, 'acknowledgement.acknowledgingDeviceId')
  requireUtcDate(input.acknowledgedAtUtc, 'acknowledgement.acknowledgedAtUtc')
  requireString(options.signerKeyId, 'signerKeyId')
  if (!Array.isArray(input.eventIds) || input.eventIds.length > MAX_SYNC_EVENTS_PER_PACKAGE
    || input.eventIds.some(id => typeof id !== 'string' || !id.trim())
    || new Set(input.eventIds).size !== input.eventIds.length) {
    throw new Error('An acknowledgement must contain unique non-empty event IDs.')
  }
  for (const value of [input.appliedCount, input.conflictCount, input.duplicateCount]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Acknowledgement outcome counts must be non-negative integers.')
  }
  if (input.appliedCount + input.conflictCount + input.duplicateCount !== input.eventIds.length) {
    throw new Error('Acknowledgement outcome counts must equal the number of event IDs.')
  }
  validateSigningKey(options.signingPrivateKey, 'sign')
  const unsigned = {
    format: 'projectflow-sync-acknowledgement' as const,
    version: PROJECTFLOW_SYNC_VERSION,
    ...input,
    signerKeyId: options.signerKeyId,
  }
  const signature = await provider.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    options.signingPrivateKey,
    acknowledgementSignatureInput(unsigned),
  )
  return { ...unsigned, signatureBase64: toBase64(new Uint8Array(signature)) }
}

export async function verifySyncAcknowledgement(
  input: string | unknown,
  options: SyncAcknowledgementVerificationOptions,
): Promise<SyncPackageAcknowledgement> {
  const provider = getCrypto(options.cryptoProvider)
  let parsed: unknown = input
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input) as unknown
    } catch {
      throw new Error('The sync acknowledgement is not valid JSON.')
    }
  }
  if (!isRecord(parsed)
    || parsed.format !== 'projectflow-sync-acknowledgement'
    || parsed.version !== PROJECTFLOW_SYNC_VERSION) {
    throw new Error('The sync acknowledgement format or version is not supported.')
  }
  input = parsed
  const acknowledgement = parsed as Record<string, unknown>
  for (const field of ['hubId','packageId','sourceDeviceId','acknowledgingDeviceId','signerKeyId','signatureBase64']) {
    requireString(acknowledgement[field], 'acknowledgement.' + field)
  }
  requireUtcDate(acknowledgement.acknowledgedAtUtc, 'acknowledgement.acknowledgedAtUtc')
  if (acknowledgement.hubId !== options.expectedHubId) throw new Error('The acknowledgement belongs to a different ProjectFlow hub.')
  if (!Array.isArray(acknowledgement.eventIds) || acknowledgement.eventIds.length > MAX_SYNC_EVENTS_PER_PACKAGE
    || acknowledgement.eventIds.some(id => typeof id !== 'string' || !id.trim())
    || new Set(acknowledgement.eventIds).size !== acknowledgement.eventIds.length) {
    throw new Error('The acknowledgement event ID list is invalid.')
  }
  for (const field of ['appliedCount','conflictCount','duplicateCount']) {
    if (!Number.isSafeInteger(acknowledgement[field]) || Number(acknowledgement[field]) < 0) {
      throw new Error('The acknowledgement ' + field + ' is invalid.')
    }
  }
  if (Number(acknowledgement.appliedCount) + Number(acknowledgement.conflictCount) + Number(acknowledgement.duplicateCount) !== acknowledgement.eventIds.length) {
    throw new Error('The acknowledgement counts do not match its event IDs.')
  }
  const key = getTrustedKey(options.trustedSigningKeys, String(acknowledgement.signerKeyId))
  if (!key) throw new Error('The acknowledgement signer is not trusted on this installation.')
  validateSigningKey(key, 'verify')
  const unsigned = {
    format: 'projectflow-sync-acknowledgement' as const,
    version: PROJECTFLOW_SYNC_VERSION,
    hubId: String(acknowledgement.hubId),
    packageId: String(acknowledgement.packageId),
    sourceDeviceId: String(acknowledgement.sourceDeviceId),
    acknowledgingDeviceId: String(acknowledgement.acknowledgingDeviceId),
    eventIds: acknowledgement.eventIds as string[],
    appliedCount: Number(acknowledgement.appliedCount),
    conflictCount: Number(acknowledgement.conflictCount),
    duplicateCount: Number(acknowledgement.duplicateCount),
    acknowledgedAtUtc: String(acknowledgement.acknowledgedAtUtc),
    signerKeyId: String(acknowledgement.signerKeyId),
  }
  const verified = await provider.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    fromBase64(String(acknowledgement.signatureBase64), 'acknowledgement.signatureBase64'),
    acknowledgementSignatureInput(unsigned),
  )
  if (!verified) throw new Error('The sync acknowledgement signature is invalid.')
  return { ...unsigned, signatureBase64: String(acknowledgement.signatureBase64) }
}

export async function encryptSyncPackage(
  input: SyncPackagePayload,
  options: SyncPackageEncryptionOptions,
): Promise<EncryptedSyncPackage> {
  const payload = validateSyncPayload(input)
  const provider = getCrypto(options.cryptoProvider)
  validateEncryptionKey(options.encryptionKey, 'encrypt')
  validateSigningKey(options.signingPrivateKey, 'sign')
  requireString(options.encryptionKeyId, 'encryptionKeyId')
  requireString(options.signerKeyId, 'signerKeyId')
  if (!Number.isSafeInteger(options.packageSequence) || options.packageSequence < 1) {
    throw new Error('packageSequence must be a positive safe integer.')
  }

  const iv = provider.getRandomValues(new Uint8Array(12))
  const createdAtUtc = options.createdAtUtc ?? new Date().toISOString()
  requireUtcDate(createdAtUtc, 'createdAtUtc')
  const header: SyncPackageHeader = {
    format: PROJECTFLOW_SYNC_FORMAT,
    version: PROJECTFLOW_SYNC_VERSION,
    packageId: options.packageId ?? provider.randomUUID(),
    hubId: payload.hubId,
    sourceDeviceId: payload.sourceDeviceId,
    packageSequence: options.packageSequence,
    createdAtUtc,
    encryption: { algorithm: 'AES-256-GCM', keyId: options.encryptionKeyId, ivBase64: toBase64(iv) },
    signature: { algorithm: 'ECDSA-P256-SHA256', signerKeyId: options.signerKeyId },
  }

  const headerBytes = new TextEncoder().encode(canonicalSyncJson(header))
  const plaintext = new TextEncoder().encode(canonicalSyncJson(payload))
  const ciphertext = await provider.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: headerBytes, tagLength: 128 },
    options.encryptionKey,
    plaintext,
  )
  const ciphertextBase64 = toBase64(new Uint8Array(ciphertext))
  const signature = await provider.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    options.signingPrivateKey,
    signatureInput(header, ciphertextBase64),
  )
  const result: EncryptedSyncPackage = {
    header,
    ciphertextBase64,
    signatureBase64: toBase64(new Uint8Array(signature)),
  }
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_SYNC_PACKAGE_BYTES) {
    throw new Error('The encrypted package exceeds the 10 MB limit. Split the changes into smaller packages.')
  }
  return result
}

export async function decryptSyncPackage(
  input: string | unknown,
  options: SyncPackageDecryptionOptions,
): Promise<DecodedSyncPackage> {
  const provider = getCrypto(options.cryptoProvider)
  const serialized = typeof input === 'string' ? input : JSON.stringify(input)
  if (new TextEncoder().encode(serialized).byteLength > MAX_SYNC_PACKAGE_BYTES) {
    throw new Error('The synchronisation package exceeds the 10 MB limit.')
  }

  let parsed: unknown
  try {
    parsed = typeof input === 'string' ? JSON.parse(input) as unknown : input
  } catch {
    throw new Error('The synchronisation package is not valid JSON.')
  }
  if (!isRecord(parsed)) throw new Error('The synchronisation package must be a JSON object.')
  validateHeader(parsed.header)
  if (parsed.header.hubId !== options.expectedHubId) {
    throw new Error('This package belongs to a different ProjectFlow synchronisation hub.')
  }
  requireString(parsed.ciphertextBase64, 'ciphertextBase64')
  requireString(parsed.signatureBase64, 'signatureBase64')

  const signingKey = getTrustedKey(options.trustedSigningKeys, parsed.header.signature.signerKeyId)
  if (!signingKey) throw new Error('The package signer is not trusted on this installation.')
  validateSigningKey(signingKey, 'verify')
  validateEncryptionKey(options.encryptionKey, 'decrypt')

  const iv = fromBase64(parsed.header.encryption.ivBase64, 'header.encryption.ivBase64')
  if (iv.length !== 12) throw new Error('The AES-GCM initialisation vector must be 12 bytes.')
  const ciphertext = fromBase64(parsed.ciphertextBase64, 'ciphertextBase64')
  const signature = fromBase64(parsed.signatureBase64, 'signatureBase64')
  const message = signatureInput(parsed.header, parsed.ciphertextBase64)
  const verified = await provider.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    signature,
    message,
  )
  if (!verified) throw new Error('The synchronisation package signature is invalid.')

  let plaintext: ArrayBuffer
  try {
    plaintext = await provider.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(canonicalSyncJson(parsed.header)),
        tagLength: 128,
      },
      options.encryptionKey,
      ciphertext,
    )
  } catch {
    throw new Error('The package could not be decrypted. Its encryption key may be wrong or its contents may be damaged.')
  }

  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(plaintext)) as unknown
  } catch {
    throw new Error('The decrypted synchronisation payload is not valid JSON.')
  }
  const validated = validateSyncPayload(payload)
  if (validated.hubId !== parsed.header.hubId || validated.sourceDeviceId !== parsed.header.sourceDeviceId) {
    throw new Error('The package header does not match its encrypted payload.')
  }
  return { header: parsed.header, payload: validated }
}
