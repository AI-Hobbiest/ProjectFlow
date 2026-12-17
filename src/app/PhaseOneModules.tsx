import { useEffect, useMemo, useState } from 'react'
import * as XLSX from 'xlsx'
import { database, type FlowRecord } from '../data/dexieProjectRepository'
import { projectRepository } from '../data/dexieProjectRepository'
import type { Project } from '../domain/project'
import type { Employee, ResourceAllocation } from '../domain/resource'
import UserRoleManagement from './UserRoleManagement'
import EmployeeResourceManagement from './EmployeeResourceManagement'
import { canAccessProject, canPerform, projectRoles, workspaceRoles, type AccessContext, type Permission, type ProjectRole, type WorkspaceRole } from '../domain/accessControl'
import type { ProjectAssignment, WorkspaceUser } from '../domain/workspaceUser'

type Area='Lifecycle Management'|'Boards & Work Items'|'Timeline & Planning'|'Risk Management'|'Governance Centre'|'Delivery Intelligence'|'Reports & Analytics'|'Resource Management'|'Administration'
const areas:Area[]=['Lifecycle Management','Boards & Work Items','Timeline & Planning','Risk Management','Governance Centre','Delivery Intelligence','Reports & Analytics','Resource Management','Administration']
const statuses=['Not Started','In Progress','Blocked','In Review','Done']
const stages:Record<string,string[]>={Waterfall:['Initiation','Requirements & Analysis','Solution Design','Development','SIT','UAT','Deployment','Hypercare & Closure'],Agile:['Product Backlog','Sprint Planning','Design','Development','Code Review','SIT','UAT','Sprint Review','Release'],Hybrid:['Initiation','Discovery & Design','Product Backlog','Development Sprints','SIT','UAT','Business Sign-off','Release & Closure']}
const titles:Record<Area,string>={'Lifecycle Management':'Lifecycle & stage gates','Boards & Work Items':'Work board','Timeline & Planning':'Delivery plan','Risk Management':'Risk register','Governance Centre':'Governance & decisions','Delivery Intelligence':'Delivery signals','Reports & Analytics':'Reports & portfolio analytics','Resource Management':'Employee directory, capacity & allocations','Administration':'Workspace administration'}
const tableFor=(area:Area)=>area==='Lifecycle Management'?'lifecycle':area==='Timeline & Planning'?'milestones':area==='Boards & Work Items'?'workItems':area==='Risk Management'?'risks':'governance'
const managePermissionForArea=(area:Area):Permission|null=>({'Lifecycle Management':'project.manageLifecycle','Boards & Work Items':'workItem.edit','Timeline & Planning':'project.edit','Risk Management':'risk.manage','Governance Centre':'governance.manage','Resource Management':'resource.assign'} as Partial<Record<Area,Permission>>)[area]??null
const createPermissionForArea=(area:Area):Permission|null=>area==='Boards & Work Items'?'workItem.create':managePermissionForArea(area)
const table=(name:string)=>database.table(name)
const now=()=>new Date().toISOString()
const make=(projectId:string,title:string,type:string,extra:Partial<FlowRecord>={}):FlowRecord=>({id:crypto.randomUUID(),projectId,title,type,status:'Not Started',owner:'',dueDate:'',priority:'Medium',description:'',createdAt:now(),updatedAt:now(),...extra})
export default function PhaseOneModules({area,onProjects,selectedUserId,onDirectoryChanged}:{area:string;onProjects:()=>void;selectedUserId:string;onDirectoryChanged?:()=>void|Promise<void>}){
 const active=(areas.includes(area as Area)?area:'Lifecycle Management') as Area
 const [projects,setProjects]=useState<Project[]>([])
 const [directoryUsers,setDirectoryUsers]=useState<WorkspaceUser[]>([])
 const [memberships,setMemberships]=useState<ProjectAssignment[]>([])
 const [employees,setEmployees]=useState<Employee[]>([])
 const [resourceAllocations,setResourceAllocations]=useState<ResourceAllocation[]>([])
 const [updateMode,setUpdateMode]=useState(false)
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
 const storage=tableFor(active)
 const refresh=async()=>{const [ps,userRows,membershipRows,employeeRows,allocationRows]=await Promise.all([projectRepository.list(),database.users.toArray(),database.memberships.toArray(),database.employees.toArray(),database.resourceAllocations.toArray()]);setProjects(ps);setDirectoryUsers(userRows);setMemberships(membershipRows);setEmployees(employeeRows);setResourceAllocations(allocationRows);const id=projectId||ps[0]?.id||'';if(!projectId&&id)setProjectId(id);if(id){const keys=['workItems','milestones','risks','lifecycle','governance','audit'];const data=await Promise.all(keys.map(async key=>(await table(key).where('projectId').equals(id).toArray()) as FlowRecord[]));const snapshot=Object.fromEntries(keys.map((key,i)=>[key,data[i]])) as Record<string,FlowRecord[]>;setPortfolioData(snapshot);let found=(await table(storage).where('projectId').equals(id).toArray()) as FlowRecord[];if(active==='Lifecycle Management'&&found.length===0){const p=ps.find(x=>x.id===id);if(p){const items=(stages[p.methodology]||stages.Hybrid).map((s,i)=>make(id,s,'Stage',{status:i===0?'In Progress':'Not Started',order:i,priority:'Medium'}));await table('lifecycle').bulkAdd(items);found=items;snapshot.lifecycle=items;setPortfolioData(snapshot)}}setRows(found.sort((a,b)=>String(a.order??a.dueDate).localeCompare(String(b.order??b.dueDate))))}else{setRows([]);setPortfolioData({workItems:[],milestones:[],risks:[],lifecycle:[],governance:[],audit:[]})}}
 useEffect(()=>{setEditingRow(null);void refresh()},[active,projectId])
 const project=projects.find(p=>p.id===projectId)
 const projectResources=useMemo(()=>{const ids=new Set(resourceAllocations.filter(item=>item.projectId===projectId&&item.status!=='Completed').map(item=>item.employeeId));return employees.filter(item=>item.status==='Active'&&ids.has(item.id)).sort((a,b)=>a.fullName.localeCompare(b.fullName))},[employees,resourceAllocations,projectId])
 const projectResourceNames=projectResources.map(item=>item.fullName)
 const previewRole=selectedUserId.startsWith('__preview__:')?selectedUserId.slice('__preview__:'.length):''
 const selectedUser:WorkspaceUser|undefined=previewRole?{
  id:selectedUserId,displayName:`${previewRole} preview`,email:'role-preview@projectflow.local',
  workspaceRole:previewRole==='Platform Admin'?'Administrator':(workspaceRoles as readonly string[]).includes(previewRole)?previewRole as WorkspaceRole:null,
  status:'Active',createdAt:'',updatedAt:'',
 }:directoryUsers.find(user=>user.id===selectedUserId&&user.status==='Active')
 const previewMemberships:ProjectAssignment[]=previewRole&&(projectRoles as readonly string[]).includes(previewRole)?projects.map(item=>({
  id:`${selectedUserId}:${item.id}`,projectId:item.id,userId:selectedUser!.id,role:previewRole as ProjectRole,active:true,createdAt:'',updatedAt:'',
 })):memberships
 const accessContext:AccessContext|undefined=selectedUser?{userId:selectedUser.id,workspaceRole:selectedUser.workspaceRole??undefined,projectMemberships:previewRole?previewMemberships:memberships}:undefined
 const visibleProjects=selectedUserId?(accessContext?projects.filter(item=>canAccessProject(accessContext,item.id)):[]):projects
 const permission=(name:Permission)=>Boolean(accessContext&&projectId&&canPerform(accessContext,projectId,name))
 const canEditRow=(row:FlowRecord)=>{if(!accessContext||!projectId)return false;const manage=managePermissionForArea(active);if(manage&&permission(manage))return true;return active==='Boards & Work Items'&&permission('workItem.editAssigned')&&Boolean(row.owner)&&[selectedUser?.displayName,selectedUser?.email].some(value=>value?.toLowerCase()===row.owner.toLowerCase())}
 const canCreateRecords=Boolean(createPermissionForArea(active)&&permission(createPermissionForArea(active)!))
 const canDeleteRecords=active==='Boards & Work Items'?permission('workItem.delete'):Boolean(managePermissionForArea(active)&&permission(managePermissionForArea(active)!))
 const canUnlock=canCreateRecords||rows.some(canEditRow)||canDeleteRecords
 useEffect(()=>{if(selectedUserId&&!visibleProjects.some(item=>item.id===projectId)){setUpdateMode(false);setProjectId(visibleProjects[0]?.id||'')}},[selectedUserId,projectId,projects,memberships])
 const add=async(e:React.FormEvent)=>{e.preventDefault();if(!projectId||!title.trim())return;if(!updateMode||!(editingRow?canEditRow(editingRow):canCreateRecords)){setError('Select an authorised user and unlock updates before editing.');return;}setBusy(true);setError('');try{const type=editingRow?.type||(active==='Risk Management'?'Risk':active==='Governance Centre'?'Decision / Approval':active==='Lifecycle Management'?'Stage':active==='Timeline & Planning'?'Milestone':'Task');const dateFields={plannedStartDate,plannedEndDate,actualStartDate,actualEndDate};const row=make(projectId,title.trim(),type,{owner,dueDate,priority,status,description,...dateFields,...(active==='Risk Management'?{likelihood,impact,inherentScore:likelihood*impact,residualLikelihood:likelihood,residualImpact:impact,residualScore:likelihood*impact,mitigation,escalationRequired:likelihood*impact>=15}:{}),...(active==='Governance Centre'?{approvalStatus:status==='Done'?'Approved':'Pending'}:{})});if(editingRow){await table(storage).put({...editingRow,...row,id:editingRow.id,createdAt:editingRow.createdAt,updatedAt:now()});await database.audit.add(make(projectId,`${type} updated: ${title.trim()}`,'Audit'))}else{await table(storage).add(row);await database.audit.add(make(projectId,`${type} created: ${title.trim()}`,'Audit'))}setEditingRow(null);setTitle('');setOwner('');setDueDate('');setPlannedStartDate('');setPlannedEndDate('');setActualStartDate('');setActualEndDate('');setDescription('');setMitigation('');await refresh()}catch(e){setError(e instanceof Error?e.message:'Unable to save record')}finally{setBusy(false)}}
 const beginEdit=(row:FlowRecord)=>{setEditingRow(row);setTitle(row.title);setOwner(row.owner);setDueDate(row.dueDate);setPlannedStartDate(String(row.plannedStartDate??''));setPlannedEndDate(String(row.plannedEndDate??''));setActualStartDate(String(row.actualStartDate??''));setActualEndDate(String(row.actualEndDate??''));setPriority(row.priority);setStatus(row.status);setDescription(row.description);setMitigation(String(row.mitigation??''));setLikelihood(Number(row.likelihood??3));setImpact(Number(row.impact??3));document.getElementById('record-editor')?.scrollIntoView({behavior:'smooth',block:'center'})}
 const update=async(row:FlowRecord,patch:Partial<FlowRecord>)=>{if(!updateMode||!canEditRow(row))return;const next={...row,...patch,updatedAt:now()};await table(storage).put(next);await database.audit.add(make(projectId,`${row.title}: updated`,'Audit'));await refresh()}
 const remove=async(row:FlowRecord)=>{if(!updateMode||!canDeleteRecords||!canEditRow(row))return;if(!confirm(`Delete "${row.title}"?`))return;await table(storage).delete(row.id);await refresh()}
 const move=(id:string,next:string)=>{const r=rows.find(x=>x.id===id);if(updateMode&&r&&canEditRow(r))void update(r,{status:next})}
 const exportBackup=async()=>{const data={version:3,exportedAt:now(),projects:await database.projects.toArray(),lifecycle:await database.lifecycle.toArray(),milestones:await database.milestones.toArray(),workItems:await database.workItems.toArray(),risks:await database.risks.toArray(),governance:await database.governance.toArray(),audit:await database.audit.toArray(),users:await database.users.toArray(),memberships:await database.memberships.toArray(),employees:await database.employees.toArray(),resourceAllocations:await database.resourceAllocations.toArray()};const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='projectflow-backup.json';a.click();URL.revokeObjectURL(url)}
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
 const importBackup=async(file:File)=>{try{const data=JSON.parse(await file.text());for(const key of ['projects','lifecycle','milestones','workItems','risks','governance','audit','users','memberships','employees','resourceAllocations'])if(Array.isArray(data[key]))await database.table(key).bulkPut(data[key]);await refresh();setError('Backup restored successfully.')}catch{setError('Invalid ProjectFlow backup file.')}}

 const prepareWorkItemImport=async(file:File)=>{try{setImportMessage('');const bytes=await file.arrayBuffer();const workbook=XLSX.read(bytes,{type:'array',cellDates:true});const sheet=workbook.Sheets[workbook.SheetNames[0]];if(!sheet)throw new Error('The workbook has no worksheet.');const source=XLSX.utils.sheet_to_json<Record<string,unknown>>(sheet,{defval:'',raw:true});const key=(v:string)=>v.toLowerCase().replace(/[^a-z0-9]/g,'');const aliases=(row:Record<string,unknown>,names:string[])=>{const found=Object.entries(row).find(([k])=>names.includes(key(k)));return found?.[1]??''};const dateValue=(v:unknown)=>{if(v instanceof Date&&!Number.isNaN(v.getTime()))return v.toISOString().slice(0,10);if(typeof v==='number'){const d=XLSX.SSF.parse_date_code(v);return d?new Date(Date.UTC(d.y,d.m-1,d.d)).toISOString().slice(0,10):''}const value=String(v??'').trim();if(!value)return '';const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toISOString().slice(0,10)};const mapped=source.map(row=>{const title=String(aliases(row,['title','name','workitem','summary','task','userstory'])).trim();if(!title)return null;const rawStatus=String(aliases(row,['status','state'])).trim().toLowerCase();const statusMap:Record<string,string>={'todo':'Not Started','to do':'Not Started','open':'Not Started','new':'Not Started','in progress':'In Progress','doing':'In Progress','blocked':'Blocked','on hold':'Blocked','review':'In Review','in review':'In Review','done':'Done','complete':'Done','completed':'Done','closed':'Done'};const rawPriority=String(aliases(row,['priority','severity'])).trim();const priorityMap:Record<string,string>={critical:'Critical',urgent:'Critical',high:'High',medium:'Medium',normal:'Medium',low:'Low'};const type=String(aliases(row,['type','workitemtype','itemtype','issuetype'])).trim()||'Task';return make(projectId,title,type,{status:statusMap[rawStatus]||'Not Started',owner:String(aliases(row,['owner','assignee','assignedto','responsible','resource'])).trim(),priority:priorityMap[rawPriority.toLowerCase()]||'Medium',dueDate:dateValue(aliases(row,['duedate','due','targetdate','finishdate'])),description:String(aliases(row,['description','details','acceptancecriteria','notes'])).trim(),estimate:aliases(row,['estimate','storypoints','effort','hours']),sprint:String(aliases(row,['sprint','iteration'])).trim(),parentTitle:String(aliases(row,['parent','epic','feature'])).trim(),source:'Excel import'})});const ready=mapped.filter((x):x is FlowRecord=>Boolean(x));if(!ready.length)throw new Error('No work items found. Include a Title, Name, Work Item, Summary or Task column.');setImportRows(ready);setImportFileName(file.name);setImportMessage(ready.length+' work items ready to import from the first worksheet.')}catch(e){setImportRows([]);setImportMessage(e instanceof Error?e.message:'Unable to read this workbook.')}}
 const commitWorkItemImport=async()=>{if(!updateMode||!canCreateRecords||!importRows.length)return;setBusy(true);try{const existing=await database.workItems.where('projectId').equals(projectId).toArray();const known=new Set(existing.map(x=>x.type.toLowerCase()+'|'+x.title.trim().toLowerCase()));const fresh=importRows.filter(x=>{const k=x.type.toLowerCase()+'|'+x.title.trim().toLowerCase();if(known.has(k))return false;known.add(k);return true});if(fresh.length)await database.workItems.bulkAdd(fresh);await database.audit.add(make(projectId,'Imported '+fresh.length+' work items from '+importFileName,'Audit'));setImportMessage('Imported '+fresh.length+' items. '+(importRows.length-fresh.length)+' duplicates skipped.');setImportRows([]);await refresh()}catch(e){setImportMessage(e instanceof Error?e.message:'Import failed.')}finally{setBusy(false)}}
 const downloadWorkItemTemplate=()=>{const sheet=XLSX.utils.json_to_sheet([{Title:'Confirm business requirements',Type:'Task',Status:'In Progress',Owner:'Delivery Lead',Priority:'High',DueDate:'2027-01-15',Description:'Capture and baseline business requirements',Estimate:5,Sprint:'Sprint 1',Parent:'Core Banking Upgrade'}]);const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,'Work Items');XLSX.writeFile(book,'ProjectFlow-work-items-template.xlsx')}
 const stats=useMemo(()=>({total:rows.length,done:rows.filter(x=>x.status==='Done').length,blocked:rows.filter(x=>x.status==='Blocked').length}),[rows])
 const workItems=portfolioData.workItems, milestones=portfolioData.milestones, risks=portfolioData.risks
 const workDone=workItems.filter(x=>x.status==='Done').length, workBlocked=workItems.filter(x=>x.status==='Blocked').length
 const today=new Date().toISOString().slice(0,10)
 const overdueWork=workItems.filter(x=>x.status!=='Done'&&String(x.dueDate||x.plannedEndDate||'')&&String(x.dueDate||x.plannedEndDate)<today)
 const openRisks=risks.filter(x=>x.status!=='Done'), criticalRisks=openRisks.filter(x=>Number(x.inherentScore??0)>=15)
 const statusClass=(v:string)=>({'Not Started':'not-started','In Progress':'in-progress','Blocked':'blocked','In Review':'in-review','Done':'done','Approved':'approved','Pending':'pending','Rejected':'rejected','On Hold':'on-hold','At Risk':'at-risk','Delayed':'delayed','On Track':'on-track'}[v]||'neutral')
 const projectStatusClass=(v?:string)=>({'Proposed':'proposed','Active':'active','On Hold':'on-hold','Completed':'completed'}[v||'']||'neutral')
 return <div className="phase-one-workspace">
  {active!=='Resource Management'&&<div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-dot"/> CONNECTED DELIVERY WORKSPACE</div><h1>{active}</h1><p className="page-subtitle">{titles[active]} · linked to your project record.</p></div></div>}
  <div className="portfolio-toolbar" style={['Administration','Resource Management'].includes(active)?{display:'none'}:undefined}><select aria-label="Select project" value={projectId} onChange={e=>{setProjectId(e.target.value);setUpdateMode(false)}}>{visibleProjects.map(p=><option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select><div className="toolbar-actions">{active!=='Reports & Analytics'&&active!=='Delivery Intelligence'&&<button type="button" className={updateMode?'secondary-button':'primary-button'} disabled={!updateMode&&!canUnlock} onClick={()=>setUpdateMode(value=>!value)}>{updateMode?'Done editing':'UPDATE'}</button>}{active==='Boards & Work Items'&&<div className="view-switch"><button className={viewMode==='board'?'selected':''} onClick={()=>setViewMode('board')} type="button">Board</button><button className={viewMode==='list'?'selected':''} onClick={()=>setViewMode('list')} type="button">List view</button></div>}{!['Reports & Analytics','Administration','Delivery Intelligence'].includes(active)&&<button className="secondary-button" type="button" onClick={exportCurrentExcel}>Export as Excel</button>}<span className="record-count">{stats.total} records · {stats.done} done · {stats.blocked} blocked</span></div></div>
  {!projectId && !['Administration','Resource Management'].includes(active)?<section className="module-empty"><h2>Create a project to begin</h2><p>All Phase-1 delivery records are linked to a project.</p><button className="primary-button" onClick={onProjects}>Open project register</button></section>:<>
   {active==='Administration'?<UserRoleManagement onDirectoryChanged={onDirectoryChanged}/>:null}
   {active==='Resource Management'?<EmployeeResourceManagement selectedUserId={selectedUserId}/>:null}
   {active==='Delivery Intelligence'?<div className="insight-layout"><div className="studio-grid insight-kpis">{[{label:'Work items completed',value:`${workDone} / ${workItems.length}`,note:`${workItems.length?Math.round(workDone/workItems.length*100):0}% complete`},{label:'Blocked work',value:workBlocked,note:'Requires intervention'},{label:'Overdue commitments',value:overdueWork.length,note:'Open items past planned finish / due date'},{label:'High exposure risks',value:criticalRisks.length,note:`${openRisks.length} open risks`},{label:'Milestones at risk',value:milestones.filter(x=>x.status==='Blocked'||(x.dueDate&&x.dueDate<today&&x.status!=='Done')).length,note:`${milestones.length} milestones tracked`}].map(x=><section className="studio-panel insight-kpi" key={x.label}><span className="panel-kicker">{x.label}</span><h2>{x.value}</h2><small>{x.note}</small></section>)}</div><div className="studio-grid insight-detail-grid"><section className="studio-panel"><span className="panel-kicker">DELIVERY EXCEPTIONS</span><h2>Needs intervention</h2>{[...overdueWork.slice(0,5),...workItems.filter(x=>x.status==='Blocked').slice(0,5)].length?[...overdueWork.slice(0,5),...workItems.filter(x=>x.status==='Blocked').slice(0,5)].map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{x.owner||'Unassigned'} · {String(x.dueDate||x.plannedEndDate||'No date')}</small></div>):<p className="page-subtitle">No overdue or blocked work items detected.</p>}</section><section className="studio-panel"><span className="panel-kicker">RISK EXPOSURE</span><h2>{openRisks.length} open risks</h2>{risks.slice(0,6).map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${Number(x.inherentScore??0)>=15?'blocked':'in-review'}`}>{String(x.inherentScore??'—')}/25</span><small>{x.owner||'Unassigned'} · {x.status}</small></div>)}{!risks.length&&<p className="page-subtitle">No risks have been recorded yet.</p>}</section></div></div>:null}
   {active==='Reports & Analytics'?<div className="reports-layout"><section className="studio-panel reports-hero"><div><span className="panel-kicker">PROJECT PERFORMANCE REPORT</span><h2>{project?.name}</h2><p>{project?.code} · {project?.methodology} · <span className={`status-pill ${projectStatusClass(project?.status)}`}>{project?.status}</span></p></div><button className="primary-button" onClick={exportReportsExcel}>Export as Excel</button></section><div className="studio-grid report-metrics">{[{label:'Work items',value:workItems.length},{label:'Completed',value:workDone},{label:'Milestones',value:milestones.length},{label:'Risks recorded',value:risks.length}].map(x=><section className="studio-panel" key={x.label}><span className="panel-kicker">{x.label}</span><h2>{x.value}</h2></section>)}</div><div className="studio-grid report-detail-grid"><section className="studio-panel"><span className="panel-kicker">WORK ITEM STATUS DISTRIBUTION</span><h2>Execution breakdown</h2>{statuses.map(s=>{const count=workItems.filter(x=>x.status===s).length;return <div className="report-bar-row" key={s}><span>{s}</span><div><i style={{width:`${workItems.length?count/workItems.length*100:0}%`}}/></div><strong>{count}</strong></div>})}</section><section className="studio-panel"><span className="panel-kicker">MILESTONE REGISTER</span><h2>Delivery commitments</h2>{milestones.length?milestones.map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{String(x.dueDate||x.plannedEndDate||'Date not set')}</small></div>):<p className="page-subtitle">No milestones recorded yet.</p>}</section><section className="studio-panel"><span className="panel-kicker">RISK PROFILE</span><h2>Risk register summary</h2>{risks.length?risks.map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${Number(x.inherentScore??0)>=15?'blocked':'in-review'}`}>{String(x.inherentScore??'—')}/25</span><small>{x.status} · {x.owner||'Unassigned'}</small></div>):<p className="page-subtitle">No risks recorded yet.</p>}</section><section className="studio-panel"><span className="panel-kicker">GOVERNANCE ACTIVITY</span><h2>Recent decisions & approvals</h2>{portfolioData.governance.slice(0,6).map(x=><div className="insight-row" key={x.id}><strong>{x.title}</strong><span className={`status-chip ${statusClass(x.status)}`}>{x.status}</span><small>{x.owner||'Unassigned'}</small></div>)}{!portfolioData.governance.length&&<p className="page-subtitle">No governance records yet.</p>}</section></div></div>:null}
   {active==='Administration'?<section className="studio-panel" style={{marginTop:16}}><h2>Workspace data protection</h2><p>Backups include projects, delivery records, audit history, application users, project assignments, employee profiles and resource allocations.</p><button className="primary-button" onClick={exportBackup}>Download JSON backup</button><label className="secondary-button" style={{marginLeft:8}}>Restore JSON backup<input type="file" accept="application/json" hidden onChange={e=>e.target.files?.[0]&&void importBackup(e.target.files[0])}/></label></section>:null}
   {!['Delivery Intelligence','Reports & Analytics','Administration','Resource Management'].includes(active)&&<section className="studio-panel" style={{marginTop:16}}><div className="studio-panel-heading"><div><span className="panel-kicker">{project?.methodology.toUpperCase()} · {project?.code}</span><h2>{active==='Lifecycle Management'?'Project stages':active==='Risk Management'?'Risk register':active==='Governance Centre'?'Decisions & approvals':active==='Timeline & Planning'?'Milestones & schedule':active==='Boards & Work Items'?'Delivery work items':active==='Resource Management'?'Resource management':titles[active]}</h2><p>{active==='Lifecycle Management'?'Stage gates are generated from the selected project methodology. Update status as delivery progresses.':active==='Boards & Work Items'?'Drag cards between workflow columns to update delivery status.':'Create and track records against this project.'}</p></div></div>

    {active==='Boards & Work Items'&&updateMode&&canCreateRecords?<div className="studio-panel" style={{marginBottom:16}}><div className="studio-panel-heading"><div><span className="panel-kicker">BULK ONBOARDING</span><h2>Import existing work items</h2><p>Bring your current Excel tracker into this project. The first worksheet is read; matching titles already in this project are skipped.</p></div><button type="button" className="secondary-button" onClick={downloadWorkItemTemplate}>Download Excel template</button></div><div className="form-grid" style={{alignItems:'end'}}><label className="field"><span>Select Excel workbook (.xlsx / .xls / .csv)</span><input type="file" accept=".xlsx,.xls,.csv" onChange={e=>{const file=e.target.files?.[0];if(file)void prepareWorkItemImport(file)}}/></label>{importRows.length>0&&<div className="field"><span>Import preview</span><strong>{importRows.length} rows · {importFileName}</strong></div>}{importRows.length>0&&<button type="button" className="primary-button" disabled={busy} onClick={()=>void commitWorkItemImport()}>{busy?'Importing…':'Import '+importRows.length+' work items'}</button>}</div>{importMessage&&<p className="page-subtitle" role="status">{importMessage}</p>}<p className="page-subtitle">Recognised columns: Title / Name / Task, Type, Status, Owner / Assignee, Priority, Due Date, Description, Estimate / Story Points, Sprint and Parent / Epic / Feature.</p></div>:null}
    {active==='Boards & Work Items'&&viewMode==='board'?<div className="studio-grid work-board" style={{gridTemplateColumns:'repeat(5,minmax(180px,1fr))',overflowX:'auto'}}>{statuses.map(s=><div key={s} onDragOver={e=>e.preventDefault()} onDrop={()=>{if(dragId)move(dragId,s);setDragId('')}} style={{minHeight:180,background:'var(--surface-soft)',borderRadius:12,padding:10}}><strong className={`status-chip ${statusClass(s)}`}>{s}</strong><small style={{display:'block',margin:'10px 0'}}>{rows.filter(r=>r.status===s).length} items</small>{rows.filter(r=>r.status===s).map(r=><article key={r.id} draggable={updateMode&&canEditRow(r)} onDragStart={()=>setDragId(r.id)} className="metric-card" style={{marginBottom:8,cursor:'grab'}}><strong>{r.title}</strong><p>{r.owner||'Unassigned'} · {r.priority}</p><small>Plan: {String(r.plannedStartDate||'—')} → {String(r.plannedEndDate||'—')}</small><small>Actual: {String(r.actualStartDate||'—')} → {String(r.actualEndDate||'—')}</small>{updateMode&&canEditRow(r)&&<button className="text-button" onClick={()=>beginEdit(r)}>Edit</button>}{updateMode&&canDeleteRecords&&canEditRow(r)&&<button className="text-button" onClick={()=>remove(r)}>Delete</button>}</article>)}</div>)}</div>:<div className="table-wrap"><table><thead><tr><th>ITEM</th><th>TYPE</th><th>STATUS</th><th>OWNER</th><th>PRIORITY</th>{active==='Risk Management'&&<th>5×5 SCORE</th>}<th>PLANNED START</th><th>PLANNED END</th><th>ACTUAL START</th><th>ACTUAL END</th><th>DUE</th><th/></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td><strong>{r.title}</strong><div className="project-code">{r.description}</div></td><td>{r.type}</td><td>{updateMode&&canEditRow(r)?<select className={`status-select status-${statusClass(r.status)}`} value={r.status} onChange={e=>void update(r,{status:e.target.value})}>{statuses.map(s=><option key={s}>{s}</option>)}</select>:<span className={`status-chip ${statusClass(r.status)}`}>{r.status}</span>}</td><td>{updateMode&&canEditRow(r)?<select aria-label={`Owner for ${r.title}`} value={projectResourceNames.includes(r.owner)?r.owner:''} onChange={e=>void update(r,{owner:e.target.value})}><option value=''>Unassigned</option>{projectResources.map(person=><option key={person.id} value={person.fullName}>{person.fullName}</option>)}</select>:r.owner||'Unassigned'}</td><td>{r.priority}</td>{active==='Risk Management'&&<td><strong>{String(r.inherentScore??'—')}/25</strong><div className='project-code'>Residual {String(r.residualScore??'—')}/25</div></td>}<td>{String(r.plannedStartDate||'—')}</td><td>{String(r.plannedEndDate||'—')}</td><td>{String(r.actualStartDate||'—')}</td><td>{String(r.actualEndDate||'—')}</td><td>{r.dueDate||'—'}</td><td>{updateMode&&canEditRow(r)&&<button className="text-button" onClick={()=>beginEdit(r)}>Edit</button>}{updateMode&&canDeleteRecords&&canEditRow(r)&&<button className="text-button" onClick={()=>remove(r)}>Delete</button>}</td></tr>)}</tbody></table>{rows.length===0&&<div className="panel-empty">No records yet. Add the first item below.</div>}</div>}
   {updateMode&&(editingRow?canEditRow(editingRow):canCreateRecords)&&<form id="record-editor" onSubmit={add} className="form-grid" style={{marginTop:18,alignItems:'end'}}><label className="field"><span>{active==='Lifecycle Management'?'Additional stage':active==='Risk Management'?'Risk title':active==='Governance Centre'?'Decision / approval':'Item title'}</span><input value={title} onChange={e=>setTitle(e.target.value)} required placeholder="Enter a clear title"/></label><label className="field"><span>Owner (project-mapped associates)</span><select value={owner} onChange={e=>setOwner(e.target.value)}><option value="">Unassigned</option>{projectResources.map(person=><option key={person.id} value={person.fullName}>{person.fullName}</option>)}</select></label><label className="field"><span>Planned start date</span><input type="date" value={plannedStartDate} onChange={e=>setPlannedStartDate(e.target.value)}/></label><label className="field"><span>Planned end date</span><input type="date" value={plannedEndDate} onChange={e=>setPlannedEndDate(e.target.value)}/></label><label className="field"><span>Actual start date</span><input type="date" value={actualStartDate} onChange={e=>setActualStartDate(e.target.value)}/></label><label className="field"><span>Actual end date</span><input type="date" value={actualEndDate} onChange={e=>setActualEndDate(e.target.value)}/></label><label className="field"><span>Due date (legacy target)</span><input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)}/></label><label className="field"><span>Priority</span><select value={priority} onChange={e=>setPriority(e.target.value)}>{['Critical','High','Medium','Low'].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Status</span><select className={`status-select status-${statusClass(status)}`} value={status} onChange={e=>setStatus(e.target.value)}>{statuses.map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Description</span><input value={description} onChange={e=>setDescription(e.target.value)} placeholder="Context / acceptance criteria"/></label>{active==='Risk Management'&&<><label className="field"><span>Likelihood (1–5)</span><select value={likelihood} onChange={e=>setLikelihood(Number(e.target.value))}>{[1,2,3,4,5].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Impact (1–5)</span><select value={impact} onChange={e=>setImpact(Number(e.target.value))}>{[1,2,3,4,5].map(x=><option key={x}>{x}</option>)}</select></label><label className="field"><span>Mitigation</span><input value={mitigation} onChange={e=>setMitigation(e.target.value)} placeholder="Planned response"/></label><div className="field"><span>Inherent score</span><strong>{likelihood*impact}/25 {likelihood*impact>=15?'· Escalation required':likelihood*impact>=8?'· Monitor':'· Low'}</strong></div></>}<button className="primary-button" type="submit" disabled={busy}>{busy?'Saving…':editingRow?'Save changes':'Add record'}</button>{editingRow&&<button className="secondary-button" type="button" onClick={()=>{setEditingRow(null);setTitle('');setOwner('');setDueDate('');setPlannedStartDate('');setPlannedEndDate('');setActualStartDate('');setActualEndDate('');setDescription('');setMitigation('')}}>Cancel edit</button>}</form>}
   {error&&<p role="status">{error}</p>}
   {active==='Risk Management'&&<p className="page-subtitle">5×5 inherent scoring, residual scoring baseline, mitigation capture and escalation flag (score ≥15).</p>}
   {active==='Timeline & Planning'&&<p className="page-subtitle">Milestones are stored with due dates. Use the due-date field to build the project schedule.</p>}
   {active==='Governance Centre'&&<p className="page-subtitle">Approval and decision records are stored against this project with status and ownership.</p>}
   </section>}
  </>}
 </div>
}
