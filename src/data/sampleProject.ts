import type { Project, ProjectInput } from '../domain/project'
import { database, projectRepository, type FlowRecord } from './dexieProjectRepository'

const stamp = () => new Date().toISOString()
const record = (projectId:string,title:string,type:string,fields:Partial<FlowRecord>={}):FlowRecord => ({
  id:crypto.randomUUID(),projectId,title,type,status:'Not Started',owner:'',dueDate:'',priority:'Medium',description:'',createdAt:stamp(),updatedAt:stamp(),...fields,
})

export async function createSampleProject():Promise<Project>{
  let project=(await projectRepository.list(true)).find(p=>p.code==='PF-SAMPLE-001')
  if(!project){
    const input:ProjectInput={
      name:'Core Banking Modernisation – Sample',code:'PF-SAMPLE-001',
      objective:'A realistic sample initiative to explore ProjectFlow lifecycle, work planning, risks and governance.',
      sponsor:'Head of Retail Banking',deliveryOwner:'Jai (Sample Delivery Lead)',
      methodology:'Hybrid',startDate:'2026-12-01',targetDate:'2027-04-30',
      priority:'High',status:'Active',health:'At Risk',
    }
    project=await projectRepository.create(input)
  }else if(project.status==='Archived'){
    const {id,createdAt,updatedAt,archivedAt,...input}=project
    void id;void createdAt;void updatedAt;void archivedAt
    project=await projectRepository.update(project.id,{...input,status:'Active'})
  }
  const existing=await database.lifecycle.where('projectId').equals(project.id).count()
  if(existing>0)return project

  const stages=[
    ['Initiation','Done','2026-12-05'],['Requirements & Analysis','Done','2026-12-20'],
    ['Solution Design','In Progress','2027-01-10'],['Development','Not Started','2027-02-20'],
    ['SIT','Not Started','2027-03-15'],['UAT','Not Started','2027-04-05'],
    ['Deployment','Not Started','2027-04-20'],['Hypercare & Closure','Not Started','2027-04-30'],
  ] as const
  await database.lifecycle.bulkAdd(stages.map(([title,status,dueDate],order)=>record(project.id,title,'Stage',{status,dueDate,order,owner:'Delivery Lead'})))
  const work=[
    ['Confirm project charter','Task','Done','Project Manager','High','2026-12-05',5,'Foundation'],
    ['Map current-state processes','Task','Done','Business Analyst','High','2026-12-15',8,'Discovery'],
    ['Baseline business requirements','Feature','In Progress','Business Analyst','Critical','2026-12-22',13,'Discovery'],
    ['Define target architecture','Task','In Progress','Solution Architect','High','2027-01-08',8,'Design'],
    ['Design customer onboarding journey','User Story','Not Started','Product Owner','Medium','2027-01-12',5,'Design'],
    ['Build customer profile API','Task','Not Started','Engineering Lead','High','2027-02-05',13,'Sprint 1'],
    ['Implement account servicing screens','Feature','Not Started','Engineering Lead','Medium','2027-02-18',21,'Sprint 2'],
    ['Prepare SIT test scenarios','Task','Not Started','Test Lead','High','2027-03-01',8,'Testing'],
    ['Resolve data migration mapping gap','Task','Blocked','Data Lead','Critical','2027-01-20',5,'Design'],
    ['Obtain business UAT sign-off','Task','Not Started','Business Owner','High','2027-04-08',3,'UAT'],
    ['Complete production readiness review','Task','Not Started','Release Manager','High','2027-04-18',3,'Release'],
    ['Complete hypercare handover','Task','Not Started','Service Manager','Medium','2027-04-30',3,'Closure'],
  ] as const
  await database.workItems.bulkAdd(work.map(([title,type,status,owner,priority,dueDate,estimate,sprint])=>record(project.id,title,type,{status,owner,priority,dueDate,estimate,sprint,description:'Sample delivery record for testing.'})))
  const milestones=[
    ['Project charter approved','Done','2026-12-05'],['Requirements baseline','In Progress','2026-12-22'],
    ['SIT exit','Not Started','2027-03-15'],['Production go-live','Not Started','2027-04-20'],
  ] as const
  await database.milestones.bulkAdd(milestones.map(([title,status,dueDate])=>record(project.id,title,'Milestone',{status,dueDate,owner:'Delivery Lead',priority:'High'})))
  const risks=[
    ['Legacy data quality may delay migration','In Progress',4,4,'Profile source data early; agree cleansing owners.'],
    ['Business SMEs have limited UAT capacity','Not Started',3,4,'Reserve UAT calendar slots and nominate backups.'],
    ['Integration test environment readiness','Blocked',4,3,'Track environment dependencies in weekly governance.'],
  ] as const
  await database.risks.bulkAdd(risks.map(([title,status,likelihood,impact,mitigation])=>record(project.id,title,'Risk',{status,priority:'High',likelihood,impact,inherentScore:likelihood*impact,residualLikelihood:2,residualImpact:2,residualScore:4,mitigation,escalationRequired:likelihood*impact>=15,description:'Sample risk for testing.'})))
  const governance=[
    ['Approve project charter','Approval','Done','Head of Retail Banking'],
    ['Confirm solution architecture','Approval','In Progress','Architecture Review Board'],
    ['Decision: phased migration approach','Decision','Not Started','Steering Committee'],
  ] as const
  await database.governance.bulkAdd(governance.map(([title,type,status,owner])=>record(project.id,title,type,{status,approvalStatus:status==='Done'?'Approved':'Pending',owner,priority:'High'})))
  await database.audit.add(record(project.id,'Sample project and linked test data created','Audit'))
  return project
}
