import { describe, expect, it } from 'vitest'
import type { ProjectAssignment, WorkspaceUser } from '../../src/domain/workspaceUser'
import { resolveServerAccessContext, RoleNotAssignedError } from './localAccessPolicy'
import { authorizeLocalCollectionMutation } from './localMutationPolicy'

const ownerId='owner-local-test'
const user:WorkspaceUser={
  id:'assigned-user',
  displayName:'Assigned User',
  email:'assigned-user@example.com',
  workspaceRole:null,
  workspaceRoles:[],
  status:'Active',
  createdAt:'2026-01-01T00:00:00.000Z',
  updatedAt:'2026-01-01T00:00:00.000Z',
}
const memberships:ProjectAssignment[]=[
  {id:'member-a',projectId:'project-a',userId:user.id,role:'Project Manager',active:true,createdAt:'',updatedAt:''},
  {id:'member-c',projectId:'project-a',userId:user.id,role:'Team Member',active:true,createdAt:'',updatedAt:''},
  {id:'member-b',projectId:'project-b',userId:'team-user',role:'Team Member',active:true,createdAt:'',updatedAt:''},
]
const assignedContext=()=>resolveServerAccessContext(user,memberships,ownerId,'Project Manager')

describe('local transaction mutation authorization',()=>{
  it('permits a Project Manager to edit an assigned project but not an unrelated project',()=>{
    expect(()=>authorizeLocalCollectionMutation({
      collection:'projects',action:'update',
      record:{id:'project-a',name:'Updated'},existing:{id:'project-a',name:'Original'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).not.toThrow()
    expect(()=>authorizeLocalCollectionMutation({
      collection:'projects',action:'update',
      record:{id:'project-b',name:'Forbidden'},existing:{id:'project-b',name:'Original'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })

  it('allows project allocations only within the active project role scope',()=>{
    expect(()=>authorizeLocalCollectionMutation({
      collection:'resourceAllocations',action:'insert',
      record:{id:'allocation-a',projectId:'project-a',employeeId:'employee-a'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).not.toThrow()
    expect(()=>authorizeLocalCollectionMutation({
      collection:'resourceAllocations',action:'insert',
      record:{id:'allocation-b',projectId:'project-b',employeeId:'employee-a'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })

  it('allows a Team Member to change only a work item assigned to that user',()=>{
    const context=resolveServerAccessContext(user,memberships,ownerId,'Team Member')
    expect(()=>authorizeLocalCollectionMutation({
      collection:'workItems',action:'update',
      record:{id:'work-a',projectId:'project-a',owner:user.displayName,status:'Done'},
      existing:{id:'work-a',projectId:'project-a',owner:user.displayName,status:'In Progress'},
      user,ownerUserId:ownerId,context,
    })).not.toThrow()
    expect(()=>authorizeLocalCollectionMutation({
      collection:'workItems',action:'update',
      record:{id:'work-b',projectId:'project-a',owner:'Someone else',status:'Done'},
      existing:{id:'work-b',projectId:'project-a',owner:'Someone else',status:'In Progress'},
      user,ownerUserId:ownerId,context,
    })).toThrow(RoleNotAssignedError)
  })

  it('prevents a non-owner from granting itself workspace roles or changing its status',()=>{
    const current={id:user.id,displayName:user.displayName,email:user.email,workspaceRole:null,workspaceRoles:[],status:'Active'}
    expect(()=>authorizeLocalCollectionMutation({
      collection:'users',action:'upsert',
      record:{...current,workspaceRole:'Administrator',workspaceRoles:['Administrator']},
      existing:current,user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
    expect(()=>authorizeLocalCollectionMutation({
      collection:'users',action:'upsert',
      record:{...current,status:'Inactive'},
      existing:current,user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })

  it('rejects workspace roles from project memberships',()=>{
    expect(()=>authorizeLocalCollectionMutation({
      collection:'memberships',action:'insert',
      record:{id:'bad-member',projectId:'project-a',userId:user.id,role:'Administrator'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })

  it('keeps ordinary audit history append-only',()=>{
    expect(()=>authorizeLocalCollectionMutation({
      collection:'audit',action:'update',
      record:{id:'audit-a',projectId:'project-a',type:'Audit',description:'Changed'},
      existing:{id:'audit-a',projectId:'project-a',type:'Audit',description:'Original'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
    expect(()=>authorizeLocalCollectionMutation({
      collection:'audit',action:'remove',
      existing:{id:'audit-a',projectId:'project-a',type:'Audit'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })

  it('requires the Owner context to administer role-module configuration',()=>{
    expect(()=>authorizeLocalCollectionMutation({
      collection:'audit',action:'insert',
      record:{id:'config-a',type:'role-module-config',description:'{}'},
      user,ownerUserId:ownerId,context:assignedContext(),
    })).toThrow(RoleNotAssignedError)
  })
})
