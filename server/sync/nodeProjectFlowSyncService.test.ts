import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteProjectFlowStore } from '../storage/sqliteProjectFlowStore'
import { NodeProjectFlowSyncService } from './nodeProjectFlowSyncService'

let root = ''
describe('NodeProjectFlowSyncService', () => {
  beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'projectflow-local-sync-service-'))})
  afterEach(async()=>{await rm(root,{recursive:true,force:true})})

  it('configures a local SQLite device, persists the identity and runs a manual sync cycle', async()=>{
    const store=await SqliteProjectFlowStore.open({databasePath:join(root,'projectflow.sqlite')})
    const service=new NodeProjectFlowSyncService(store)
    const failures: Error[]=[]
    try {
      await service.configure({
        hubId:'local-hub',
        hubFolderPath:join(root,'SharePointSync'),
        sharedSecret:'a-long-random-secret-used-for-the-projectflow-hub',
        deviceKeySecret:'a-different-long-local-device-key-unlock-secret',
        deviceName:'Work Laptop',
        actorId:'owner',
        actorRole:'Administrator',
        intervalMs:60_000,
        onError:error=>failures.push(error),
      })
      await service.runNow()
      expect(failures).toHaveLength(0)
      const key=await store.getLocalDeviceKeyRecord('local-hub')
      expect(key?.deviceName).toBe('Work Laptop')
      expect(key?.encryptedPrivateKeyBase64).toBeTruthy()
      expect(JSON.stringify(key)).not.toContain('a-long-random-secret-used-for-the-projectflow-hub')
      expect(JSON.stringify(key)).not.toContain('a-different-long-local-device-key-unlock-secret')
    } finally {
      service.stop()
      await store.close()
    }
  })
})
