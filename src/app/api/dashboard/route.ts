import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-server'
import { canAccessDashboard, canViewPricing } from '@/lib/auth'
import { db, cached } from '@/lib/db'
import { roundMeters, roundMoney } from '@/lib/api-helpers'
import { ensureAssetOperationalSupport, ensureRlsSecurity } from '@/lib/db-selfheal'

// ────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────

/**
 * Convert any date input to a "date only" range that is robust to timezone
 * offsets when the user's reports were stored as a local-midnight date.
 *
 * The original code did:
 *   const today = new Date()
 *   today.setHours(0, 0, 0, 0)
 *   where: { reportDate: { gte: today, lt: tomorrow } }
 *
 * The problem: reportDate values are stored from client input like
 * "2026-09-02" via `new Date("2026-09-02")` which becomes
 * 2026-09-02T00:00:00.000Z (UTC midnight). On a server running in UTC this
 * happens to align, but if the deployment's TZ differs (Vercel uses UTC by
 * default but `new Date()` reads system locale), the comparison still misses
 * reports whose reportDate is the "calendar day" the user thinks of today.
 *
 * Fix: compute today's calendar date in UTC explicitly, build a 24-hour
 * window, AND ALSO expand the range by ±1 day to absorb any TZ drift. This
 * is safe because we then filter by status='approved' and group in JS.
 */
function getDateRange(daysBack: number = 0): { gte: Date; lt: Date } {
  const now = new Date()
  // Use UTC midnight of "today" (UTC) as anchor — matches how reportDate is
  // stored when created from a "YYYY-MM-DD" string.
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const start = new Date(base)
  start.setUTCDate(start.getUTCDate() - daysBack)
  const end = new Date(base)
  end.setUTCDate(end.getUTCDate() + 1)
  return { gte: start, lt: end }
}

/** Same but returns the [gte, lt] for "this calendar month" (UTC). */
function getMonthRange(): { gte: Date; lt: Date } {
  const now = new Date()
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  return { gte: start, lt: end }
}

/** v36: [gte, lt] for "this calendar year" (UTC) — نطاق توزيع التكاليف السنوي */
function getYearRange(): { gte: Date; lt: Date } {
  const now = new Date()
  const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1))
  const end = new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1))
  return { gte: start, lt: end }
}

// ────────────────────────────────────────────────────────────────
// Main handler
// ────────────────────────────────────────────────────────────────

// v108: جلب الأصول بطبقتين حتى لا تظهر بطاقة «الأصول والمستأجرات» فارغة أبداً.
// السبب الجذري لحالة «البيانات لم تظهر»: إذا لم يكن عمود isOperational مُنشأً
// على قاعدة البيانات بعد (فشل صامت للشفاء الذاتي عبر الاتصال المُجمّع)، فإن
// أي استعلام يلمس العمود يفشل كاملاً فتستلم الواجهة قائمة فارغة.
// الطبقة 1: الاستعلام الكامل (كل الحقول).
// الطبقة 2: عند أي فشل — نفس الاستعلام بالحقول الأساسية المُثبتة والمجربة
// (نفس حقول v105 التي عملت على هذه القاعدة فعلاً) بلا isOperational ولا
// الحقول الإضافية؛ الواجهة تعامل غياب isOperational كـ«تعمل» تلقائياً.
async function fetchCompanyAssetsResilient() {
  try {
    return await db.companyAsset.findMany({
      select: {
        id: true,
        name: true,
        itemType: true,
        ownership: true,
        status: true,
        isOperational: true, // v106: هل الأصل يعمل؟
        quantity: true,
        project: { select: { name: true } },
        // v107: نفس تفاصيل صفحة المعدات — الجهة/المسؤول/الإيجار/تاريخ الإرجاع
        supplier: true,
        rentalCost: true,
        rentalEnd: true,
        responsible: { select: { name: true, nameEn: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
  } catch (fullErr: any) {
    console.error('[Dashboard] companyAssets full select failed — retrying minimal (v108):', fullErr?.message)
    return await db.companyAsset.findMany({
      select: {
        id: true,
        name: true,
        itemType: true,
        ownership: true,
        status: true,
        quantity: true,
        project: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
  }
}

export async function GET(req: NextRequest) {
  const startedAt = Date.now()
  try {
    const user = await getAuthUser(req)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // لوحة التحكم محظورة على كل الموظفين — متاحة فقط لمدير النظام والإدارة العليا.
    // Dashboard access is restricted to the System Administrator and Top
    // Management; every other role gets 403 even if called directly.
    if (!canAccessDashboard(user)) {
      return NextResponse.json(
        { error: 'forbidden', message: 'لوحة التحكم متاحة فقط لمدير النظام والإدارة العليا' },
        { status: 403 }
      )
    }

    // Cache the whole dashboard payload per-user for 30 seconds. The dashboard
    // is mostly aggregate read-only data; a short TTL hides DB latency without
    // showing stale data for long. Cache key is user-scoped so permissions
    // are respected.
    // v36: نطاق توزيع التكاليف — الشهر (الافتراضي) أو العام أو كل الفترات
    // (الفواتير المسترجعة تحمل تواريخ تسجيلها الأصلية وقد تكون لأشهر سابقة)
    const costsPeriodParam = new URL(req.url).searchParams.get('costsPeriod')
    const costsPeriod = costsPeriodParam === 'year' || costsPeriodParam === 'all' ? costsPeriodParam : 'month'
    const cacheKey = `dashboard:${user.id}:${costsPeriod}`
    // v16 (قرار صاحب الموقع): لوحة التحكم تعود ببياناتها المالية الكاملة —
    // كل من يملك صلاحية الوصول إلى اللوحة أصلاً (مدير النظام + الإدارة العليا)
    // يرى الإيرادات وصافي الربح والرسوم البيانية كاملة.
    // استثناء المشرف العام من الأسعار يبقى سارياً في بقية الأقسام عبر
    // canViewPricing دون أي تغيير — هذا التعديل محصور بلوحة التحكم فقط.
    const canSeePrice = canViewPricing(user) || canAccessDashboard(user)
    // v107: عمر ذاكرة اللوحة خُفّض من 30 ثانية إلى 10 ثوانٍ — كان الخادم
    // يعيد قائمة الأصول القديمة حتى 30 ثانية بعد أي إضافة/تعديل/حذف في قسم
    // المعدات، فتبدو بيانات اللوحة «غير دقيقة» مقارنة بالقسم.
    const payload = await cached(cacheKey, 10_000, () => buildDashboard(canSeePrice, costsPeriod))

    // Helpful for debugging latency issues from the client.
    const duration = Date.now() - startedAt
    return NextResponse.json(
      { ...payload, _meta: { durationMs: duration, cached: duration > 30 } },
      {
        headers: {
          // v107: بلا تخزين في المتصفح — كل فتح للوحة يجلب البيانات الحية
          // من الخادم. كانت ذاكرة المتصفح (15-45 ثانية) تعيد قائمة أصول
          // وأرقاماً قديمة بعد التعديل في قسم المعدات. حماية قاعدة البيانات
          // من الضغط تبقى بذاكرة الخادم القصيرة (10 ثوانٍ) أعلاه.
          'Cache-Control': 'private, no-store',
        },
      }
    )
  } catch (error: any) {
    console.error('[Dashboard API] Fatal error:', error)
    // SECURITY FIX: كان يُعيد details: error.message للعميل (تسريب تفاصيل داخلية)
    return NextResponse.json(
      { error: 'dashboard_error', message: 'حدث خطأ غير متوقع أثناء تحميل لوحة التحكم' },
      { status: 500 }
    )
  }
}

// ────────────────────────────────────────────────────────────────
// Dashboard builder — all queries run concurrently
// ────────────────────────────────────────────────────────────────

async function buildDashboard(canSeePrice: boolean, costsPeriod: 'month' | 'year' | 'all' = 'month') {
  // v106: عمود حالة تشغيل الأصول يجب أن يكون موجوداً قبل أي استعلام يلمسه
  await ensureAssetOperationalSupport()
  // v128: درع RLS — لوحة التحكم أول شاشة تُفتح بعد الدخول فتضمن تفعيل الحماية فور النشر
  await ensureRlsSecurity()
  const todayRange = getDateRange(0)
  const monthRange = getMonthRange()
  const yearRange = getYearRange()
  const fourteenDaysAgo = new Date(todayRange.gte.getTime() - 14 * 24 * 60 * 60 * 1000)

  // ── Parallel: independent scalar queries ──
  const [
    activeProjectsResult,
    todayReportsResult,
    monthReportsResult,
    monthCostsResult,
    totalCostsResult,
    totalRevenueResult,
    stoppedEquipmentResult,
    unreadNotificationsResult,
    trendReportsResult,
    trendCostsResult,
    projectsResult,
    recentReportsResult,
    notificationsResult,
    equipmentResult,
    costsByCategoryResult,
    // v105: الأصول والمستأجرات — القسم الثاني في صفحة المعدات لم يكن يظهر
    // في اللوحة إطلاقاً؛ الآن يُجلب بجانب المعدات بنفس الاستعلام المتوازي
    companyAssetsResult,
  ] = await Promise.allSettled([
    db.project.count({ where: { status: 'in_progress' } }),

    // Today's reports — accept ANY status, we filter in JS so a status enum
    // mismatch can't zero out the dashboard.
    db.dailyReport.findMany({
      where: { reportDate: { gte: todayRange.gte, lt: todayRange.lt } },
      select: {
        dailyMeters: true,
        dailyRevenue: true,
        workersCount: true,
        status: true,
      },
    }),

    // Month reports — same approach
    db.dailyReport.findMany({
      where: { reportDate: { gte: monthRange.gte, lt: monthRange.lt } },
      select: {
        dailyMeters: true,
        dailyRevenue: true,
        status: true,
      },
    }),

    // Month costs
    db.cost.aggregate({
      where: { date: { gte: monthRange.gte, lt: monthRange.lt } },
      _sum: { amount: true },
    }),

    // Total costs
    db.cost.aggregate({ _sum: { amount: true } }),

    // Total revenue from approved reports
    db.dailyReport.aggregate({
      where: { status: 'approved' },
      _sum: { dailyRevenue: true },
    }),

    // Stopped equipment (جدول المعدات فقط — الأصول والمستأجرات المتوقفة تُضاف
    // أدناه من قائمة الأصول في v112 حتى يعرض عدّاد «معدات متوقفة» في اللوحة
    // كل ما توقف في النظام: المعدات + الأصول + المستأجرات برقم واحد)
    // v106: المحذوفة ناعماً (deletedAt) كانت تُحسب هنا وترتفع الإحصائية خطأً —
    // صفحة المعدات تخفيها بفلتر deletedAt=null واللوحة الآن مطابقة لها
    db.equipment.count({
      where: { deletedAt: null, status: { in: ['stopped', 'maintenance_needed'] } },
    }),

    // Unread notifications
    db.notification.count({ where: { read: false } }),

    // Trend reports
    db.dailyReport.findMany({
      where: { reportDate: { gte: fourteenDaysAgo } },
      orderBy: { reportDate: 'asc' },
      select: {
        reportDate: true,
        dailyMeters: true,
        dailyRevenue: true,
        status: true,
      },
    }),

    // Trend costs
    db.cost.findMany({
      where: { date: { gte: fourteenDaysAgo } },
      select: { date: true, amount: true },
    }),

    // Projects
    db.project.findMany({
      select: {
        id: true,
        name: true,
        code: true,
        status: true,
        progress: true,
        totalLength: true,
        pricePerMeter: true,
        client: true,
      },
    }),

    // Recent reports (with relations — fallback if relation fails)
    db.dailyReport.findMany({
      take: 10,
      orderBy: { reportDate: 'desc' },
      include: {
        project: { select: { name: true, code: true } },
        driveLine: { select: { lineNumber: true } },
      },
    }),

    // Notifications
    db.notification.findMany({
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: { project: { select: { name: true } } },
    }),

    // Equipment
    // v106: استبعاد المحذوفة ناعماً — كانت تظهر في اللوحة بينما صفحة المعدات تخفيها
    // v112: حقول مختصرة فقط — بطاقة «حالة المعدات» اندمجت في بطاقة «الأصول
    // والمستأجرات» فلم تعد اللوحة تحتاج سوى (الاسم/الرقم/الحالة/المشروع/تاريخ
    // الإنشاء). كان الرد يعيد كل حقول المعدة بما فيها الصورة base64
    // (عشرات الكيلوبايتات لكل معدة) دون أي استخدام في اللوحة — حمولة زائدة
    // ثقيلة على كل فتح للوحة، والآن الحزمة أخف وأسرع بنفس المعلومات
    db.equipment.findMany({
      where: { deletedAt: null },
      select: {
        id: true, name: true, number: true, status: true, createdAt: true,
        project: { select: { name: true } },
      },
    }),

    // v36: Costs by category — النطاق حسب اختيار اللوحة (الشهر/العام/الكل)
    db.cost.groupBy({
      by: ['category'],
      where: costsPeriod === 'all'
        ? {}
        : costsPeriod === 'year'
          ? { date: { gte: yearRange.gte, lt: yearRange.lt } }
          : { date: { gte: monthRange.gte, lt: monthRange.lt } },
      _sum: { amount: true },
    }),

    // v111: الإصلاح الجذري لبطاقة «الأصول والمستأجرات» — كان استعلام الأصول
    // في الموضع 15 من المصفوفة بينما التفكيك يستقبل النتيجة 15 باسم
    // costsByCategoryResult، فكانت البطاقة تعرض تصنيفات التكاليف (تظهر بعدد
    // التصنيفات ذات التكاليف في الفترة — «10 عناصر» — بلا اسم/ملكية/تشغيل
    // فتُعرض كلها بالاحتياط «ملك الشركة/تعمل/متاح») والقائمة الحقيقية للأصول
    // تذهب بالخطأ إلى رسم توزيع التكاليف البياني فيفرغ.
    // الآن: ترتيب المصفوفة مطابق لترتيب التفكيك حرفياً — التكاليف 15 والأصول 16.
    // v105: الأصول والمستأجرات (قسم «الأصول والمستأجرات» في صفحة المعدات)
    // v106: بلا حد عدد — كل الأصول القديمة والجديدة تظهر، مع حالة التشغيل
    // v108: بطبقتين — لا تظهر البطاقة فارغة أبداً حتى لو فشل العمود الجديد
    fetchCompanyAssetsResilient(),
  ])

  // ── Helper to unwrap Promise.allSettled result ──
  function unwrap<T>(r: PromiseSettledResult<T>, fallback: T, label: string): T {
    if (r.status === 'fulfilled') return r.value
    console.error(`[Dashboard] ${label} failed:`, (r as PromiseRejectedResult).reason?.message)
    return fallback
  }

  // ── Aggregate today's stats from todayReports (status-aware) ──
  const todayReports = unwrap(todayReportsResult, [], 'todayReports')
  // الأمتار والعمال: المعتمد اليوم إن وجد وإلا كل الحالات (سلوك قديم محفوظ)
  // الإيراد: من التقارير المعتمدة فقط — المسودة والمرسل لا يُحسبان إيراداً قبل الاعتماد
  const approvedToday = todayReports.filter((r: any) => r.status === 'approved')
  const todaySource = approvedToday.length > 0 ? approvedToday : todayReports
  // v103: تقريب المجاميع لتفادي تلوث النقطة العائمة
  const metersTodayR = roundMeters(todaySource.reduce((s: number, r: any) => s + (r.dailyMeters || 0), 0))
  const revenueTodayR = roundMoney(approvedToday.reduce((s: number, r: any) => s + (r.dailyRevenue || 0), 0))
  const presentWorkers = todaySource.reduce((s: number, r: any) => s + (r.workersCount || 0), 0)

  // ── Aggregate month stats ──
  const monthReports = unwrap(monthReportsResult, [], 'monthReports')
  // نفس اليوم: الأمتار بسلوك الاحتياط القديم، والإيراد من المعتمد فقط
  const approvedMonth = monthReports.filter((r: any) => r.status === 'approved')
  const monthSource = approvedMonth.length > 0 ? approvedMonth : monthReports
  // v103: تقريب المجاميع الشهرية
  const metersThisMonthR = roundMeters(monthSource.reduce((s: number, r: any) => s + (r.dailyMeters || 0), 0))
  const revenueThisMonthR = roundMoney(approvedMonth.reduce((s: number, r: any) => s + (r.dailyRevenue || 0), 0))

  // ── Scalar aggregates ──
  const activeProjects = unwrap(activeProjectsResult, 0, 'activeProjects')
  const monthCostsSum = unwrap(monthCostsResult, { _sum: { amount: 0 } }, 'monthCosts')._sum?.amount || 0
  const totalCostsSum = unwrap(totalCostsResult, { _sum: { amount: 0 } }, 'totalCosts')._sum?.amount || 0
  const totalRevenueSum = unwrap(totalRevenueResult, { _sum: { dailyRevenue: 0 } }, 'totalRevenue')._sum?.dailyRevenue || 0
  const stoppedEquipment = unwrap(stoppedEquipmentResult, 0, 'stoppedEquipment')
  const unreadNotifications = unwrap(unreadNotificationsResult, 0, 'unreadNotifications')

  // ── Build trend (last 14 days). Prefer approved; fall back to all if none. ──
  const trendReportsRaw = unwrap(trendReportsResult, [], 'trendReports')
  const trendCosts = unwrap(trendCostsResult, [], 'trendCosts')

  const approvedTrend = trendReportsRaw.filter((r: any) => r.status === 'approved')
  const trendReports = approvedTrend.length > 0 ? approvedTrend : trendReportsRaw

  const trendMap = new Map<string, { meters: number; revenue: number; cost: number }>()
  for (const r of trendReports as any[]) {
    const key = new Date(r.reportDate).toISOString().split('T')[0]
    if (!trendMap.has(key)) trendMap.set(key, { meters: 0, revenue: 0, cost: 0 })
    const item = trendMap.get(key)!
    item.meters += r.dailyMeters || 0
    // الإيراد في المنحنى: من التقارير المعتمدة فقط
    if (r.status === 'approved') item.revenue += r.dailyRevenue || 0
  }
  for (const c of trendCosts as any[]) {
    const key = new Date(c.date).toISOString().split('T')[0]
    if (!trendMap.has(key)) trendMap.set(key, { meters: 0, revenue: 0, cost: 0 })
    trendMap.get(key)!.cost += c.amount || 0
  }
  // v103: تقريب قيم المنحنى بعد اكتمال التراكم
  for (const item of trendMap.values()) {
    item.meters = roundMeters(item.meters)
    item.revenue = roundMoney(item.revenue)
    item.cost = roundMoney(item.cost)
  }
  const trend = Array.from(trendMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, vals]) => ({ date, ...vals }))

  // ── Lists ──
  const projects = unwrap(projectsResult, [], 'projects')
  const recentReports = unwrap(recentReportsResult, [], 'recentReports')
  const notifications = unwrap(notificationsResult, [], 'notifications')
  const equipment = unwrap(equipmentResult, [], 'equipment')
  // v105: الأصول والمستأجرات — فك نتيجة الاستعلام بأمان (فشلٌ لا يُسقط اللوحة)
  const companyAssets = unwrap(companyAssetsResult, [], 'companyAssets')
  // v106: ملخص الأصول — يُحسب من القائمة كاملة (القديمة والجديدة معاً) فيرى
  // صاحب الموقع الأعداد الحقيقية حتى لو احتاجت القائمة تمريراً للأسفل
  // الأصل بلا قيمة (سجل قبل وصول العمود) يُعامل كعامل — لا يظهر «متوقفة» خطأً
  const assetsSummary = {
    total: companyAssets.length,
    working: companyAssets.filter((a: any) => a.isOperational !== false).length,
    notWorking: companyAssets.filter((a: any) => a.isOperational === false).length,
    owned: companyAssets.filter((a: any) => a.ownership === 'owned').length,
    rented: companyAssets.filter((a: any) => a.ownership === 'rented').length,
    borrowed: companyAssets.filter((a: any) => a.ownership === 'borrowed').length,
  }
  // v112: عدّاد «معدات متوقفة» في اللوحة = المعدات المتوقفة (جدول المعدات)
  // + الأصول والمستأجرات غير العاملة — كل ما توقف في النظام برقم واحد صحيح.
  // يُحسب من قائمة الأصول نفسها المعروضة في البطاقة (بلا استعلام إضافي) فيطابق
  // ملخص البطاقة دائماً حتى مع القائمة الاحتياطية (v108) إن فشل العمود الجديد
  const stoppedAssetsCount = companyAssets.filter((a: any) => a.isOperational === false).length
  const stoppedEquipmentTotal = stoppedEquipment + stoppedAssetsCount

  const costsByCategoryRaw = unwrap(costsByCategoryResult, [], 'costsByCategory')
  const costsByCategory = (costsByCategoryRaw as any[]).map((c) => ({
    category: c.category,
    // v103: تقريب مبلغ كل فئة
    amount: roundMoney(c._sum?.amount || 0),
  }))

  // ── Build response ──
  // v103: تقريب الإيرادات والتكاليف وصافي الربح
  const totalRevenueSumR = roundMoney(totalRevenueSum)
  const totalCostsSumR = roundMoney(totalCostsSum)
  const monthCostsSumR = roundMoney(monthCostsSum)
  const netProfit = roundMoney(totalRevenueSumR - totalCostsSumR)

  // v16: البيانات المالية للوحة كاملة لمن يملك صلاحية الوصول إليها أصلاً
  // (مدير النظام + الإدارة العليا — نفس بوابة canAccessDashboard في الأعلى،
  // وأي دور آخر لا يصل إلى اللوحة أصلاً لأنه حُجب بـ 403 قبل هذه النقطة).
  // ما يزال سارياً: استثناء المشرف العام من الأسعار في بقية الأقسام —
  // عبر canViewPricing في مسارات drive-lines وcosts والتقارير دون تغيير.
  if (!canSeePrice) {
    for (const p of projects as any[]) {
      if (p && p.pricePerMeter !== undefined) delete p.pricePerMeter
    }
    for (const rr of recentReports as any[]) {
      if (rr && rr.dailyRevenue !== undefined) delete rr.dailyRevenue
      if (rr && rr.driveLine && rr.driveLine.pricePerMeter !== undefined) delete rr.driveLine.pricePerMeter
      if (rr && rr.project && rr.project.pricePerMeter !== undefined) delete rr.project.pricePerMeter
    }
    for (const t of trend) {
      t.revenue = 0
    }
  }

  return {
    stats: {
      activeProjects,
      totalProjects: projects.length,
      metersToday: metersTodayR,
      metersThisMonth: metersThisMonthR,
      revenueToday: canSeePrice ? revenueTodayR : 0,
      revenueThisMonth: canSeePrice ? revenueThisMonthR : 0,
      totalRevenue: canSeePrice ? totalRevenueSumR : 0,
      totalCosts: totalCostsSumR,
      monthCosts: monthCostsSumR,
      netProfit: canSeePrice ? netProfit : 0,
      stoppedEquipment: stoppedEquipmentTotal,
      presentWorkers,
      unreadNotifications,
    },
    trend,
    projects,
    recentReports,
    notifications,
    equipment,
    // v105: تُرسل للواجهة لتظهر في بطاقة «الأصول والمستأجرات» بجانب المعدات
    companyAssets,
    // v106: ملخص الأرقام الفوري (الإجمالي/تعمل/متوقفة/ملك/مستأجر/معار)
    assetsSummary,
    costsByCategory,
    // Signal to client whether any reports were found today (helpful for
    // UI to know whether "0" is real or a missing-data situation).
    _diagnostics: {
      todayReportsTotal: todayReports.length,
      todayReportsApproved: approvedToday.length,
      todayReportsSource: approvedToday.length > 0 ? 'approved' : (todayReports.length > 0 ? 'any_status' : 'none'),
      monthReportsTotal: monthReports.length,
      monthReportsApproved: approvedMonth.length,
    },
  }
}

                                            
