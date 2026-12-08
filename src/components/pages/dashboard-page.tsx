'use client'

import { useEffect, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { Button } from '@/components/ui/button'
import {
  Activity, TrendingUp, TrendingDown, DollarSign, Wallet,
  Users, AlertTriangle, Wrench, FolderKanban, ArrowLeft,
  Trophy, AlertCircle, Calendar, RefreshCw, Receipt, Check, X, Loader2,
  ClipboardCheck, CheckCircle2, Package, Eye, EyeOff
} from 'lucide-react'
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid,
  Tooltip, BarChart, Bar, PieChart, Pie, Cell, Legend
} from 'recharts'
import { useAppStore } from '@/lib/store'
import { authedFetch } from '@/lib/api-client'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { canViewPricing, canAccessDashboard, normalizeRole, SYSTEM_ADMIN_EMAIL } from '@/lib/auth'
import { reportDayName } from '@/lib/day-name'
import { fmtNum } from '@/lib/report-labels'
import { useDashboardInsights, DecisionBar, InsightsGrid } from '@/components/dashboard/dashboard-insights'

interface DashboardData {
  stats: {
    activeProjects: number
    totalProjects: number
    metersToday: number
    metersThisMonth: number
    revenueToday: number
    revenueThisMonth: number
    totalRevenue: number
    totalCosts: number
    monthCosts: number
    netProfit: number
    stoppedEquipment: number
    presentWorkers: number
    unreadNotifications: number
  }
  trend: Array<{ date: string; meters: number; revenue: number; cost: number }>
  projects: Array<{ id: string; name: string; code: string; status: string; progress: number; totalLength: number; pricePerMeter: number; client: string }>
  recentReports: any[]
  notifications: any[]
  equipment: any[]
  // v105: الأصول والمستأجرات — القسم الثاني في صفحة المعدات يظهر الآن في اللوحة
  companyAssets: any[]
  // v106: ملخص الأرقام الفوري من الخادم (الإجمالي/تعمل/متوقفة/ملك/مستأجر/معار)
  assetsSummary?: { total: number; working: number; notWorking: number; owned: number; rented: number; borrowed: number }
  costsByCategory: Array<{ category: string; amount: number }>
}

const categoryColors: Record<string, string> = {
  labor: '#6E2F16',
  fuel: '#8C6A3F',
  maintenance: '#BA9C6F',
  transport: '#D2A763',
  housing: '#E0B45C',
  parts: '#C9A27A',
  oil: '#A0522D',
  safety: '#ef4444',
  rental: '#7A8B5A',
  other: '#7A6E5D',
}

const categoryLabelsAr: Record<string, string> = {
  labor: 'أجور العمال',
  fuel: 'ديزل',
  maintenance: 'صيانة',
  transport: 'نقل',
  housing: 'سكن',
  parts: 'قطع غيار',
  oil: 'زيوت',
  safety: 'سلامة',
  rental: 'إيجار',
  other: 'أخرى',
}

// v105: تسميات قسم «الأصول والمستأجرات» في لوحة التحكم
// v107: أصبحت مطابقة لصفحة المعدات حرفياً — نفس النصوص عربي/إنجليزي ونفس
// الاحتياطيات (نوع غير معروف = «أخرى»، حالة غير معروفة = «متاح»، ملكية غير
// معروفة = «ملك الشركة») حتى لا يظهر الأصل الواحد بشكل مختلف بين القسم
// واللوحة أبداً كما كان يحدث مع السجلات القديمة
const assetTypeLabels: Record<string, { ar: string; en: string }> = {
  machine: { ar: 'آلة/ماكينة', en: 'Machine' },
  vehicle: { ar: 'مركبة', en: 'Vehicle' },
  tool: { ar: 'أداة', en: 'Tool' },
  pipe: { ar: 'أنابيب', en: 'Pipes' },
  safety_gear: { ar: 'معدات سلامة', en: 'Safety Gear' },
  electrical: { ar: 'معدات كهربائية', en: 'Electrical' },
  other: { ar: 'أخرى', en: 'Other' },
}
const assetTypeFallback = { ar: 'أخرى', en: 'Other' }

const assetOwnershipLabels: Record<string, { ar: string; en: string }> = {
  owned: { ar: 'ملك الشركة', en: 'Company Owned' },
  rented: { ar: 'مستأجر', en: 'Rented' },
  borrowed: { ar: 'معار', en: 'Borrowed' },
}
const assetOwnershipFallback = { ar: 'ملك الشركة', en: 'Company Owned' }

const assetStatusLabels: Record<string, { ar: string; en: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  available: { ar: 'متاح', en: 'Available', variant: 'default' },
  in_use: { ar: 'قيد الاستخدام', en: 'In Use', variant: 'secondary' },
  returned: { ar: 'تم الإرجاع', en: 'Returned', variant: 'outline' },
  damaged: { ar: 'متلف', en: 'Damaged', variant: 'destructive' },
}
const assetStatusFallback = { ar: 'متاح', en: 'Available', variant: 'default' as const }

const assetStatusColors: Record<string, string> = {
  available: 'bg-emerald-100 text-emerald-600',
  in_use: 'bg-blue-100 text-blue-600',
  returned: 'bg-gray-100 text-gray-600',
  damaged: 'bg-red-100 text-red-600',
}

// v113: شارات ناعمة عصرية — خلفية فاتحة + نص ملوّن + إطار خفيف
// بدل الشارات الصلبة الغامقة (البرتقالي/الأحمر الداكن) في لوحة التحكم
const assetStatusSoft: Record<string, string> = {
  available: 'bg-sky-100 text-sky-700 border-sky-200',
  in_use: 'bg-blue-100 text-blue-700 border-blue-200',
  returned: 'bg-slate-100 text-slate-600 border-slate-200',
  damaged: 'bg-red-100 text-red-700 border-red-200',
}
const assetStatusSoftFallback = 'bg-slate-100 text-slate-600 border-slate-200'

export default function DashboardPage({ onNavigate }: { onNavigate: (page: any) => void }) {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [recalculating, setRecalculating] = useState(false)
  // v36: نطاق توزيع التكاليف — الفواتير المسترجعة تحمل تواريخها الأصلية (قد تكون لأشهر سابقة)
  // v132: أرقام الإيرادات وصافي الربح مخفية افتراضياً — زر العين يظهرها ويخفيها
  const [showRevenue, setShowRevenue] = useState(false)
  const [showProfit, setShowProfit] = useState(false)
  const [costsPeriod, setCostsPeriod] = useState<'month' | 'year' | 'all'>('month')
  // v133: ملخصات الأقسام الأخرى — تُجلب مع اللوحة نفسها
  const insights = useDashboardInsights()
  const language = useAppStore((s) => s.language)
  const token = useAppStore((s) => s.token)
  const user = useAppStore((s) => s.user)
  // v16 (قرار صاحب الموقع): لوحة التحكم ببياناتها المالية الكاملة —
  // الإيرادات وصافي الربح والرسوم تعود لكل من يملك صلاحية الوصول إلى
  // اللوحة أصلاً: مدير النظام (admin@axis.om) والإدارة العليا.
  // استثناء المشرف العام من الأسعار يبقى سارياً في بقية الأقسام كما هو.
  const seePricing = !!(user && (canViewPricing(user) || canAccessDashboard(user)))
  // v48: مراجعو الفواتير — الإدارة العليا ومدير النظام فقط
  const canReviewInvoices = !!(user && (user.isSystemAdmin || normalizeRole(user.role) === 'top_management' || (user.email || '').toLowerCase().trim() === SYSTEM_ADMIN_EMAIL))
  // v59: اعتماد التقارير من لوحة التحكم — مدير النظام والإدارة العليا
  // (نفس من يرى اللوحة، وطابق توسعة نقطة النهاية approve في v59)
  // v63 إصلاح: القاعدة الآن موحدة مع canAccessDashboard — من يرى اللوحة يرى قسم
  // الاعتماد. كانت المقارنة حرفية (user.role === 'top_management') بينما الخادم
  // يطبّع الدور، فاختفي القسم كلياً عن حساب إداري دورُه في قاعدة البيانات يحمل
  // مسافة زائدة أو حرفاً كبيراً. أُضيف فحص بريد مدير النظام أيضاً لأن اللوحة
  // تُفتح له بالبريد ولو كان العلم isSystemAdmin مفقوداً من قاعدته.
  const canApproveReports = !!(user && (user.isSystemAdmin || normalizeRole(user.role) === 'top_management' || (user.email || '').toLowerCase().trim() === SYSTEM_ADMIN_EMAIL))
  const isRtl = language === 'ar'

  async function fetchDashboard() {
    insights.reload()
    setLoading(true)
    setError(null)
    try {
      // Add a 15-second timeout — if the API is slower than that, the user
      // should see a retry button rather than staring at a spinner forever.
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 15000)
      // v107: جلب حي دائماً — بلا ذاكرة متصفح ومع طابع زمني، تماماً مثل صفحة
      // المعدات، حتى لا تعرض اللوحة قائمة/أرقاماً قديمة بعد أي تعديل في القسم
      const r = await authedFetch('/api/dashboard?costsPeriod=' + costsPeriod + '&_t=' + Date.now(), { signal: controller.signal, cache: 'no-store' })
      clearTimeout(timeout)
      if (!r.ok) {
        const body = await r.json().catch(function() { return {} })
        throw new Error(body?.details || body?.error || 'Error ' + r.status)
      }
      const d = await r.json()
      if (d.error) {
        throw new Error(d.details || d.error)
      }
      setData(d)
      // Log diagnostics if there are 0 today-reports — helps the user
      // understand whether 0 is "no reports yet" vs "data problem".
      if (d._diagnostics && d._diagnostics.todayReportsTotal === 0) {
        console.info('[Dashboard] No reports found for today — values may legitimately be 0.')
      }
    } catch (e: any) {
      console.error('[Dashboard]', e)
      const msg = e?.name === 'AbortError'
        ? (isRtl ? 'انتهت مهلة الطلب — تحقق من سرعة الإنترنت' : 'Request timed out — check your connection')
        : (e.message || (isRtl ? 'خطأ في تحميل البيانات' : 'Failed to load data'))
      setError(msg)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchDashboard()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, costsPeriod])

  // Recalculate all progress & revenue. Available to top_management and
  // project_manager. Useful when the dashboard shows 0 because some old
  // reports have stale dailyMeters / dailyRevenue values.
  async function recalcAll() {
    setRecalculating(true)
    try {
      const r = await authedFetch('/api/admin/recalc-all', { method: 'POST' })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) {
        throw new Error(body?.message || body?.error || ('Error ' + r.status))
      }
      // Refresh the dashboard with the freshly recomputed numbers.
      await fetchDashboard()
      // Use a console.info rather than toast to avoid importing sonner here.
      console.info('[Dashboard] Recalc done:', body.results)
    } catch (e: any) {
      console.error('[Dashboard] recalc failed:', e)
      setError(e.message || (isRtl ? 'فشل إعادة الحساب' : 'Recalc failed'))
    } finally {
      setRecalculating(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        {/* Quick-loading skeleton: show the layout structure so the user
            immediately sees what's coming instead of a blank page. */}
        <div className="hero-surface relative rounded-[28px] p-6 lg:p-8 space-y-3 overflow-hidden">
          <div className="h-4 w-32 rounded-full bg-white/15" />
          <div className="h-9 w-64 max-w-full rounded-xl bg-white/20" />
          <div className="h-4 w-80 max-w-full rounded-lg bg-white/12" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(function(i) {
            return (
              <Card key={i} className="py-0">
                <CardContent className="p-5 space-y-3">
                  <div className="skeleton-shimmer w-10 h-10 rounded-full" />
                  <div className="skeleton-shimmer h-7 rounded-lg w-1/2" />
                  <div className="skeleton-shimmer h-3 rounded-md w-3/4" />
                </CardContent>
              </Card>
            )
          })}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-2 py-0">
            <CardContent className="p-6 h-[360px]"><div className="skeleton-shimmer h-full w-full rounded-2xl" /></CardContent>
          </Card>
          <Card className="py-0">
            <CardContent className="p-6 h-[360px]"><div className="skeleton-shimmer h-full w-full rounded-2xl" /></CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <Card className="border-red-200 bg-red-50/50">
        <CardContent className="flex flex-col items-center justify-center py-12 gap-4">
          <div className="w-14 h-14 rounded-full bg-red-100 flex items-center justify-center">
            <AlertCircle className="h-7 w-7 text-red-600" />
          </div>
          <div className="text-center">
            <p className="font-semibold text-red-800">{isRtl ? 'فشل تحميل لوحة التحكم' : 'Failed to load dashboard'}</p>
            <p className="text-sm text-red-600/80 mt-1 max-w-md">{error}</p>
          </div>
          <Button variant="outline" onClick={fetchDashboard}>
            {isRtl ? 'إعادة المحاولة' : 'Retry'}
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (!data) return null

  const stats = data.stats || {
    activeProjects: 0, totalProjects: 0, metersToday: 0, metersThisMonth: 0,
    revenueToday: 0, revenueThisMonth: 0, totalRevenue: 0, totalCosts: 0,
    monthCosts: 0, netProfit: 0, stoppedEquipment: 0, presentWorkers: 0,
    unreadNotifications: 0,
  }
  const projects = Array.isArray(data.projects) ? data.projects : []
  const trend = Array.isArray(data.trend) ? data.trend : []
  const recentReports = Array.isArray(data.recentReports) ? data.recentReports : []
  // v115: عدّ حالات التقارير لصف الملخص في بطاقة «التقارير الأخيرة» —
  // نفس فئات الشارات المعروضة في القائمة (معتمد/مرسل/مرفوض/مسودة)
  const reportStatusCounts = {
    approved: recentReports.filter(function(r: any) { return r.status === 'approved' }).length,
    submitted: recentReports.filter(function(r: any) { return r.status === 'submitted' }).length,
    rejected: recentReports.filter(function(r: any) { return r.status === 'rejected' }).length,
    draft: recentReports.filter(function(r: any) { return r.status !== 'approved' && r.status !== 'submitted' && r.status !== 'rejected' }).length,
  }
  const notifications = Array.isArray(data.notifications) ? data.notifications : []
  const equipment = Array.isArray(data.equipment) ? data.equipment : []
  // v105: الأصول والمستأجرات — دفاعية أمام ردود قديمة مخزنة (بلا الحقل تعرض فارغة)
  const companyAssets = Array.isArray(data.companyAssets) ? data.companyAssets : []
  // v106: الملخص يُحسب من الخادم على القائمة كاملة؛ وإن غاب (رد مخزن قديم) يُحسب محلياً
  const assetsSummary = data.assetsSummary || {
    total: companyAssets.length,
    working: companyAssets.filter(function(a) { return a.isOperational !== false }).length,
    notWorking: companyAssets.filter(function(a) { return a.isOperational === false }).length,
    owned: companyAssets.filter(function(a) { return a.ownership === 'owned' }).length,
    rented: companyAssets.filter(function(a) { return a.ownership === 'rented' }).length,
    borrowed: companyAssets.filter(function(a) { return a.ownership === 'borrowed' }).length,
  }
  // v112: دمج بطاقة «حالة المعدات» داخل بطاقة «الأصول والمستأجرات» — قسم
  // واحد يجمع معدات جدول المعدات مع الأصول والمستأجرات والمعار. الملخص
  // أعلى البطاقة أصبح موحداً: الإجمالي/تعمل/متوقفة تشمل المعدات + الأصول معاً
  const equipmentStoppedCount = equipment.filter(function(e) {
    return e.status === 'stopped' || e.status === 'maintenance_needed'
  }).length
  const combinedSummary = {
    total: equipment.length + assetsSummary.total,
    working: (equipment.length - equipmentStoppedCount) + assetsSummary.working,
    notWorking: equipmentStoppedCount + assetsSummary.notWorking,
    owned: assetsSummary.owned,
    rented: assetsSummary.rented,
    borrowed: assetsSummary.borrowed,
    machines: equipment.length,
  }
  // v112: القائمة الموحدة — كل صف معلّم بمصدره (معدة من جدول المعدات أو أصل/مستأجر)
  // الترتيب: المتوقفة أولاً في أعلى القائمة فلا تضيع خلف التمرير، ثم من الأحدث إلى الأقدم
  const mergedItems = ([] as any[]).concat(
    equipment.map(function(e: any) {
      return Object.assign({}, e, {
        _kind: 'equipment',
        _stopped: e.status === 'stopped' || e.status === 'maintenance_needed',
      })
    }),
    companyAssets.map(function(a: any) {
      return Object.assign({}, a, { _kind: 'asset', _stopped: a.isOperational === false })
    })
  ).sort(function(x: any, y: any) {
    if (x._stopped !== y._stopped) return x._stopped ? -1 : 1
    var tx = x.createdAt ? new Date(x.createdAt).getTime() : 0
    var ty = y.createdAt ? new Date(y.createdAt).getTime() : 0
    return ty - tx
  })

  const costsByCategory = Array.isArray(data.costsByCategory) ? data.costsByCategory : []

  const fmt = function(n: number) { return (n || 0).toLocaleString(isRtl ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1 }) }
  const fmtCurrency = function(n: number) { return fmt(n || 0) + ' ' + (isRtl ? 'ر.ع' : 'OMR') }

  const sortedByProgress = [...projects].sort(function(a, b) { return (b.progress || 0) - (a.progress || 0) })
  const bestProject = sortedByProgress[0]
  const worstProject = sortedByProgress[sortedByProgress.length - 1]

  const trendData = trend.map(function(t) {
    return {
      ...t,
      date: new Date(t.date).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US', { month: 'short', day: 'numeric' }),
      profit: (t.revenue || 0) - (t.cost || 0),
    }
  })

  return (
    <div className="space-y-6">
      {/* v129: رأس اللوحة بطاقة بطل بتدرج هوية محور — نفس العناوين والأزرار */}
      <div className="hero-surface relative overflow-hidden rounded-[28px] p-6 lg:p-8 flex items-end justify-between flex-wrap gap-5">
        <img src="/brand/axis-logo-light.svg" alt="" aria-hidden="true" draggable={false} className={'pointer-events-none select-none absolute -bottom-8 h-44 w-auto opacity-[0.06] ' + (isRtl ? '-left-6' : '-right-6')} />
        <div className="relative">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/12 border border-white/15 px-3 py-1 text-[11px] font-medium text-white/85 backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-gold shadow-[0_0_0_3px_rgb(210_167_99/0.25)]" />
            {greeting(isRtl)}{user?.name ? (isRtl ? '، ' : ', ') + (isRtl ? user.name : (user.nameEn || user.name)) : ''}
          </span>
          <h1 className="text-3xl lg:text-[40px] font-extrabold tracking-tight mt-3 leading-tight">{isRtl ? 'لوحة التحكم' : 'Dashboard'}</h1>
          <p className="text-sm text-white/70 mt-1.5">
            {isRtl ? 'نظرة عامة على جميع المشاريع والعمليات' : 'Overview of all projects and operations'}
          </p>
        </div>
        <div className="relative flex items-center gap-2 flex-wrap [&_[data-slot=button]]:border-white/25 [&_[data-slot=button]]:bg-white/10 [&_[data-slot=button]]:text-white [&_[data-slot=button]:hover]:bg-white/20 [&_[data-slot=button]]:shadow-none">
          {/* v65 إصلاح: كان الزر يظهر لمدير المشروع أيضاً بينما نقطة النهاية
              /api/admin/recalc-all ترفضه منذ v29 (الإدارة العليا ومدير النظام
              فقط — العملية تعيد كتابة المبالغ المالية) فكان يضغطه ويصله خطأ
              403. طُابق الزر قاعدة الخادم حرفياً + المقارنة عبر normalizeRole
              (نفس علة v63 — لا مقارنات دور حرفية في الواجهة) */}
          {(user && (user.isSystemAdmin || normalizeRole(user.role) === 'top_management' || (user.email || '').toLowerCase().trim() === SYSTEM_ADMIN_EMAIL)) && (
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={recalcAll}
              disabled={recalculating}
              title={isRtl ? 'إعادة حساب جميع البيانات (يصلح القيم 0)' : 'Recalculate all data (fixes 0 values)'}
            >
              <RefreshCw className={'h-4 w-4 ml-2 ' + (recalculating ? 'animate-spin' : '')} />
              {recalculating
                ? (isRtl ? 'جارٍ التحديث...' : 'Recalculating...')
                : (isRtl ? 'تحديث البيانات' : 'Recalc Data')}
            </Button>
          )}
          <Button variant="outline" size="sm" className="rounded-full" onClick={fetchDashboard}>
            <RefreshCw className="h-4 w-4 ml-2" />
            {isRtl ? 'تحديث' : 'Refresh'}
          </Button>
          <Button variant="outline" size="sm" className="rounded-full !bg-white !text-brand-rust hover:!bg-white/90" onClick={function() { onNavigate('reports') }}>
            <Calendar className="h-4 w-4 ml-2" />
            {isRtl ? 'التقارير' : 'Reports'}
          </Button>
        </div>
      </div>

      {/* v59: قسم «تقارير بانتظار الاعتماد» — قسم كامل مستقل: فقط التقارير المسلّمة
          تحتاج قراراً، مع كل التفاصيل والاعتماد/الرفض من هنا دون الانتقال لقسم
          التقارير اليومية، وبعد القرار يختفي التقرير من القائمة
          v63: أول كتلة في اللوحة قبل بطاقات الإحصاءات — يراه المعتمد فور فتح
          اللوحة على أي جهاز دون أي تمرير */}
      {/* v133: شريط «يحتاج قرارك الآن» — كل ما ينتظر قراراً في سطر واحد */}
      <DecisionBar data={insights.data} onNavigate={onNavigate} />

      {canApproveReports && (
        <div id="pending-reports" className="scroll-mt-24">
        <PendingApprovalsSection isRtl={isRtl} onChanged={fetchDashboard} />
        </div>
      )}

      <div className="stagger-children grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          featured={!seePricing}
          icon={FolderKanban}
          label={isRtl ? 'المشاريع النشطة' : 'Active Projects'}
          value={'' + stats.activeProjects}
          subtext={(isRtl ? 'من إجمالي ' : 'of ') + stats.totalProjects}
          color="text-orange-600"
          bgColor="bg-orange-50"
        />
        <StatCard
          icon={Activity}
          label={isRtl ? 'الأمتار اليوم' : 'Meters Today'}
          value={fmt(stats.metersToday) + ' ' + (isRtl ? 'م' : 'm')}
          subtext={fmt(stats.metersThisMonth) + ' ' + (isRtl ? 'م هذا الشهر' : 'm this month')}
          color="text-blue-600"
          bgColor="bg-blue-50"
        />
        {seePricing ? (
        <StatCard
          featured
          icon={DollarSign}
          label={isRtl ? 'الإيرادات' : 'Revenue'}
          value={fmtCurrency(stats.totalRevenue)}
          subtext={fmtCurrency(stats.revenueThisMonth) + ' ' + (isRtl ? 'هذا الشهر' : 'this month')}
          color="text-emerald-600"
          bgColor="bg-emerald-50"
          secret={{ shown: showRevenue, onToggle: function () { setShowRevenue(function (v) { return !v }) }, isRtl: isRtl }}
        />
        ) : (
        // v14.2: بدل الإيرادات — التكاليف الكلية (الإيرادات سرية للمشرف وغيره)
        <StatCard
          icon={Wallet}
          label={isRtl ? 'التكاليف' : 'Costs'}
          value={fmtCurrency(stats.totalCosts)}
          subtext={fmtCurrency(stats.monthCosts) + ' ' + (isRtl ? 'هذا الشهر' : 'this month')}
          color="text-purple-600"
          bgColor="bg-purple-50"
        />
        )}
        {seePricing && (
        <StatCard
          icon={Wallet}
          label={isRtl ? 'صافي الربح' : 'Net Profit'}
          value={fmtCurrency(stats.netProfit)}
          subtext={stats.netProfit >= 0 ? ('+' + ((stats.netProfit / Math.max(stats.totalRevenue, 1)) * 100).toFixed(1) + '% ' + (isRtl ? 'هامش' : 'margin')) : ''}
          color={stats.netProfit >= 0 ? 'text-emerald-600' : 'text-red-600'}
          bgColor={stats.netProfit >= 0 ? 'bg-emerald-50' : 'bg-red-50'}
          secret={{ shown: showProfit, onToggle: function () { setShowProfit(function (v) { return !v }) }, isRtl: isRtl }}
        />
        )}
      </div>

      {/* v113: شريط إحصاءات مرن — الخانات تتوزع بالتساوي في صف واحد على الشاشات
          الكبيرة سواء كانت 6 أو 7 خانات، وتلتف بصفوف متوازنة على الهاتف والآيباد */}
      <div className="stagger-children flex flex-wrap gap-3">
        <MiniStat icon={Users} label={isRtl ? 'العمال اليوم' : 'Workers Today'} value={'' + stats.presentWorkers} color="text-blue-600" bg="bg-blue-50" />
        <MiniStat icon={Wrench} label={isRtl ? 'معدات متوقفة' : 'Stopped Eq.'} value={'' + stats.stoppedEquipment} color="text-red-600" bg="bg-red-50" />
        <MiniStat icon={AlertTriangle} label={isRtl ? 'تنبيهات' : 'Alerts'} value={'' + stats.unreadNotifications} color="text-orange-600" bg="bg-orange-50" />
        {seePricing && (
        <MiniStat icon={TrendingUp} label={isRtl ? 'الإيراد اليوم' : "Today's Rev."} value={fmtCurrency(stats.revenueToday)} color="text-emerald-600" bg="bg-emerald-50" />
        )}
        <MiniStat icon={Wallet} label={isRtl ? 'إجمالي التكاليف' : 'Total Costs'} value={fmtCurrency(stats.totalCosts)} color="text-purple-700" bg="bg-purple-50" />
        <MiniStat icon={TrendingDown} label={isRtl ? 'تكاليف الشهر' : 'Month Costs'} value={fmtCurrency(stats.monthCosts)} color="text-purple-600" bg="bg-purple-50" />
        <MiniStat icon={Activity} label={isRtl ? 'أمتار الشهر' : 'Month Meters'} value={fmt(stats.metersThisMonth) + ' م'} color="text-cyan-600" bg="bg-cyan-50" />
      </div>

      {/* v133: ملخصات الأقسام — خطوط الحفر، الماكينات، التزام التقارير، السلامة، الصيانة، المال، المهام، الإجازات، التشطيبات */}
      <InsightsGrid data={insights.data} error={insights.error} reload={insights.reload} onNavigate={onNavigate} />

      {/* v59: قسم «تقارير بانتظار الاعتماد» نُقل إلى أعلى اللوحة في v63 —
          كان هنا بعد بطاقات الإحصاءات فيتطلب تمريراً طويلاً على الهاتف
          والآيباد ويُظن غائباً */}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5 text-primary" />
              {isRtl ? 'اتجاه الإنتاج (آخر 14 يوم)' : 'Production Trend (Last 14 days)'}
            </CardTitle>
            <CardDescription>
              {seePricing
                ? (isRtl ? 'الأمتار المنجزة والإيرادات اليومية' : 'Daily meters drilled and revenue')
                : (isRtl ? 'الأمتار المنجزة يومياً' : 'Daily meters drilled')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <AreaChart data={trendData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                <defs>
                  <linearGradient id="colorMeters" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6E2F16" stopOpacity={0.8} />
                    <stop offset="95%" stopColor="#6E2F16" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#D2A763" stopOpacity={0.6} />
                    <stop offset="95%" stopColor="#D2A763" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E8DCBD" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#7A6E5D' }} reversed={isRtl} />
                <YAxis tick={{ fontSize: 11, fill: '#7A6E5D' }} orientation={isRtl ? 'right' : 'left'} />
                <Tooltip
                  contentStyle={{ direction: isRtl ? 'rtl' : 'ltr', borderRadius: 8, border: '1px solid #E8DCBD', fontSize: 12 }}
                  formatter={function(value: any, name: any) {
                    if (name === 'meters') return [fmt(value) + ' ' + (isRtl ? 'م' : 'm'), isRtl ? 'الأمتار' : 'Meters']
                    if (name === 'revenue') return [fmtCurrency(value), isRtl ? 'الإيراد' : 'Revenue']
                    if (name === 'cost') return [fmtCurrency(value), isRtl ? 'التكلفة' : 'Cost']
                    if (name === 'profit') return [fmtCurrency(value), isRtl ? 'الربح' : 'Profit']
                    return [value, name]
                  }}
                />
                <Area type="monotone" dataKey="meters" stroke="#6E2F16" fillOpacity={1} fill="url(#colorMeters)" strokeWidth={2} />
                {seePricing && (
                <Area type="monotone" dataKey="revenue" stroke="#D2A763" fillOpacity={1} fill="url(#colorRevenue)" strokeWidth={2} />
                )}
                {/* v36: خط التكاليف اليومية في المنحنى */}
                {seePricing && (
                <Area type="monotone" dataKey="cost" stroke="#BA9C6F" fillOpacity={0} strokeWidth={2} strokeDasharray="4 3" />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wallet className="h-5 w-5 text-primary" />
              {isRtl ? 'توزيع التكاليف' : 'Cost Breakdown'}
            </CardTitle>
            <CardDescription>
              {isRtl
                ? (costsPeriod === 'month' ? 'حسب الفئة - هذا الشهر' : costsPeriod === 'year' ? 'حسب الفئة - هذا العام' : 'حسب الفئة - كل الفترات')
                : (costsPeriod === 'month' ? 'By category - this month' : costsPeriod === 'year' ? 'By category - this year' : 'By category - all time')}
            </CardDescription>
            {/* v36: الفواتير المسترجعة تحمل تواريخ تسجيلها الأصلية — بدّل النطاق لرؤيتها كلها */}
            <div className="flex gap-1.5 mt-1">
              {/* v113: أزرار حبّات ناعمة — المختار بخلفية برتقالية فاتحة بدل الصلبة */}
              <Button type="button" size="sm" variant={costsPeriod === 'month' ? 'default' : 'outline'} className={costsPeriod === 'month' ? 'rounded-full bg-orange-100 text-orange-700 hover:bg-orange-200 hover:text-orange-800' : 'rounded-full text-slate-500 hover:text-slate-700'} onClick={function() { setCostsPeriod('month') }}>
                {isRtl ? 'الشهر' : 'Month'}
              </Button>
              <Button type="button" size="sm" variant={costsPeriod === 'year' ? 'default' : 'outline'} className={costsPeriod === 'year' ? 'rounded-full bg-orange-100 text-orange-700 hover:bg-orange-200 hover:text-orange-800' : 'rounded-full text-slate-500 hover:text-slate-700'} onClick={function() { setCostsPeriod('year') }}>
                {isRtl ? 'العام' : 'Year'}
              </Button>
              <Button type="button" size="sm" variant={costsPeriod === 'all' ? 'default' : 'outline'} className={costsPeriod === 'all' ? 'rounded-full bg-orange-100 text-orange-700 hover:bg-orange-200 hover:text-orange-800' : 'rounded-full text-slate-500 hover:text-slate-700'} onClick={function() { setCostsPeriod('all') }}>
                {isRtl ? 'كل الفترات' : 'All time'}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {costsByCategory.length === 0 ? (
              <div className="h-[300px] flex items-center justify-center text-muted-foreground text-sm">
                {isRtl ? 'لا توجد بيانات' : 'No data'}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie
                    data={costsByCategory}
                    dataKey="amount"
                    nameKey="category"
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={90}
                    paddingAngle={2}
                  >
                    {costsByCategory.map(function(entry, idx) {
                      return <Cell key={idx} fill={categoryColors[entry.category] || '#A89B86'} />
                    })}
                  </Pie>
                  <Tooltip
                    contentStyle={{ direction: isRtl ? 'rtl' : 'ltr', borderRadius: 8, fontSize: 12 }}
                    formatter={function(value: any, _name: any, props: any) { return [fmtCurrency(value), categoryLabelsAr[props.payload.category] || props.payload.category] }}
                  />
                  <Legend
                    formatter={function(value) { return categoryLabelsAr[value] || value }}
                    wrapperStyle={{ fontSize: 11 }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <FolderKanban className="h-5 w-5 text-primary" />
                {isRtl ? 'تقدم المشاريع' : 'Project Progress'}
              </span>
              <Button variant="ghost" size="sm" onClick={function() { onNavigate('projects') }}>
                {isRtl ? 'عرض الكل' : 'View all'}
                <ArrowLeft className="h-4 w-4 mr-1 rtl:rotate-180" />
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 max-h-80 overflow-y-auto">
            {projects.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                {isRtl ? 'لا توجد مشاريع' : 'No projects'}
              </div>
            ) : (
              projects.map(function(p) {
                return (
                  <div key={p.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{p.name}</p>
                        <p className="text-xs text-muted-foreground">{p.code} • {p.client}</p>
                      </div>
                      <div className="text-left shrink-0">
                        <span className="font-semibold text-sm">{p.progress.toFixed(1)}%</span>
                      </div>
                    </div>
                    <Progress value={p.progress} className="h-2" />
                  </div>
                )
              })
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          {bestProject && (
            <Card className="bg-gradient-to-br from-emerald-50 to-emerald-50/50 border-emerald-200">
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center shrink-0">
                    <Trophy className="h-5 w-5 text-emerald-600" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-emerald-700 font-medium">{isRtl ? 'أفضل مشروع' : 'Best Project'}</p>
                    <p className="font-semibold truncate mt-0.5">{bestProject.name}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{bestProject.progress.toFixed(1)}% {isRtl ? 'إنجاز' : 'complete'}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {worstProject && worstProject.id !== bestProject?.id && (
            <Card className="bg-gradient-to-br from-orange-50 to-orange-50/50 border-orange-200">
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-orange-100 flex items-center justify-center shrink-0">
                    <AlertCircle className="h-5 w-5 text-orange-600" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-orange-700 font-medium">{isRtl ? 'أقل مشروع أداءً' : 'Worst Project'}</p>
                    <p className="font-semibold truncate mt-0.5">{worstProject.name}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{worstProject.progress.toFixed(1)}% {isRtl ? 'إنجاز' : 'complete'}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {stats.stoppedEquipment > 0 && (
            <Card className="bg-red-50/50 border-red-200">
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-red-100 flex items-center justify-center shrink-0">
                    <Wrench className="h-5 w-5 text-red-600" />
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold text-sm">{stats.stoppedEquipment} {isRtl ? 'معدة متوقفة' : 'Stopped Equipment'}</p>
                    <Button variant="link" size="sm" className="p-0 h-auto text-xs" onClick={function() { onNavigate('equipment') }}>
                      {isRtl ? 'عرض التفاصيل' : 'View details'}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-primary" />
                {isRtl ? 'التقارير الأخيرة' : 'Recent Reports'}
              </span>
              <Button variant="ghost" size="sm" onClick={function() { onNavigate('dailyReports') }}>
                {isRtl ? 'عرض الكل' : 'View all'}
                <ArrowLeft className="h-4 w-4 mr-1 rtl:rotate-180" />
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* v115: مساواة بطاقة «التقارير الأخيرة» مع «الأصول والمستأجرات» المجاورة —
                نفس البنية حرفياً: صف ملخص أعلى القائمة + قائمة بنفس الارتفاع القابل
                للتمرير + سطر إرشاد سفلي، وعرض كل التقارير لا 8 فقط */}
            <div className="flex items-center gap-2 flex-wrap pb-2 border-b">
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-muted px-2 py-1 rounded-full">
                {isRtl ? 'الإجمالي' : 'Total'}: {recentReports.length}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-emerald-50 text-emerald-700 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                {isRtl ? 'معتمد' : 'Approved'}: {reportStatusCounts.approved}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-sky-50 text-sky-700 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-sky-500 inline-block" />
                {isRtl ? 'مرسل' : 'Submitted'}: {reportStatusCounts.submitted}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-red-50 text-red-700 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-red-500 inline-block" />
                {isRtl ? 'مرفوض' : 'Rejected'}: {reportStatusCounts.rejected}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-slate-100 text-slate-600 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-slate-400 inline-block" />
                {isRtl ? 'مسودة' : 'Draft'}: {reportStatusCounts.draft}
              </span>
            </div>
            {/* v115: نفس ارتفاع قائمة الأصول المجاورة تماماً */}
            <div className="space-y-2 max-h-[420px] overflow-y-auto">
            {recentReports.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                {isRtl ? 'لا توجد تقارير' : 'No reports'}
              </div>
            ) : (
              recentReports.map(function(r) {
                return (
                  <div key={r.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-muted/50 transition">
                    <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                      <Calendar className="h-4 w-4 text-primary" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm truncate">{r.project?.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(r.reportDate).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US')}
                        {/* v46: يوم التقرير — التقارير الأخيرة في لوحة التحكم */}
                        {reportDayName(r.reportDate, isRtl) && (
                          <span className="text-[10px] text-muted-foreground/80"> ({reportDayName(r.reportDate, isRtl)})</span>
                        )}
                        {' • '}{r.driveLine?.lineNumber || '-'}
                      </p>
                    </div>
                    <div className="text-left shrink-0">
                      <p className="font-semibold text-sm">{fmtNum(r.dailyMeters)} {isRtl ? 'م' : 'm'}</p>
                      <Badge className={
                      'text-xs rounded-full px-2.5 ' +
                      (r.status === 'approved' ? 'bg-emerald-100 text-emerald-700 border-emerald-200' :
                       r.status === 'rejected' ? 'bg-red-100 text-red-700 border-red-200' :
                       r.status === 'submitted' ? 'bg-sky-100 text-sky-700 border-sky-200' :
                       'bg-slate-100 text-slate-600 border-slate-200')
                    }>
                        {r.status === 'approved' ? (isRtl ? 'معتمد' : 'Approved') :
                         r.status === 'submitted' ? (isRtl ? 'مرسل' : 'Submitted') :
                         r.status === 'rejected' ? (isRtl ? 'مرفوض' : 'Rejected') :
                         (isRtl ? 'مسودة' : 'Draft')}
                      </Badge>
                    </div>
                  </div>
                )
              })
            )}
            </div>
            {/* v115: سطر الإرشاد السفلي — مطابق لسطر قسم الأصول المجاور */}
            {recentReports.length > 6 && (
              <p className="text-center text-[11px] text-muted-foreground pt-1 border-t">
                {isRtl
                  ? 'التقارير مرتبة من الأحدث إلى الأقدم — مرّر داخل البطاقة لعرضها كلها'
                  : 'Reports are newest first — scroll inside the card to see them all'}
              </p>
            )}
          </CardContent>
        </Card>

        {/* v105: الأصول والمستأجرات — القسم الثاني في صفحة المعدات لم يكن
            يظهر في اللوحة إطلاقاً؛ الآن بطاقة مستقلة بنفس
            التسميات والألوان، وعرض الكل يفتح قسم المعدات نفسه
            v106: صف ملخص فوق القائمة + شارة «تعمل/متوقفة» لكل أصل —
            الأرقام تُحسب من القائمة كاملة (القديمة والجديدة معاً) فلا يُخفى شيء
            v112 (طلب صاحب الموقع): بطاقة «حالة المعدات» حُذفت ودمجت معداتها
            هنا — قسم واحد يعرض كل ما في النظام: معدات الشركة + الأصول
            + المستأجرات + المعار، والمتوقفة منها تظهر في أعلى القائمة،
            والملخص الموحد أعلى البطاقة يشمل الجميع */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Package className="h-5 w-5 text-primary" />
                {isRtl ? 'الأصول والمستأجرات' : 'Assets & Rentals'}
              </span>
              <Button variant="ghost" size="sm" onClick={function() { onNavigate('equipment') }}>
                {isRtl ? 'عرض الكل' : 'View all'}
                <ArrowLeft className="h-4 w-4 mr-1 rtl:rotate-180" />
              </Button>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* v106: صف الملخص — الأعداد الحقيقية لكل الحالات من كل السجلات */}
            <div className="flex items-center gap-2 flex-wrap pb-2 border-b">
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-muted px-2 py-1 rounded-full">
                {isRtl ? 'الإجمالي' : 'Total'}: {combinedSummary.total}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-emerald-50 text-emerald-700 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                {isRtl ? 'تعمل' : 'Working'}: {combinedSummary.working}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-medium bg-red-50 text-red-700 px-2 py-1 rounded-full">
                <span className="w-2 h-2 rounded-full bg-red-500 inline-block" />
                {isRtl ? 'متوقفة' : 'Not working'}: {combinedSummary.notWorking}
              </span>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                {isRtl ? 'ملك الشركة' : 'Owned'}: {combinedSummary.owned} • {isRtl ? 'مستأجر' : 'Rented'}: {combinedSummary.rented} • {isRtl ? 'معار' : 'Borrowed'}: {combinedSummary.borrowed} • {isRtl ? 'معدات الشركة' : 'Machines'}: {combinedSummary.machines}
              </span>
            </div>
            {/* v107: البطاقة أطول + إرشاد واضح — كانت الأصول الأقدم مخفية خلف
                التمرير فتبدو «غير موجودة» مقارنة بقسم المعدات الذي يعرض الكل */}
            <div className="space-y-2 max-h-[420px] overflow-y-auto">
            {mergedItems.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                {isRtl ? 'لا توجد معدات أو أصول' : 'No equipment or assets'}
              </div>
            ) : (
              mergedItems.map(function(item: any) {
                if (item._kind === 'equipment') {
                  // v112: صف معدة من جدول المعدات — نفس شكل بطاقة «حالة المعدات»
                  // السابقة حرفياً + شارة «معدات» لتمييز مصدرها في القائمة الموحدة
                  return (
                    <div key={'eq-' + item.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-muted/50 transition">
                      <div className={'w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ' +
                        (item.status === 'operational' ? 'bg-emerald-100' :
                         item.status === 'stopped' ? 'bg-red-100' : 'bg-orange-100')}>
                        <Wrench className={'h-4 w-4 ' +
                          (item.status === 'operational' ? 'text-emerald-600' :
                           item.status === 'stopped' ? 'text-red-600' : 'text-orange-600')} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{item.name}</p>
                        <p className="text-xs text-muted-foreground">{item.number} • {item.project?.name || '-'}</p>
                      </div>
                      <Badge variant="outline" className="text-[10px] text-muted-foreground shrink-0">
                        {isRtl ? 'معدات' : 'Machine'}
                      </Badge>
                      <Badge className={
                        'text-xs shrink-0 rounded-full px-2.5 ' +
                        (item.status === 'operational' ? 'bg-emerald-100 text-emerald-700 border-emerald-200' :
                         item.status === 'stopped' ? 'bg-red-100 text-red-700 border-red-200' :
                         'bg-amber-100 text-amber-700 border-amber-200')
                      }>
                        {item.status === 'operational' ? (isRtl ? 'تعمل' : 'Operational') :
                         item.status === 'stopped' ? (isRtl ? 'متوقفة' : 'Stopped') :
                         (isRtl ? 'تحتاج صيانة' : 'Maintenance')}
                      </Badge>
                    </div>
                  )
                }
                // v107: نفس تسميات صفحة المعدات ونفس احتياطياتها حرفياً
                var st = assetStatusLabels[item.status] || assetStatusFallback
                var ownership = assetOwnershipLabels[item.ownership] || assetOwnershipFallback
                var type = assetTypeLabels[item.itemType] || assetTypeFallback
                var isWorking = item.isOperational !== false
                var qty = Number(item.quantity) || 1
                // v107: نفس تفاصيل صف الأصل في القسم — الجهة/المسؤول/الإيجار/الإرجاع
                var extras: string[] = []
                if (item.supplier) extras.push((isRtl ? 'الجهة: ' : 'From: ') + item.supplier)
                if (item.responsible && item.responsible.name) extras.push((isRtl ? 'المسؤول: ' : 'Responsible: ') + item.responsible.name)
                if (item.ownership === 'rented' && Number(item.rentalCost) > 0) extras.push(item.rentalCost + ' ' + (isRtl ? 'ر.ع/شهر' : 'OMR/mo'))
                if (item.ownership === 'borrowed' && item.rentalEnd) extras.push((isRtl ? 'الإرجاع: ' : 'Return: ') + new Date(item.rentalEnd).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US'))
                return (
                  <div key={'as-' + item.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-muted/50 transition">
                    <div className={'w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ' +
                      (isWorking
                        ? (assetStatusColors[item.status] || 'bg-gray-100 text-gray-600')
                        : 'bg-red-100 text-red-600')}>
                      <Package className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm truncate">{item.name}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {(isRtl ? type.ar : type.en)} • {(isRtl ? ownership.ar : ownership.en)} • ×{qty}
                        {item.project?.name ? ' • ' + item.project.name : ''}
                      </p>
                      {extras.length > 0 && (
                        <p className="text-[11px] text-muted-foreground/80 truncate">{extras.join(' • ')}</p>
                      )}
                    </div>
                    {/* v106: شارة التشغيل — تعمل/متوقفة بوضوح لكل أصل */}
                    <Badge className={isWorking
                      ? 'bg-emerald-100 text-emerald-700 text-xs shrink-0 rounded-full px-2.5'
                      : 'bg-red-100 text-red-700 text-xs shrink-0 rounded-full px-2.5'}>
                      {isWorking ? (isRtl ? 'تعمل' : 'Working') : (isRtl ? 'متوقفة' : 'Not working')}
                    </Badge>
                    <Badge className={'text-xs shrink-0 rounded-full px-2.5 ' + (assetStatusSoft[item.status] || assetStatusSoftFallback)}>
                      {isRtl ? st.ar : st.en}
                    </Badge>
                  </div>
                )
              })
            )}
            </div>
            {mergedItems.length > 6 && (
              <p className="text-center text-[11px] text-muted-foreground pt-1 border-t">
                {isRtl
                  ? 'المعدات والأصول المتوقفة تظهر في أعلى القائمة، والبقية من الأحدث إلى الأقدم — مرّر داخل البطاقة لعرضها كلها'
                  : 'Stopped items appear at the top, the rest newest first — scroll inside the card to see them all'}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* v48: مراجعة فواتير المشتريات — الإدارة العليا ومدير النظام فقط */}
      {canReviewInvoices && (
        <div id="purchase-review" className="scroll-mt-24">
        <InvoicesReviewSection isRtl={isRtl} projects={(data && data.projects) || []} onChanged={fetchDashboard} />
        </div>
      )}
    </div>
  )
}

// v129: تحية حسب الوقت — تظهر في رأس اللوحة
function greeting(isRtl: boolean) {
  var h = new Date().getHours()
  if (h < 12) return isRtl ? 'صباح الخير' : 'Good morning'
  return isRtl ? 'مساء الخير' : 'Good evening'
}

// v129: بطاقة إحصاء بأسلوب زجاجي — أيقونة في دائرة بيضاء، القيمة كبيرة، والتسمية تحتها.
// البطاقة «المميزة» (featured) تأخذ تدرج الهوية البني لتشد العين لأهم رقم.
function StatCard({
  icon: Icon, label, value, subtext, color, bgColor, featured, secret,
}: {
  icon: any; label: string; value: string; subtext?: string; color: string; bgColor: string; featured?: boolean
  secret?: { shown: boolean; onToggle: () => void; isRtl: boolean }
}) {
  // v132: بطاقة سرية — تُخفى القيمة والسطر الفرعي حتى يضغط المستخدم على العين
  var masked = !!secret && !secret.shown
  return (
    <Card className={'lift py-0 overflow-hidden ' + (featured ? 'hero-surface relative !border-white/15' : '')}>
      <CardContent className="p-5 relative">
        <div className="flex items-start justify-between gap-3">
          <div className={'w-11 h-11 rounded-full flex items-center justify-center shrink-0 ' + (featured ? 'bg-white/15 ring-1 ring-white/20' : 'bg-white shadow-[0_2px_8px_-2px_rgb(82_66_40/0.18)] ring-1 ring-black/[0.03]')}>
            <Icon className={'h-5 w-5 ' + (featured ? 'text-white' : color)} />
          </div>
          {secret ? (
            <button
              type="button"
              onClick={secret.onToggle}
              aria-pressed={secret.shown}
              aria-label={secret.shown ? (secret.isRtl ? 'إخفاء الأرقام' : 'Hide amounts') : (secret.isRtl ? 'إظهار الأرقام' : 'Show amounts')}
              title={secret.shown ? (secret.isRtl ? 'إخفاء الأرقام' : 'Hide amounts') : (secret.isRtl ? 'إظهار الأرقام' : 'Show amounts')}
              className={'pressable -mt-1 -me-1 grid place-items-center h-9 w-9 rounded-full shrink-0 ' + (featured ? 'text-white/80 hover:text-white hover:bg-white/15' : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]')}
            >
              {secret.shown ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
            </button>
          ) : (
          <span aria-hidden="true" className={'mt-1 h-2 w-2 rounded-full ' + (featured ? 'bg-brand-gold' : bgColor)} />
          )}
        </div>
        <p key={masked ? 'm' : 'v'} className={'title-swap text-[26px] leading-none font-extrabold mt-5 truncate tabular-nums tracking-tight ' + (featured ? 'text-white' : 'text-foreground')}>{masked ? <span aria-label={secret!.isRtl ? 'مخفي' : 'Hidden'} className="tracking-[0.12em] select-none">••••••</span> : value}</p>
        <p className={'text-[13px] font-semibold mt-2.5 ' + (featured ? 'text-white/90' : 'text-foreground/85')}>{label}</p>
        {subtext && <p className={'text-xs mt-0.5 truncate ' + (featured ? 'text-white/65' : 'text-muted-foreground')}>{masked ? '••••' : subtext}</p>}
      </CardContent>
    </Card>
  )
}

function MiniStat({ icon: Icon, label, value, color, bg }: { icon: any; label: string; value: string; color: string; bg: string }) {
  return (
    <Card className="lift flex-1 min-w-[140px] py-0 rounded-2xl">
      <CardContent className="p-3">
        <div className="flex items-center gap-3">
          <div className={'w-9 h-9 rounded-full ' + bg + ' flex items-center justify-center shrink-0 ring-1 ring-black/[0.03]'}>
            <Icon className={'h-4 w-4 ' + color} />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] text-muted-foreground truncate">{label}</p>
            <p className="font-bold text-sm text-foreground truncate tabular-nums">{value}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}



// v48: قسم مراجعة فواتير المشتريات — يظهر في لوحة التحكم للإدارة العليا ومدير النظام
// الاعتماد يسجل الفاتورة تلقائياً في التكاليف (اختيار المشروع والتصنيف عند الاعتماد)
function InvoicesReviewSection({ isRtl, projects, onChanged }: { isRtl: boolean; projects: any[]; onChanged: () => void }) {
  const [invoices, setInvoices] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [viewImg, setViewImg] = useState<string | null>(null)
  const [projSel, setProjSel] = useState<Record<string, string>>({})
  const [catSel, setCatSel] = useState<Record<string, string>>({})

  const catLabels: Record<string, string> = {
    labor: isRtl ? 'أجور العمال' : 'Labor', housing: isRtl ? 'إسكان' : 'Housing',
    transport: isRtl ? 'نقل' : 'Transport', fuel: isRtl ? 'وقود' : 'Fuel',
    maintenance: isRtl ? 'صيانة' : 'Maintenance', parts: isRtl ? 'قطع غيار' : 'Parts',
    oil: isRtl ? 'زيوت' : 'Oil', safety: isRtl ? 'سلامة' : 'Safety',
    rental: isRtl ? 'إيجار' : 'Rental', other: isRtl ? 'أخرى' : 'Other',
  }

  async function fetchInvoices() {
    setLoading(true)
    try {
      const r = await authedFetch('/api/invoices-review')
      const d = await r.json()
      if (r.ok) setInvoices(d.purchases || [])
    } catch {} finally {
      setLoading(false)
    }
  }

  useEffect(function() {
    fetchInvoices()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function review(inv: any, action: 'approve' | 'reject') {
    var note: string | null = null
    if (action === 'reject') {
      note = window.prompt(isRtl ? 'سبب الرفض (اختياري):' : 'Rejection reason (optional):')
      if (note === null) return
    }
    setBusyId(inv.id)
    try {
      const r = await authedFetch('/api/invoices-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: inv.id, action: action,
          note: note || undefined,
          projectId: projSel[inv.id] || undefined,
          category: catSel[inv.id] || undefined,
        }),
      })
      const d = await r.json()
      if (r.ok) {
        toast.success(action === 'approve'
          ? (isRtl ? 'اعتُمدت الفاتورة وسُجلت في التكاليف تلقائياً' : 'Approved and recorded in Costs')
          : (isRtl ? 'تم رفض الفاتورة' : 'Invoice rejected'))
        fetchInvoices()
        onChanged()
      } else {
        toast.error(d.message || (isRtl ? 'فشل تسجيل المراجعة' : 'Review failed'))
      }
    } catch {
      toast.error(isRtl ? 'خطأ في الاتصال' : 'Connection error')
    } finally {
      setBusyId(null)
    }
  }

  var pending = invoices.filter(function(p) { return p.status === 'submitted' })
  var reviewed = invoices.filter(function(p) { return p.status !== 'submitted' })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between flex-wrap gap-2">
          <span className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-primary" />
            {isRtl ? 'مراجعة فواتير المشتريات' : 'Purchase Invoices Review'}
            {pending.length > 0 && <Badge className="text-xs rounded-full px-2.5 bg-orange-100 text-orange-700 border-orange-200">{pending.length}</Badge>}
          </span>
          <Button variant="ghost" size="sm" onClick={fetchInvoices}>
            <RefreshCw className="h-4 w-4" />
          </Button>
        </CardTitle>
        <CardDescription>
          {isRtl ? 'مراجعة فواتير مشتريات الموظفين واعتمادها — الاعتماد يسجلها تلقائياً في قسم التكاليف' : 'Review employee purchase invoices — approval records them in Costs automatically'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 max-h-[500px] overflow-y-auto">
        {loading ? (
          <div className="h-20 bg-muted animate-pulse rounded-lg" />
        ) : invoices.length === 0 ? (
          <p className="text-center text-xs text-muted-foreground py-6">
            {isRtl ? 'لا توجد فواتير للمراجعة' : 'No invoices to review'}
          </p>
        ) : (
          <>
            {pending.map(function(p) {
              return (
                <div key={p.id} className="p-3 rounded-lg border border-amber-200 bg-amber-50/40">
                  <div className="flex items-center gap-3 flex-wrap">
                    {p.invoiceImage && (
                      <img src={p.invoiceImage} alt="invoice" className="h-14 w-14 rounded-lg object-cover border cursor-pointer shrink-0" onClick={function() { setViewImg(p.invoiceImage) }} />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-sm">
                        {p.title} — <span className="font-bold">{p.amount} ر.ع</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {isRtl ? 'الموظف' : 'Employee'}: {p.user ? (isRtl ? p.user.name : (p.user.nameEn || p.user.name)) : '-'}
                        {' • '}{p.submittedAt ? new Date(p.submittedAt).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US') : ''}
                        {p.notes ? (' • ' + p.notes) : ''}
                      </p>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <Button size="sm" variant="outline" className="text-emerald-700 border-emerald-200 hover:bg-emerald-50 hover:text-emerald-800" disabled={busyId === p.id} onClick={function() { review(p, 'approve') }}>
                        {busyId === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 ml-1" />}
                        {isRtl ? 'اعتماد' : 'Approve'}
                      </Button>
                      <Button size="sm" variant="outline" className="text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700" disabled={busyId === p.id} onClick={function() { review(p, 'reject') }}>
                        <X className="h-4 w-4 ml-1" />
                        {isRtl ? 'رفض' : 'Reject'}
                      </Button>
                    </div>
                  </div>
                  {/* اختيار المشروع والتصنيف عند الاعتماد — يحدد سجل التكلفة */}
                  <div className="flex items-center gap-2 mt-2 flex-wrap">
                    <select
                      className="text-xs border rounded px-2 py-1 bg-background"
                      value={projSel[p.id] || ''}
                      onChange={function(e) { setProjSel(function(prev) { return { ...prev, [p.id]: e.target.value } }) }}
                    >
                      <option value="">{isRtl ? 'المشروع: بدون مشروع' : 'Project: none'}</option>
                      {projects.map(function(pr: any) {
                        return <option key={pr.id} value={pr.id}>{pr.name}</option>
                      })}
                    </select>
                    <select
                      className="text-xs border rounded px-2 py-1 bg-background"
                      value={catSel[p.id] || 'other'}
                      onChange={function(e) { setCatSel(function(prev) { return { ...prev, [p.id]: e.target.value } }) }}
                    >
                      {Object.keys(catLabels).map(function(k) {
                        return <option key={k} value={k}>{isRtl ? 'التصنيف: ' : 'Category: '}{catLabels[k]}</option>
                      })}
                    </select>
                    <button type="button" className="text-xs text-primary underline" onClick={function() { if (p.invoiceImage) setViewImg(p.invoiceImage) }}>
                      {isRtl ? 'عرض الفاتورة' : 'View invoice'}
                    </button>
                  </div>
                </div>
              )
            })}
            {reviewed.map(function(p) {
              return (
                <div key={p.id} className="p-2.5 rounded-lg border opacity-75">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium">{p.title} — {p.amount} ر.ع</p>
                    <Badge className={'text-xs rounded-full px-2.5 ' + (p.status === 'approved' ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : 'bg-red-100 text-red-700 border-red-200')}>
                      {p.status === 'approved' ? (isRtl ? 'معتمدة' : 'Approved') : (isRtl ? 'مرفوضة' : 'Rejected')}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {p.user ? (isRtl ? p.user.name : (p.user.nameEn || p.user.name)) : '-'}
                      {p.reviewedBy ? (isRtl ? ' • راجعها: ' : ' • reviewed by: ') + (isRtl ? p.reviewedBy.name : (p.reviewedBy.nameEn || p.reviewedBy.name)) : ''}
                    </span>
                  </div>
                </div>
              )
            })}
          </>
        )}
      </CardContent>
      {/* نافذة عرض الفاتورة */}
      <Dialog open={!!viewImg} onOpenChange={function(open) { if (!open) setViewImg(null) }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{isRtl ? 'صورة الفاتورة' : 'Invoice image'}</DialogTitle>
          </DialogHeader>
          {viewImg && <img src={viewImg} alt="invoice" className="w-full max-h-[70vh] object-contain rounded-lg" />}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

// v59: قسم «تقارير بانتظار الاعتماد» — يعرض فقط التقارير المسلّمة (submitted)
// الاعتماد أو الرفض يتم من هنا مباشرة، مع حوار يعرض كل تفاصيل التقرير
// (الإنتاج + الحضور + المرفقات + السلامة المرتبطة) دون الانتقال لقسم التقارير
// اليومية. بعد الاعتماد أو الرفض يختفي التقرير من القائمة فوراً.
function PendingApprovalsSection({ isRtl, onChanged }: { isRtl: boolean; onChanged: () => void }) {
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const weatherLabels: Record<string, { ar: string; en: string }> = {
    sunny: { ar: 'مشمس', en: 'Sunny' },
    cloudy: { ar: 'غائم', en: 'Cloudy' },
    rainy: { ar: 'ممطر', en: 'Rainy' },
    windy: { ar: 'رياح', en: 'Windy' },
  }

  async function load() {
    setLoading(true)
    setError(null)
    try {
      // نمط v56: ردود المنصة غير JSON تُكشف برسالة واضحة بدل الابتلاع الصامت
      const r = await authedFetch('/api/daily-reports?status=submitted&limit=100')
      const body = await r.json().catch(() => null)
      if (!r.ok || !body) throw new Error((body && body.message) || ('HTTP ' + r.status))
      if (body.error) throw new Error(body.message || body.error)
      setItems(Array.isArray(body.reports) ? body.reports : [])
    } catch (e: any) {
      setError(e?.message || (isRtl ? 'فشل تحميل التقارير' : 'Failed to load reports'))
    } finally {
      setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])

  async function act(id: string, action: 'approve' | 'reject') {
    if (action === 'reject' && !window.confirm(isRtl
      ? 'رفض هذا التقرير؟ سيُعاد لمنشئه مع إشعار، ويختفي من قائمة الاعتماد'
      : 'Reject this report? The creator will be notified and it leaves the queue')) return
    setBusyId(id + ':' + action)
    try {
      const r = await authedFetch('/api/daily-reports/' + id + '/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const body = await r.json().catch(() => null)
      if (!r.ok) throw new Error((body && body.message) || ('HTTP ' + r.status))
      toast.success(action === 'approve'
        ? (isRtl ? 'تم اعتماد التقرير بنجاح' : 'Report approved')
        : (isRtl ? 'تم رفض التقرير' : 'Report rejected'))
      // القرار نُفِّذ → التقرير يختفي من القائمة فوراً
      setItems(function(prev) { return prev.filter(function(x) { return x.id !== id }) })
      if (detailId === id) setDetailId(null)
      onChanged()
    } catch (e: any) {
      toast.error(e?.message || (isRtl ? 'فشل تنفيذ العملية' : 'Action failed'))
    } finally {
      setBusyId(null)
    }
  }

  async function openDetail(id: string) {
    setDetailId(id)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)
    try {
      const r = await authedFetch('/api/daily-reports/' + id)
      const body = await r.json().catch(() => null)
      if (!r.ok || !body) throw new Error((body && body.message) || ('HTTP ' + r.status))
      setDetail(body.report)
    } catch (e: any) {
      setDetailError(e?.message || (isRtl ? 'فشل تحميل التفاصيل' : 'Failed to load details'))
    } finally {
      setDetailLoading(false)
    }
  }

  function closeDetail() { setDetailId(null); setDetail(null); setDetailError(null) }

  const fmt = (n: number) => (n || 0).toLocaleString(isRtl ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1 })

  function DetailRow({ label, value }: { label: string; value: any }) {
    if (value === null || value === undefined || value === '') return null
    return (
      <div className="flex items-start justify-between gap-3 py-1.5 border-b border-border/40 last:border-0">
        <span className="text-xs text-muted-foreground shrink-0">{label}</span>
        <span className="text-sm font-medium break-words">{String(value)}</span>
      </div>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between flex-wrap gap-2">
          <span className="flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-primary" />
            {isRtl ? 'تقارير بانتظار الاعتماد' : 'Reports Awaiting Approval'}
            <Badge variant="secondary">{items.length}</Badge>
          </span>
          <Button variant="ghost" size="sm" onClick={load}>
            <RefreshCw className={'h-4 w-4 ml-2' + (loading ? ' animate-spin' : '')} />
            {isRtl ? 'تحديث' : 'Refresh'}
          </Button>
        </CardTitle>
        <CardDescription>
          {isRtl
            ? 'تظهر هنا فقط التقارير المسلّمة التي تحتاج قرارك — اعتمدها أو ارفضها من هنا مباشرة مع مشاهدة كل تفاصيلها، وبعد القرار تختفي من القائمة'
            : 'Only submitted reports awaiting your decision appear here — approve or reject directly with full details; they leave the list once decided'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            {isRtl ? 'جارٍ التحميل...' : 'Loading...'}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-3 py-6">
            <p className="text-sm text-red-600">{(isRtl ? 'تعذّر تحميل التقارير: ' : 'Failed to load: ') + error}</p>
            <Button variant="outline" size="sm" onClick={load}>{isRtl ? 'إعادة المحاولة' : 'Retry'}</Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-500" />
            <p className="text-sm text-muted-foreground">
              {isRtl ? 'لا توجد تقارير بانتظار الاعتماد — كل شيء تم البتّ فيه' : 'Nothing awaiting approval — all caught up'}
            </p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[420px] overflow-y-auto">
            {items.map(function(r) {
              return (
                <div key={r.id} className="flex items-center gap-3 p-3 rounded-lg border hover:bg-muted/40 transition flex-wrap">
                  <div className="w-10 h-10 rounded-lg bg-amber-100 flex items-center justify-center shrink-0">
                    <Calendar className="h-4 w-4 text-amber-600" />
                  </div>
                  <div className="flex-1 min-w-[180px]">
                    <p className="font-medium text-sm truncate">{(r.project && r.project.name) || '-'}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(r.reportDate).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US')}
                      {reportDayName(r.reportDate, isRtl) ? ' (' + reportDayName(r.reportDate, isRtl) + ')' : ''}
                      {' • '}{isRtl ? 'خط' : 'Line'} {(r.driveLine && r.driveLine.lineNumber) || '-'}
                      {' • '}{fmt(r.dailyMeters)} {isRtl ? 'م' : 'm'}
                      {r.createdBy && r.createdBy.name ? ' • ' + (isRtl ? 'أنشأه: ' : 'By: ') + r.createdBy.name : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    <Button variant="outline" size="sm" onClick={() => openDetail(r.id)}>
                      {isRtl ? 'التفاصيل' : 'Details'}
                    </Button>
                    <Button variant="outline" size="sm" className="text-emerald-600" disabled={!!busyId} onClick={() => act(r.id, 'approve')}>
                      {busyId === r.id + ':approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 ml-1" />}
                      {isRtl ? 'اعتماد' : 'Approve'}
                    </Button>
                    <Button variant="outline" size="sm" className="text-destructive" disabled={!!busyId} onClick={() => act(r.id, 'reject')}>
                      {busyId === r.id + ':reject' ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4 ml-1" />}
                      {isRtl ? 'رفض' : 'Reject'}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>

      {/* حوار التفاصيل الكاملة — كل بيانات التقرير دون مغادرة لوحة التحكم */}
      <Dialog open={!!detailId} onOpenChange={function(open) { if (!open) closeDetail() }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-primary" />
              {isRtl ? 'تفاصيل التقرير اليومي' : 'Daily Report Details'}
            </DialogTitle>
          </DialogHeader>
          {detailLoading ? (
            <div className="flex items-center justify-center py-10 gap-2 text-muted-foreground text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              {isRtl ? 'جارٍ تحميل التفاصيل...' : 'Loading details...'}
            </div>
          ) : detailError ? (
            <div className="flex flex-col items-center gap-3 py-6">
              <p className="text-sm text-red-600">{(isRtl ? 'تعذّر تحميل التفاصيل: ' : 'Failed to load details: ') + detailError}</p>
              {detailId && <Button variant="outline" size="sm" onClick={() => openDetail(detailId)}>{isRtl ? 'إعادة المحاولة' : 'Retry'}</Button>}
            </div>
          ) : detail ? (
            <div className="space-y-4">
              <div>
                <p className="text-xs font-semibold text-muted-foreground mb-1">{isRtl ? 'معلومات عامة' : 'General'}</p>
                <DetailRow label={isRtl ? 'المشروع' : 'Project'} value={detail.project && detail.project.name} />
                <DetailRow label={isRtl ? 'التاريخ' : 'Date'} value={new Date(detail.reportDate).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US') + (reportDayName(detail.reportDate, isRtl) ? ' (' + reportDayName(detail.reportDate, isRtl) + ')' : '')} />
                <DetailRow label={isRtl ? 'خط الحفر' : 'Drive line'} value={detail.driveLine ? ('خط ' + (detail.driveLine.lineNumber || '-') + ' — ' + (detail.driveLine.startPoint || '-') + ' ← ' + (detail.driveLine.endPoint || '-')) : (isRtl ? 'بدون خط حفر' : 'No line')} />
                <DetailRow label={isRtl ? 'الطقس' : 'Weather'} value={detail.weather ? ((weatherLabels[detail.weather] && weatherLabels[detail.weather][isRtl ? 'ar' : 'en']) || detail.weather) : null} />
                <DetailRow label={isRtl ? 'أنشأه' : 'Created by'} value={(detail.createdBy && (detail.createdBy.name || detail.createdBy.nameEn)) || null} />
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground mb-1">{isRtl ? 'الإنتاج' : 'Production'}</p>
                <DetailRow label={isRtl ? 'وقت العمل' : 'Work hours'} value={(detail.workStartTime || detail.workEndTime) ? ((detail.workStartTime || '-') + ' ← ' + (detail.workEndTime || '-')) : null} />
                <DetailRow label={isRtl ? 'ساعات التشغيل' : 'Operating hours'} value={detail.operatingHours != null ? String(detail.operatingHours) : null} />
                <DetailRow label={isRtl ? 'ساعات التوقف' : 'Stoppage hours'} value={detail.stoppageHours ? (String(detail.stoppageHours) + (detail.stoppageReason ? ' — ' + detail.stoppageReason : '')) : null} />
                <DetailRow label={isRtl ? 'القراءة الابتدائية' : 'Start reading'} value={detail.startReading ? (fmt(detail.startReading) + ' م') : null} />
                <DetailRow label={isRtl ? 'القراءة النهائية' : 'End reading'} value={detail.endReading ? (fmt(detail.endReading) + ' م') : null} />
                <DetailRow label={isRtl ? 'أمتار اليوم' : 'Daily meters'} value={fmt(detail.dailyMeters) + ' م'} />
                <DetailRow label={isRtl ? 'الإجمالي' : 'Total meters'} value={detail.totalMeters ? (fmt(detail.totalMeters) + ' م') : null} />
                <DetailRow label={isRtl ? 'الأنابيب المركبة' : 'Pipes installed'} value={detail.pipesInstalled ? String(detail.pipesInstalled) : null} />
                <DetailRow label={isRtl ? 'التربة' : 'Soil'} value={detail.soilExcavated} />
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground mb-1">{isRtl ? 'الحضور والملاحظات' : 'Attendance & notes'}</p>
                <DetailRow label={isRtl ? 'عدد العمال' : 'Workers'} value={detail.workersCount ? String(detail.workersCount) : null} />
                <DetailRow label={isRtl ? 'الحاضرون' : 'Attendees'} value={detail.attendees} />
                <DetailRow label={isRtl ? 'الغائبون' : 'Absentees'} value={detail.absentees} />
                <DetailRow label={isRtl ? 'ملاحظات الحضور' : 'Attendance notes'} value={detail.attendanceNotes} />
                <DetailRow label={isRtl ? 'ملاحظات الإنتاج' : 'Production notes'} value={detail.productionNotes} />
                <DetailRow label={isRtl ? 'المشاكل' : 'Problems'} value={detail.problems} />
              </div>
              {Array.isArray(detail.attachments) && detail.attachments.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1">{isRtl ? ('المرفقات (' + detail.attachments.length + ')') : ('Attachments (' + detail.attachments.length + ')')}</p>
                  <div className="grid grid-cols-3 gap-2">
                    {detail.attachments.map(function(a: any) {
                      return a.fileType === 'image' ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={a.id} src={a.url} alt={a.fileName || ''} className="w-full h-20 object-cover rounded-md border" />
                      ) : (
                        <div key={a.id} className="h-20 rounded-md border flex items-center justify-center text-xs text-muted-foreground p-1 text-center truncate">{a.fileName || (isRtl ? 'ملف' : 'File')}</div>
                      )
                    })}
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2 pt-2 border-t">
                <Button className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white" disabled={!!busyId} onClick={() => act(detail.id, 'approve')}>
                  {busyId === detail.id + ':approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 ml-1" />}
                  {isRtl ? 'اعتماد التقرير' : 'Approve report'}
                </Button>
                <Button variant="outline" className="flex-1 text-destructive" disabled={!!busyId} onClick={() => act(detail.id, 'reject')}>
                  {busyId === detail.id + ':reject' ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4 ml-1" />}
                  {isRtl ? 'رفض التقرير' : 'Reject report'}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

