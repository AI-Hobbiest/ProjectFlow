import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openProjectFlowNodeRuntime } from './projectFlowRuntime'

let root = ''
describe('ProjectFlow Node runtime SQLite foundation',()=>{
  beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'projectflow-node-runtime-'))})
  afterEach(async()=>{await rm(root,{recursive:true,force:true})})

  it('uses the same SQLite store for business data, accounts, credentials and sync',async()=>{
    const runtime=await openProjectFlowNodeRuntime(join(root,'data','ProjectFlow.sqlite'))
    try{
      expect(runtime.store).toBe(runtime.credentialStore)
      await runtime.store.users.insert({
        id:'runtime-user',displayName:'Runtime User',email:'runtime@example.com',
        workspaceRole:'Administrator',workspaceRoles:['Administrator'],
        status:'Active',createdAt:'2026-12-25T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z',
      })
      await runtime.store.upsertLocalCredential({
        userId:'runtime-user',username:'runtime.user',passwordSalt:'ab'.repeat(16),
        passwordHash:'cd'.repeat(32),passwordAlgorithm:'PBKDF2-SHA-256',passwordIterations:600000,
        createdAtUtc:'2026-12-25T00:00:00.000Z',updatedAtUtc:'2026-12-25T00:00:00.000Z',
      })
      await expect(runtime.credentialStore.users.getById('runtime-user')).resolves.toMatchObject({email:'runtime@example.com'})
      await expect(runtime.store.getLocalCredentialByUsername('runtime.user')).resolves.toMatchObject({userId:'runtime-user'})
      expect(await runtime.store.verifyIntegrity()).toEqual(['ok'])
    }finally{
      await runtime.close()
    }
  })
})
