import type { Project, ProjectInput } from '../domain/project'
import { projectFlowStore, projectRepository } from './projectFlowRuntime'
import type { FlowRecord } from '../domain/flowRecord'
import type { Employee } from '../domain/resource'

const stamp = () => new Date().toISOString()
const record = (projectId:string,title:string,type:string,fields:Partial<FlowRecord>={}):FlowRecord => ({
  id:crypto.randomUUID(),projectId,title,type,status:'Not Started',owner:'',dueDate:'',priority:'Medium',description:'',plannedStartDate:'2026-12-01',plannedEndDate:String(fields.dueDate??''),actualStartDate:(fields.status==='Done'||fields.status==='In Progress')?'2026-12-02':'',actualEndDate:fields.status==='Done'?String(fields.dueDate??''):'',createdAt:stamp(),updatedAt:stamp(),...fields,
})

export async function createSampleProject():Promise<Project>{
  let project=(await projectRepository.list(true)).find(p=>p.code==='PF-SAMPLE-001')
  if(!project){
    const input:ProjectInput={
      name:'Core Banking Modernisation – Sample',code:'PF-SAMPLE-001',
      objective:'A realistic sample initiative to explore ProjectFlow lifecycle, work planning, risks and governance.',
      sponsor:'Head of Retail Banking',deliveryOwner:'Jai (Sample Delivery Lead)',
      projectType:'Implementation / Transformation',methodology:'Hybrid',startDate:'2026-12-01',targetDate:'2027-04-30',
      priority:'High',status:'Active',health:'Not Assessed',
    }
    project=await projectRepository.create(input)
  }else if(project.status==='Archived'){
    const {id,createdAt,updatedAt,archivedAt,...input}=project
    void id;void createdAt;void updatedAt;void archivedAt
    project=await projectRepository.update(project.id,{...input,status:'Active'})
  }

  // Seed an idempotent associate pool and project allocations for Resource Management testing.
  const sampleAssociates = [
    ['SMP-BA-01','Meera Iyer','meera.iyer.sample@example.com','Business Analysis','Business Analyst','Chennai','Requirements, process mapping, user stories'],
    ['SMP-DEV-01','Arjun Kumar','arjun.kumar.sample@example.com','Engineering','Developer','Chennai','Java, APIs, SQL'],
    ['SMP-DEV-02','Nila Raman','nila.raman.sample@example.com','Engineering','Senior Developer','Bengaluru','Java, integration, microservices'],
    ['SMP-QA-01','Karthik Raj','karthik.raj.sample@example.com','Quality Engineering','Tester','Chennai','SIT, API testing, automation'],
    ['SMP-QA-02','Ananya Das','ananya.das.sample@example.com','Quality Engineering','Senior Tester','Hyderabad','UAT, regression, automation'],
    ['SMP-PM-01','Vikram Suresh','vikram.suresh.sample@example.com','Delivery','Project Manager','Chennai','Delivery governance, planning'],
  ] as const
  await projectFlowStore.transaction(['employees','resourceAllocations','lifecycle','workItems','milestones','risks','governance','audit'], async () => {
  const seededEmployees: Employee[] = []
  for (const [employeeCode,fullName,email,department,designation,location,skills] of sampleAssociates) {
    let employee = await projectFlowStore.employees.findOne({ employeeCode })
    if (!employee) {
      employee = { id:crypto.randomUUID(),employeeCode,fullName,email,department,designation,location,skills,weeklyCapacityHours:40,status:'Active' as const,createdAt:stamp(),updatedAt:stamp() }
      await projectFlowStore.employees.insert(employee)
    }
    seededEmployees.push(employee)
  }
  const allocationRows = await projectFlowStore.resourceAllocations.findMany({ projectId: project.id })
  const allocationPlan = [
    ['SMP-BA-01','Business Analyst',100],['SMP-DEV-01','Developer',100],
    ['SMP-DEV-02','Developer',80],['SMP-QA-01','Tester',100],
    ['SMP-QA-02','Tester',60],['SMP-PM-01','Project Manager',50],
  ] as const
  for (const [code,role,allocationPercent] of allocationPlan) {
    const employee = seededEmployees.find(item=>item.employeeCode===code)
    if (!employee || allocationRows.some(item=>item.employeeId===employee.id && item.projectId===project!.id)) continue
    await projectFlowStore.resourceAllocations.insert({
      id:crypto.randomUUID(),employeeId:employee.id,projectId:project.id,role,allocationPercent,
      weeklyCapacityHours:Math.round(employee.weeklyCapacityHours*allocationPercent/100),
      startDate:'2026-12-01',endDate:'2027-04-30',status:'Active',createdAt:stamp(),updatedAt:stamp(),
    })
  }


  const stages=[
    ['Initiation','Done','2026-12-05'],['Requirements & Analysis','Done','2026-12-20'],
    ['Solution Design','In Progress','2027-01-10'],['Development','Not Started','2027-02-20'],
    ['SIT','Not Started','2027-03-15'],['UAT','Not Started','2027-04-05'],
    ['Deployment','Not Started','2027-04-20'],['Hypercare & Closure','Not Started','2027-04-30'],
  ] as const
  if((await projectFlowStore.lifecycle.findMany({ projectId: project.id })).length===0)await projectFlowStore.lifecycle.insertMany(stages.map(([title,status,dueDate],order)=>record(project.id,title,'Stage',{status,dueDate,order,owner:'Delivery Lead',plannedStartDate:order===0?'2026-12-01':`2026-12-${String(Math.min(28,order*3+1)).padStart(2,'0')}`,plannedEndDate:dueDate,actualStartDate:status==='Done'||status==='In Progress'?'2026-12-02':'',actualEndDate:status==='Done'?dueDate:''})))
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
  if((await projectFlowStore.workItems.findMany({ projectId: project.id })).length===0)await projectFlowStore.workItems.insertMany(work.map(([title,type,status,owner,priority,dueDate,estimate,sprint],i)=>record(project.id,title,type,{status,owner,priority,dueDate,estimate,sprint,plannedStartDate:`2026-12-${String(Math.min(28,i+2)).padStart(2,'0')}`,plannedEndDate:dueDate,actualStartDate:status==='Done'||status==='In Progress'?'2026-12-03':'',actualEndDate:status==='Done'?dueDate:'',description:'Sample delivery record for testing.'})))
  const milestones=[
    ['Project charter approved','Done','2026-12-05'],['Requirements baseline','In Progress','2026-12-22'],
    ['SIT exit','Not Started','2027-03-15'],['Production go-live','Not Started','2027-04-20'],
  ] as const
  if((await projectFlowStore.milestones.findMany({ projectId: project.id })).length===0)await projectFlowStore.milestones.insertMany(milestones.map(([title,status,dueDate],i)=>record(project.id,title,'Milestone',{status,dueDate,owner:'Delivery Lead',priority:'High',plannedStartDate:`2026-12-${String(5+i*5).padStart(2,'0')}`,plannedEndDate:dueDate,actualStartDate:status==='Done'?'2026-12-05':'',actualEndDate:status==='Done'?dueDate:''})))
  const risks=[
    ['Legacy data quality may delay migration','In Progress',4,4,'Profile source data early; agree cleansing owners.'],
    ['Business SMEs have limited UAT capacity','Not Started',3,4,'Reserve UAT calendar slots and nominate backups.'],
    ['Integration test environment readiness','Blocked',4,3,'Track environment dependencies in weekly governance.'],
  ] as const
  if((await projectFlowStore.risks.findMany({ projectId: project.id })).length===0)await projectFlowStore.risks.insertMany(risks.map(([title,status,likelihood,impact,mitigation],i)=>record(project.id,title,'Risk',{status,priority:'High',likelihood,impact,inherentScore:likelihood*impact,residualLikelihood:2,residualImpact:2,residualScore:4,mitigation,escalationRequired:likelihood*impact>=15,plannedStartDate:`2026-12-${String(8+i*4).padStart(2,'0')}`,plannedEndDate:'2027-01-15',description:'Sample risk for testing.'})))
  const governance=[
    ['Approve project charter','Approval','Done','Head of Retail Banking'],
    ['Confirm solution architecture','Approval','In Progress','Architecture Review Board'],
    ['Decision: phased migration approach','Decision','Not Started','Steering Committee'],
  ] as const
  if((await projectFlowStore.governance.findMany({ projectId: project.id })).length===0){await projectFlowStore.governance.insertMany(governance.map(([title,type,status,owner],i)=>record(project.id,title,type,{status,approvalStatus:status==='Done'?'Approved':'Pending',owner,priority:'High',plannedStartDate:`2026-12-${String(6+i*7).padStart(2,'0')}`,plannedEndDate:'2027-01-10',actualStartDate:status==='Done'?'2026-12-06':''})));await projectFlowStore.governance.insertMany([record(project.id,'Resource assignment: Business Analysis','Resource Assignment',{status:'In Progress',owner:'Business Analyst',priority:'High',plannedStartDate:'2026-12-05',plannedEndDate:'2027-01-10'}),record(project.id,'Resource assignment: SIT Testing','Resource Assignment',{status:'Not Started',owner:'Test Lead',priority:'Medium',plannedStartDate:'2027-02-20',plannedEndDate:'2027-03-15'}),record(project.id,'Resource assignment: Release Management','Resource Assignment',{status:'Not Started',owner:'Release Manager',priority:'High',plannedStartDate:'2027-04-01',plannedEndDate:'2027-04-20'})])}
  const resourceRows=(await projectFlowStore.governance.findMany({ projectId: project.id })).filter(r=>r.type==='Resource Assignment').length
  if(resourceRows===0)await projectFlowStore.governance.insertMany([record(project.id,'Resource assignment: Business Analysis','Resource Assignment',{status:'In Progress',owner:'Business Analyst',priority:'High',plannedStartDate:'2026-12-05',plannedEndDate:'2027-01-10'}),record(project.id,'Resource assignment: SIT Testing','Resource Assignment',{status:'Not Started',owner:'Test Lead',priority:'Medium',plannedStartDate:'2027-02-20',plannedEndDate:'2027-03-15'}),record(project.id,'Resource assignment: Release Management','Resource Assignment',{status:'Not Started',owner:'Release Manager',priority:'High',plannedStartDate:'2027-04-01',plannedEndDate:'2027-04-20'})])
  const sampleCollections = ['lifecycle','workItems','milestones','risks','governance'] as const
  for(const name of sampleCollections){
    const records=await projectFlowStore[name].findMany({ projectId: project.id })
    for(const row of records){
      const patch:Partial<FlowRecord>={}
      if(!row.plannedStartDate)patch.plannedStartDate='2026-12-01'
      if(!row.plannedEndDate)patch.plannedEndDate=row.dueDate||'2027-04-30'
      if(!row.actualStartDate&&(row.status==='Done'||row.status==='In Progress'))patch.actualStartDate='2026-12-02'
      if(!row.actualEndDate&&row.status==='Done')patch.actualEndDate=row.dueDate||'2026-12-05'
      if(Object.keys(patch).length)await projectFlowStore[name].upsert({...row,...patch,updatedAt:stamp()})
    }
  }
  await projectFlowStore.audit.insert(record(project.id,'Sample project and linked test data created','Audit'))
  })
  await createAdditionalDemoProjects()
  return project
}

async function createAdditionalDemoProjects(): Promise<void> {
  const definitions = [
    { code:'PF-SAMPLE-002', name:'Enterprise Testing Programme – Sample', projectType:'Testing' as const, methodology:'Agile' as const, objective:'Plan and execute SIT, regression, automation and business acceptance across a banking release portfolio.', sponsor:'Head of Quality Engineering', deliveryOwner:'Sample Test Delivery Lead', targetDate:'2027-05-31', priority:'High' as const, resources:[
      ['SMP-TL-01','Priya Nair','priya.nair.sample@example.com','Quality Engineering','Test Manager','Chennai','Test strategy, governance, test estimation'],
      ['SMP-AUTO-01','Rahul Menon','rahul.menon.sample@example.com','Quality Engineering','Automation Engineer','Bengaluru','Playwright, API automation, CI'],
      ['SMP-SIT-01','Divya Shah','divya.shah.sample@example.com','Quality Engineering','SIT Analyst','Hyderabad','SIT, integration testing, defect triage'],
      ['SMP-UAT-01','Sanjay Rao','sanjay.rao.sample@example.com','Business Testing','UAT Coordinator','Chennai','UAT, business stakeholder coordination'],
    ] as const, work:[['Baseline test strategy','Task','Done','Test Manager','High','2026-12-18',5,'Planning'],['Automate critical payment journeys','Feature','In Progress','Automation Engineer','High','2027-02-10',13,'Sprint 1'],['Execute end-to-end SIT cycle','Task','Not Started','SIT Analyst','High','2027-03-15',13,'SIT'],['Coordinate business UAT sign-off','Task','Not Started','UAT Coordinator','Medium','2027-05-20',8,'UAT']] as const },
    { code:'PF-SAMPLE-003', name:'Application Support & AMS – Sample', projectType:'Production Management / AMS' as const, methodology:'Waterfall' as const, objective:'Demonstrate steady-state application support, service governance, incident handling and controlled change delivery.', sponsor:'Head of Application Services', deliveryOwner:'Sample Service Delivery Manager', targetDate:'2027-06-30', priority:'Critical' as const, resources:[
      ['SMP-SDM-01','Neha Kapoor','neha.kapoor.sample@example.com','Service Delivery','Service Delivery Manager','Chennai','SLA governance, service reviews, escalations'],
      ['SMP-L2-01','Manoj Pillai','manoj.pillai.sample@example.com','Application Support','L2 Support Analyst','Chennai','Incident management, SQL, batch support'],
      ['SMP-L3-01','Aisha Khan','aisha.khan.sample@example.com','Application Engineering','L3 Support Engineer','Bengaluru','Java troubleshooting, root-cause analysis'],
      ['SMP-CHG-01','Rohit Verma','rohit.verma.sample@example.com','Change & Release','Change Coordinator','Hyderabad','Change control, release coordination'],
    ] as const, work:[['Baseline service catalogue and SLAs','Task','Done','Service Delivery Manager','High','2026-12-20',5,'Transition'],['Investigate recurring payment batch failures','Incident','In Progress','L2 Support Analyst','Critical','2027-01-08',8,'Operations'],['Complete root-cause analysis for recurring failures','Problem','Not Started','L3 Support Engineer','High','2027-01-20',8,'Problem Management'],['Review monthly change calendar','Task','Not Started','Change Coordinator','Medium','2027-01-15',3,'Change Management']] as const },
    ,{ code:'PF-SAMPLE-004', name:'Client-Managed Resource Engagement – Sample', projectType:'Client-Managed / T&M' as const, methodology:'Hybrid' as const, objective:'Demonstrate a client-owned engagement where ProjectFlow tracks the people supplied to work under the client\'s direction across development, testing and analysis.', sponsor:'Client Programme Director', deliveryOwner:'Sample Resource Engagement Lead', targetDate:'2027-06-30', priority:'High' as const, resources:[
      ['SMP-CM-DEV-01','Aditya Rao','aditya.rao.sample@example.com','Engineering','Developer','Chennai','Java, APIs, SQL'],
      ['SMP-CM-DEV-02','Kavya Menon','kavya.menon.sample@example.com','Engineering','Senior Developer','Bengaluru','Java, microservices, integration'],
      ['SMP-CM-QA-01','Ishita Shah','ishita.shah.sample@example.com','Quality Engineering','Tester','Hyderabad','SIT, regression, defect triage'],
      ['SMP-CM-BA-01','Rohan Iyer','rohan.iyer.sample@example.com','Business Analysis','Business Analyst','Chennai','Requirements, user stories, process mapping'],
    ] as const, work:[
      ['Confirm client resource demand and skills','Task','Done','Resource Engagement Lead','High','2026-12-15',3,'Mobilisation'],
      ['Assign development capacity to client workstream','Task','In Progress','Developer','High','2027-01-15',5,'Development'],
      ['Support client system integration testing','Task','Not Started','Tester','High','2027-02-15',8,'Testing'],
      ['Review resource utilisation with client lead','Task','Not Started','Resource Engagement Lead','Medium','2027-01-31',3,'Governance'],
    ] as const }
  ]
  for (const definition of definitions) {
    let project = (await projectRepository.list(true)).find(item => item.code === definition.code)
    if (!project) project = await projectRepository.create({ name:definition.name, code:definition.code, objective:definition.objective, sponsor:definition.sponsor, deliveryOwner:definition.deliveryOwner, projectType:definition.projectType, methodology:definition.methodology, startDate:'2026-12-01', targetDate:definition.targetDate, priority:definition.priority, status:'Active', health:'Not Assessed' })
    else if (project.status === 'Archived') {
      const {id,createdAt,updatedAt,archivedAt,...input}=project
      void id; void createdAt; void updatedAt; void archivedAt
      project=await projectRepository.update(project.id,{...input,status:'Active'})
    }
    await projectFlowStore.transaction(['employees','resourceAllocations','lifecycle','workItems','milestones','risks','governance','audit'],async()=>{
      const employees:Employee[]=[]
      for(const [employeeCode,fullName,email,department,designation,location,skills] of definition.resources){
        let employee=await projectFlowStore.employees.findOne({employeeCode})
        if(!employee){employee={id:crypto.randomUUID(),employeeCode,fullName,email,department,designation,location,skills,weeklyCapacityHours:40,status:'Active',createdAt:stamp(),updatedAt:stamp()};await projectFlowStore.employees.insert(employee)}
        employees.push(employee)
      }
      const existingAllocations=await projectFlowStore.resourceAllocations.findMany({projectId:project!.id})
      for(let i=0;i<employees.length;i++){
        const employee=employees[i]
        if(existingAllocations.some(item=>item.employeeId===employee.id))continue
        const allocationPercent=i===0?50:80
        await projectFlowStore.resourceAllocations.insert({id:crypto.randomUUID(),employeeId:employee.id,projectId:project!.id,role:employee.designation,allocationPercent,weeklyCapacityHours:Math.round(40*allocationPercent/100),startDate:'2026-12-01',endDate:definition.targetDate,status:'Active',createdAt:stamp(),updatedAt:stamp()})
      }
      if((await projectFlowStore.lifecycle.findMany({projectId:project!.id})).length===0)await projectFlowStore.lifecycle.insertMany([
        record(project!.id,'Mobilisation','Stage',{status:'Done',dueDate:'2026-12-10',order:0,owner:definition.deliveryOwner}),
        record(project!.id,definition.projectType==='Testing'?'Test planning and design':'Service transition and baseline','Stage',{status:'In Progress',dueDate:'2027-01-15',order:1,owner:definition.deliveryOwner}),
        record(project!.id,definition.projectType==='Testing'?'Test execution and defect closure':'Steady-state service operations','Stage',{status:'Not Started',dueDate:definition.targetDate,order:2,owner:definition.deliveryOwner}),
      ])
      if((await projectFlowStore.workItems.findMany({projectId:project!.id})).length===0)await projectFlowStore.workItems.insertMany(definition.work.map(([title,type,status,owner,priority,dueDate,estimate,sprint])=>record(project!.id,title,type,{status,owner,priority,dueDate,estimate,sprint,description:'Sample demo work item.'})))
      if((await projectFlowStore.milestones.findMany({projectId:project!.id})).length===0)await projectFlowStore.milestones.insertMany([
        record(project!.id,'Mobilisation complete','Milestone',{status:'Done',owner:definition.deliveryOwner,dueDate:'2026-12-10',priority:'High'}),
        record(project!.id,definition.projectType==='Testing'?'SIT exit and defect threshold achieved':'Service acceptance and SLA baseline approved','Milestone',{status:'Not Started',owner:definition.deliveryOwner,dueDate:definition.targetDate,priority:'High'}),
      ])
      if((await projectFlowStore.risks.findMany({projectId:project!.id})).length===0)await projectFlowStore.risks.insert(record(project!.id,definition.projectType==='Testing'?'Test environment instability may delay execution':'Knowledge concentration may affect service continuity','Risk',{status:'In Progress',owner:definition.deliveryOwner,priority:'High',likelihood:3,impact:4,inherentScore:12,residualLikelihood:2,residualImpact:2,residualScore:4,mitigation:'Maintain named backups, daily tracking and an agreed escalation path.',description:'Sample project risk.'}))
      if((await projectFlowStore.governance.findMany({projectId:project!.id})).length===0)await projectFlowStore.governance.insertMany([
        record(project!.id,definition.projectType==='Testing'?'Approve test strategy':'Approve service governance model','Approval',{status:'In Progress',approvalStatus:'Pending',owner:definition.sponsor,priority:'High'}),
        record(project!.id,'Resource assignment review','Resource Assignment',{status:'In Progress',owner:definition.deliveryOwner,priority:'Medium'}),
      ])
      await projectFlowStore.audit.insert(record(project!.id,'Sample demo project data ensured','Audit'))
    })
  }
}
