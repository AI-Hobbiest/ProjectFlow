import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { mkdir, open as openFile, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import type { PasswordDigest } from './localPassword'
import { normalizeUsername } from './localPassword'

export interface LocalCredential {
  userId: string
  username: string
  usernameNormalized: string
  saltHex: string
  passwordHashHex: string
  iterations: number
  createdAt: string
}

export interface LocalOwnerIdentity {
  userId: string
  publicKeySha256: string
}

let sqlJsPromise: Promise<SqlJsStatic> | undefined
async function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) sqlJsPromise = initSqlJs()
  return sqlJsPromise
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

/**
 * Private credential database. It is intentionally separate from ProjectFlow's
 * business-data SQLite file and is never included in ProjectFlow data exports.
 *
 * The single immutable workspace Owner identity is established by the Owner
 * utility or imported from an Owner-signed bootstrap/enrolment. The local
 * credential may belong to a non-Owner user. No HTTP endpoint can create or
 * promote an Administrator.
 */
export class SqliteLocalCredentialStore {
  readonly databasePath: string
  private readonly SQL: SqlJsStatic
  private database: Database
  private closed = false
  private lockTail: Promise<void> = Promise.resolve()

  private constructor(SQL: SqlJsStatic, database: Database, databasePath: string) {
    this.SQL = SQL
    this.database = database
    this.databasePath = databasePath
  }

  static async open(options: { databasePath: string }): Promise<SqliteLocalCredentialStore> {
    if (!options.databasePath.trim()) throw new Error('A private credential database path is required.')
    const databasePath = resolve(options.databasePath)
    await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 })
    let bytes: Uint8Array | undefined
    try {
      bytes = new Uint8Array(await readFile(databasePath))
    } catch (error) {
      if (!isNotFound(error)) throw error
    }

    const SQL = await loadSqlJs()
    const database = bytes ? new SQL.Database(bytes) : new SQL.Database()
    const store = new SqliteLocalCredentialStore(SQL, database, databasePath)
    try {
      store.initializeSchema(bytes === undefined)
      const integrity = database.exec('PRAGMA integrity_check')[0]?.values.map(row => String(row[0])) ?? []
      if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error('Private credential database integrity check failed.')
      if (bytes === undefined) await store.persistAtomically()
      return store
    } catch (error) {
      database.close()
      store.closed = true
      throw error
    }
  }

  private initializeSchema(isNew: boolean): void {
    const appId = Number(this.database.exec('PRAGMA application_id')[0]?.values[0]?.[0] ?? 0)
    if (isNew) {
      if (appId !== 0) throw new Error('The credential database is not an empty file.')
      this.database.run('PRAGMA application_id = 0x50464352')
      this.database.run('PRAGMA user_version = 1')
    } else if (appId !== 0x50464352) {
      throw new Error('The selected private credential file is not a ProjectFlow credential database.')
    }

    this.database.run(
      'CREATE TABLE IF NOT EXISTS projectflow_local_credentials ('
      + 'user_id TEXT PRIMARY KEY NOT NULL, '
      + 'username TEXT NOT NULL, '
      + 'username_normalized TEXT NOT NULL UNIQUE, '
      + 'salt_hex TEXT NOT NULL, '
      + 'password_hash_hex TEXT NOT NULL, '
      + 'iterations INTEGER NOT NULL, '
      + 'created_at TEXT NOT NULL'
      + ') WITHOUT ROWID',
    )
    this.database.run(
      'CREATE TABLE IF NOT EXISTS projectflow_local_security_metadata ('
      + 'metadata_key TEXT PRIMARY KEY NOT NULL, '
      + 'metadata_value TEXT NOT NULL'
      + ') WITHOUT ROWID',
    )
  }

  private async withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.lockTail
    let release!: () => void
    this.lockTail = new Promise<void>(resolveLock => { release = resolveLock })
    await previous
    try {
      if (this.closed) throw new Error('The private credential database is closed.')
      return await operation()
    } finally {
      release()
    }
  }

  private async persistAtomically(): Promise<void> {
    const temporaryPath = this.databasePath + '.' + randomBytes(12).toString('hex') + '.tmp'
    let handle: Awaited<ReturnType<typeof openFile>> | undefined
    try {
      handle = await openFile(temporaryPath, 'wx', 0o600)
      await handle.writeFile(this.database.export())
      await handle.sync()
      await handle.close()
      handle = undefined
      await rename(temporaryPath, this.databasePath)
    } catch (error) {
      if (handle) {
        try { await handle.close() } catch { /* Preserve the original write error. */ }
      }
      try { await unlink(temporaryPath) } catch { /* Temporary file may not exist. */ }
      throw error
    }
  }

  private countSync(): number {
    const value = this.database.exec('SELECT COUNT(*) FROM projectflow_local_credentials')[0]?.values[0]?.[0]
    return Number(value ?? 0)
  }

  private metadataValueSync(key: string): string | undefined {
    const rows = this.database.exec(
      'SELECT metadata_value FROM projectflow_local_security_metadata WHERE metadata_key = ?',
      [key],
    )[0]?.values ?? []
    return rows[0]?.[0] === undefined ? undefined : String(rows[0][0])
  }

  async credentialCount(): Promise<number> {
    return this.withLock(() => this.countSync())
  }

  async getOwnerIdentity(): Promise<LocalOwnerIdentity | undefined> {
    return this.withLock(() => {
      const userId = this.metadataValueSync('owner_user_id')
      const publicKeySha256 = this.metadataValueSync('owner_public_key_sha256')
      if (!userId || !publicKeySha256) return undefined
      return { userId, publicKeySha256 }
    })
  }

  async getLocalDeviceUserId(): Promise<string | undefined> {
    return this.withLock(() => this.metadataValueSync('local_device_user_id'))
  }

  async getByUsername(username: string): Promise<LocalCredential | undefined> {
    const normalized = normalizeUsername(username)
    return this.withLock(() => {
      const rows = this.database.exec(
        'SELECT user_id, username, username_normalized, salt_hex, password_hash_hex, iterations, created_at '
        + 'FROM projectflow_local_credentials WHERE username_normalized = ?',
        [normalized],
      )[0]?.values ?? []
      const row = rows[0]
      if (!row) return undefined
      return {
        userId: String(row[0]),
        username: String(row[1]),
        usernameNormalized: String(row[2]),
        saltHex: String(row[3]),
        passwordHashHex: String(row[4]),
        iterations: Number(row[5]),
        createdAt: String(row[6]),
      }
    })
  }

  async getByUserId(userId: string): Promise<LocalCredential | undefined> {
    return this.withLock(() => {
      const rows = this.database.exec(
        'SELECT user_id, username, username_normalized, salt_hex, password_hash_hex, iterations, created_at '
        + 'FROM projectflow_local_credentials WHERE user_id = ?',
        [userId],
      )[0]?.values ?? []
      const row = rows[0]
      if (!row) return undefined
      return {
        userId: String(row[0]),
        username: String(row[1]),
        usernameNormalized: String(row[2]),
        saltHex: String(row[3]),
        passwordHashHex: String(row[4]),
        iterations: Number(row[5]),
        createdAt: String(row[6]),
      }
    })
  }

  /**
   * Offline-only owner provisioning. A matching Ed25519 keypair must be
   * presented by the trusted local provisioning utility. This can run once.
   */
  async provisionOwnerCredential(input: {
    userId: string
    username: string
    passwordDigest: PasswordDigest
    ownerPublicKeyPem: string
    challengeBase64Url: string
    signatureBase64Url: string
    createdAt: string
  }): Promise<void> {
    await this.withLock(async () => {
      if (this.countSync() !== 0 || this.metadataValueSync('owner_user_id')) {
        throw new Error('The ProjectFlow Owner has already been provisioned. Administrator transfer is not supported.')
      }
      let publicKeySha256: string
      try {
        const publicKey = createPublicKey(input.ownerPublicKeyPem)
        const challenge = Buffer.from(input.challengeBase64Url, 'base64url')
        const signature = Buffer.from(input.signatureBase64Url, 'base64url')
        if (challenge.length < 32 || !verify(null, challenge, publicKey, signature)) {
          throw new Error('Owner key proof is invalid.')
        }
        publicKeySha256 = createHash('sha256').update(input.ownerPublicKeyPem).digest('hex')
      } catch {
        throw new Error('A valid Owner keypair proof is required. No credential was written.')
      }

      this.database.run('BEGIN IMMEDIATE')
      let committed = false
      try {
        this.database.run(
          'INSERT INTO projectflow_local_credentials '
          + '(user_id, username, username_normalized, salt_hex, password_hash_hex, iterations, created_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
          [
            input.userId,
            input.username.trim(),
            normalizeUsername(input.username),
            input.passwordDigest.saltHex,
            input.passwordDigest.passwordHashHex,
            input.passwordDigest.iterations,
            input.createdAt,
          ],
        )
        this.database.run(
          'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?)',
          ['owner_user_id', input.userId],
        )
        this.database.run(
          'INSERT INTO projectflow_local_security_metadata (metadata_key, metadata_value) VALUES (?, ?)',
          ['owner_public_key_sha256', publicKeySha256],
        )
        this.database.run('COMMIT')
        committed = true
        await this.persistAtomically()
      } catch (error) {
        if (committed) {
          try {
            const saved = new Uint8Array(await readFile(this.databasePath))
            this.database.close()
            this.database = new this.SQL.Database(saved)
          } catch {
            this.closed = true
          }
        } else {
          try { this.database.run('ROLLBACK') } catch { /* Preserve the original failure. */ }
        }
        throw error
      }
    })
  }

  async removeCredential(userId: string): Promise<void> {
    await this.withLock(async () => {
      if (this.metadataValueSync('owner_user_id') === userId) {
        throw new Error('The ProjectFlow Owner credential cannot be removed or transferred.')
      }
      this.database.run('DELETE FROM projectflow_local_credentials WHERE user_id = ?', [userId])
      await this.persistAtomically()
    })
  }

  async close(): Promise<void> {
    await this.withLock(async () => {
      await this.persistAtomically()
      this.database.close()
      this.closed = true
    })
  }
}
