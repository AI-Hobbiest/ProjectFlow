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



  // Opening slide — modern executive portfolio Command Center.
  {
    const slide = pptx.addSlide()
    slide.background = { color: 'F3F6F8' }
    const navy = '102A43', navy2 = '173F5F', accent = '16A6B6', pale = 'E8F0F4'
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

    // Deep executive masthead.
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.333, h: 1.28, line: { color: navy, transparency: 100 }, fill: { color: navy } })
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 1.24, w: 13.333, h: 0.045, line: { color: accent, transparency: 100 }, fill: { color: accent } })
    addText(slide, 'PROJECTFLOW  /  EXECUTIVE PORTFOLIO', 0.48, 0.2, 5.8, 0.18, { fontSize: 7.5, bold: true, color: '8CD7DF', charSpacing: 1.2 })
    addText(slide, 'Command Center', 0.46, 0.43, 7.5, 0.48, { fontFace: 'Aptos Display', fontSize: 27, bold: true, color: C.white, margin: 0 })
    addText(slide, 'Portfolio health, delivery ownership and executive priorities', 0.5, 0.96, 7.6, 0.17, { fontSize: 8.4, color: 'D4E0E8' })
    addText(slide, dateLabel(today) + '  ·  ' + summaries.length + ' accessible projects', 9.35, 0.48, 3.45, 0.2, { fontSize: 8.4, color: 'D4E0E8', align: 'right' })
    addText(slide, 'PORTFOLIO RAG', 10.05, 0.82, 1.35, 0.18, { fontSize: 7.2, bold: true, color: 'AFC4D3', align: 'right' })
    slide.addShape(pptx.ShapeType.ellipse, { x: 11.55, y: 0.78, w: 0.2, h: 0.2, line: { color: ragColor(portfolioRag), transparency: 100 }, fill: { color: ragColor(portfolioRag) } })
    addText(slide, portfolioRag, 11.82, 0.81, 0.95, 0.16, { fontSize: 7.2, bold: true, color: C.white })

    // KPI tiles.
    const cards = [
      { label: 'TOTAL PROJECTS', value: String(summaries.length), color: accent },
      { label: 'ON TRACK', value: String(green), color: C.green },
      { label: 'AT RISK', value: String(amber), color: C.amber },
      { label: 'DELAYED', value: String(red), color: C.red },
      { label: 'NOT ASSESSED', value: String(unassessed), color: C.grey },
    ]
    cards.forEach((card, index) => {
      const x = 0.42 + index * 2.57
      addRect(slide, pptx, x, 1.58, 2.38, 0.9, C.white, 'E0E7EB', true)
      slide.addShape(pptx.ShapeType.rect, { x, y: 1.58, w: 0.055, h: 0.9, line: { color: card.color, transparency: 100 }, fill: { color: card.color } })
      addText(slide, card.value, x + 0.2, 1.69, 0.8, 0.43, { fontSize: 23, bold: true, color: navy, margin: 0 })
      addText(slide, card.label, x + 0.2, 2.18, 2.0, 0.13, { fontSize: 6.7, bold: true, color: C.muted, charSpacing: 0.5 })
    })

    // Portfolio health distribution bar and legend.
    addText(slide, 'PORTFOLIO HEALTH MIX', 0.48, 2.72, 2.6, 0.17, { fontSize: 7.2, bold: true, color: navy, charSpacing: 0.5 })
    const barX = 3.0, barY = 2.73, barW = 6.65, barH = 0.12
    const total = Math.max(1, summaries.length)
    let cursor = barX
    ;[{ count: green, color: C.green }, { count: amber, color: C.amber }, { count: red, color: C.red }, { count: unassessed, color: C.grey }].forEach(segment => {
      const width = barW * segment.count / total
      if (width > 0) {
        slide.addShape(pptx.ShapeType.rect, { x: cursor, y: barY, w: width, h: barH, line: { color: segment.color, transparency: 100 }, fill: { color: segment.color } })
        cursor += width
      }
    })
    addText(slide, 'GREEN  ' + green, 9.95, 2.68, 0.85, 0.2, { fontSize: 6.5, bold: true, color: C.green })
    addText(slide, 'AMBER  ' + amber, 10.83, 2.68, 0.85, 0.2, { fontSize: 6.5, bold: true, color: 'B67A00' })
    addText(slide, 'RED  ' + red, 11.72, 2.68, 0.55, 0.2, { fontSize: 6.5, bold: true, color: C.red })

    // Portfolio register: card-like rows with light dividers, not a spreadsheet grid.
    addText(slide, 'PROJECT PORTFOLIO', 0.48, 3.12, 3.0, 0.22, { fontSize: 10.5, bold: true, color: navy })
    addText(slide, 'Select a project name to jump to its detailed report', 7.25, 3.14, 5.55, 0.17, { fontSize: 7.2, color: C.muted, align: 'right' })
    const headerY = 3.48
    addText(slide, 'PROJECT', 0.58, headerY, 2.35, 0.16, { fontSize: 6.7, bold: true, color: C.muted, charSpacing: 0.6 })
    addText(slide, 'HEALTH', 3.22, headerY, 1.05, 0.16, { fontSize: 6.7, bold: true, color: C.muted, charSpacing: 0.6 })
    addText(slide, 'PROJECT MANAGER', 4.55, headerY, 2.15, 0.16, { fontSize: 6.7, bold: true, color: C.muted, charSpacing: 0.6 })
    addText(slide, 'EXECUTIVE HIGHLIGHT', 7.0, headerY, 5.65, 0.16, { fontSize: 6.7, bold: true, color: C.muted, charSpacing: 0.6 })
    const rowStart = 3.78, available = 3.05
    const rowH = Math.min(0.42, available / Math.max(1, summaries.length))
    const rowFont = Math.max(5.5, Math.min(8.0, rowH * 19))
    summaries.forEach((item, index) => {
      const y = rowStart + index * rowH
      if (index % 2 === 0) addRect(slide, pptx, 0.42, y, 12.48, rowH - 0.025, C.white, C.white, true)
      const name = item.project.name + (item.project.code ? '  ·  ' + item.project.code : '')
      addText(slide, short(name, 42), 0.62, y + 0.045, 2.42, rowH - 0.09, { fontSize: rowFont, bold: true, color: C.tealDark, hyperlink: { slide: 2 + index * 5 }, underline: true })
      const healthColor = ragColor(item.health)
      slide.addShape(pptx.ShapeType.ellipse, { x: 3.22, y: y + (rowH - 0.13) / 2, w: 0.13, h: 0.13, line: { color: healthColor, transparency: 100 }, fill: { color: healthColor } })
      addText(slide, item.health, 3.43, y + 0.045, 1.0, rowH - 0.09, { fontSize: rowFont - 0.4, bold: true, color: navy })
      addText(slide, short(item.manager, 30), 4.55, y + 0.045, 2.18, rowH - 0.09, { fontSize: rowFont - 0.3, color: C.body })
      addText(slide, short(item.highlight, 112), 7.0, y + 0.045, 5.65, rowH - 0.09, { fontSize: rowFont - 0.3, color: C.body })
      slide.addShape(pptx.ShapeType.line, { x: 0.62, y: y + rowH - 0.015, w: 12.0, h: 0, line: { color: 'E3E9ED', width: 0.45 } })
    })
    addText(slide, 'PROJECTFLOW  ·  DELIVERY MANAGEMENT SYSTEM', 0.45, 7.22, 5.8, 0.12, { fontSize: 6.2, color: C.muted })
    addText(slide, 'COMMAND CENTER  ·  1 / ' + (1 + reportProjects.length * 5), 10.2, 7.22, 2.8, 0.12, { fontSize: 6.2, color: C.muted, align: 'right' })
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
