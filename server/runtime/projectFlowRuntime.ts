import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { NodeProjectFlowSyncService, type NodeProjectFlowSyncConfig } from '../sync/nodeProjectFlowSyncService'

export interface ProjectFlowNodeRuntimeOptions {
  databasePath: string
}

export class ProjectFlowNodeRuntime {
  readonly store: SqliteProjectFlowStore
  readonly credentialStore: SqliteProjectFlowStore
  readonly sync: NodeProjectFlowSyncService

  private constructor(store: SqliteProjectFlowStore) {
    this.store = store
    // Credentials, users, role assignments, memberships and business entities
    // all share this exact SQLite database file on the local work laptop.
    this.credentialStore = store
    this.sync = new NodeProjectFlowSyncService(store)
  }

  static async open(options: ProjectFlowNodeRuntimeOptions): Promise<ProjectFlowNodeRuntime> {
    if (!options.databasePath?.trim()) throw new Error('A local ProjectFlow SQLite database path is required.')
    await mkdir(dirname(options.databasePath), { recursive: true })
    const store = await SqliteProjectFlowStore.open({ databasePath: options.databasePath })
    try {
      const integrity = await store.verifyIntegrity()
      if (integrity.length !== 1 || integrity[0] !== 'ok') {
        throw new Error('Local ProjectFlow SQLite integrity check failed: ' + integrity.join('; '))
      }
      return new ProjectFlowNodeRuntime(store)
    } catch (error) {
      await store.close().catch(() => undefined)
      throw error
    }
  }

  async configureSync(config: NodeProjectFlowSyncConfig): Promise<void> {
    await this.sync.configure(config)
  }

  async updateSyncActor(actorId: string, activeRole: NodeProjectFlowSyncConfig['actorRole']): Promise<void> {
    await this.sync.setActorContext(actorId, activeRole)
  }

  async close(): Promise<void> {
    await this.sync.stop()
    await this.store.close()
  }
}

/** Explicit factory used by the loopback API; it must never create a second DB for credentials. */
export async function openProjectFlowNodeRuntime(databasePath: string): Promise<ProjectFlowNodeRuntime> {
  return ProjectFlowNodeRuntime.open({ databasePath })
}
