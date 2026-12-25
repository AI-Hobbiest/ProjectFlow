import { describe, expect, it } from 'vitest'
import { createProjectFlowSyncAuthorizer } from './projectFlowSyncAuthorization'
import type { ProjectFlowDataStore, ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import type { WorkspaceUser, ProjectAssignment } from '../domain/workspaceUser'
import type { SyncChangeEvent } from './syncProtocol'

const owner: WorkspaceUser = {
  id:'dual-user',displayName:'Dual User',email:'dual@example.com',
  workspaceRole:'Delivery Partner',workspaceRoles:['Delivery Partner','Client Partner'],
  status:'Active',createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z',
}
const memberships: ProjectAssignment[] = [
  { id:'pm-a',userId:owner.id,projectId:'project-a',role:'Project Manager',active:true,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z' },
  { id:'backup-b',userId:owner.id,projectId:'project-b',role:'Backup PM',active:true,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-12-25T00:00:00.000Z' },
]
const device: ProjectFlowTrustedSyncDevice = {
  deviceId:'device-a',deviceName:'Trusted device',signerKeyId:'key-a',
  signingPublicKeySpkiBase64:'public',trustedAtUtc:'2026-12-25T00:00:00.000Z',
}
function event(role:string,projectId:string):SyncChangeEvent {
  return {
    eventId:'event-1',hubId:'hub',sourceDeviceId:'device-a',sequence:1,
    actorId:owner.id,actorRole:role,projectId,occurredAtUtc:'2026-12-25T00:00:00.000Z',
    entity:'workItems',entityId:'work-1',operation:'upsert',baseRevision:0,revision:1,
    record:{id:'work-1',projectId,title:'Work item'},
  } as SyncChangeEvent
}
function fakeStore(user:WorkspaceUser, projectMemberships:ProjectAssignment[]) {
  return {
    users:{async getById(id:string){return id===user.id?user:undefined}},
    memberships:{async list(){return projectMemberships}},
    projects:{async getById(){return undefined}},
  } as unknown as ProjectFlowDataStore
}

describe('ProjectFlow concrete sync RBAC policy',()=>{
  it('permits DP acting as PM only on the exact PM-assigned project',async()=>{
    const authorize=createProjectFlowSyncAuthorizer(fakeStore(owner,memberships))
    await expect(authorize(event('Project Manager','project-a'),device)).resolves.toBe(true)
    await expect(authorize(event('Project Manager','project-b'),device)).resolves.toBe(false)
    await expect(authorize(event('Project Manager','project-c'),device)).resolves.toBe(false)
  })

  it('uses the event active workspace role rather than unioning DP and CP permissions',async()=>{
    const authorize=createProjectFlowSyncAuthorizer(fakeStore(owner,memberships))
    await expect(authorize(event('Delivery Partner','project-b'),device)).resolves.toBe(true)
    await expect(authorize(event('Client Partner','project-b'),device)).resolves.toBe(true)
    await expect(authorize(event('PMO','project-c'),device)).resolves.toBe(false)
  })

  it('does not allow non-administrator sync changes to user and membership assignments',async()=>{
    const authorize=createProjectFlowSyncAuthorizer(fakeStore(owner,memberships))
    const userEvent={...event('Delivery Partner','project-a'),entity:'users'} as SyncChangeEvent
    const membershipEvent={...event('Client Partner','project-a'),entity:'memberships'} as SyncChangeEvent
    await expect(authorize(userEvent,device)).resolves.toBe(false)
    await expect(authorize(membershipEvent,device)).resolves.toBe(false)
  })
})
