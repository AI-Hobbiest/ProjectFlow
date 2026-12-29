import pptxgen from 'pptxgenjs'
import type { FlowRecord } from '../../domain/flowRecord'
import type { Project } from '../../domain/project'
import type { Employee, ResourceAllocation } from '../../domain/resource'
import type { ProjectAssignment, WorkspaceUser } from '../../domain/workspaceUser'
import type { Permission } from '../../domain/accessControl'

export interface ProjectPptReportInput {
  projects: Project[]
  workItems: FlowRecord[]
  milestones: FlowRecord[]
  risks: FlowRecord[]
  lifecycle: FlowRecord[]
  governance: FlowRecord[]
  audit: FlowRecord[]
  employees: Employee[]
  allocations: ResourceAllocation[]
  memberships: ProjectAssignment[]
  users: WorkspaceUser[]
  organizationName?: string
  organizationLogo?: string
  canRead: (projectId: string, permission: Permission) => boolean
}

const C = {
  teal: '0798BA', tealDark: '087F9C', ink: '17212B', body: '252B31',
  muted: '68737D', border: 'AEB5B9', grid: 'D7DBDE', header: 'E7E9EA',
  pale: 'F5F6F6', green: '00B85A', amber: 'F2B51D', red: 'E52323',
  grey: 'A8ADB0', white: 'FFFFFF', dark: '41474B',
}
const val = (value: unknown, fallback = 'Not Recorded') => {
  const text = String(value ?? '').trim()
  return text || fallback
}
const iso = (value: unknown) => {
  const text = String(value ?? '').trim()
  if (!text) return ''
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) return text.slice(0, 10)
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10)
}
const dateLabel = (value: unknown, fallback = '—') => {
  const date = iso(value)
  if (!date) return fallback
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: '2-digit', month: 'short' })
}
const short = (value: unknown, max = 90) => {
  const text = val(value, '—').replace(/\s+/g, ' ')
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}
const isDone = (status: unknown) => ['done', 'completed', 'closed', 'approved'].includes(String(status ?? '').toLowerCase())
const isOpen = (status: unknown) => !isDone(status) && !['cancelled', 'rejected', 'accepted'].includes(String(status ?? '').toLowerCase())

type Rag = 'GREEN' | 'AMBER' | 'RED' | 'NOT ASSESSED'
const ragColor = (rag: Rag) => rag === 'GREEN' ? C.green : rag === 'AMBER' ? C.amber : rag === 'RED' ? C.red : C.grey

function addText(slide: any, text: string, x: number, y: number, w: number, h: number, opts: Record<string, unknown> = {}) {
  slide.addText(text, {
    x, y, w, h, fontFace: 'Aptos', fontSize: 9, color: C.body,
    margin: 0.035, breakLine: false, valign: 'mid', fit: 'shrink',
    ...opts,
  })
}
function addRect(slide: any, pptx: any, x: number, y: number, w: number, h: number, fill: string, line = C.border, radius = false) {
  slide.addShape(radius ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
    x, y, w, h, rectRadius: 0.04,
    line: { color: line, width: 0.7 },
    fill: { color: fill },
  })
}
function addTitle(slide: any, title: string, subtitle: string, org: string, logo?: string) {
  addText(slide, title, 0.32, 0.22, 9.7, 0.48, { fontFace: 'Aptos Display', fontSize: 27, bold: true, color: C.teal, margin: 0 })
  if (subtitle) addText(slide, subtitle, 0.35, 0.77, 10.8, 0.2, { fontSize: 8.5, color: C.muted })
  addText(slide, org || 'PROJECTFLOW', 10.35, 0.25, 2.55, 0.24, { fontSize: 8, bold: true, color: C.ink, align: 'right' })
  if (logo && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(logo)) {
    try { slide.addImage({ data: logo, x: 12.95, y: 0.18, w: 0.28, h: 0.28 }) } catch { /* optional branding image */ }
  }
}
function addFooter(slide: any, project: Project, page: number, total: number) {
  addText(slide, 'PROJECTFLOW  ·  DELIVERY MANAGEMENT SYSTEM', 0.35, 7.22, 5.8, 0.12, { fontSize: 6.2, color: C.muted })
  addText(slide, val(project.code, 'PROJECT') + '  ·  ' + page + ' / ' + total, 10.7, 7.22, 2.3, 0.12, { fontSize: 6.2, color: C.muted, align: 'right' })
}
function addGridTable(slide: any, pptx: any, x: number, y: number, widths: number[], headers: string[], rows: string[][], rowH: number, fontSize = 8, maxRows?: number) {
  const headH = 0.34
  let cx = x
  headers.forEach((header, i) => {
    addRect(slide, pptx, cx, y, widths[i], headH, C.header)
    addText(slide, header, cx + 0.035, y + 0.035, widths[i] - 0.07, headH - 0.07, { fontSize: fontSize, bold: true, align: 'center', color: C.ink })
    cx += widths[i]
  })
  const visibleRows = maxRows ? rows.slice(0, maxRows) : rows
  visibleRows.forEach((row, ri) => {
    let xx = x
    row.forEach((cell, ci) => {
      addRect(slide, pptx, xx, y + headH + ri * rowH, widths[ci], rowH, C.white)
      addText(slide, String(cell ?? ''), xx + 0.045, y + headH + ri * rowH + 0.025, widths[ci] - 0.09, rowH - 0.05, {
        fontSize: fontSize, align: ci === 0 ? 'left' : 'center',
        valign: 'mid', color: C.body,
      })
      xx += widths[ci]
    })
  })
  return y + headH + visibleRows.length * rowH
}
function classifyRag(project: Project, work: FlowRecord[], milestones: FlowRecord[], risks: FlowRecord[], allocations: ResourceAllocation[]): { overall: Rag; dimensions: Array<[string, Rag, string]> } {
  const today = new Date().toISOString().slice(0, 10)
  const overdueWork = work.filter(item => isOpen(item.status) && iso(item.dueDate || item.plannedEndDate) && iso(item.dueDate || item.plannedEndDate) < today)
  const overdueMilestones = milestones.filter(item => isOpen(item.status) && iso(item.dueDate || item.plannedEndDate) && iso(item.dueDate || item.plannedEndDate) < today)
  const schedule: Rag = project.health === 'Delayed' || overdueWork.length + overdueMilestones.length >= 2 ? 'RED'
    : project.health === 'At Risk' || overdueWork.length + overdueMilestones.length > 0 ? 'AMBER'
    : project.health === 'Not Assessed' ? 'NOT ASSESSED' : 'GREEN'
  const byEmployee = new Map<string, number>()
  allocations.filter(item => item.status !== 'Completed').forEach(item => byEmployee.set(item.employeeId, (byEmployee.get(item.employeeId) || 0) + Number(item.allocationPercent || 0)))
  const peak = Math.max(0, ...byEmployee.values())
  const staffing: Rag = !byEmployee.size ? 'NOT ASSESSED' : peak > 100 ? 'RED' : peak >= 90 ? 'AMBER' : 'GREEN'
  const highRisk = risks.filter(item => isOpen(item.status) && (Number(item.inherentScore || 0) >= 15 || item.escalationRequired === true)).length
  const blocked = work.filter(item => String(item.status).toLowerCase() === 'blocked').length
  const quality: Rag = !work.length && !risks.length ? 'NOT ASSESSED' : highRisk ? 'RED' : blocked ? 'AMBER' : 'GREEN'
  const dimensions: Array<[string, Rag, string]> = [
    ['Scope', 'NOT ASSESSED', 'No scope health assessment recorded'],
    ['Schedule', schedule, overdueWork.length + overdueMilestones.length + ' overdue commitments'],
    ['Staffing', staffing, byEmployee.size ? 'Peak individual allocation ' + peak + '%' : 'No active allocations recorded'],
    ['Delivery Quality', quality, highRisk + ' high risks · ' + blocked + ' blocked work items'],
    ['Contract', 'NOT ASSESSED', 'No contract health record captured'],
    ['Stakeholder Management', 'NOT ASSESSED', 'No stakeholder health assessment captured'],
    ['Collections', 'NOT ASSESSED', 'Financial collection tracking is not configured'],
  ]
  const assessed = dimensions.map(x => x[1]).filter(x => x !== 'NOT ASSESSED')
  const overall: Rag = project.health === 'Delayed' || assessed.includes('RED') ? 'RED'
    : project.health === 'At Risk' || assessed.includes('AMBER') ? 'AMBER'
    : project.health === 'Not Assessed' || !assessed.length ? 'NOT ASSESSED' : 'GREEN'
  return { overall, dimensions }
}

export async function generateProjectPptReport(input: ProjectPptReportInput): Promise<number> {
  const reportProjects = input.projects.filter(item => Boolean(item?.id))
  if (!reportProjects.length) throw new Error('No authorised projects are available for this report.')
  const pptx: any = new pptxgen()
  pptx.layout = 'LAYOUT_WIDE'
  pptx.author = 'ProjectFlow'
  pptx.subject = 'Project management status and delivery report'
  pptx.title = 'ProjectFlow Management Report'
  pptx.company = input.organizationName || 'ProjectFlow'
  pptx.theme = { headFontFace: 'Aptos Display', bodyFontFace: 'Aptos' }
  const total = reportProjects.length
  const now = new Date()
  const today = now.toISOString().slice(0, 10)
  const lastWeek = new Date(now); lastWeek.setDate(lastWeek.getDate() - 7)
  const nextWeek = new Date(now); nextWeek.setDate(nextWeek.getDate() + 7)
  const lastWeekIso = lastWeek.toISOString().slice(0, 10)
  const nextWeekIso = nextWeek.toISOString().slice(0, 10)
  const org = input.organizationName || 'PROJECTFLOW'
  const scopeIds = new Set(reportProjects.map(item => item.id))



  // Opening slide — template-aligned portfolio Command Center.
  {
    const slide = pptx.addSlide()
    slide.background = { color: C.white }
    const summaries = reportProjects.map(project => {
      const can = (permission: Permission) => input.canRead(project.id, permission)
      const work = can('workItem.read') ? input.workItems.filter(item => item.projectId === project.id) : []
      const milestones = input.milestones.filter(item => item.projectId === project.id)
      const risks = can('risk.read') ? input.risks.filter(item => item.projectId === project.id) : []
      const allocations = can('resource.read') || can('project.manageMembers') ? input.allocations.filter(item => item.projectId === project.id) : []
      const health = classifyRag(project, work, milestones, risks, allocations).overall
      const managerAssignment = input.memberships.find(item => item.projectId === project.id && item.role === 'Project Manager' && item.active !== false)
      const manager = managerAssignment ? input.users.find(user => user.id === managerAssignment.userId)?.displayName : undefined
      const completed = work.filter(item => isDone(item.status)).length
      const active = work.filter(item => isOpen(item.status)).length
      const highRisk = risks.filter(item => isOpen(item.status) && (Number(item.inherentScore || 0) >= 15 || item.escalationRequired === true)).length
      const overdue = work.filter(item => isOpen(item.status) && iso(item.dueDate || item.plannedEndDate) && iso(item.dueDate || item.plannedEndDate) < today).length
      const recentDone = work.filter(item => isDone(item.status)).sort((a, b) => String(b.updatedAt || b.actualEndDate || '').localeCompare(String(a.updatedAt || a.actualEndDate || '')))[0]
      const nextDue = work.filter(item => isOpen(item.status)).sort((a, b) => iso(a.dueDate || a.plannedEndDate).localeCompare(iso(b.dueDate || b.plannedEndDate)))[0]
      const highlight = highRisk ? highRisk + ' high risks need management attention'
        : overdue ? overdue + ' overdue work items require recovery focus'
        : recentDone ? 'Delivered: ' + short(recentDone.title, 88)
        : nextDue ? 'Next focus: ' + short(nextDue.title, 88)
        : project.objective?.trim() ? short(project.objective, 108)
        : completed ? completed + ' work items completed; ' + active + ' remain active'
        : 'Delivery highlights not recorded'
      return { project, health, manager: manager || val(project.deliveryOwner, 'Not Assigned'), highlight }
    })
    const red = summaries.filter(item => item.health === 'RED').length
    const amber = summaries.filter(item => item.health === 'AMBER').length
    const green = summaries.filter(item => item.health === 'GREEN').length
    const unassessed = summaries.filter(item => item.health === 'NOT ASSESSED').length
    const portfolioRag: Rag = red ? 'RED' : amber ? 'AMBER' : unassessed === summaries.length ? 'NOT ASSESSED' : 'GREEN'

    // Match the supplied report: white canvas, teal heading, light-grey panels and clear tables.
    addTitle(slide, 'Portfolio Command Center', 'Executive portfolio snapshot · ' + dateLabel(today) + ' · ' + summaries.length + ' accessible projects', org, input.organizationLogo)
    addText(slide, 'Overall RAG', 10.75, 0.73, 1.2, 0.22, { bold: true, align: 'right', fontSize: 10, color: C.ink })
    slide.addShape(pptx.ShapeType.ellipse, { x: 12.15, y: 0.59, w: 0.36, h: 0.36, line: { color: ragColor(portfolioRag), transparency: 100 }, fill: { color: ragColor(portfolioRag) } })

    // Compact portfolio totals in a restrained grey summary band.
    addRect(slide, pptx, 0.32, 1.18, 12.68, 0.78, 'F3F4F4', 'C9CECE')
    const metrics = [
      { label: 'TOTAL PROJECTS', value: summaries.length, color: C.tealDark },
      { label: 'GREEN / ON TRACK', value: green, color: C.green },
      { label: 'AMBER / AT RISK', value: amber, color: C.amber },
      { label: 'RED / DELAYED', value: red, color: C.red },
      { label: 'NOT ASSESSED', value: unassessed, color: C.grey },
    ]
    metrics.forEach((metric, index) => {
      const x = 0.52 + index * 2.48
      if (index > 0) slide.addShape(pptx.ShapeType.line, { x: x - 0.13, y: 1.32, w: 0, h: 0.5, line: { color: 'C7CCCC', width: 0.7 } })
      addText(slide, String(metric.value), x, 1.27, 0.55, 0.39, { fontSize: 20, bold: true, color: metric.color, align: 'center' })
      addText(slide, metric.label, x + 0.58, 1.38, 1.7, 0.2, { fontSize: 7.1, bold: true, color: C.ink, valign: 'mid' })
    })

    addText(slide, 'PROJECT PORTFOLIO STATUS', 0.34, 2.18, 6.5, 0.25, { fontSize: 12, bold: true, color: C.ink })
    addText(slide, 'Select a project name to open its detailed report', 7.2, 2.2, 5.6, 0.18, { fontSize: 7.5, color: C.muted, align: 'right' })

    const x0 = 0.32, y0 = 2.52
    // Expanded executive register: same restrained grey/teal table treatment as the supplied template.
    const widths = [2.25, 1.08, 1.55, 2.1, 2.05, 3.65]
    const headers = ['Project / Status', 'Overall RAG', 'Project Manager', 'Schedule / Progress', 'Next Milestone', 'Executive Highlight']
    const headH = 0.4
    let hx = x0
    headers.forEach((header, index) => {
      addRect(slide, pptx, hx, y0, widths[index], headH, C.tealDark, 'AEB7B7')
      addText(slide, header, hx + 0.06, y0 + 0.07, widths[index] - 0.12, 0.24, { fontSize: 7.6, bold: true, color: C.white, align: index === 0 ? 'left' : 'center', valign: 'mid' })
      hx += widths[index]
    })
    const rowStart = y0 + headH
    const available = 3.72
    const rowH = Math.min(0.44, available / Math.max(1, summaries.length))
    const rowFont = Math.max(5.6, Math.min(7.8, rowH * 17))
    summaries.forEach((item, index) => {
      const y = rowStart + index * rowH
      const fill = index % 2 ? 'F1F2F2' : 'FAFAFA'
      const can = (permission: Permission) => input.canRead(item.project.id, permission)
      const work = can('workItem.read') ? input.workItems.filter(record => record.projectId === item.project.id) : []
      const completed = work.filter(record => isDone(record.status)).length
      const progress = work.length ? Math.round(completed / work.length * 100) : undefined
      const milestones = can('milestone.read') ? input.milestones.filter(record => record.projectId === item.project.id) : []
      const nextMilestone = milestones.filter(record => isOpen(record.status)).sort((a, b) => iso(a.dueDate).localeCompare(iso(b.dueDate)))[0]
      const milestoneText = nextMilestone
        ? short(nextMilestone.title, 34) + (iso(nextMilestone.dueDate) ? ' · ' + dateLabel(iso(nextMilestone.dueDate)) : '')
        : milestones.length ? 'No open milestone' : 'Not recorded'
      const scheduleText = (iso(item.project.startDate) ? dateLabel(iso(item.project.startDate)) : 'TBD') + ' – ' + (iso(item.project.targetDate) ? dateLabel(iso(item.project.targetDate)) : 'TBD') + (progress === undefined ? '' : ' · ' + progress + '% complete')
      const cells = [
        item.project.name + (item.project.code ? ' · ' + item.project.code : ''),
        item.health,
        item.manager,
        scheduleText,
        milestoneText,
        item.highlight,
      ]
      let x = x0
      widths.forEach((width, column) => {
        addRect(slide, pptx, x, y, width, rowH, fill, 'C4C9C9')
        if (column === 0) {
          const name = short(cells[column], 38)
          addText(slide, name, x + 0.08, y + 0.035, width - 0.16, Math.max(0.12, rowH * 0.48), { fontSize: rowFont, bold: true, color: C.tealDark, hyperlink: { slide: 2 + index * 5 }, underline: true, valign: 'mid' })
          addText(slide, item.project.status + ' · ' + item.project.priority, x + 0.08, y + rowH * 0.54, width - 0.16, Math.max(0.1, rowH * 0.34), { fontSize: Math.max(5.2, rowFont - 1.2), color: C.muted, valign: 'mid' })
        } else if (column === 1) {
          const dot = ragColor(item.health)
          slide.addShape(pptx.ShapeType.ellipse, { x: x + 0.08, y: y + (rowH - 0.12) / 2, w: 0.12, h: 0.12, line: { color: dot, transparency: 100 }, fill: { color: dot } })
          addText(slide, item.health, x + 0.25, y + 0.035, width - 0.3, rowH - 0.07, { fontSize: Math.max(5.3, rowFont - 0.6), bold: true, color: C.ink, valign: 'mid' })
        } else {
          addText(slide, short(cells[column], column === 2 ? 26 : column === 3 ? 48 : column === 4 ? 42 : 100), x + 0.08, y + 0.035, width - 0.16, rowH - 0.07, { fontSize: Math.max(5.2, rowFont - (column === 5 ? 0.2 : 0.5)), color: C.ink, valign: 'mid' })
        }
        x += width
      })
    })
    addText(slide, 'RAG is calculated from the project records available to the active user. Missing assessments are shown as Not Assessed.', 0.36, 6.82, 12.2, 0.18, { fontSize: 6.8, color: C.muted, italic: true })
    addText(slide, 'PROJECTFLOW · DELIVERY MANAGEMENT SYSTEM', 0.35, 7.22, 5.8, 0.12, { fontSize: 6.2, color: C.muted })
    addText(slide, 'PORTFOLIO COMMAND CENTER · 1 / ' + (1 + reportProjects.length * 5), 10.2, 7.22, 2.8, 0.12, { fontSize: 6.2, color: C.muted, align: 'right' })
  }

    for (let projectIndex = 0; projectIndex < reportProjects.length; projectIndex++) {
    const project = reportProjects[projectIndex]
    const can = (permission: Permission) => input.canRead(project.id, permission)
    const work = can('workItem.read') ? input.workItems.filter(item => item.projectId === project.id) : []
    const milestones = input.milestones.filter(item => item.projectId === project.id)
    const risks = can('risk.read') ? input.risks.filter(item => item.projectId === project.id) : []
    const governance = can('governance.read') ? input.governance.filter(item => item.projectId === project.id) : []
    const allocations = can('resource.read') || can('project.manageMembers') ? input.allocations.filter(item => item.projectId === project.id) : []
    const rag = classifyRag(project, work, milestones, risks, allocations)

    // 1 — Overall Summary
    {
      const slide = pptx.addSlide()
      slide.background = { color: C.white }
      addTitle(slide, 'Overall Summary', project.name + ' · ' + val(project.code) + ' · ' + dateLabel(today), org, input.organizationLogo)
      const overallColor = ragColor(rag.overall)
      addText(slide, 'Overall RAG', 10.95, 0.73, 1.15, 0.22, { bold: true, align: 'right', fontSize: 10 })
      slide.addShape(pptx.ShapeType.ellipse, { x: 12.22, y: 0.58, w: 0.38, h: 0.38, line: { color: overallColor, transparency: 100 }, fill: { color: overallColor } })
      addRect(slide, pptx, 0.32, 1.12, 7.55, 3.12, C.pale)
      addText(slide, 'Achievements of Last Week', 0.48, 1.26, 6.9, 0.25, { fontSize: 12, bold: true, color: C.ink })
      const achievements = work.filter(item => isDone(item.status) && iso(item.actualEndDate || item.updatedAt) >= lastWeekIso && iso(item.actualEndDate || item.updatedAt) <= today)
      const next = work.filter(item => isOpen(item.status) && ((iso(item.plannedStartDate) >= today && iso(item.plannedStartDate) <= nextWeekIso) || (iso(item.dueDate) >= today && iso(item.dueDate) <= nextWeekIso)))
      const achievementLines = achievements.length ? achievements.slice(0, 6).map(item => '• ' + short(item.title, 92)) : ['• No completed work items recorded in the last 7 days.']
      const nextLines = next.length ? next.slice(0, 5).map(item => '• ' + short(item.title, 92)) : ['• No upcoming work items recorded for the next 7 days.']
      addText(slide, achievementLines.join('\n'), 0.58, 1.62, 6.95, 1.05, { fontSize: 9.2, valign: 'top', breakLine: false })
      addText(slide, 'Next week plan', 0.48, 2.85, 6.9, 0.23, { fontSize: 12, bold: true, color: C.ink })
      addText(slide, nextLines.join('\n'), 0.58, 3.16, 6.95, 0.92, { fontSize: 9.2, valign: 'top', breakLine: false })
      addRect(slide, pptx, 8.05, 1.12, 4.95, 3.12, 'E6E8E8')
      addRect(slide, pptx, 8.05, 1.12, 4.95, 0.32, C.tealDark)
      addText(slide, 'Project Health', 8.18, 1.17, 4.65, 0.2, { bold: true, color: C.white, fontSize: 10 })
      rag.dimensions.forEach(([label, state, note], index) => {
        const y = 1.46 + index * 0.39
        addRect(slide, pptx, 8.05, y, 4.95, 0.38, index % 2 ? 'E0E3E3' : 'EAEBEB')
        addText(slide, label, 8.2, y + 0.04, 1.55, 0.25, { fontSize: 8.4, bold: true, align: 'center' })
        addRect(slide, pptx, 9.92, y + 0.07, 0.86, 0.23, C.dark, C.dark, true)
        slide.addShape(pptx.ShapeType.ellipse, { x: state === 'NOT ASSESSED' ? 10.0 : state === 'RED' ? 10.02 : 10.57, y: y + 0.105, w: 0.16, h: 0.16, line: { color: ragColor(state), transparency: 100 }, fill: { color: ragColor(state) } })
        addText(slide, note, 10.9, y + 0.035, 1.95, 0.27, { fontSize: 6.6, color: C.muted })
      })
      addText(slide, 'RAID  [R – Risk, A – Assumption, I – Issue, D – Dependency]', 0.32, 4.48, 8.5, 0.28, { fontSize: 12, bold: true, color: C.ink })
      const raid = [
        ...risks.map(item => ({ item, type: 'Risk' })),
        ...governance.filter(item => /assumption|issue|dependenc|raid/i.test(String(item.type || '') + ' ' + item.title)).map(item => ({ item, type: /dependenc/i.test(item.type + ' ' + item.title) ? 'Dependency' : /assumption/i.test(item.type + ' ' + item.title) ? 'Assumption' : 'Issue' })),
      ].slice(0, 4)
      const raidRows = raid.map(({ item, type }) => [item.id.slice(0, 6), type, short(item.title, 58), short(item.mitigation || item.description, 70), dateLabel(item.dueDate || item.updatedAt), val(item.owner, '—'), val(item.status), isOpen(item.status) ? (type === 'Risk' && Number(item.inherentScore || 0) >= 15 ? 'RED' : 'AMBER') : 'GREEN'])
      addGridTable(slide, pptx, 0.32, 4.82, [0.65, 0.8, 2.25, 3.1, 0.85, 0.85, 0.8, 0.7], ['ID', 'Type', 'Description', 'Mitigation / Next Steps', 'Date', 'Owner', 'Status', 'RAG'], raidRows.length ? raidRows : [['—', '—', 'No RAID records captured', '—', '—', '—', '—', '—']], 0.43, 7.1, 4)
      addFooter(slide, project, 2, 5)
    }

    // 2 — Internal Process and milestone status
    {
      const slide = pptx.addSlide()
      slide.background = { color: C.white }
      addTitle(slide, 'Internal Process', project.name + ' · Governance and milestone checkpoints', org, input.organizationLogo)
      const checkpoints = ['SOW', 'Architectural Review', 'LPO', 'Audit', 'PMR', 'CSS', 'PI', 'Weekly Status Report']
      const checkpointRows = checkpoints.map(name => {
        const match = governance.find(item => (String(item.type || '').toLowerCase().includes('process') || String(item.type || '').toLowerCase().includes('checkpoint')) && (item.title.toLowerCase().includes(name.toLowerCase()) || String(item.processArea || '').toLowerCase() === name.toLowerCase()))
          || governance.find(item => item.title.toLowerCase().includes(name.toLowerCase()))
        return [name, match ? val(match.status) : 'Not recorded', match ? short(match.description || match.remarks, 110) : '']
      })
      addGridTable(slide, pptx, 0.34, 1.22, [2.3, 4.85, 5.5], ['Process Area', 'Status', 'Remarks'], checkpointRows, 0.39, 8.1)
      addText(slide, 'Milestone Status', 0.43, 4.85, 4.0, 0.25, { fontSize: 11, bold: true, color: C.ink })
      const milestoneRows = milestones.map(item => [short(item.title, 56), val(item.status), short(item.description || item.remarks, 70)])
      addGridTable(slide, pptx, 0.34, 5.15, [4.0, 3.2, 5.45], ['Milestone', 'Status', 'Remarks'], milestoneRows.length ? milestoneRows : [['No milestones recorded', 'Not recorded', '']], 0.31, 7.4, 5)
      addFooter(slide, project, 3, 5)
    }

    // 3 — Project Plan and Key Asks
    {
      const slide = pptx.addSlide()
      slide.background = { color: C.white }
      addTitle(slide, 'Project Plan and Key Asks', project.name + ' · Planned delivery timeline and support requirements', org, input.organizationLogo)
      const planned = work.filter(item => iso(item.plannedStartDate) && iso(item.plannedEndDate || item.plannedStartDate))
      const timelineStart = new Date(today + 'T00:00:00Z')
      timelineStart.setUTCDate(timelineStart.getUTCDate() - timelineStart.getUTCDay() + 1)
      const weeks = Array.from({ length: 16 }, (_, index) => {
        const d = new Date(timelineStart); d.setUTCDate(d.getUTCDate() + index * 7)
        return d.toISOString().slice(0, 10)
      })
      const taskRows = planned.slice(0, 7).map(item => {
        const cells = weeks.map(week => {
          const weekEnd = new Date(week + 'T00:00:00Z'); weekEnd.setUTCDate(weekEnd.getUTCDate() + 6)
          const start = iso(item.plannedStartDate), end = iso(item.plannedEndDate || item.plannedStartDate)
          return start <= weekEnd.toISOString().slice(0, 10) && end >= week ? (isDone(item.status) ? 'D' : '■') : ''
        })
        return [short(item.title, 32), ...cells]
      })
      const widths = [2.5, ...weeks.map(() => 0.61)]
      const headers = ['Task', ...weeks.map(week => dateLabel(week))]
      const timelineRows = taskRows.length ? taskRows : [['No dated work items', ...weeks.map(() => '')]]
      const yEnd = addGridTable(slide, pptx, 0.35, 1.28, widths, headers, timelineRows, 0.42, 6.2, 7)
      taskRows.forEach((row, ri) => row.slice(1).forEach((cell, ci) => {
        if (cell) {
          const x = 0.35 + widths[0] + ci * 0.61
          const y = 1.28 + 0.34 + ri * 0.42
          const color = cell === 'D' ? C.green : '9CC7E8'
          addRect(slide, pptx, x + 0.05, y + 0.07, 0.51, 0.28, color, color)
        }
      }))
      addText(slide, 'Cross-utilization and dependency asks / Support required', 0.42, Math.max(4.65, yEnd + 0.32), 8.9, 0.25, { fontSize: 10.5, bold: true, color: C.ink })
      const asks = governance.filter(item => /dependenc|support|required|cross.?util|ask/i.test(String(item.type || '') + ' ' + item.title))
      const askRows = asks.map((item, index) => [String(index + 1), short(item.title, 80), short(item.description || item.mitigation, 90), val(item.owner)])
      addGridTable(slide, pptx, 0.35, Math.max(4.96, yEnd + 0.62), [0.6, 3.0, 6.7, 2.1], ['Sl No', 'Ask', 'Details / Next Steps', 'Support From'], askRows.length ? askRows : [['—', 'No support asks recorded', '', '']], 0.38, 7.5, 4)
      addFooter(slide, project, 4, 5)
    }

    // 4 — Resource Summary
    {
      const slide = pptx.addSlide()
      slide.background = { color: C.white }
      addTitle(slide, 'Resource Summary', project.name + ' · Resource allocation and skill coverage', org, input.organizationLogo)
      const resourceRows = allocations.map(allocation => {
        const employee = input.employees.find(item => item.id === allocation.employeeId)
        return [employee ? employee.fullName : 'Profile not linked', val(allocation.role), employee ? val(employee.skills, 'Not captured') : 'Not captured', String(allocation.allocationPercent) + '%', employee ? val((employee as unknown as Record<string, unknown>).grade || employee.designation, 'Not captured') : 'Not captured']
      })
      addGridTable(slide, pptx, 0.35, 1.25, [2.35, 2.55, 3.1, 2.0, 2.4], ['Resource Name', 'Role', 'Skill Area', '% of Utilization', 'Grade / Designation'], resourceRows.length ? resourceRows : [['No allocations recorded', '', '', '', '']], 0.43, 8, 10)
      addText(slide, 'Key Resource Supporting Additional Task', 0.42, 6.05, 6.0, 0.23, { fontSize: 10.5, bold: true, color: C.ink })
      const additional = input.allocations.filter(item => item.projectId !== project.id && scopeIds.has(item.projectId) && allocations.some(current => current.employeeId === item.employeeId))
      const additionalRows = additional.map(item => {
        const employee = input.employees.find(person => person.id === item.employeeId)
        const otherProject = input.projects.find(p => p.id === item.projectId)
        return [employee?.fullName || item.employeeId, (otherProject?.code || '') + ' ' + (otherProject?.name || ''), item.role + ' · ' + item.allocationPercent + '%']
      })
      addGridTable(slide, pptx, 0.35, 6.33, [2.35, 5.1, 4.95], ['Resource Name', 'Additional Project', 'Remarks'], additionalRows.length ? additionalRows : [['No additional assignments', '', '']], 0.31, 7.2, 2)
      addFooter(slide, project, 5, 5)
    }

    // 5 — Features delivered across value streams
    {
      const slide = pptx.addSlide()
      slide.background = { color: C.white }
      addTitle(slide, 'Features Delivered Across Value Streams', project.name + ' · Delivery outcomes for the reporting period', org, input.organizationLogo)
      const featureItems = work.filter(item => String(item.type || '').toLowerCase().includes('feature') || (item as unknown as Record<string, unknown>).isFeature === true)
      const tagged = featureItems.filter(item => String((item as unknown as Record<string, unknown>).valueStream || '').trim())
      const standard = ['Revenue Growth', 'Operational Efficiency', 'Compliance & Controls', 'Regulatory Readiness', 'Customer Experience']
      const discovered = [...new Set(tagged.map(item => String((item as unknown as Record<string, unknown>).valueStream).trim()))]
      const streams = discovered.length ? [...discovered.slice(0, 5)] : featureItems.length ? ['Unclassified'] : standard
      while (streams.length < 5) streams.push(standard[streams.length])
      const streamColors = ['079FC2', 'F28C18', '71358B', '0879C7', '50B848']
      const cardW = 2.45
      streams.slice(0, 5).forEach((stream, index) => {
        const x = 0.4 + index * 2.52
        const items = stream === 'Unclassified' ? featureItems.filter(item => !String((item as unknown as Record<string, unknown>).valueStream || '').trim()) : tagged.filter(item => String((item as unknown as Record<string, unknown>).valueStream || '').trim() === stream)
        addRect(slide, pptx, x, 1.55, cardW, 1.42, streamColors[index], streamColors[index])
        addText(slide, String(items.length), x + 0.12, 1.77, cardW - 0.24, 0.55, { fontSize: 27, bold: true, color: C.white, align: 'center' })
        addText(slide, stream, x + 0.12, 2.4, cardW - 0.24, 0.38, { fontSize: 9.5, bold: true, color: C.white, align: 'center' })
        addRect(slide, pptx, x, 3.0, cardW, 3.25, 'F4F5F5', 'E7E9EA')
        const bullets = items.length ? items.slice(0, 8).map(item => '• ' + short(item.title, 58)) : ['No tagged features recorded.']
        addText(slide, bullets.join('\n'), x + 0.13, 3.16, cardW - 0.26, 2.95, { fontSize: 8.2, valign: 'top', breakLine: false })
      })
      addFooter(slide, project, 6, 5)
    }
  }

  const safeScope = total === 1 ? reportProjects[0].code : 'Portfolio'
  const suffix = new Date().toISOString().slice(0, 10)
  await pptx.writeFile({ fileName: 'ProjectFlow-Management-Report-' + safeScope + '-' + suffix + '.pptx' })
  return total
}
