import { describe, expect, it } from 'vitest'
import { createRoleAwareSyncAuthorizer } from './roleAwareSyncAuthorization'
import type { SyncChangeEvent } from './syncProtocol'
import type { ProjectFlowTrustedSyncDevice } from '../data/storageContracts'
import type { WorkspaceUser, ProjectAssignment } from '../domain/workspaceUser'

const user: WorkspaceUser = {
  id:'dp-cp-dual', displayName:'Dual-role user', email:'dual@example.com',
  workspaceRole:'Delivery Partner', workspaceRoles:['Delivery Partner','Client Partner'],
  status:'Active', createdAt:'2026-01-01T00:00:00.000Z', updatedAt:'2026-12-25T00:00:00.000Z',
}
const memberships: ProjectAssignment[] = [
  { id:'assignment-a', userId:user.id, projectId:'project-a', role:'Project Manager', active:true, createdAt:'2026-01-01T00:00:00.000Z', updatedAt:'2026-12-25T00:00:00.000Z' },
  { id:'assignment-b', userId:user.id, projectId:'project-b', role:'Backup PM', active:true, createdAt:'2026-01-01T00:00:00.000Z', updatedAt:'2026-12-25T00:00:00.000Z' },
]
function event(actorRole: string, projectId: string, entity='workItems'): SyncChangeEvent {
  return {
    eventId:'event-1', hubId:'hub-1', sourceDeviceId:'device-a', sequence:1,
    actorId:user.id, actorRole, occurredAtUtc:'2026-12-25T00:00:00.000Z',
    entity, entityId:entity === 'projects' ? projectId : 'record-1', operation:'upsert', baseRevision:0, revision:1,
    record:entity === 'projects' ? { id:projectId } : { id:'record-1', projectId },
  } as SyncChangeEvent
}
const device: ProjectFlowTrustedSyncDevice = {
  deviceId:'device-a', deviceName:'Trusted device', signerKeyId:'device-key',
  signingPublicKeySpkiBase64:'public-key', trustedAtUtc:'2026-12-25T00:00:00.000Z',
}

describe('ProjectFlow role-aware sync authorisation', () => {
  it('allows DP-as-PM only on the exact project mapped to Project Manager', async () => {
    const authorize = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user, memberships }),
      authorizeCollectionOperation:async()=>true,
    })
    await expect(authorize(event('Project Manager','project-a'),device)).resolves.toBe(true)
    await expect(authorize(event('Project Manager','project-b'),device)).resolves.toBe(false)
    await expect(authorize(event('Project Manager','project-c'),device)).resolves.toBe(false)
  })

  it('does not union DP/CP workspace permissions into the selected PM context', async () => {
    const calls: string[] = []
    const authorize = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user, memberships }),
      authorizeCollectionOperation:async(_actor,role,_event,projectId)=>{ calls.push(role+':'+projectId); return true },
    })
    await expect(authorize(event('Project Manager','project-a'),device)).resolves.toBe(true)
    await expect(authorize(event('Delivery Partner','project-c'),device)).resolves.toBe(true)
    expect(calls).toEqual(['Project Manager:project-a','Delivery Partner:project-c'])
  })

  it('uses the explicit project scope on delete tombstones with no record payload', async () => {
    const authorize = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user, memberships }),
      authorizeCollectionOperation:async()=>true,
    })
    const tombstone = {
      eventId:'delete-event', hubId:'hub-a', sourceDeviceId:'device-a', sequence:3,
      actorId:user.id, actorRole:'Project Manager', projectId:'project-a',
      occurredAtUtc:'2026-12-25T00:00:00.000Z',
      entity:'workItems', entityId:'deleted-work', operation:'delete',
      baseRevision:2, revision:3,
    } as SyncChangeEvent
    await expect(authorize(tombstone, device)).resolves.toBe(true)
    await expect(authorize({...tombstone, projectId:'project-c'}, device)).resolves.toBe(false)
  })

  it('requires PMO to have a current assignment to the project record', async () => {
    const pmo: WorkspaceUser = { ...user, workspaceRole:'PMO', workspaceRoles:['PMO'] }
    const authorize = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user:pmo, memberships:[memberships[0]] }),
      authorizeCollectionOperation:async()=>true,
    })
    await expect(authorize(event('PMO','project-a','projects'),device)).resolves.toBe(true)
    await expect(authorize(event('PMO','project-b','projects'),device)).resolves.toBe(false)
  })

  it('rejects inactive users, wrong actors and untrusted source-device mismatch', async () => {
    const inactive = { ...user, status:'Inactive' as const }
    const authorizeInactive = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user:inactive, memberships }),
      authorizeCollectionOperation:async()=>true,
    })
    await expect(authorizeInactive(event('Project Manager','project-a'),device)).resolves.toBe(false)
    const authorizeMissing = createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>undefined,
      authorizeCollectionOperation:async()=>true,
    })
    await expect(authorizeMissing(event('Project Manager','project-a'),device)).resolves.toBe(false)
    await expect(authorizeInactive(event('Project Manager','project-a'),{...device,deviceId:'other-device'})).resolves.toBe(false)
  })

  it('requires an explicit module and action authorization callback', () => {
    expect(()=>createRoleAwareSyncAuthorizer({
      resolveActorState:async()=>({ user, memberships }),
    } as never)).toThrow('authorization policy')
  })
})
