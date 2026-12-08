import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-server'
import { canAccessDashboard } from '@/lib/auth'
import { db, cached } from '@/lib/db'
import { roundMeters, roundMoney } from '@/lib/api-helpers'

// v133: ملخصات لوحة التحكم — كل ما لم يكن يظهر في اللوحة من الأقسام الأخرى
// (خطوط الحفر، الماكينات، التزام التقارير، الوتيرة، السلامة، الصيانة، مستحقات
// المقاولين، ربحية المشاريع، المشتريات، المهام، الإجازات، التشطيبات) مع شريط
// «يحتاج قرارك الآن» وملخص الأسبوع.
// قراءة فقط: لا يكتب ولا يعدّل أي سجل. كل استعلام مستقل ومحمي — فشل جزء
// لا يُسقط البقية (يرجع قيمة فارغة لذلك الجزء فقط).
// نفس قيود اللوحة: مدير النظام والإدارة العليا فقط.

const DAY = 24 * 60 * 60 * 1000

function utcToday(): Date {
  const n = new Date()
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()))
}
const dayKey = (d: Date | string) => new Date(d).toISOString().slice(0, 10)
// التقارير «المسلّمة» = المرسلة أو المعتمدة (المسودة لم تُسلَّم بعد، والمرفوضة لا تُحسب)
const DELIVERED = ['submitted', 'approved']
const SAFETY_CHECKS = [
  'ppeAvailable', 'helmetCheck', 'bootsCheck', 'glovesCheck', 'glassesCheck', 'workAreaCheck',
  'barriersCheck', 'shaftCheck', 'ventilationCheck', 'electricalCheck', 'craneCheck',
  'hydraulicCheck', 'fireExtinguishers', 'workPermit', 'toolboxTalk',
] as const

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req)
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canAccessDashboard(user)) {
      return NextResponse.json({ error: 'forbidden', message: 'لوحة التحكم متاحة فقط لمدير النظام والإدارة العليا' }, { status: 403 })
    }
    // بيانات تجميعية واحدة لكل من يرى اللوحة — ذاكرة خادم قصيرة (15 ثانية)
    const payload = await cached('dashboard-insights:v1', 15_000, buildInsights)
    return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error: any) {
    console.error('[Dashboard insights] Fatal error:', error)
    return NextResponse.json({ error: 'insights_error', message: 'تعذر تحميل ملخصات اللوحة' }, { status: 500 })
  }
}

async function buildInsights() {
  const today = utcToday()
  const tomorrow = new Date(today.getTime() + DAY)
  const weekStart = new Date(today.getTime() - 6 * DAY)        // آخر 7 أيام شاملة اليوم
  const prevWeekStart = new Date(today.getTime() - 13 * DAY)   // الأيام 7 السابقة لها
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
  const in7Days = new Date(today.getTime() + 8 * DAY)
  const now = new Date()

  const settled = await Promise.allSettled([
    /* 0 */ db.driveLine.findMany({
      select: {
        id: true, lineNumber: true, totalLength: true, completedLength: true, progress: true, status: true,
        plannedStartDate: true, drillingStartDate: true, contractorName: true,
        project: { select: { name: true, status: true } },
      },
    }),
    /* 1 */ db.machinePlan.findMany({
      select: {
        id: true, machineName: true, machineColor: true, projectName: true, location: true,
        activityType: true, activityName: true, startDate: true, endDate: true, statusOverride: true, sortIndex: true,
      },
      orderBy: [{ sortIndex: 'asc' }, { startDate: 'asc' }],
    }),
    /* 2 */ db.dailyReport.findMany({
      where: { reportDate: { gte: prevWeekStart, lt: tomorrow } },
      select: { reportDate: true, dailyMeters: true, status: true, driveLineId: true },
    }),
    /* 3 */ db.safetyReport.findMany({
      where: { reportDate: { gte: prevWeekStart, lt: tomorrow } },
      select: {
        reportDate: true, incidentType: true,
        ppeAvailable: true, helmetCheck: true, bootsCheck: true, glovesCheck: true, glassesCheck: true,
        workAreaCheck: true, barriersCheck: true, shaftCheck: true, ventilationCheck: true, electricalCheck: true,
        craneCheck: true, hydraulicCheck: true, fireExtinguishers: true, workPermit: true, toolboxTalk: true,
      },
    }),
    /* 4 */ db.safetyReport.findFirst({
      where: { AND: [{ incidentType: { not: null } }, { incidentType: { not: 'none' } }, { incidentType: { not: '' } }] },
      orderBy: { reportDate: 'desc' },
      select: { reportDate: true, incidentType: true, project: { select: { name: true } } },
    }),
    /* 5 */ db.equipmentMaintenance.findMany({
      take: 4,
      orderBy: { date: 'desc' },
      select: { id: true, date: true, type: true, description: true, cost: true, equipment: { select: { name: true, number: true } } },
    }),
    /* 6 */ db.equipmentMaintenance.aggregate({
      where: { date: { gte: monthStart, lt: tomorrow } },
      _sum: { cost: true },
      _count: { _all: true },
    }),
    /* 7 */ db.contractorInvoice.findMany({
      where: { status: { in: ['pending_financial', 'pending_final', 'approved', 'partially_paid', 'paid'] } },
      select: { status: true, netAmount: true, contractorName: true, payments: { select: { amount: true } } },
    }),
    /* 8 */ db.dailyReport.groupBy({ by: ['projectId'], where: { status: 'approved' }, _sum: { dailyRevenue: true, dailyMeters: true } }),
    /* 9 */ db.cost.groupBy({ by: ['projectId'], _sum: { amount: true } }),
    /* 10 */ db.project.findMany({ select: { id: true, name: true, status: true } }),
    /* 11 */ db.purchase.findMany({
      where: { OR: [{ status: 'submitted' }, { submittedAt: { gte: monthStart } }, { createdAt: { gte: monthStart } }] },
      select: { status: true, amount: true, submittedAt: true, createdAt: true },
    }),
    /* 12 */ db.task.findMany({
      where: { status: { notIn: ['closed', 'cancelled'] } },
      select: { status: true, dueDate: true, assignee: { select: { name: true } } },
    }),
    /* 13 */ db.leaveRequest.findMany({
      where: {
        OR: [
          { status: 'pending' },
          { status: 'approved', endDate: { gte: today }, startDate: { lt: in7Days } },
        ],
      },
      select: { status: true, type: true, startDate: true, endDate: true, days: true, employee: { select: { name: true } } },
      orderBy: { startDate: 'asc' },
    }),
    /* 14 */ db.finishing.findMany({ select: { status: true, driveLineId: true, lineHandover: true } }),
    /* 15 */ db.dailyReport.count({ where: { status: 'submitted' } }),
    /* 16 */ db.cost.findMany({ where: { date: { gte: prevWeekStart, lt: tomorrow } }, select: { date: true, amount: true } }),
  ])

  function pick<T>(i: number, fallback: T): T {
    const r = settled[i]
    if (r.status === 'fulfilled') return r.value as T
    console.error('[Dashboard insights] part ' + i + ' failed:', (r as PromiseRejectedResult).reason?.message)
    return fallback
  }

  const lines = pick<any[]>(0, [])
  const plans = pick<any[]>(1, [])
  const reports14 = pick<any[]>(2, [])
  const safety14 = pick<any[]>(3, [])
  const lastIncident = pick<any>(4, null)
  const maintRecent = pick<any[]>(5, [])
  const maintMonth = pick<any>(6, { _sum: { cost: 0 }, _count: { _all: 0 } })
  const invoices = pick<any[]>(7, [])
  const revByProject = pick<any[]>(8, [])
  const costByProject = pick<any[]>(9, [])
  const projects = pick<any[]>(10, [])
  const purchases = pick<any[]>(11, [])
  const tasks = pick<any[]>(12, [])
  const leaves = pick<any[]>(13, [])
  const finishings = pick<any[]>(14, [])
  const pendingReports = pick<number>(15, 0)
  const costs14 = pick<any[]>(16, [])

  const todayKey = dayKey(today)
  const inWeek = (d: Date | string) => new Date(d) >= weekStart
  const inPrevWeek = (d: Date | string) => new Date(d) >= prevWeekStart && new Date(d) < weekStart

  // ── 1) خطوط الحفر ──
  const lineCounts = { total: lines.length, not_started: 0, in_progress: 0, completed: 0, suspended: 0 }
  let totalLen = 0, doneLen = 0
  for (const l of lines) {
    if (l.status in lineCounts) (lineCounts as any)[l.status]++
    totalLen += l.totalLength || 0
    doneLen += Math.min(l.completedLength || 0, l.totalLength || 0)
  }
  // وتيرة كل خط: متوسط أمتاره في أيام عمله خلال آخر 14 يوماً
  const perLine = new Map<string, { meters: number; days: Set<string> }>()
  for (const r of reports14) {
    if (!r.driveLineId || !DELIVERED.includes(r.status) || !(r.dailyMeters > 0)) continue
    if (!perLine.has(r.driveLineId)) perLine.set(r.driveLineId, { meters: 0, days: new Set() })
    const p = perLine.get(r.driveLineId)!
    p.meters += r.dailyMeters
    p.days.add(dayKey(r.reportDate))
  }
  const activeLines = lines
    .filter((l) => l.status === 'in_progress')
    .map((l) => {
      const remaining = Math.max(0, (l.totalLength || 0) - (l.completedLength || 0))
      const p = perLine.get(l.id)
      const rate = p && p.days.size > 0 ? p.meters / p.days.size : 0
      // تقدير تقويمي: أيام العمل المتبقية × 7/6 (يوم راحة أسبوعي)
      const eta = rate > 0 && remaining > 0 ? new Date(today.getTime() + Math.ceil((remaining / rate) * 7 / 6) * DAY).toISOString() : null
      return {
        id: l.id, lineNumber: l.lineNumber, project: l.project?.name || '',
        totalLength: roundMeters(l.totalLength || 0), completedLength: roundMeters(l.completedLength || 0),
        progress: Math.round(Math.min(100, l.totalLength > 0 ? ((l.completedLength || 0) / l.totalLength) * 100 : (l.progress || 0))),
        rate: roundMeters(rate), eta,
      }
    })
    .sort((a, b) => b.progress - a.progress)
  const lateLines = lines
    .filter((l) => l.status === 'not_started' && l.plannedStartDate && new Date(l.plannedStartDate) < today)
    .map((l) => ({ id: l.id, lineNumber: l.lineNumber, project: l.project?.name || '', plannedStartDate: l.plannedStartDate, daysLate: Math.floor((today.getTime() - new Date(l.plannedStartDate).getTime()) / DAY) }))
    .sort((a, b) => b.daysLate - a.daysLate)

  // ── 2) الماكينات الآن ──
  const byMachine = new Map<string, any[]>()
  for (const p of plans) {
    const k = (p.machineName || '').trim() || '—'
    if (!byMachine.has(k)) byMachine.set(k, [])
    byMachine.get(k)!.push(p)
  }
  const machines = Array.from(byMachine.entries()).map(([name, list]) => {
    const current = list.find((p) => new Date(p.startDate) <= now && new Date(p.endDate) >= today) || null
    const next = list
      .filter((p) => new Date(p.startDate) > now && p !== current)
      .sort((a, b) => +new Date(a.startDate) - +new Date(b.startDate))[0] || null
    const view = (p: any) => p && ({
      project: p.projectName, location: p.location, activityType: p.activityType, activityName: p.activityName,
      startDate: p.startDate, endDate: p.endDate, stopped: p.statusOverride === 'stopped',
    })
    return { name, color: list[0]?.machineColor || null, current: view(current), next: view(next) }
  })

  // ── 3) التزام التقارير اليوم (للخطوط الجارية فقط) ──
  const todayByLine = new Map<string, string>()
  for (const r of reports14) {
    if (!r.driveLineId || dayKey(r.reportDate) !== todayKey) continue
    const prev = todayByLine.get(r.driveLineId)
    // الأفضل يغلب: معتمد > مرسل > مسودة > مرفوض
    const rank = (s?: string) => (s === 'approved' ? 3 : s === 'submitted' ? 2 : s === 'draft' ? 1 : 0)
    if (!prev || rank(r.status) > rank(prev)) todayByLine.set(r.driveLineId, r.status)
  }
  const runningLines = lines.filter((l) => l.status === 'in_progress')
  const compliance = {
    expected: runningLines.length,
    delivered: runningLines.filter((l) => DELIVERED.includes(todayByLine.get(l.id) || '')).length,
    drafting: runningLines.filter((l) => todayByLine.get(l.id) === 'draft').length,
    missing: runningLines
      .filter((l) => !DELIVERED.includes(todayByLine.get(l.id) || ''))
      .map((l) => ({ id: l.id, lineNumber: l.lineNumber, project: l.project?.name || '', draft: todayByLine.get(l.id) === 'draft' })),
  }

  // ── 4) الوتيرة وملخص الأسبوع ──
  let weekMeters = 0, prevMeters = 0, weekReports = 0, prevReports = 0
  const weekDays = new Set<string>()
  for (const r of reports14) {
    if (!DELIVERED.includes(r.status)) continue
    if (inWeek(r.reportDate)) { weekMeters += r.dailyMeters || 0; weekReports++; if (r.dailyMeters > 0) weekDays.add(dayKey(r.reportDate)) }
    else if (inPrevWeek(r.reportDate)) { prevMeters += r.dailyMeters || 0; prevReports++ }
  }
  let weekCosts = 0, prevCosts = 0
  for (const c of costs14) {
    if (inWeek(c.date)) weekCosts += c.amount || 0
    else if (inPrevWeek(c.date)) prevCosts += c.amount || 0
  }
  const isIncident = (s: any) => !!s.incidentType && s.incidentType !== 'none'
  const weekIncidents = safety14.filter((s) => inWeek(s.reportDate) && isIncident(s)).length
  const prevIncidents = safety14.filter((s) => inPrevWeek(s.reportDate) && isIncident(s)).length
  const week = {
    meters: { now: roundMeters(weekMeters), prev: roundMeters(prevMeters) },
    costs: { now: roundMoney(weekCosts), prev: roundMoney(prevCosts) },
    reports: { now: weekReports, prev: prevReports },
    incidents: { now: weekIncidents, prev: prevIncidents },
    avgPerWorkDay: roundMeters(weekDays.size > 0 ? weekMeters / weekDays.size : 0),
  }

  // ── 5) السلامة ──
  const weekSafety = safety14.filter((s) => inWeek(s.reportDate))
  const missCount: Record<string, number> = {}
  let okChecks = 0
  for (const s of weekSafety) {
    for (const k of SAFETY_CHECKS) {
      if (s[k]) okChecks++
      else missCount[k] = (missCount[k] || 0) + 1
    }
  }
  const topMissing = Object.entries(missCount).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([key, count]) => ({ key, count }))
  const safety = {
    daysSinceIncident: lastIncident ? Math.max(0, Math.floor((today.getTime() - new Date(lastIncident.reportDate).getTime()) / DAY)) : null,
    lastIncident: lastIncident ? { date: lastIncident.reportDate, type: lastIncident.incidentType, project: lastIncident.project?.name || '' } : null,
    weekReports: weekSafety.length,
    completion: weekSafety.length > 0 ? Math.round((okChecks / (weekSafety.length * SAFETY_CHECKS.length)) * 100) : null,
    topMissing,
  }

  // ── 6) الصيانة ──
  const maintenance = {
    monthCost: roundMoney(maintMonth?._sum?.cost || 0),
    monthCount: maintMonth?._count?._all || 0,
    recent: maintRecent.map((m) => ({ id: m.id, date: m.date, type: m.type, description: m.description, cost: roundMoney(m.cost || 0), equipment: m.equipment ? (m.equipment.name + (m.equipment.number ? ' · ' + m.equipment.number : '')) : '' })),
  }

  // ── 7) مستحقات المقاولين ──
  const dues = { pendingFinancial: { count: 0, amount: 0 }, pendingFinal: { count: 0, amount: 0 }, payable: { count: 0, amount: 0 }, paidTotal: 0, approvedTotal: 0 }
  for (const inv of invoices) {
    const paid = (inv.payments || []).reduce((s: number, p: any) => s + (p.amount || 0), 0)
    const net = inv.netAmount || 0
    if (inv.status === 'pending_financial') { dues.pendingFinancial.count++; dues.pendingFinancial.amount += net }
    else if (inv.status === 'pending_final') { dues.pendingFinal.count++; dues.pendingFinal.amount += net }
    else {
      dues.approvedTotal += net
      dues.paidTotal += inv.status === 'paid' ? Math.max(paid, net) : paid
      if (inv.status === 'approved' || inv.status === 'partially_paid') { dues.payable.count++; dues.payable.amount += Math.max(0, net - paid) }
    }
  }
  dues.pendingFinancial.amount = roundMoney(dues.pendingFinancial.amount)
  dues.pendingFinal.amount = roundMoney(dues.pendingFinal.amount)
  dues.payable.amount = roundMoney(dues.payable.amount)
  dues.paidTotal = roundMoney(dues.paidTotal)
  dues.approvedTotal = roundMoney(dues.approvedTotal)

  // ── 8) ربحية المشاريع ──
  const revMap = new Map(revByProject.map((r) => [r.projectId, r._sum?.dailyRevenue || 0]))
  const costMap = new Map(costByProject.filter((c) => c.projectId).map((c) => [c.projectId, c._sum?.amount || 0]))
  const profitability = projects
    .map((p) => {
      const revenue = revMap.get(p.id) || 0
      const cost = costMap.get(p.id) || 0
      return { id: p.id, name: p.name, status: p.status, revenue: roundMoney(revenue), cost: roundMoney(cost), profit: roundMoney(revenue - cost), margin: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null }
    })
    .filter((p) => p.revenue > 0 || p.cost > 0)
    .sort((a, b) => b.profit - a.profit)

  // ── 9) المشتريات ──
  const inMonth = (d: any) => d && new Date(d) >= monthStart
  const purchasesSummary = {
    pending: { count: 0, amount: 0 },
    approvedMonth: { count: 0, amount: 0 },
    submittedMonth: { count: 0, amount: 0 },
  }
  for (const p of purchases) {
    if (p.status === 'submitted') { purchasesSummary.pending.count++; purchasesSummary.pending.amount += p.amount || 0 }
    if (p.status !== 'draft' && inMonth(p.submittedAt || p.createdAt)) {
      purchasesSummary.submittedMonth.count++; purchasesSummary.submittedMonth.amount += p.amount || 0
      if (p.status === 'approved') { purchasesSummary.approvedMonth.count++; purchasesSummary.approvedMonth.amount += p.amount || 0 }
    }
  }
  for (const k of ['pending', 'approvedMonth', 'submittedMonth'] as const) purchasesSummary[k].amount = roundMoney(purchasesSummary[k].amount)

  // ── 10) المهام ──
  const assigneeOpen: Record<string, number> = {}
  let overdue = 0, dueToday = 0, readyReview = 0, waiting = 0
  for (const t of tasks) {
    const due = new Date(t.dueDate)
    if (t.status === 'ready_review') readyReview++
    else if (due < now) overdue++
    else if (due < tomorrow) dueToday++
    if (t.status === 'waiting') waiting++
    const name = t.assignee?.name || '—'
    assigneeOpen[name] = (assigneeOpen[name] || 0) + 1
  }
  const topAssignees = Object.entries(assigneeOpen).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => ({ name, count }))
  const tasksSummary = { open: tasks.length, overdue, dueToday, readyReview, waiting, topAssignees }

  // ── 11) الإجازات ──
  const leaveView = (l: any) => ({ name: l.employee?.name || '—', type: l.type, startDate: l.startDate, endDate: l.endDate, days: l.days })
  const leaveSummary = {
    onLeaveToday: leaves.filter((l) => l.status === 'approved' && new Date(l.startDate) < tomorrow && new Date(l.endDate) >= today).map(leaveView),
    startingSoon: leaves.filter((l) => l.status === 'approved' && new Date(l.startDate) >= tomorrow).map(leaveView),
    pending: leaves.filter((l) => l.status === 'pending').length,
  }

  // ── 12) التشطيبات والتسليم ──
  const handedOver = new Set(finishings.filter((f) => f.status === 'approved' && f.lineHandover && f.driveLineId).map((f) => f.driveLineId))
  const awaitingHandover = lines
    .filter((l) => l.status === 'completed' && !handedOver.has(l.id))
    .map((l) => ({ id: l.id, lineNumber: l.lineNumber, project: l.project?.name || '' }))
  const finishingSummary = {
    submitted: finishings.filter((f) => f.status === 'submitted').length,
    approved: finishings.filter((f) => f.status === 'approved').length,
    awaitingHandover,
  }

  // ── 13) يحتاج قرارك الآن ──
  const decisions = [
    { key: 'reports', count: pendingReports, page: 'dashboard', anchor: 'pending-reports' },
    { key: 'purchases', count: purchasesSummary.pending.count, page: 'dashboard', anchor: 'purchase-review' },
    { key: 'contractorInvoices', count: dues.pendingFinancial.count + dues.pendingFinal.count, page: 'costs' },
    { key: 'tasksReview', count: readyReview, page: 'tasks' },
    { key: 'finishings', count: finishingSummary.submitted, page: 'finishings' },
    { key: 'leave', count: leaveSummary.pending, page: 'profile' },
  ]

  return {
    generatedAt: new Date().toISOString(),
    decisions,
    week,
    lines: {
      counts: lineCounts,
      totalLength: roundMeters(totalLen),
      completedLength: roundMeters(doneLen),
      active: activeLines.slice(0, 8),
      late: lateLines.slice(0, 4),
    },
    compliance: { ...compliance, missing: compliance.missing.slice(0, 8) },
    machines,
    safety,
    maintenance,
    dues,
    profitability: profitability.slice(0, 6),
    purchases: purchasesSummary,
    tasks: tasksSummary,
    leave: { ...leaveSummary, onLeaveToday: leaveSummary.onLeaveToday.slice(0, 6), startingSoon: leaveSummary.startingSoon.slice(0, 4) },
    finishings: { ...finishingSummary, awaitingHandover: finishingSummary.awaitingHandover.slice(0, 6), awaitingCount: finishingSummary.awaitingHandover.length },
  }
}
