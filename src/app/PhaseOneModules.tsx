import { useEffect, useMemo, useState } from 'react'
import { Activity, AlertTriangle, CalendarDays, CheckCircle2, ClipboardCheck, GitBranch, ListChecks, ShieldCheck, Target, Workflow } from 'lucide-react'
import * as XLSX from 'xlsx'
import pptxgen from 'pptxgenjs'
import { projectRepository } from '../data/projectFlowRuntime'
import { projectFlowStore } from '../data/projectFlowRuntime'
import { PROJECTFLOW_COLLECTIONS, type ProjectFlowCollectionName } from '../data/storageContracts'
import { createProjectFlowBackup, validateProjectFlowBackup } from '../data/projectFlowBackup'
import type { FlowRecord } from '../domain/flowRecord'
import type { Project } from '../domain/project'
import type { Employee, ResourceAllocation } from '../domain/resource'
import UserRoleManagement from './UserRoleManagement'
import RoleModuleManagement from './RoleModuleManagement'
import EmployeeResourceManagement from './EmployeeResourceManagement'
import DataSyncManagement from './DataSyncManagement'
import LocalNodeSyncManagement from './LocalNodeSyncManagement'
import { isLocalProjectFlowRuntime } from '../data/localApiProjectFlowStore'
import { canAccessProject, canPerform, projectRoles, workspaceRoles, type AccessContext, type Permission, type ProjectRole, type UserRole, type WorkspaceRole } from '../domain/accessControl'
import type { ProjectAssignment, WorkspaceUser } from '../domain/workspaceUser'
import type { GlobalSearchTarget } from './GlobalSearch'

type Area='Lifecycle Management'|'Boards & Work Items'|'Timeline & Planning'|'Risk Management'|'Governance Centre'|'Delivery Intelligence'|'Reports & Analytics'|'Finance Management'|'Resource Management'|'Administration'
const areas:Area[]=['Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre','Delivery Intelligence','Reports & Analytics','Finance Management','Resource Management','Administration']
const statuses=['Not Started','In Progress','Blocked','In Review','Done']
const stages:Record<string,string[]>={Waterfall:['Initiation','Requirements & Analysis','Solution Design','Development','SIT','UAT','Deployment','Hypercare & Closure'],Agile:['Product Backlog','Sprint Planning','Design','Development','Code Review','SIT','UAT','Sprint Review','Release'],Hybrid:['Initiation','Discovery & Design','Product Backlog','Development Sprints','SIT','UAT','Business Sign-off','Release & Closure']}
const moduleDesign:Record<Area,{eyebrow:string;description:string;icon:typeof Workflow;focus:string}>={
 'Lifecycle Management':{eyebrow:'DELIVERY CONTROL · STAGE GATES',description:'Move the project through methodology-aligned phases with clear ownership and sign-off.',icon:Workflow,focus:'Stage progression'},
 'Boards & Work Items':{eyebrow:'EXECUTION STUDIO · WORKFLOW',description:'Manage delivery commitments across the workflow, from backlog to done.',icon:ListChecks,focus:'Work in motion'},
 'Timeline & Planning':{eyebrow:'PLANNING OFFICE · MILESTONES',description:'Track planned and actual dates, dependencies and delivery commitments.',icon:CalendarDays,focus:'Schedule confidence'},
 'Risk Management':{eyebrow:'CONTROL ROOM · RISK EXPOSURE',description:'Identify, score and mitigate delivery threats before they become issues.',icon:AlertTriangle,focus:'Exposure profile'},
 'Governance Centre':{eyebrow:'DECISION OFFICE · OVERSIGHT',description:'Maintain decisions, approvals and accountable governance actions.',icon:ShieldCheck,focus:'Decision queue'},
 'Delivery Intelligence':{eyebrow:'PORTFOLIO SIGNALS · INSIGHTS',description:'Spot delivery exceptions and emerging trends across the project.',icon:Activity,focus:'Delivery signals'},
 'Reports & Analytics':{eyebrow:'PERFORMANCE OFFICE · REPORTING',description:'Review execution outcomes and project performance evidence.',icon:ClipboardCheck,focus:'Performance'},
 'Finance Management':{eyebrow:'FINANCE OFFICE · PORTFOLIO CONTROL',description:'Review financial governance and portfolio-level financial information.',icon:ClipboardCheck,focus:'Financial oversight'},
 'Resource Management':{eyebrow:'PEOPLE & CAPACITY · RESOURCING',description:'Manage employee profiles, capacity and project allocations.',icon:Target,focus:'Capacity'},
 'Administration':{eyebrow:'WORKSPACE CONTROL · ACCESS',description:'Manage workspace identities, permissions and data protection.',icon:GitBranch,focus:'Access control'},
}
const moduleKey=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')
const titles:Record<Area,string>={'Lifecycle Management':'Lifecycle & stage gates','Boards & Work Items':'Work board','Timeline & Planning':'Delivery plan','Risk Management':'Risk register','Governance Centre':'Governance & decisions','Delivery Intelligence':'Delivery signals','Reports & Analytics':'Reports & portfolio analytics','Finance Management':'Finance & portfolio oversight','Resource Management':'Employee directory, capacity & allocations','Administration':'Workspace administration'}
type FlowCollectionName=Extract<ProjectFlowCollectionName,'lifecycle'|'milestones'|'workItems'|'risks'|'governance'|'audit'>
const tableFor=(area:Area):FlowCollectionName=>area==='Lifecycle Management'?'lifecycle':area==='Timeline & Planning'?'milestones':area==='Boards & Work Items'?'workItems':area==='Risk Management'?'risks':'governance'
const managePermissionForArea=(area:Area):Permission|null=>({'Lifecycle Management':'project.manageLifecycle','Boards & Work Items':'workItem.edit','Timeline & Planning':'project.edit','Risk Management':'risk.manage','Governance Centre':'governance.manage','Resource Management':'resource.assign'} as Partial<Record<Area,Permission>>)[area]??null
const createPermissionForArea=(area:Area):Permission|null=>area==='Boards & Work Items'?'workItem.create':managePermissionForArea(area)
const table=(name:FlowCollectionName)=>projectFlowStore[name]
const ALL_PROJECTS='__ALL_PROJECTS__'
const now=()=>new Date().toISOString()
const make=(projectId:string,title:string,type:string,extra:Partial<FlowRecord>={}):FlowRecord=>({id:crypto.randomUUID(),projectId,title,type,status:'Not Started',owner:'',dueDate:'',priority:'Medium',description:'',createdAt:now(),updatedAt:now(),...extra})
export default function PhaseOneModules({area,onProjects,selectedUserId,activeRole,actorId,actorName,previewAllProjects=false,onDirectoryChanged,searchTarget=null,adminSection='Role & Module Management',resourceSection='Employee Directory'}:{area:string;onProjects:()=>void;selectedUserId:string;activeRole:UserRole;actorId:string;actorName?:string;previewAllProjects?:boolean;onDirectoryChanged?:()=>void|Promise<void>;searchTarget?:GlobalSearchTarget|null;adminSection?:string;resourceSection?:'Employee Directory'|'Project Allocations'|'Capacity Planning'}){
 const active=(areas.includes(area as Area)?area:'Lifecycle Management') as Area
 const [projects,setProjects]=useState<Project[]>([])
 const [directoryUsers,setDirectoryUsers]=useState<WorkspaceUser[]>([])
 const [memberships,setMemberships]=useState<ProjectAssignment[]>([])
 const [employees,setEmployees]=useState<Employee[]>([])
 const [resourceAllocations,setResourceAllocations]=useState<ResourceAllocation[]>([])
 const [editArea,setEditArea]=useState<Area|null>(null)
 const updateMode=editArea===active
 const [projectId,setProjectId]=useState('')
 const [rows,setRows]=useState<FlowRecord[]>([])
 const [title,setTitle]=useState('')
 const [owner,setOwner]=useState('')
 const [dueDate,setDueDate]=useState('')
 const [plannedStartDate,setPlannedStartDate]=useState('')
 const [plannedEndDate,setPlannedEndDate]=useState('')
 const [actualStartDate,setActualStartDate]=useState('')
 const [actualEndDate,setActualEndDate]=useState('')
 const [editingRow,setEditingRow]=useState<FlowRecord|null>(null)
 const [selectedBoardItem,setSelectedBoardItem]=useState<FlowRecord|null>(null)
 const [priority,setPriority]=useState('Medium')
 const [status,setStatus]=useState('Not Started')
 const [description,setDescription]=useState('')
 const [likelihood,setLikelihood]=useState(3)
 const [impact,setImpact]=useState(3)
 const [mitigation,setMitigation]=useState('')
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 const [dragId,setDragId]=useState('')
 const [importRows,setImportRows]=useState<FlowRecord[]>([])
 const [importFileName,setImportFileName]=useState('')
 const [importMessage,setImportMessage]=useState('')
 const [viewMode,setViewMode]=useState<'board'|'list'>('board')
 const [portfolioData,setPortfolioData]=useState<Record<string,FlowRecord[]>>({workItems:[],milestones:[],risks:[],lifecycle:[],governance:[],audit:[]})
  const [columnFilters,setColumnFilters]=useState<Record<string,string>>({})
  const [organizationName,setOrganizationName]=useState('')
  const [organizationLogo,setOrganizationLogo]=useState('')
  const [brandingBusy,setBrandingBusy]=useState(false)
  const [brandingMessage,setBrandingMessage]=useState('')
  const selectOrganizationLogo=(file?:File)=>{if(!file)return;if(file.size>1024*1024){setBrandingMessage('Logo must be 1 MB or smaller.');return}const reader=new FileReader();reader.onload=()=>setOrganizationLogo(String(reader.result||''));reader.onerror=()=>setBrandingMessage('Unable to read the selected logo.');reader.readAsDataURL(file)}
  const saveWorkspaceBranding=async()=>{setBrandingBusy(true);setBrandingMessage('');try{const existing=await projectFlowStore.audit.list({where:{projectId:'__workspace__',type:'workspace-branding'},orderBy:'updatedAt',direction:'desc'});const record=make('__workspace__','Workspace branding','workspace-branding',{description:JSON.stringify({organizationName:organizationName.trim(),organizationLogo})});if(existing[0])await projectFlowStore.audit.upsert({...existing[0],...record,id:existing[0].id});else await projectFlowStore.audit.insert(record);setBrandingMessage('Workspace branding saved.')}catch(e){setBrandingMessage(e instanceof Error?e.message:'Unable to save workspace branding.')}finally{setBrandingBusy(false)}}
  useEffect(()=>{let active=true;void projectFlowStore.audit.list({where:{projectId:'__workspace__',type:'workspace-branding'},orderBy:'updatedAt',direction:'desc'}).then(records=>{if(!active||!records[0])return;try{const value=JSON.parse(records[0].description||'{}') as {organizationName?:string;organizationLogo?:string};setOrganizationName(value.organizationName||'');setOrganizationLogo(value.organizationLogo||'')}catch{setBrandingMessage('Saved workspace branding could not be read.')}}).catch(()=>undefined);return()=>{active=false}},[])
  const filteredRows=useMemo(()=>rows.filter(row=>Object.entries(columnFilters).every(([key,query])=>{if(!query.trim())return true;const raw=(row as unknown as Record<string,unknown>)[key];const value=key==='title'&&projectId===ALL_PROJECTS?row.title+' '+(projects.find(item=>item.id===row.projectId)?.code||'')+' '+(projects.find(item=>item.id===row.projectId)?.name||''):String(raw??'');return value.toLowerCase().includes(query.trim().toLowerCase())})),[rows,columnFilters,projectId,projects])

 const storage=tableFor(active)
 const refresh=async()=>{
  const [ps,userRows,membershipRows,employeeRows,allocationRows]=await Promise.all([
   projectRepository.list(),projectFlowStore.users.list(),projectFlowStore.memberships.list(),
   projectFlowStore.employees.list(),projectFlowStore.resourceAllocations.list(),
  ])
  setProjects(ps);setDirectoryUsers(userRows);setMemberships(membershipRows);setEmployees(employeeRows);setResourceAllocations(allocationRows)
  const user=userRows.find(item=>item.id===selectedUserId&&item.status==='Active')
  const activeWorkspaceRole=(workspaceRoles as readonly string[]).includes(activeRole)?activeRole as WorkspaceRole:undefined
  const activeProjectRole=(projectRoles as readonly string[]).includes(activeRole)?activeRole as ProjectRole:undefined
  const context:AccessContext|undefined=user?{userId:user.id,workspaceRole:activeWorkspaceRole,activeProjectRole,previewAllProjects,projectMemberships:membershipRows}:undefined
  const scopedProjects=selectedUserId?(context?ps.filter(item=>canAccessProject(context,item.id)):[]):ps
  const resolvedId=projectId===ALL_PROJECTS&&scopedProjects.length>1?ALL_PROJECTS:scopedProjects.some(item=>item.id===projectId)?projectId:scopedProjects[0]?.id||''
  if(resolvedId!==projectId)setProjectId(resolvedId)
  const projectIds=resolvedId===ALL_PROJECTS?scopedProjects.map(item=>item.id):resolvedId?[resolvedId]:[]
  const keys:FlowCollectionName[]=['workItems','milestones','risks','lifecycle','governance','audit']
  const data=await Promise.all(keys.map(async key=>(await Promise.all(projectIds.map(id=>table(key).findMany({projectId:id})))).flat()))
  const snapshot=Object.fromEntries(keys.map((key,index)=>[key,data[index]])) as Record<string,FlowRecord[]>
  let found=snapshot[storage]||[]
  if(active==='Lifecycle Management'&&resolvedId!==ALL_PROJECTS&&resolvedId&&found.length===0){
   const p=ps.find(item=>item.id===resolvedId)
   if(p){
    const items=(stages[p.methodology]||stages.Hybrid).map((stage,index)=>make(resolvedId,stage,'Stage',{status:index===0?'In Progress':'Not Started',order:index,priority:'Medium'}))
    await table('lifecycle').insertMany(items);found=items;snapshot.lifecycle=items
   }
  }
  setPortfolioData(snapshot)
  setRows(found.sort((a,b)=>String(a.order??a.dueDate).localeCompare(String(b.order??b.dueDate))))
 }
 useEffect(()=>{setEditingRow(null);setEditArea(null);setSelectedBoardItem(null);void refresh()},[active,projectId,selectedUserId,activeRole,previewAllProjects])
 const project=projects.find(p=>p.id===projectId)
 const projectResources=useMemo(()=>{const ids=new Set(resourceAllocations.filter(item=>item.projectId===projectId&&item.status!=='Completed').map(item=>item.employeeId));return employees.filter(item=>item.status==='Active'&&ids.has(item.id)).sort((a,b)=>a.fullName.localeCompare(b.fullName))},[employees,resourceAllocations,projectId])
 const projectResourceNames=projectResources.map(item=>item.fullName)
 const selectedUser:WorkspaceUser|undefined=directoryUsers.find(user=>user.id===selectedUserId&&user.status==='Active')
 const activeWorkspaceRole=(workspaceRoles as readonly string[]).includes(activeRole)?activeRole as WorkspaceRole:undefined
 const activeProjectRole=(projectRoles as readonly string[]).includes(activeRole)?activeRole as ProjectRole:undefined
 const accessContext:AccessContext|undefined=selectedUser?{userId:selectedUser.id,workspaceRole:activeWorkspaceRole,activeProjectRole,previewAllProjects,projectMemberships:memberships}:undefined
 const visibleProjects=selectedUserId?(accessContext?projects.filter(item=>canAccessProject(accessContext,item.id)):[]):projects
 const permission=(name:Permission)=>Boolean(accessContext&&projectId&&projectId!==ALL_PROJECTS&&canPerform(accessContext,projectId,name))
 const canEditRow=(row:FlowRecord)=>{if(!accessContext||!projectId)return false;const manage=managePermissionForArea(active);if(manage&&permission(manage))return true;return active==='Boards & Work Items'&&permission('workItem.editAssigned')&&Boolean(row.owner)&&[selectedUser?.displayName,selectedUser?.email].some(value=>value?.toLowerCase()===row.owner.toLowerCase())}
 const canCreateRecords=Boolean(createPermissionForArea(active)&&permission(createPermissionForArea(active)!))
 const canDeleteRecords=active==='Boards & Work Items'?permission('workItem.delete'):Boolean(managePermissionForArea(active)&&permission(managePermissionForArea(active)!))
 const canUnlock=canCreateRecords||rows.some(canEditRow)||canDeleteRecords
 useEffect(()=>{if(selectedUserId&&projectId!==ALL_PROJECTS&&!visibleProjects.some(item=>item.id===projectId)){setEditArea(null);setProjectId(visibleProjects[0]?.id||'')}},[selectedUserId,projectId,projects,memberships,activeRole,previewAllProjects])
 useEffect(()=>{
  if(!searchTarget||searchTarget.module!==active||!searchTarget.projectId)return
  if(visibleProjects.some(item=>item.id===searchTarget.projectId)&&projectId!==searchTarget.projectId)setProjectId(searchTarget.projectId)
 },[searchTarget?.recordId,searchTarget?.module,searchTarget?.projectId,active,projectId,visibleProjects])
 useEffect(()=>{
  if(!searchTarget||searchTarget.module!==active)return
  if(searchTarget.kind==='workItem'){
   const row=rows.find(item=>item.id===searchTarget.recordId)
   if(row){setViewMode('board');setSelectedBoardItem(row)}
  }else{
   const element=document.getElementById('pf-record-'+searchTarget.recordId)
   element?.scrollIntoView({behavior:'smooth',block:'center'})
  }
 },[searchTarget?.recordId,searchTarget?.module,searchTarget?.kind,active,rows])
 const add=async(e:React.FormEvent)=>{e.preventDefault();if(!projectId||!title.trim())return;if(!updateMode||!(editingRow?canEditRow(editingRow):canCreateRecords)){setError('Select an authorised user and unlock updates before editing.');return;}setBusy(true);setError('');try{const type=editingRow?.type||(active==='Risk Management'?'Risk':active==='Governance Centre'?'Decision / Approval':active==='Lifecycle Management'?'Stage':active==='Timeline & Planning'?'Milestone':'Task');const dateFields={plannedStartDate,plannedEndDate,actualStartDate,actualEndDate};const row=make(projectId,title.trim(),type,{owner,dueDate,priority,status,description,...dateFields,...(active==='Risk Management'?{likelihood,impact,inherentScore:likelihood*impact,residualLikelihood:likelihood,residualImpact:impact,residualScore:likelihood*impact,mitigation,escalationRequired:likelihood*impact>=15}:{}),...(active==='Governance Centre'?{approvalStatus:status==='Done'?'Approved':'Pending'}:{})});if(editingRow){await table(storage).upsert({...editingRow,...row,id:editingRow.id,createdAt:editingRow.createdAt,updatedAt:now()});await projectFlowStore.audit.insert(make(projectId,`${type} updated: ${title.trim()}`,'Audit'))}else{await table(storage).insert(row);await projectFlowStore.audit.insert(make(projectId,`${type} created: ${title.trim()}`,'Audit'))}setEditingRow(null);setTitle('');setOwner('');setDueDate('');setPlannedStartDate('');setPlannedEndDate('');setActualStartDate('');setActualEndDate('');setDescription('');setMitigation('');await refresh()}catch(e){setError(e instanceof Error?e.message:'Unable to save record')}finally{setBusy(false)}}
 const beginEdit=(row:FlowRecord)=>{setEditingRow(row);setTitle(row.title);setOwner(row.owner);setDueDate(row.dueDate);setPlannedStartDate(String(row.plannedStartDate??''));setPlannedEndDate(String(row.plannedEndDate??''));setActualStartDate(String(row.actualStartDate??''));setActualEndDate(String(row.actualEndDate??''));setPriority(row.priority);setStatus(row.status);setDescription(row.description);setMitigation(String(row.mitigation??''));setLikelihood(Number(row.likelihood??3));setImpact(Number(row.impact??3));document.getElementById('record-editor')?.scrollIntoView({behavior:'smooth',block:'center'})}
 const update=async(row:FlowRecord,patch:Partial<FlowRecord>)=>{if(!updateMode||!canEditRow(row))return;const next={...row,...patch,updatedAt:now()};await table(storage).upsert(next);await projectFlowStore.audit.insert(make(projectId,`${row.title}: updated`,'Audit'));if(selectedBoardItem?.id===row.id)setSelectedBoardItem(next);await refresh()}
 const remove=async(row:FlowRecord)=>{if(!updateMode||!canDeleteRecords||!canEditRow(row))return;if(!confirm(`Delete "${row.title}"?`))return;await table(storage).remove(row.id);await refresh()}
 const move=(id:string,next:string)=>{const r=rows.find(x=>x.id===id);if(updateMode&&r&&canEditRow(r))void update(r,{status:next})}
 const exportBackup=async()=>{try{const data=await createProjectFlowBackup(projectFlowStore);const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='projectflow-backup-v1.json';a.click();URL.revokeObjectURL(url);setError('Versioned backup created with SHA-256 integrity digest.')}catch(e){setError(e instanceof Error?e.message:'Unable to create ProjectFlow backup.')}}
 const exportCurrentExcel=()=>{
  const book=XLSX.utils.book_new()
  if(active==='Boards & Work Items'&&viewMode==='board'){
   const grouped=statuses.map(status=>rows.filter(row=>row.status===status))
   const maxRows=Math.max(0,...grouped.map(items=>items.length))
   const boardData:unknown[][]=[
    [active],
    [`Project: ${project?.code||''} · ${project?.name||''}`],
    [],
    statuses,
    ...Array.from({length:maxRows},(_,index)=>grouped.map(items=>{
     const item=items[index]
     return item?`${item.title}\n${item.owner||'Unassigned'} · ${item.priority}\nPlan: ${item.plannedStartDate||'—'} → ${item.plannedEndDate||'—'}\nActual: ${item.actualStartDate||'—'} → ${item.actualEndDate||'—'}`:''
    })),
   ]
   const boardSheet=XLSX.utils.aoa_to_sheet(boardData)
   boardSheet['!cols']=statuses.map(()=>({wch:38}))
   boardSheet['!rows']=[{hpt:26},{hpt:20},{hpt:10},{hpt:24},...Array.from({length:maxRows},()=>({hpt:68}))]
   XLSX.utils.book_append_sheet(book,boardSheet,'Work Board')
   XLSX.writeFile(book,`ProjectFlow-${project?.code||'project'}-work-board.xlsx`)
   return
  }
  const columns:{header:string;key:string}[]=[
   {header:'Item',key:'title'},{header:'Type',key:'type'},{header:'Status',key:'status'},
   {header:'Owner',key:'owner'},{header:'Priority',key:'priority'},
   ...(active==='Risk Management'?[{header:'5×5 Score',key:'inherentScore'}]:[]),
   {header:'Planned Start',key:'plannedStartDate'},{header:'Planned End',key:'plannedEndDate'},
   {header:'Actual Start',key:'actualStartDate'},{header:'Actual End',key:'actualEndDate'},
   {header:'Due Date',key:'dueDate'},
  ]
  const data:unknown[][]=[
   [active],
   [`Project: ${project?.code||''} · ${project?.name||''}`],
   [`Records on this page: ${rows.length} · Exported: ${new Date().toLocaleString()}`],
   columns.map(column=>column.header),
   ...rows.map(row=>columns.map(column=>column.key==='inherentScore'?row.inherentScore??'—':(row as unknown as Record<string,unknown>)[column.key]??'')),
  ]
  const sheet=XLSX.utils.aoa_to_sheet(data)
  sheet['!cols']=columns.map(column=>({wch:column.key==='title'?38:column.key==='description'?32:column.header==='Status'?18:16}))
  sheet['!rows']=[{hpt:26},{hpt:20},{hpt:18},{hpt:22}]
  if(rows.length)sheet['!autofilter']={ref:XLSX.utils.encode_range({s:{r:3,c:0},e:{r:3+rows.length,c:columns.length-1}})}
  XLSX.utils.book_append_sheet(book,sheet,active.slice(0,31))
  XLSX.writeFile(book,`ProjectFlow-${project?.code||'project'}-${active.replace(/[^a-z0-9]+/gi,'-').toLowerCase()}.xlsx`)
 }
 const exportWeeklyStatusPpt=async()=>{
  try{
   const reportProjects=(projectId===ALL_PROJECTS?visibleProjects:visibleProjects.filter(item=>item.id===projectId)).filter(item=>Boolean(item?.id))
   if(!reportProjects.length){setError('Select a project you are authorised to report on.');return}
   const pptx=new pptxgen()
   pptx.layout='LAYOUT_WIDE'
   pptx.author='ProjectFlow'
   pptx.subject='Detailed two-slide project delivery report'
   pptx.title='Project Delivery Reports'
   pptx.company=organizationName||'ProjectFlow'
   pptx.theme={headFontFace:'Aptos Display',bodyFontFace:'Aptos'}
   const fmt=(value:unknown,fallback='Not set')=>{
    const raw=String(value??'').trim()
    if(!raw)return fallback
    const iso=raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if(iso)return new Date(Number(iso[1]),Number(iso[2])-1,Number(iso[3])).toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'})
    const parsed=new Date(raw)
    return Number.isNaN(parsed.getTime())?raw:parsed.toLocaleDateString(undefined,{day:'2-digit',month:'short',year:'numeric'})
   }
   const val=(value:unknown,fallback='—')=>{const raw=String(value??'').trim();return raw||fallback}
   const datePair=(startValue:unknown,endValue:unknown)=>fmt(startValue)+' → '+fmt(endValue)
   const addPanel=(slide:any,heading:string,body:string,x:number,y:number,w:number,h:number,baseFont=7.1)=>{
    slide.addShape(pptx.ShapeType.roundRect,{x,y,w,h,rectRadius:.06,line:{color:'DCE3ED',width:.8},fill:{color:'FFFFFF'}})
    slide.addText(heading.toUpperCase(),{x:x+.14,y:y+.10,w:w-.28,h:.20,fontFace:'Aptos Display',fontSize:9,bold:true,color:'526581',charSpacing:.55,margin:0})
    slide.addShape(pptx.ShapeType.line,{x:x+.14,y:y+.39,w:w-.28,h:0,line:{color:'E9EEF5',width:.7}})
    slide.addText(body||'No records have been captured.',{x:x+.14,y:y+.48,w:w-.28,h:h-.58,fontFace:'Aptos',fontSize:baseFont,color:'253858',valign:'top',breakLine:false,fit:'shrink',margin:.025,paraSpaceAfter:2})
   }
   const addMetric=(slide:any,x:number,y:number,w:number,label:string,value:string,detail:string,accent:string)=>{
    slide.addShape(pptx.ShapeType.roundRect,{x,y,w,h:.82,rectRadius:.06,line:{color:'DCE3ED',width:.8},fill:{color:'FFFFFF'}})
    slide.addShape(pptx.ShapeType.rect,{x,y,w:.055,h:.82,line:{color:accent,transparency:100},fill:{color:accent}})
    slide.addText(label.toUpperCase(),{x:x+.16,y:y+.09,w:w-.28,h:.16,fontSize:7.2,bold:true,color:'718096',charSpacing:.45,margin:0})
    slide.addText(value,{x:x+.16,y:y+.27,w:w-.28,h:.32,fontFace:'Aptos Display',fontSize:18,bold:true,color:'172B4D',margin:0,fit:'shrink'})
    slide.addText(detail,{x:x+.16,y:y+.62,w:w-.28,h:.13,fontSize:6.6,color:'718096',margin:0,fit:'shrink'})
   }
   const addPageHeader=(slide:any,projectName:string,projectCode:string,page:number,total:number,projectIndex:number)=>{
    slide.background={color:'F4F7FB'}
    slide.addShape(pptx.ShapeType.rect,{x:0,y:0,w:13.333,h:.09,line:{color:'244A76',transparency:100},fill:{color:'244A76'}})
    slide.addText(organizationName||'PROJECTFLOW',{x:.48,y:.19,w:4.8,h:.18,fontFace:'Aptos Display',fontSize:9,bold:true,color:'244A76',charSpacing:.8,margin:0})
    slide.addText('PROJECT '+projectIndex+' OF '+total+'  ·  SLIDE '+page+' OF 2',{x:8.0,y:.19,w:4.85,h:.18,fontSize:7.6,bold:true,color:'718096',align:'right',charSpacing:.55,margin:0})
    slide.addText(projectName,{x:.48,y:.48,w:11.9,h:.42,fontFace:'Aptos Display',fontSize:22,bold:true,color:'172B4D',margin:0,fit:'shrink'})
    slide.addText(projectCode,{x:.49,y:.93,w:11.8,h:.18,fontSize:8.2,color:'718096',margin:0})
   }
   const statusColor=(status:string)=>{
    if(['Done','Approved','Completed','On Track'].includes(status))return '26966F'
    if(['Blocked','Rejected','Delayed','Critical'].includes(status))return 'C94C4C'
    if(['In Progress','In Review','Pending','At Risk','Active'].includes(status))return 'D69E2E'
    return '718096'
   }
   const recordsFor=(items:FlowRecord[],id:string)=>items.filter(item=>item.projectId===id)
   for(let projectIndex=0;projectIndex<reportProjects.length;projectIndex++){
    const p=reportProjects[projectIndex]
    const permitted=(permissionName:Permission)=>Boolean(accessContext&&canPerform(accessContext,p.id,permissionName))
    const canReadWork=permitted('workItem.read')
    const canReadRisks=permitted('risk.read')
    const canReadGovernance=permitted('governance.read')
    const canReadResources=permitted('resource.read')||permitted('project.manageMembers')
    const pWork=canReadWork?recordsFor(portfolioData.workItems,p.id):[]
    const pMilestones=recordsFor(portfolioData.milestones,p.id)
    const pRisks=canReadRisks?recordsFor(portfolioData.risks,p.id):[]
    const pGovernance=canReadGovernance?recordsFor(portfolioData.governance,p.id):[]
    const pLifecycle=recordsFor(portfolioData.lifecycle,p.id).sort((a,b)=>Number(a.order??999)-Number(b.order??999))
    const pAudit=recordsFor(portfolioData.audit,p.id).sort((a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt)))
    const pAssignments=canReadResources?memberships.filter(item=>item.projectId===p.id&&item.active!==false):[]
    const pAllocations=canReadResources?resourceAllocations.filter(item=>item.projectId===p.id):[]
    const done=pWork.filter(item=>item.status==='Done').length
    const blocked=pWork.filter(item=>item.status==='Blocked').length
    const openRisks=pRisks.filter(item=>!['Done','Closed','Accepted'].includes(item.status))
    const criticalRisks=openRisks.filter(item=>Number(item.inherentScore??0)>=15||item.escalationRequired===true)
    const completedMilestones=pMilestones.filter(item=>['Done','Completed'].includes(item.status)).length
    const pendingGovernance=pGovernance.filter(item=>!['Done','Approved','Rejected'].includes(item.status))
    const allocatedPercent=pAllocations.filter(item=>item.status!=='Completed').reduce((sum,item)=>sum+Number(item.allocationPercent||0),0)
    const uniquePeople=new Set(pAllocations.filter(item=>item.status!=='Completed').map(item=>item.employeeId))
    const lifecycleRows=pLifecycle.length?pLifecycle:(stages[p.methodology]||stages.Hybrid).map((stage,index)=>({id:'template-'+index,projectId:p.id,title:stage,type:'Stage',status:'Not configured',owner:'',dueDate:'',priority:'Medium',description:'',createdAt:'',updatedAt:'',order:index} as FlowRecord))
    const projectSubtitle=[val(p.code,''),val(p.projectType,'Implementation / Transformation'),val(p.engagementModel,'Not specified'),val(p.methodology,'Hybrid')].filter(Boolean).join('  ·  ')
    const page1=pptx.addSlide()
    addPageHeader(page1,p.name,projectSubtitle,1,reportProjects.length,projectIndex+1)
    const health=val(p.health,'Not assessed')
    const state=val(p.status,'Unknown')
    const healthColor=statusColor(health)
    const stateColor=statusColor(state)
    page1.addShape(pptx.ShapeType.roundRect,{x:9.52,y:.54,w:1.45,h:.35,rectRadius:.06,line:{color:stateColor,width:1},fill:{color:stateColor,transparency:88}})
    page1.addText(state.toUpperCase(),{x:9.58,y:.64,w:1.33,h:.12,fontSize:7.2,bold:true,color:stateColor,align:'center',margin:0,fit:'shrink'})
    page1.addShape(pptx.ShapeType.roundRect,{x:11.08,y:.54,w:1.78,h:.35,rectRadius:.06,line:{color:healthColor,width:1},fill:{color:healthColor,transparency:88}})
    page1.addText(health.toUpperCase(),{x:11.14,y:.64,w:1.66,h:.12,fontSize:7.2,bold:true,color:healthColor,align:'center',margin:0,fit:'shrink'})
    addPanel(page1,'PROJECT OBJECTIVE & BUSINESS OUTCOME',val(p.objective,'No project objective has been captured.'),.45,1.22,12.43,.67,8.2)
    const meta=[
     ['SPONSOR',val(p.sponsor)],
     ['DELIVERY OWNER',val(p.deliveryOwner)],
     ['PROJECT WINDOW',fmt(p.startDate)+'  →  '+fmt(p.targetDate)],
     ['PRIORITY',val(p.priority)+'  ·  '+val(p.projectType,'Implementation / Transformation')],
    ]
    meta.forEach((item,index)=>{
     const x=.45+index*3.14
     page1.addShape(pptx.ShapeType.roundRect,{x,y:1.99,w:2.99,h:.66,rectRadius:.05,line:{color:'DCE3ED',width:.7},fill:{color:'FFFFFF'}})
     page1.addText(item[0],{x:x+.12,y:2.08,w:2.75,h:.14,fontSize:7,bold:true,color:'718096',margin:0})
     page1.addText(item[1],{x:x+.12,y:2.27,w:2.75,h:.26,fontSize:9.5,bold:true,color:'253858',margin:0,fit:'shrink',valign:'middle'})
    })
    const metrics=[
     {label:'WORK COMPLETED',value:canReadWork?String(done)+'/'+pWork.length:'Restricted',detail:canReadWork?(pWork.length?Math.round(done/pWork.length*100):0)+'% complete':'Role restricted',accent:'3973AC'},
     {label:'MILESTONES',value:String(completedMilestones)+'/'+pMilestones.length,detail:'Completed commitments',accent:'26966F'},
     {label:'OPEN RISKS',value:canReadRisks?String(openRisks.length):'Restricted',detail:canReadRisks?String(criticalRisks.length)+' critical / escalated':'Role restricted',accent:'C94C4C'},
     {label:'PENDING GOVERNANCE',value:canReadGovernance?String(pendingGovernance.length):'Restricted',detail:'Decisions / approvals',accent:'D69E2E'},
     {label:'RESOURCE CAPACITY',value:canReadResources?Math.round(allocatedPercent)+'%':'Restricted',detail:canReadResources?String(uniquePeople.size)+' assigned people':'Role restricted',accent:'7256A8'},
    ]
    metrics.forEach((item,index)=>addMetric(page1,.45+index*2.52,2.78,2.36,item.label,item.value,item.detail,item.accent))
    page1.addShape(pptx.ShapeType.roundRect,{x:.45,y:3.76,w:6.05,h:1.48,rectRadius:.06,line:{color:'DCE3ED',width:.8},fill:{color:'FFFFFF'}})
    page1.addText('WORK EXECUTION BY STATUS',{x:.60,y:3.88,w:5.7,h:.18,fontSize:8.5,bold:true,color:'526581',charSpacing:.5,margin:0})
    if(canReadWork){
     statuses.forEach((status,index)=>{
      const y=4.17+index*.205
      const count=pWork.filter(item=>item.status===status).length
      const ratio=pWork.length?count/pWork.length:0
      page1.addText(status,{x:.62,y:y+.005,w:1.08,h:.14,fontSize:7,color:'526581',margin:0})
      page1.addShape(pptx.ShapeType.roundRect,{x:1.78,y:y+.025,w:3.55,h:.09,rectRadius:.035,line:{color:'EDF1F6',transparency:100},fill:{color:'EDF1F6'}})
      if(ratio>0)page1.addShape(pptx.ShapeType.roundRect,{x:1.78,y:y+.025,w:Math.max(.035,3.55*ratio),h:.09,rectRadius:.035,line:{color:statusColor(status),transparency:100},fill:{color:statusColor(status)}})
      page1.addText(String(count),{x:5.52,y:y-.003,w:.55,h:.15,fontSize:7.2,bold:true,color:'253858',align:'right',margin:0})
     })
    }else page1.addText('Work-item status distribution is restricted by the active role.',{x:.62,y:4.35,w:5.55,h:.3,fontSize:8,color:'718096',margin:0})
    page1.addShape(pptx.ShapeType.roundRect,{x:6.68,y:3.76,w:6.20,h:1.48,rectRadius:.06,line:{color:'DCE3ED',width:.8},fill:{color:'FFFFFF'}})
    page1.addText('DELIVERY CONTROL SNAPSHOT',{x:6.84,y:3.88,w:5.85,h:.18,fontSize:8.5,bold:true,color:'526581',charSpacing:.5,margin:0})
    const nextMilestone=pMilestones.filter(item=>!['Done','Completed'].includes(item.status)).sort((a,b)=>String(a.dueDate||a.plannedEndDate).localeCompare(String(b.dueDate||b.plannedEndDate)))[0]
    const controlLines=[
     'Project window: '+fmt(p.startDate)+' to '+fmt(p.targetDate)+'  ·  Last updated: '+fmt(p.updatedAt),
     'Milestones: '+completedMilestones+' completed / '+pMilestones.length+' total  ·  Next due: '+(nextMilestone?.title||'None outstanding'),
     'Work: '+(canReadWork?(done+' completed · '+blocked+' blocked · '+pWork.length+' total'):'Restricted')+'  ·  Risks: '+(canReadRisks?(openRisks.length+' open · '+criticalRisks.length+' critical'):'Restricted'),
     'Governance: '+(canReadGovernance?(pendingGovernance.length+' awaiting action'):'Restricted')+'  ·  Resources: '+(canReadResources?(uniquePeople.size+' people · '+Math.round(allocatedPercent)+'% assigned'):'Restricted'),
    ]
    page1.addText(controlLines.join('\n'),{x:6.84,y:4.16,w:5.84,h:.94,fontSize:7.4,color:'253858',valign:'top',breakLine:false,fit:'shrink',margin:.02,paraSpaceAfterPt:3})
    const lifecycleText=lifecycleRows.map((item,index)=>String(index+1)+'. '+val(item.title)+'  ·  '+val(item.status)+'  ·  Owner: '+val(item.owner)+'  ·  Target: '+fmt(item.plannedEndDate||item.dueDate)+'  ·  Actual: '+fmt(item.actualEndDate)).join('\n')
    addPanel(page1,'LIFECYCLE & STAGE-GATE PROGRESSION',lifecycleText,.45,5.36,12.43,1.63,7.0)
    page1.addText('Prepared from project records available to the active role. Restricted sections are intentionally omitted.',{x:.48,y:7.18,w:12.3,h:.12,fontSize:6.3,color:'8993A4',align:'right',margin:0})
    const page2=pptx.addSlide()
    addPageHeader(page2,p.name,'DELIVERY DETAIL, RISK, GOVERNANCE & RESOURCE REGISTERS',2,reportProjects.length,projectIndex+1)
    const workText=canReadWork?pWork.map((item,index)=>{
     const extra=['Plan '+datePair(item.plannedStartDate,item.plannedEndDate),'Actual '+datePair(item.actualStartDate,item.actualEndDate),'Due '+fmt(item.dueDate),item.estimate!==undefined?'Estimate '+val(item.estimate):'',item.sprint?'Sprint '+val(item.sprint):'',item.parentTitle?'Parent '+val(item.parentTitle):''].filter(Boolean).join('  ·  ')
     return String(index+1)+'. '+val(item.title)+'  ['+val(item.type)+']  ·  '+val(item.status)+'  ·  '+val(item.priority)+'\n   Owner: '+val(item.owner)+'  ·  '+extra+'\n   Details: '+val(item.description,'No description captured.')
    }).join('\n\n'):'Work-item details are restricted by the active role.'
    const riskText=canReadRisks?pRisks.map((item,index)=>{
     return String(index+1)+'. '+val(item.title)+'  ·  '+val(item.status)+'  ·  Owner: '+val(item.owner)+'\n   Inherent: '+val(item.inherentScore)+'/25  ·  Residual: '+val(item.residualScore)+'/25  ·  L/I: '+val(item.likelihood)+'/'+val(item.impact)+'  ·  '+(item.escalationRequired===true?'ESCALATION REQUIRED':'No escalation flag')+'\n   Mitigation: '+val(item.mitigation,'Not captured.')+'\n   Context: '+val(item.description,'No description captured.')
    }).join('\n\n'):'Risk details are restricted by the active role.'
    const resourceLines:string[]=[]
    if(canReadResources){
     resourceLines.push('PROJECT MEMBERSHIPS')
     if(pAssignments.length)resourceLines.push(...pAssignments.map(item=>{
      const person=directoryUsers.find(user=>user.id===item.userId)
      return '• '+val(person?.displayName,item.userId)+'  ·  '+val(item.role)+'  ·  '+val(person?.email)
     }))
     else resourceLines.push('No active project memberships.')
     resourceLines.push('RESOURCE ALLOCATIONS')
     if(pAllocations.length)resourceLines.push(...pAllocations.map(item=>{
      const person=employees.find(employee=>employee.id===item.employeeId)
      return '• '+val(person?.fullName,item.employeeId)+' ('+val(person?.employeeCode)+')  ·  '+val(item.role)+'  ·  '+item.allocationPercent+'%  ·  '+item.weeklyCapacityHours+' hrs/week\n  '+val(person?.designation)+' / '+val(person?.department)+'  ·  '+fmt(item.startDate)+' to '+fmt(item.endDate)+'  ·  '+val(item.status)
     }))
     else resourceLines.push('No resource allocations recorded.')
     const missingProfiles=pAllocations.filter(item=>!employees.some(person=>person.id===item.employeeId)).length
     if(missingProfiles)resourceLines.push(String(missingProfiles)+' allocation(s) have no linked employee profile.')
    }else resourceLines.push('Resource and membership details are restricted by the active role.')
    const milestoneText=pMilestones.map((item,index)=>{
     return String(index+1)+'. '+val(item.title)+'  ·  '+val(item.status)+'  ·  Owner: '+val(item.owner)+'  ·  Priority: '+val(item.priority)+'\n   Plan: '+datePair(item.plannedStartDate,item.plannedEndDate)+'  ·  Actual: '+datePair(item.actualStartDate,item.actualEndDate)+'  ·  Due: '+fmt(item.dueDate||item.plannedEndDate)+'\n   Details: '+val(item.description,'No description captured.')
    }).join('\n\n')
    const governanceText=canReadGovernance?pGovernance.map((item,index)=>{
     return String(index+1)+'. '+val(item.title)+'  ['+val(item.type)+']  ·  '+val(item.status)+'  ·  '+val(item.approvalStatus,'Approval not set')+'\n   Owner: '+val(item.owner)+'  ·  Due: '+fmt(item.dueDate)+'  ·  Priority: '+val(item.priority)+'\n   Decision / context: '+val(item.description,'No notes captured.')
    }).join('\n\n'):'Governance details are restricted by the active role.'
    const activityText=pAudit.length?pAudit.slice(0,8).map(item=>'• '+val(item.title)+'  ·  '+val(item.owner,'System')+'  ·  '+fmt(item.updatedAt||item.createdAt)).join('\n'):'No audit activity recorded.'
    addPanel(page2,'WORK ITEMS & DELIVERY COMMITMENTS',workText,.45,1.22,4.08,2.72,7.0)
    addPanel(page2,'RISK REGISTER & MITIGATIONS',riskText,4.63,1.22,4.08,2.72,7.0)
    addPanel(page2,'PROJECT TEAM & CAPACITY',resourceLines.join('\n'),8.81,1.22,4.07,2.72,7.0)
    addPanel(page2,'MILESTONE REGISTER',milestoneText,.45,4.07,4.08,2.90,7.0)
    addPanel(page2,'GOVERNANCE, DECISIONS & APPROVALS',governanceText,4.63,4.07,4.08,2.90,7.0)
    addPanel(page2,'RECENT AUDIT ACTIVITY  ·  '+pAudit.length+' EVENTS',activityText,8.81,4.07,4.07,2.90,7.0)
    page2.addText('Project '+val(p.code,'—')+'  ·  Report generated '+new Date().toLocaleString()+'  ·  Full records included for selected project scope; audit panel shows latest 8 events.',{x:.48,y:7.18,w:12.3,h:.12,fontSize:6.3,color:'8993A4',align:'right',margin:0})
   }
   const suffix=new Date().toISOString().slice(0,10)
   const scope=projectId===ALL_PROJECTS?'Portfolio':reportProjects.length===1?(reportProjects[0].code||'Project'):'Selected-Projects'
   await pptx.writeFile({fileName:'ProjectFlow-Detailed-Project-Reports-'+scope+'-'+suffix+'.pptx'})
   setError('Exported '+reportProjects.length+' project report(s): two detailed slides per project.')
  }catch(e){
   setError(e instanceof Error?'PPTX export failed: '+e.message:'Unable to generate the detailed project PPTX report.')
  }
 }
 const exportReportsExcel=()=>{
  const book=XLSX.utils.book_new()
  const work=portfolioData.workItems
  const milestones=portfolioData.milestones
  const risks=portfolioData.risks
  const governance=portfolioData.governance
  const data:unknown[][]=[
   ['PROJECT PERFORMANCE REPORT'],
   [`${project?.code||''} · ${project?.name||''}`],
   [`${project?.methodology||''} · Status: ${project?.status||''} · Health: ${project?.health||''}`],
   [],
   ['PAGE SUMMARY'],
   ['Metric','Value'],
   ['Work items',work.length],['Completed',work.filter(x=>x.status==='Done').length],
   ['Milestones',milestones.length],['Risks recorded',risks.length],
   [],
   ['WORK ITEM STATUS DISTRIBUTION'],
   ['Status','Count','Share'],
   ...statuses.map(status=>{const count=work.filter(x=>x.status===status).length;return [status,count,work.length?`${Math.round(count/work.length*100)}%`:'0%']}),
   [],
   ['MILESTONE REGISTER'],
   ['Milestone','Status','Due date'],
   ...(milestones.length?milestones.map(x=>[x.title,x.status,x.dueDate||x.plannedEndDate||'Date not set']):[['No milestones recorded','','']]),
   [],
   ['RISK PROFILE'],
   ['Risk','Score','Status','Owner'],
   ...(risks.length?risks.map(x=>[x.title,String(x.inherentScore??'—')+'/25',x.status,x.owner||'Unassigned']):[['No risks recorded','','','']]),
   [],
   ['GOVERNANCE ACTIVITY'],
   ['Decision / approval','Status','Owner'],
   ...(governance.length?governance.slice(0,6).map(x=>[x.title,x.status,x.owner||'Unassigned']):[['No governance records','','']]),
  ]
  const sheet=XLSX.utils.aoa_to_sheet(data)
  sheet['!cols']=[{wch:38},{wch:20},{wch:22},{wch:24}]
  sheet['!rows']=[{hpt:26},{hpt:20},{hpt:18}]
  XLSX.utils.book_append_sheet(book,sheet,'Reports & Analytics')
  XLSX.writeFile(book,`ProjectFlow-${project?.code||'project'}-reports.xlsx`)
 }
 const importBackup=async(file:File)=>{try{const raw:unknown=JSON.parse(await file.text());const validated=await validateProjectFlowBackup(raw);await projectFlowStore.transaction(PROJECTFLOW_COLLECTIONS,async()=>{for(const key of PROJECTFLOW_COLLECTIONS)await projectFlowStore[key].upsertMany(validated.data[key] as never[])});await refresh();setError(validated.warnings.length?'Legacy v3 backup restored. '+validated.warnings.join(' '):'Versioned ProjectFlow backup restored successfully.')}catch(e){setError(e instanceof Error?e.message:'Invalid ProjectFlow backup file.')}}

 const prepareWorkItemImport=async(file:File)=>{try{setImportMessage('');const bytes=await file.arrayBuffer();const workbook=XLSX.read(bytes,{type:'array',cellDates:true});const sheet=workbook.Sheets[workbook.SheetNames[0]];if(!sheet)throw new Error('The workbook has no worksheet.');const source=XLSX.utils.sheet_to_json<Record<string,unknown>>(sheet,{defval:'',raw:true});const key=(v:string)=>v.toLowerCase().replace(/[^a-z0-9]/g,'');const aliases=(row:Record<string,unknown>,names:string[])=>{const found=Object.entries(row).find(([k])=>names.includes(key(k)));return found?.[1]??''};const dateValue=(v:unknown)=>{if(v instanceof Date&&!Number.isNaN(v.getTime()))return v.toISOString().slice(0,10);if(typeof v==='number'){const d=XLSX.SSF.parse_date_code(v);return d?new Date(Date.UTC(d.y,d.m-1,d.d)).toISOString().slice(0,10):''}const value=String(v??'').trim();if(!value)return '';const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toISOString().slice(0,10)};const mapped=source.map(row=>{const title=String(aliases(row,['title','name','workitem','summary','task','userstory'])).trim();if(!title)return null;const rawStatus=String(aliases(row,['status','state'])).trim().toLowerCase();const statusMap:Record<string,string>={'todo':'Not Started','to do':'Not Started','open':'Not Started','new':'Not Started','in progress':'In Progress','doing':'In Progress','blocked':'Blocked','on hold':'Blocked','review':'In Review','in review':'In Review','done':'Done','complete':'Done','completed':'Done','closed':'Done'};const rawPriority=String(aliases(row,['priority','severity'])).trim();const priorityMap:Record<string,string>={critical:'Critical',urgent:'Critical',high:'High',medium:'Medium',normal:'Medium',low:'Low'};const type=String(aliases(row,['type','workitemtype','itemtype','issuetype'])).trim()||'Task';return make(projectId,title,type,{status:statusMap[rawStatus]||'Not Started',owner:String(aliases(row,['owner','assignee','assignedto','responsible','resource'])).trim(),priority:priorityMap[rawPriority.toLowerCase()]||'Medium',dueDate:dateValue(aliases(row,['duedate','due','targetdate','finishdate'])),description:String(aliases(row,['description','details','acceptancecriteria','notes'])).trim(),estimate:aliases(row,['estimate','storypoints','effort','hours']),sprint:String(aliases(row,['sprint','iteration'])).trim(),parentTitle:String(aliases(row,['parent','epic','feature'])).trim(),source:'Excel import'})});const ready=mapped.filter((x):x is FlowRecord=>Boolean(x));if(!ready.length)throw new Error('No work items found. Include a Title, Name, Work Item, Summary or Task column.');setImportRows(ready);setImportFileName(file.name);setImportMessage(ready.length+' work items ready to import from the first worksheet.')}catch(e){setImportRows([]);setImportMessage(e instanceof Error?e.message:'Unable to read this workbook.')}}
 const commitWorkItemImport=async()=>{if(!updateMode||!canCreateRecords||!importRows.length)return;setBusy(true);try{const existing=await projectFlowStore.workItems.findMany({projectId});const known=new Set(existing.map(x=>x.type.toLowerCase()+'|'+x.title.trim().toLowerCase()));const fresh=importRows.filter(x=>{const k=x.type.toLowerCase()+'|'+x.title.trim().toLowerCase();if(known.has(k))return false;known.add(k);return true});await projectFlowStore.transaction(['workItems','audit'],async()=>{if(fresh.length)await projectFlowStore.workItems.insertMany(fresh);await projectFlowStore.audit.insert(make(projectId,'Imported '+fresh.length+' work items from '+importFileName,'Audit'))});setImportMessage('Imported '+fresh.length+' items. '+(importRows.length-fresh.length)+' duplicates skipped.');setImportRows([]);await refresh()}catch(e){setImportMessage(e instanceof Error?e.message:'Import failed.')}finally{setBusy(false)}}
 const downloadWorkItemTemplate=()=>{const sheet=XLSX.utils.json_to_sheet([{Title:'Confirm business requirements',Type:'Task',Status:'In Progress',Owner:'Delivery Lead',Priority:'High',DueDate:'2027-01-15',Description:'Capture and baseline business requirements',Estimate:5,Sprint:'Sprint 1',Parent:'Core Banking Upgrade'}]);const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,'Work Items');XLSX.writeFile(book,'ProjectFlow-work-items-template.xlsx')}
 const stats=useMemo(()=>({total:rows.length,done:rows.filter(x=>x.status==='Done').length,blocked:rows.filter(x=>x.status==='Blocked').length}),[rows])
 const workItems=portfolioData.workItems, milestones=portfolioData.milestones, risks=portfolioData.risks
 const workDone=workItems.filter(x=>x.status==='Done').length, workBlocked=workItems.filter(x=>x.status==='Blocked').length
 const today=new Date().toISOString().slice(0,10)
 const overdueWork=workItems.filter(x=>x.status!=='Done'&&String(x.dueDate||x.plannedEndDate||'')&&String(x.dueDate||x.plannedEndDate)<today)
 const openRisks=risks.filter(x=>x.status!=='Done'), criticalRisks=openRisks.filter(x=>Number(x.inherentScore??0)>=15)
 const statusClass=(v:string)=>({'Not Started':'not-started','In Progress':'in-progress','Blocked':'blocked','In Review':'in-review','Done':'done','Approved':'approved','Pending':'pending','Rejected':'rejected','On Hold':'on-hold','At Risk':'at-risk','Delayed':'delayed','On Track':'on-track'}[v]||'neutral')
 const projectStatusClass=(v?:string)=>({'Proposed':'proposed','Active':'active','On Hold':'on-hold','Completed':'completed'}[v||'']||'neutral')
 const design=moduleDesign[active]
 const ModuleIcon=design.icon
 const moduleSlug=moduleKey(active)
 const pendingGovernance=portfolioData.governance.filter(item=>!['Done','Approved','Rejected'].includes(item.status)).length
 const approvedGovernance=portfolioData.governance.filter(item=>item.status==='Done'||item.status==='Approved').length
 const riskBands=[5,4,3,2,1]
 return <div id="module-overview-anchor" className={`phase-one-workspace module-${moduleSlug}`}>
  {active!=='Resource Management'&&<section className={`module-hero module-hero-${moduleSlug}`}><div className="module-hero-icon"><ModuleIcon size={25}/></div><div className="module-hero-copy"><span className="module-hero-eyebrow">{design.eyebrow}</span><h1>{active}</h1><p>{design.description}</p></div><div className="module-hero-focus"><span>{design.focus}</span><strong>{stats.total}</strong><small>{active==='Risk Management'?'Recorded risks':active==='Governance Centre'?'Governance records':active==='Timeline & Planning'?'Milestones':active==='Lifecycle Management'?'Project stages':'Tracked records'}</small></div><div className="module-hero-orbit" aria-hidden="true"/></section>}
  <div id="module-work-area-anchor" className="portfolio-toolbar" style={['Administration','Resource Management'].includes(active)?{display:'none'}:undefined}><select aria-label="Select project" value={projectId} onChange={e=>{setProjectId(e.target.value);setEditArea(null);setSelectedBoardItem(null)}}>{visibleProjects.length>1&&<option value={ALL_PROJECTS}>ALL PROJECTS · {visibleProjects.length}</option>}{visibleProjects.map(p=><option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select><div className="toolbar-actions">{active!=='Reports & Analytics'&&active!=='Delivery Intelligence'&&<button type="button" className={updateMode?'secondary-button':'primary-button'} disabled={!updateMode&&!canUnlock} onClick={()=>setEditArea(updateMode?null:active)}>{updateMode?'Done editing':'UPDATE'}</button>}{active==='Boards & Work Items'&&<div className="view-switch"><button className={viewMode==='board'?'selected':''} onClick={()=>setViewMode('board')} type="button">Board</button><button className={viewMode==='list'?'selected':''} onClick={()=>setViewMode('list')} type="button">List view</button></div>}{!['Reports & Analytics','Administration','Delivery Intelligence'].includes(active)&&<button className="secondary-button" type="button" onClick={exportCurrentExcel}>Export as Excel</button>}<span className="record-count">{stats.total} records · {stats.done} done · {stats.blocked} blocked</span></div></div>
  {projectId&&['Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre'].includes(active)&&<section className={`module-overview module-overview-${moduleSlug}`}>
    {active==='Lifecycle Management'&&<><div className="module-overview-heading"><span>STAGE GATE PROGRESS</span><strong>{rows.filter(item=>item.status==='Done').length} / {rows.length} complete</strong></div><div className="stage-progress-rail">{rows.slice().sort((a,b)=>Number(a.order??0)-Number(b.order??0)).map((item,index)=><div className={`stage-progress-item ${item.status==='Done'?'is-done':item.status==='In Progress'?'is-current':''}`} key={item.id}><span>{item.status==='Done'?<CheckCircle2 size={15}/>:index+1}</span><small>{item.title}</small></div>)}</div></>}
    {active==='Boards & Work Items'&&<><div className="module-overview-heading"><span>WORKFLOW SNAPSHOT</span><strong>{workDone} completed · {workBlocked} blocked</strong></div><div className="workload-bars">{statuses.map(statusValue=>{const count=rows.filter(item=>item.status===statusValue).length;return <div className="workload-bar-row" key={statusValue}><span>{statusValue}</span><div><i className={`bar-${statusClass(statusValue)}`} style={{width:`${rows.length?count/rows.length*100:0}%`}}/></div><b>{count}</b></div>})}</div></>}
    {active==='Timeline & Planning'&&<><div className="module-overview-heading"><span>SCHEDULE PREVIEW</span><strong>{rows.length} milestones tracked</strong></div><div className="schedule-preview">{rows.slice().sort((a,b)=>String(a.plannedStartDate||a.dueDate).localeCompare(String(b.plannedStartDate||b.dueDate))).slice(0,5).map(item=><div className="schedule-preview-row" key={item.id}><span className="schedule-preview-dot"/><strong>{item.title}</strong><small>{String(item.plannedStartDate||'Start TBC')} → {String(item.plannedEndDate||item.dueDate||'End TBC')}</small><em className={`status-chip ${statusClass(item.status)}`}>{item.status}</em></div>)}{!rows.length&&<p className="page-subtitle">Milestones will appear here once added.</p>}</div></>}
    {active==='Risk Management'&&<><div className="module-overview-heading"><span>5 × 5 RISK HEATMAP</span><strong>{criticalRisks.length} high exposure · {openRisks.length} open</strong></div><div className="risk-overview-content"><div className="risk-matrix-wrap"><div className="risk-matrix-axis">LIKELIHOOD ↑</div><div className="risk-matrix-grid">{riskBands.map(likelihoodValue=>[1,2,3,4,5].map(impactValue=><span key={`${likelihoodValue}-${impactValue}`} className={`risk-cell risk-level-${likelihoodValue*impactValue>=15?'high':likelihoodValue*impactValue>=8?'medium':'low'}`} title={`Likelihood ${likelihoodValue} × impact ${impactValue} = ${likelihoodValue*impactValue}`}>{likelihoodValue*impactValue}</span>))}</div><div className="risk-matrix-axis risk-matrix-bottom">IMPACT →</div></div><div className="risk-summary-list"><div><span>Critical exposure</span><strong>{criticalRisks.length}</strong></div><div><span>Open risks</span><strong>{openRisks.length}</strong></div><div><span>Mitigations captured</span><strong>{risks.filter(item=>String(item.mitigation||'').trim()).length}</strong></div></div></div><div className="risk-how-to"><div className="risk-how-to-heading"><strong>How to read this heatmap</strong><span>Likelihood × Impact = Risk Score</span></div><div className="risk-how-to-grid"><div><b>1 · Likelihood</b><p>How probable is the risk? 1 = rare, 5 = almost certain.</p></div><div><b>2 · Impact</b><p>How serious would the effect be? 1 = minor, 5 = severe.</p></div><div><b>3 · Risk score</b><p>Multiply the two ratings. Scores range from 1 to 25.</p></div></div><div className="risk-how-to-footer"><span><i className="risk-legend-low"/> Low · 1–7</span><span><i className="risk-legend-medium"/> Medium · 8–14</span><span><i className="risk-legend-high"/> High · 15–25</span></div><p className="risk-how-to-note">This grid is the scoring guide: each cell shows the score for that likelihood/impact combination. Risks in the register use the same scale; mitigation is tracked separately through the residual score.</p></div></>}
    {active==='Governance Centre'&&<><div className="module-overview-heading"><span>GOVERNANCE CONTROL PANEL</span><strong>{pendingGovernance} awaiting action</strong></div><div className="governance-summary"><div className="governance-summary-card governance-pending"><span>Pending decisions</span><strong>{pendingGovernance}</strong><small>Requires review or action</small></div><div className="governance-summary-card governance-approved"><span>Approved / closed</span><strong>{approvedGovernance}</strong><small>Recorded outcomes</small></div><div className="governance-summary-card governance-total"><span>Total records</span><strong>{portfolioData.governance.length}</strong><small>Decision trail</small></div></div></>}
   </section>}
   {!projectId && !['Administration','Resource Management','Finance Management'].includes(active)?<section className="module-empty"><h2>Create a project to begin</h2><p>All Phase-1 delivery records are linked to a project.</p><button className="primary-button" onClick={onProjects}>Open project register</button></section>:<>
   {active==='Administration'?<>
    {adminSection==='Role & Module Management'?<RoleModuleManagement activeRole={activeRole} actorName={actorName} onChanged={onDirectoryChanged}/>:null}
    {adminSection==='User Management'&&activeRole==='Administrator'?<UserRoleManagement onDirectoryChanged={onDirectoryChanged}/>:null}
    {adminSection==='Data & Sync'&&activeRole==='Administrator'?(isLocalProjectFlowRuntime()?<LocalNodeSyncManagement actorId={actorId} activeRole={activeRole}/>:<DataSyncManagement actorId={actorId} activeRole={activeRole}/>):null}
    {adminSection==='Workspace Settings'?<section className="studio-panel module-section-card"><span className="panel-kicker">ORGANISATION IDENTITY</span><h2>Workspace branding</h2><p className="page-subtitle">Set the organisation name and logo used by this workspace. ProjectFlow product branding remains visible and unchanged.</p><div className="form-grid" style={{alignItems:'end',marginTop:16}}><label className="field"><span>Organisation name</span><input value={organizationName} onChange={e=>setOrganizationName(e.target.value)} maxLength={100} placeholder="Enter organisation name"/></label><label className="field"><span>Organisation logo (PNG, JPG, SVG or WebP · max 1 MB)</span><input type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" onChange={e=>selectOrganizationLogo(e.target.files?.[0])}/></label></div>{organizationLogo&&<div className="branding-preview"><img src={organizationLogo} alt="Organisation logo preview" style={{maxWidth:180,maxHeight:64,objectFit:'contain'}}/><button type="button" className="text-button" onClick={()=>setOrganizationLogo('')}>Remove logo</button></div>}<button type="button" className="primary-button" disabled={brandingBusy} onClick={()=>void saveWorkspaceBranding()}>{brandingBusy?'Saving…':'Save workspace branding'}</button>{brandingMessage&&<p className="page-subtitle" role="status">{brandingMessage}</p>}<p className="page-subtitle">Branding is stored in the workspace SQLite database and follows the configured ProjectFlow data-transfer and backup process.</p></section>:null}
   </>:null}
   {active==='Resource Management'?<EmployeeResourceManagement selectedUserId={selectedUserId} activeRole={activeRole} accessContext={accessContext} initialEmployeeId={searchTarget?.kind==='employee'?searchTarget.recordId:undefined} section={resourceSection}/>:null}
   {active==='Finance Management'?<section className="studio-panel"><span className="panel-kicker">FINANCE WORKSPACE · DISCUSSION PLACEHOLDER</span><h2>Finance management</h2><p>This workspace is reserved for finance-related project oversight. PMO access is limited to projects mapped to the user; other access follows the configured role permissions.</p><div className="module-overview-heading"><span>POTENTIAL CAPABILITY AREAS</span><strong>Scope to be agreed</strong></div><div className="governance-summary"><div className="governance-summary-card"><span>Budget & forecast</span><strong>Planned</strong><small>Baseline budgets and forecast updates</small></div><div className="governance-summary-card"><span>Actuals & variance</span><strong>Planned</strong><small>Actual cost capture and variance review</small></div><div className="governance-summary-card"><span>Financial approvals</span><strong>Planned</strong><small>Approval thresholds and audit trail</small></div></div><div className="module-empty"><h2>Finance functionality is not implemented</h2><p>These are discussion topics only. No financial data, calculations, approvals or controls are active in this placeholder.</p></div></section>:null}
   {active==='Delivery Intelligence'?<div className="insight-layout"><div className="studio-grid insight-kpis">{[{label:'Work items completed',value:`${workDone} / ${workItems.length}`,note:`${workItems.length?Math.round(workDone/workItems.length*100):0}% complete`},{label:'Blocked work',value:workBlocked,note:'Requires intervention'},{label:'Overdue commitments',value:overdueWork.length,note:'Open items past planned finish / due date'},{label:'High exposure risks',value:criticalRisks.length,note:`${openRisks.length} open risks`},{label:'Milestones at risk',value:milestones.filter(x=>x.status==='Blocked'||(x.dueDate&&x.dueDate<today&&x.status!=='Done')).length,note:`${milestones.length} milestones tracked`}].map(x=><section className="studio-panel insight-kpi" key={x.label}><span className="panel-kicker">{x.label}</span><h2>{x.value}</h2><small>{x.note}</small></section>)}</div><div className="studio-grid insight-detail-grid"><section className="studio-panel"><span className="panel-kicker">DELIVERY EXCEPTIONS</span><h2>Needs intervention</h2>{[...overdueWork.slice(0,5),...workItems.filter(x=>x.status==='Blocked').slice(0,5)].length?[...overdueWork.slice(0,5),...workItems.filter(x=>x.status==='Blocked').slice(0,5)].map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{x.owner||'Unassigned'} · {String(x.dueDate||x.plannedEndDate||'No date')}</small></div>):<p className="page-subtitle">No overdue or blocked work items detected.</p>}</section><section className="studio-panel"><span className="panel-kicker">RISK EXPOSURE</span><h2>{openRisks.length} open risks</h2>{risks.slice(0,6).map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${Number(x.inherentScore??0)>=15?'blocked':'in-review'}`}>{String(x.inherentScore??'—')}/25</span><small>{x.owner||'Unassigned'} · {x.status}</small></div>)}{!risks.length&&<p className="page-subtitle">No risks have been recorded yet.</p>}</section></div></div>:null}
   {active==='Reports & Analytics'?<div className="reports-layout"><section className="studio-panel reports-hero"><div><span className="panel-kicker">PROJECT PERFORMANCE REPORT</span><h2>{project?.name}</h2><p>{project?.code} · {project?.methodology} · <span className={`status-pill ${projectStatusClass(project?.status)}`}>{project?.status}</span></p></div><div className="toolbar-actions"><button className="secondary-button" onClick={exportWeeklyStatusPpt}>Export Detailed Project PPT · 2 Slides / Project</button><button className="primary-button" onClick={exportReportsExcel}>Export as Excel</button></div></section><div className="studio-grid report-metrics">{[{label:'Work items',value:workItems.length},{label:'Completed',value:workDone},{label:'Milestones',value:milestones.length},{label:'Risks recorded',value:risks.length}].map(x=><section className="studio-panel" key={x.label}><span className="panel-kicker">{x.label}</span><h2>{x.value}</h2></section>)}</div><div className="studio-grid report-detail-grid"><section className="studio-panel"><span className="panel-kicker">WORK ITEM STATUS DISTRIBUTION</span><h2>Execution breakdown</h2>{statuses.map(s=>{const count=workItems.filter(x=>x.status===s).length;return <div className="report-bar-row" key={s}><span>{s}</span><div><i style={{width:`${workItems.length?count/workItems.length*100:0}%`}}/></div><strong>{count}</strong></div>})}</section><section className="studio-panel"><span className="panel-kicker">MILESTONE REGISTER</span><h2>Delivery commitments</h2>{milestones.length?milestones.map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{String(x.dueDate||x.plannedEndDate||'Date not set')}</small></div>):<p className="page-subtitle">No milestones recorded yet.</p>}</section><section className="studio-panel"><span className="panel-kicker">RISK PROFILE</span><h2>Risk register summary</h2>{risks.length?risks.map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${Number(x.inherentScore??0)>=15?'blocked':'in-review'}`}>{String(x.inherentScore??'—')}/25</span><small>{x.status} · {x.owner||'Unassigned'}</small></div>):<p className="page-subtitle">No risks recorded yet.</p>}</section><section className="studio-panel"><span className="panel-kicker">GOVERNANCE ACTIVITY</span><h2>Recent decisions & approvals</h2>{portfolioData.governance.slice(0,6).map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{x.owner||'Unassigned'}</small></div>)}{!portfolioData.governance.length&&<p className="page-subtitle">No governance records yet.</p>}</section></div></div>:null}
   {active==='Administration'&&adminSection==='Workspace Settings'?<section className="studio-panel" style={{marginTop:16}}><span className="panel-kicker">ORGANISATION IDENTITY</span><h2>Workspace branding</h2><p className="page-subtitle">Set the organisation name and logo used by this workspace. ProjectFlow product branding remains visible and unchanged.</p><div className="form-grid" style={{alignItems:'end',marginTop:16}}><label className="field"><span>Organisation name</span><input value={organizationName} onChange={e=>setOrganizationName(e.target.value)} maxLength={100} placeholder="Enter organisation name"/></label><label className="field"><span>Organisation logo (PNG, JPG, SVG or WebP · max 1 MB)</span><input type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" onChange={e=>selectOrganizationLogo(e.target.files?.[0])}/></label></div>{organizationLogo&&<div className="branding-preview"><img src={organizationLogo} alt="Organisation logo preview" style={{maxWidth:180,maxHeight:64,objectFit:'contain'}}/><button type="button" className="text-button" onClick={()=>setOrganizationLogo('')}>Remove logo</button></div>}<button type="button" className="primary-button" disabled={brandingBusy} onClick={()=>void saveWorkspaceBranding()}>{brandingBusy?'Saving…':'Save workspace branding'}</button>{brandingMessage&&<p className="page-subtitle" role="status">{brandingMessage}</p>}<p className="page-subtitle">Branding is stored in the workspace SQLite database and follows the configured ProjectFlow data-transfer and backup process.</p></section>:null}
   {active==='Administration'?<section className="studio-panel" style={{marginTop:16}}><h2>Workspace data protection</h2><p>Backups include projects, delivery records, audit history, application users, project assignments, employee profiles and resource allocations.</p><button className="primary-button" onClick={exportBackup}>Download JSON backup</button><label className="secondary-button" style={{marginLeft:8}}>Restore JSON backup<input type="file" accept="application/json" hidden onChange={e=>e.target.files?.[0]&&void importBackup(e.target.files[0])}/></label></section>:null}
   {!['Delivery Intelligence','Reports & Analytics','Administration','Resource Management'].includes(active)&&<section className="studio-panel" style={{marginTop:16}}><div className="studio-panel-heading"><div><span className="panel-kicker">{project?.methodology.toUpperCase()} · {project?.code}</span><h2>{active==='Lifecycle Management'?'Project stages':active==='Risk Management'?'Risk register':active==='Governance Centre'?'Decisions & approvals':active==='Timeline & Planning'?'Milestones & schedule':active==='Boards & Work Items'?'Delivery work items':active==='Resource Management'?'Resource management':titles[active]}</h2><p>{active==='Lifecycle Management'?'Stage gates are generated from the selected project methodology. Update status as delivery progresses.':active==='Boards & Work Items'?'Drag cards between workflow columns to update delivery status.':'Create and track records against this project.'}</p></div></div>

    {active==='Boards & Work Items'&&updateMode&&canCreateRecords?<div className="studio-panel" style={{marginBottom:16}}><div className="studio-panel-heading"><div><span className="panel-kicker">BULK ONBOARDING</span><h2>Import existing work items</h2><p>Bring your current Excel tracker into this project. The first worksheet is read; matching titles already in this project are skipped.</p></div><button type="button" className="secondary-button" onClick={downloadWorkItemTemplate}>Download Excel template</button></div><div className="form-grid" style={{alignItems:'end'}}><label className="field"><span>Select Excel workbook (.xlsx / .xls / .csv)</span><input type="file" accept=".xlsx,.xls,.csv" onChange={e=>{const file=e.target.files?.[0];if(file)void prepareWorkItemImport(file)}}/></label>{importRows.length>0&&<div className="field"><span>Import preview</span><strong>{importRows.length} rows · {importFileName}</strong></div>}{importRows.length>0&&<button type="button" className="primary-button" disabled={busy} onClick={()=>void commitWorkItemImport()}>{busy?'Importing…':'Import '+importRows.length+' work items'}</button>}</div>{importMessage&&<p className="page-subtitle" role="status">{importMessage}</p>}<p className="page-subtitle">Recognised columns: Title / Name / Task, Type, Status, Owner / Assignee, Priority, Due Date, Description, Estimate / Story Points, Sprint and Parent / Epic / Feature.</p></div>:null}
    {active==='Boards & Work Items'&&viewMode==='board'?<div className="studio-grid work-board" style={{gridTemplateColumns:'repeat(5,minmax(180px,1fr))',overflowX:'auto'}}>{statuses.map(s=><div key={s} onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect='move'}} onDrop={e=>{e.preventDefault();const id=e.dataTransfer.getData('text/plain')||dragId;if(id)move(id,s);setDragId('')}} style={{minHeight:180,background:'var(--surface-soft)',borderRadius:12,padding:10}}><strong className={`status-chip ${statusClass(s)}`}>{s}</strong><small style={{display:'block',margin:'10px 0'}}>{rows.filter(r=>r.status===s).length} items</small>{rows.filter(r=>r.status===s).map(r=><article key={r.id} id={'pf-record-'+r.id} draggable={canEditRow(r)} onDragStart={e=>{if(!canEditRow(r)){e.preventDefault();return}setEditArea(active);setDragId(r.id);e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',r.id)}} onDragEnd={()=>setDragId('')} onClick={()=>setSelectedBoardItem(r)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelectedBoardItem(r)}}} role="button" tabIndex={0} aria-label={`View details for ${r.title}`} className="metric-card board-work-item-card" style={{marginBottom:8,cursor:'pointer'}}><strong>{r.title}</strong><p>{r.owner||'Unassigned'} · {r.priority}</p><small>Plan: {String(r.plannedStartDate||'—')} → {String(r.plannedEndDate||'—')}</small><small>Actual: {String(r.actualStartDate||'—')} → {String(r.actualEndDate||'—')}</small>{updateMode&&canEditRow(r)&&<button className="text-button" onClick={e=>{e.stopPropagation();setSelectedBoardItem(r);beginEdit(r)}}>Edit</button>}{updateMode&&canDeleteRecords&&canEditRow(r)&&<button className="text-button" onClick={e=>{e.stopPropagation();void remove(r)}}>Delete</button>}</article>)}</div>)}</div>:<div className="table-wrap"><table><thead><tr><th>ITEM</th><th>TYPE</th><th>STATUS</th><th>OWNER</th><th>PRIORITY</th>{active==='Risk Management'&&<th>5×5 SCORE</th>}<th>PLANNED START</th><th>PLANNED END</th><th>ACTUAL START</th><th>ACTUAL END</th><th>DUE DATE</th><th/></tr><tr className="column-filter-row">{[['title','Item / project'],['type','Type'],['status','Status'],['owner','Owner'],['priority','Priority'],...(active==='Risk Management'?[['inherentScore','Score']]:[]),['plannedStartDate','Date'],['plannedEndDate','Date'],['actualStartDate','Date'],['actualEndDate','Date'],['dueDate','Date']].map(([key,label])=><th key={key}><input aria-label={`Filter ${label}`} placeholder={`Filter ${label.toLowerCase()}`} value={columnFilters[key]||''} onChange={e=>setColumnFilters(current=>({...current,[key]:e.target.value}))}/></th>)}<th><button type="button" className="text-button" onClick={()=>setColumnFilters({})}>Clear</button></th></tr></thead><tbody>{filteredRows.map(r=><tr key={r.id} id={'pf-record-'+r.id}><td><strong>{r.title}</strong><div className="project-code">{projectId===ALL_PROJECTS?((projects.find(item=>item.id===r.projectId)?.code||'')+' · ') : ''}{r.description}</div></td><td>{r.type}</td><td>{updateMode&&canEditRow(r)?<select className={`status-select status-${statusClass(r.status)}`} value={r.status} onChange={e=>void update(r,{status:e.target.value})}>{statuses.map(s=><option key={s}>{s}</option>)}</select>:<span className={`status-chip ${statusClass(r.status)}`}>{r.status}</span>}</td><td>{updateMode&&canEditRow(r)?<select aria-label={`Owner for ${r.title}`} value={projectResourceNames.includes(r.owner)?r.owner:''} onChange={e=>void update(r,{owner:e.target.value})}><option value=''>Unassigned</option>{projectResources.map(person=><option key={person.id} value={person.fullName}>{person.fullName}</option>)}</select>:r.owner||'Unassigned'}</td><td>{r.priority}</td>{active==='Risk Management'&&<td><strong>{String(r.inherentScore??'—')}/25</strong><div className='project-code'>Residual {String(r.residualScore??'—')}/25</div></td>}<td>{String(r.plannedStartDate||'—')}</td><td>{String(r.plannedEndDate||'—')}</td><td>{String(r.actualStartDate||'—')}</td><td>{String(r.actualEndDate||'—')}</td><td>{r.dueDate||'—'}</td><td>{updateMode&&canEditRow(r)&&<button className="text-button" onClick={()=>beginEdit(r)}>Edit</button>}{updateMode&&canDeleteRecords&&canEditRow(r)&&<button className="text-button" onClick={()=>remove(r)}>Delete</button>}</td></tr>)}</tbody></table>{filteredRows.length===0&&<div className="panel-empty">{rows.length?'No records match the current column filters.':'No records yet. Add the first item below.'}</div>}</div>}{active==='Boards & Work Items'&&selectedBoardItem&&viewMode==='board'&&<div className="board-detail-backdrop" role="presentation" onClick={()=>setSelectedBoardItem(null)} style={{position:"fixed",inset:0,zIndex:999,background:"rgba(15,23,42,.48)",backdropFilter:"blur(3px)"}}><section className="studio-panel board-detail-panel" role="dialog" aria-modal="true" aria-labelledby="board-detail-title" onClick={e=>e.stopPropagation()} style={{position:'fixed',zIndex:1000,top:'50%',left:'50%',transform:'translate(-50%,-50%)',width:'min(680px,calc(100vw - 32px))',maxHeight:'85vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,.28)',border:'1px solid var(--border)',padding:24}}><div className="studio-panel-heading"><div><span className="panel-kicker">WORK ITEM DETAILS · {selectedBoardItem.type}</span><h2 id="board-detail-title">{selectedBoardItem.title}</h2></div><button type="button" className="secondary-button" onClick={()=>setSelectedBoardItem(null)} aria-label="Close work item details">Close</button></div><div className="studio-grid" style={{gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:12,marginTop:16}}><div><span className="panel-kicker">STATUS</span>{updateMode&&canEditRow(selectedBoardItem)?<select className={`status-select status-${statusClass(selectedBoardItem.status)}`} value={selectedBoardItem.status} onChange={e=>void update(selectedBoardItem,{status:e.target.value})}>{statuses.map(value=><option key={value}>{value}</option>)}</select>:<p><span className={`status-chip ${statusClass(selectedBoardItem.status)}`}>{selectedBoardItem.status}</span></p>}</div><div><span className="panel-kicker">PRIORITY</span>{updateMode&&canEditRow(selectedBoardItem)?<select value={selectedBoardItem.priority} onChange={e=>void update(selectedBoardItem,{priority:e.target.value})}>{['Critical','High','Medium','Low'].map(value=><option key={value}>{value}</option>)}</select>:<p>{selectedBoardItem.priority}</p>}</div><div><span className="panel-kicker">OWNER</span>{updateMode&&canEditRow(selectedBoardItem)?<select value={projectResourceNames.includes(selectedBoardItem.owner)?selectedBoardItem.owner:''} onChange={e=>void update(selectedBoardItem,{owner:e.target.value})}><option value="">Unassigned</option>{projectResources.map(person=><option key={person.id} value={person.fullName}>{person.fullName}</option>)}</select>:<p>{selectedBoardItem.owner||'Unassigned'}</p>}</div><div><span className="panel-kicker">DUE DATE</span><p>{selectedBoardItem.dueDate||'Not set'}</p></div><div><span className="panel-kicker">PLANNED DATES</span><p>{String(selectedBoardItem.plannedStartDate||'—')} → {String(selectedBoardItem.plannedEndDate||'—')}</p></div><div><span className="panel-kicker">ACTUAL DATES</span><p>{String(selectedBoardItem.actualStartDate||'—')} → {String(selectedBoardItem.actualEndDate||'—')}</p></div></div><div style={{marginTop:16}}><span className="panel-kicker">DESCRIPTION / ACCEPTANCE NOTES</span><p style={{whiteSpace:'pre-wrap'}}>{selectedBoardItem.description||'No description provided.'}</p></div><div className="toolbar-actions" style={{justifyContent:'flex-end',marginTop:20}}>{canEditRow(selectedBoardItem)&&!updateMode&&<button type="button" className="secondary-button" onClick={()=>setEditArea(active)}>Enable inline editing</button>}{canEditRow(selectedBoardItem)&&<button type="button" className="primary-button" onClick={()=>{setEditArea(active);beginEdit(selectedBoardItem);setSelectedBoardItem(null)}}>Edit all fields</button>}{updateMode&&canDeleteRecords&&canEditRow(selectedBoardItem)&&<button type="button" className="secondary-button" onClick={()=>{void remove(selectedBoardItem);setSelectedBoardItem(null)}}>Delete item</button>}</div></section></div>}
   {updateMode&&(editingRow?canEditRow(editingRow):canCreateRecords)&&<form id="record-editor" onSubmit={add} className="form-grid" style={{marginTop:18,alignItems:'end'}}><label className="field"><span>{active==='Lifecycle Management'?'Additional stage':active==='Risk Management'?'Risk title':active==='Governance Centre'?'Decision / approval':'Item title'}</span><input value={title} onChange={e=>setTitle(e.target.value)} required placeholder="Enter a clear title"/></label><label className="field"><span>Owner (project-mapped associates)</span><select value={owner} onChange={e=>setOwner(e.target.value)}><option value="">Unassigned</option>{projectResources.map(person=><option key={person.id} value={person.fullName}>{person.fullName}</option>)}</select></label><label className="field"><span>Planned start date</span><input type="date" value={plannedStartDate} onChange={e=>setPlannedStartDate(e.target.value)}/></label><label className="field"><span>Planned end date</span><input type="date" value={plannedEndDate} onChange={e=>setPlannedEndDate(e.target.value)}/></label><label className="field"><span>Actual start date</span><input type="date" value={actualStartDate} onChange={e=>setActualStartDate(e.target.value)}/></label><label className="field"><span>Actual end date</span><input type="date" value={actualEndDate} onChange={e=>setActualEndDate(e.target.value)}/></label><label className="field"><span>Due date</span><input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/></label><label className="field"><span>Priority</span><select value={priority} onChange={e=>setPriority(e.target.value)}>{['Critical','High','Medium','Low'].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Status</span><select className={`status-select status-${statusClass(status)}`} value={status} onChange={e=>setStatus(e.target.value)}>{statuses.map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Description</span><input value={description} onChange={e=>setDescription(e.target.value)} placeholder="Context / acceptance criteria"/></label>{active==='Risk Management'&&<><label className="field"><span>Likelihood (1–5)</span><select value={likelihood} onChange={e=>setLikelihood(Number(e.target.value))}>{[1,2,3,4,5].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Impact (1–5)</span><select value={impact} onChange={e=>setImpact(Number(e.target.value))}>{[1,2,3,4,5].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Mitigation</span><input value={mitigation} onChange={e=>setMitigation(e.target.value)} placeholder="Planned response"/></label><div className="field"><span>Inherent score</span><strong>{likelihood*impact}/25 {likelihood*impact>=15?'· Escalation required':likelihood*impact>=8?'· Monitor':'· Low'}</strong></div></>}<button className="primary-button" type="submit" disabled={busy}>{busy?'Saving…':editingRow?'Save changes':'Add record'}</button>{editingRow&&<button className="secondary-button" type="button" onClick={()=>{setEditingRow(null);setTitle('');setOwner('');setDueDate('');setPlannedStartDate('');setPlannedEndDate('');setActualStartDate('');setActualEndDate('');setDescription('');setMitigation('')}}>Cancel edit</button>}</form>}
   {error&&<p role="status">{error}</p>}
   {active==='Risk Management'&&<p className="page-subtitle">5×5 inherent scoring, residual scoring baseline, mitigation capture and escalation flag (score ≥15).</p>}
   {active==='Timeline & Planning'&&<p className="page-subtitle">Milestones are stored with due dates. Use the due-date field to build the project schedule.</p>}
   {active==='Governance Centre'&&<p className="page-subtitle">Approval and decision records are stored against this project with status and ownership.</p>}
   </section>}
  </>}
 </div>
}
