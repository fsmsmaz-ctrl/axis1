'use client'

import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useAppStore } from '@/lib/store'
import { hasPermission, MODULE_PERMISSIONS, MODULE_PERMISSION_LABELS, REPORT_PERMISSIONS, REPORT_LABELS, canAccessDashboard, canViewPricing, SYSTEM_ADMIN_EMAIL, HR_MANAGE_PERMISSION_KEY, canManageUsers, canAssignRoleTo, canManageTargetAccount, type SessionUser } from '@/lib/auth'
// v96: مصفوفة الصلاحيات النقية (افتراضات الدور/الفعلي/التبديل) نُقلت إلى طبقة النطاق
import { getRoleDefaults, getEffective, togglePerm } from '@/domain/permissions'
import { clearStoredToken, authedFetch } from '@/lib/api-client'
// v95: طبقة إدارة الحالة المركزية — ذاكرة قراءة بمدة صلاحية ومنع تكرار الطلبات
import { cachedGet } from '@/application/data-cache'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  LayoutDashboard, FolderKanban, GitBranch, FileText, ShieldCheck,
  Wrench, DollarSign, CheckCircle2, FileBarChart, TrendingUp, ListChecks,
  Bell, LogOut, Menu, X, Globe,
  AlertTriangle, ChevronLeft, UserPlus, Users, Loader2, Shield, Pencil, Trash2, Check,
  ShieldAlert, Eye, UserCircle, Library, GanttChart
} from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { SectionErrorBoundary } from '@/components/section-error-boundary'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import dynamic from 'next/dynamic'

type PageId =
  | 'dashboard' | 'projects' | 'driveLines' | 'dailyReports' | 'safety'
  | 'equipment' | 'costs' | 'finishings' | 'tasks' | 'reports' | 'performance' | 'notifications'
  | 'oversight' | 'libraries' | 'machinePlans'
  | 'profile'

interface NavItem {
  id: PageId
  labelAr: string
  labelEn: string
  icon: any
  resource: string
}

const navItems: NavItem[] = [
  { id: 'dashboard', labelAr: 'لوحة التحكم', labelEn: 'Dashboard', icon: LayoutDashboard, resource: 'dashboard' },
  { id: 'projects', labelAr: 'المشاريع', labelEn: 'Projects', icon: FolderKanban, resource: 'projects' },
  { id: 'driveLines', labelAr: 'خطوط الحفر', labelEn: 'Drive Lines', icon: GitBranch, resource: 'drive_lines' },
  // v121: «خطة عمل الماكينات» — مخطط زمني تفاعلي ضمن العمليات: مشاهدة للجميع (ومنهم الزائر) والإدارة لحساب مدير الخطة
  { id: 'machinePlans', labelAr: 'خطة عمل الماكينات', labelEn: 'Machines Work Plan', icon: GanttChart, resource: 'machine_plans' },
  { id: 'dailyReports', labelAr: 'التقارير اليومية', labelEn: 'Daily Reports', icon: FileText, resource: 'daily_reports' },
  { id: 'safety', labelAr: 'السلامة', labelEn: 'Safety', icon: ShieldCheck, resource: 'safety' },
  { id: 'equipment', labelAr: 'المعدات', labelEn: 'Equipment', icon: Wrench, resource: 'equipment' },
  // v117: الاسم الجديد «التكاليف» — القسم للتكاليف فقط (أُخفي منه الإيرادات والأرباح)
  { id: 'costs', labelAr: 'التكاليف', labelEn: 'Costs', icon: DollarSign, resource: 'costs' },
  { id: 'finishings', labelAr: 'التشطيبات', labelEn: 'Finishings', icon: CheckCircle2, resource: 'finishings' },
  { id: 'tasks', labelAr: 'إدارة المهام', labelEn: 'Task Management', icon: ListChecks, resource: 'tasks' },
  // v97: «المكتبات» — قسم عام يظهر لكل الموظفين (كل موظف ينشئ مكتباته وأقسامه الخاصة/العامة)
  { id: 'libraries', labelAr: 'المكتبات', labelEn: 'Libraries', icon: Library, resource: 'libraries' },
  { id: 'performance', labelAr: 'تقييم الأداء', labelEn: 'Performance', icon: TrendingUp, resource: 'performance' },
  { id: 'reports', labelAr: 'التقارير', labelEn: 'Reports', icon: FileBarChart, resource: 'reports' },
  { id: 'oversight', labelAr: 'الرقابة العملية', labelEn: 'Operational Control', icon: Eye, resource: 'oversight' },
  { id: 'notifications', labelAr: 'التنبيهات', labelEn: 'Notifications', icon: Bell, resource: 'notifications' },
  // v62: قسما «ملفي الوظيفي» و«الإجازات» حُذفا نهائياً — بيانات كل موظف ورصيد إجازاته في الملف الشخصي فقط
  // v48/v51: الملف الشخصي — يبقى هنا لعنوان الصفحة فقط، ولا يُعرض ضمن قائمة الأقسام (يُفتح من بطاقة المستخدم أسفل الشريط)
  { id: 'profile', labelAr: 'الملف الشخصي', labelEn: 'Profile', icon: UserCircle, resource: 'profile' },
]

const roleLabels: Record<string, { ar: string; en: string }> = {
  top_management: { ar: 'الإدارة العليا', en: 'Top Management' },
  project_manager: { ar: 'مدير المشروع', en: 'Project Manager' },
  site_engineer: { ar: 'مهندس الموقع', en: 'Site Engineer' },
  hse_officer: { ar: 'مسؤول السلامة', en: 'HSE Officer' },
  foreman: { ar: 'المشرف', en: 'Foreman' },
  // v85: رتبة «عامل» — أدنى رتبة تشغيلية أسفل المشرف (قراءة فقط)
  worker: { ar: 'عامل', en: 'Worker' },
  // v89: رتبة «حامل التصريح» — رتبة ميدانية قراءة فقط
  permit_holder: { ar: 'حامل التصريح', en: 'Permit Holder' },
  // v92: «المحاسب» أصبح «المدير المالي والإداري» (المفتاح الداخلي accountant ثابت)
  accountant: { ar: 'المدير المالي والإداري', en: 'Financial & Administrative Manager' },
  // v52: زائر — قراءة فقط لخطوط الحفر وبلا أسعار
  visitor: { ar: 'زائر', en: 'Visitor' },
}

const ROLES = [
  { value: 'top_management', ar: 'الإدارة العليا', en: 'Top Management' },
  { value: 'project_manager', ar: 'مدير المشروع', en: 'Project Manager' },
  { value: 'site_engineer', ar: 'مهندس الموقع', en: 'Site Engineer' },
  { value: 'hse_officer', ar: 'مسؤول السلامة HSE', en: 'HSE Officer' },
  { value: 'foreman', ar: 'المشرف / الفورمان', en: 'Foreman' },
  // v85: رتبة «عامل»
  { value: 'worker', ar: 'عامل', en: 'Worker' },
  // v89: رتبة «حامل التصريح»
  { value: 'permit_holder', ar: 'حامل التصريح', en: 'Permit Holder' },
  // v92: «المحاسب» أصبح «المدير المالي والإداري» (المفتاح الداخلي accountant ثابت)
  { value: 'accountant', ar: 'المدير المالي والإداري', en: 'Financial & Administrative Manager' },
  // v52: زائر
  { value: 'visitor', ar: 'زائر', en: 'Visitor' },
]

// v95: شاشة انتظار موحدة تظهر لحظة تبديل القسم بدل الفراغ الأبيض
// v129: هيكل مبدئي للقسم بوميض لامع — يرى المستخدم شكل الصفحة القادمة بدل دوّار في فراغ
function SectionLoader() {
  return (
    <div className="space-y-5" aria-busy="true" role="status">
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-2.5 flex-1">
          <div className="skeleton-shimmer h-7 w-48 rounded-xl" />
          <div className="skeleton-shimmer h-4 w-72 max-w-full rounded-lg" />
        </div>
        <div className="skeleton-shimmer h-9 w-28 rounded-full" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map(function (i) {
          return (
            <div key={i} className="glass rounded-3xl p-5 space-y-3">
              <div className="skeleton-shimmer h-10 w-10 rounded-full" />
              <div className="skeleton-shimmer h-7 w-24 rounded-lg" />
              <div className="skeleton-shimmer h-3.5 w-32 rounded-md" />
            </div>
          )
        })}
      </div>
      <div className="glass rounded-3xl p-5 space-y-3">
        {[0, 1, 2, 3, 4].map(function (i) {
          return <div key={i} className="skeleton-shimmer h-12 w-full rounded-2xl" />
        })}
      </div>
      <span className="sr-only">جارٍ التحميل…</span>
    </div>
  )
}

const DashboardPage = dynamic(() => import('@/components/pages/dashboard-page'), { ssr: false, loading: SectionLoader })
const ProjectsPage = dynamic(() => import('@/components/pages/projects-page'), { ssr: false, loading: SectionLoader })
const DriveLinesPage = dynamic(() => import('@/components/pages/drive-lines-page'), { ssr: false, loading: SectionLoader })
// v121: خطة عمل الماكينات — مخطط Gantt تفاعلي
const MachinePlansPage = dynamic(() => import('@/components/pages/machines-plan-page'), { ssr: false, loading: SectionLoader })
const DailyReportsPage = dynamic(() => import('@/components/pages/daily-reports-page'), { ssr: false, loading: SectionLoader })
const SafetyPage = dynamic(() => import('@/components/pages/safety-page'), { ssr: false, loading: SectionLoader })
const EquipmentPage = dynamic(() => import('@/components/pages/equipment-page'), { ssr: false, loading: SectionLoader })
const CostsPage = dynamic(() => import('@/components/pages/costs-page'), { ssr: false, loading: SectionLoader })
const FinishingsPage = dynamic(() => import('@/components/pages/finishings-page'), { ssr: false, loading: SectionLoader })
const TasksPage = dynamic(() => import('@/components/pages/tasks-page'), { ssr: false, loading: SectionLoader })
// v97: المكتبات
const LibrariesPage = dynamic(() => import('@/components/pages/libraries-page'), { ssr: false, loading: SectionLoader })
const PerformancePage = dynamic(() => import('@/components/pages/performance-page'), { ssr: false, loading: SectionLoader })
const ReportsPage = dynamic(() => import('@/components/pages/reports-page'), { ssr: false, loading: SectionLoader })
const NotificationsPage = dynamic(() => import('@/components/pages/notifications-page'), { ssr: false, loading: SectionLoader })
const OversightPage = dynamic(() => import('@/components/pages/oversight-page'), { ssr: false, loading: SectionLoader })
// v48: الملف الشخصي
const ProfilePage = dynamic(() => import('@/components/pages/profile-page'), { ssr: false, loading: SectionLoader })

// v95: تحميل مسبق لشفرة الأقسام عند تمرير المؤشر أو أول لمسة على رابط القسم —
// تنزل حزمة القسم قبل النقر فيصبح الانتقال شبه فوري. لا يغيّر أي سلوك:
// لو فشل التحميل المسبق يتجاهل بصمت ويعيد المتصفح المحاولة عند النقر الفعلي.
const PAGE_CHUNK_PRELOADS: Record<string, () => Promise<unknown>> = {
  dashboard: () => import('@/components/pages/dashboard-page'),
  projects: () => import('@/components/pages/projects-page'),
  driveLines: () => import('@/components/pages/drive-lines-page'),
  machinePlans: () => import('@/components/pages/machines-plan-page'),
  dailyReports: () => import('@/components/pages/daily-reports-page'),
  safety: () => import('@/components/pages/safety-page'),
  equipment: () => import('@/components/pages/equipment-page'),
  costs: () => import('@/components/pages/costs-page'),
  finishings: () => import('@/components/pages/finishings-page'),
  tasks: () => import('@/components/pages/tasks-page'),
  libraries: () => import('@/components/pages/libraries-page'),
  performance: () => import('@/components/pages/performance-page'),
  reports: () => import('@/components/pages/reports-page'),
  notifications: () => import('@/components/pages/notifications-page'),
  oversight: () => import('@/components/pages/oversight-page'),
  profile: () => import('@/components/pages/profile-page'),
}

function preloadPageChunk(id: string) {
  try {
    const loader = PAGE_CHUNK_PRELOADS[id]
    if (loader) loader().catch(() => {})
  } catch {
    // تجاهل — التحميل المسبق تحسيني فقط
  }
}

export default function AppShell() {
  const user = useAppStore((s) => s.user)
  const setUser = useAppStore((s) => s.setUser)
  const token = useAppStore((s) => s.token)
  const language = useAppStore((s) => s.language)
  const setLanguage = useAppStore((s) => s.setLanguage)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)
  const [currentPage, setCurrentPage] = useState<PageId>('dashboard')
  const [notifications, setNotifications] = useState<any[]>([])
  const [userDialogOpen, setUserDialogOpen] = useState(false)
  const [formData, setFormData] = useState({ email: '', name: '', nameEn: '', password: '', role: 'site_engineer', phone: '', permissions: {} as Record<string, boolean> })
  const [createLoading, setCreateLoading] = useState(false)
  const [createError, setCreateError] = useState('')
  const [remainingSlots, setRemainingSlots] = useState(50)
  const [existingUsers, setExistingUsers] = useState<any[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [dialogTab, setDialogTab] = useState<'create' | 'list' | 'edit'>('create')
  const [editingUser, setEditingUser] = useState<any>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)

  useEffect(() => {
    // v70: كان الرمز null دائماً فتوقف جلب التنبيهات — الكوكي httpOnly هو الجلسة
    if (!user) return
    let active = true
    // v95 إدارة الحالة المركزية: الجلب عبر ذاكرة data-cache — التنقل السريع بين
    // الأقسام خلال 20 ثانية يقرأ النسخة المخزنة فوراً بدل طلب شبكي لكل تنقل،
    // والنداءات المتوازية تتشارك طلباً واحداً. المهلة الدورية 60 ثانية كما هي،
    // وعمليات «تعليم كمقروء» في قسم التنبيهات تُبطل الذاكرة فتُجلب نسخة حية تالياً.
    const loadUnread = () => {
      cachedGet<any>('/api/notifications?unreadOnly=true')
        .then(data => { if (active) setNotifications(data?.notifications || []) })
        .catch(() => {})
    }
    loadUnread()
    // تحديث دوري كل 60 ثانية لمزامنة التنبيهات الجديدة
    const interval = setInterval(loadUnread, 60000)
    return () => { active = false; clearInterval(interval) }
  }, [user, currentPage])

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language
      document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr'
    }
  }, [language])

  // التنقل عبر التنبيهات: يلتقط حدث axis:goto-page الصادر من صفحة التنبيهات
  // وينتقل إلى الصفحة المرتبطة بالتنبيه (مثل dailyReports / driveLines)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (typeof detail === 'string' && detail) {
        // v62: القسمان «ملفي الوظيفي» و«الإجازات» حُذفا — روابط الإشعارات القديمة تفتح الملف الشخصي
        if (detail === 'hrFile' || detail === 'hrLeave') { setCurrentPage('profile'); return }
        setCurrentPage(detail as PageId)
      }
    }
    window.addEventListener('axis:goto-page', handler)
    return () => window.removeEventListener('axis:goto-page', handler)
  }, [])

  // v98: فتح «رابط الوصول» — رابط قسم مكتبة يحمل sec= يفتح قسم المكتبات
  // تلقائياً عند الإقلاع، وصفحة المكتبات نفسها تقرأ sec/t وتفتح القسم مباشرة
  // (التحقق النهائي من التوكن في الخادم — لا ثقة بالواجهة)
  useEffect(() => {
    try {
      var sp = new URLSearchParams(window.location.search)
      // v100: رابط قسم (sec=) أو رابط مكتبة (lib= + t=) — كلاهما يفتح قسم المكتبات
      if (sp.get('sec') || (sp.get('lib') && sp.get('t'))) setCurrentPage('libraries')
    } catch {}
  }, [])

  // منع تمرير الصفحة الخلفية أثناء فتح القائمة الجانبية على الهاتف
  useEffect(() => {
    if (sidebarOpen && typeof window !== 'undefined' && window.innerWidth < 1024) {
      const prev = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => { document.body.style.overflow = prev }
    }
  }, [sidebarOpen])

  if (!user) return null

  // تمرير بريد المستخدم ليتجاوز مدير النظام (admin@axis.om) كل فحوصات الصلاحيات
  // v14.1: قسم "تقييم الأداء" مالي (إيرادات وأرباح) — يُخفى من القائمة عن كل من لا يرى الأسعار
  const allowedItems = navItems.filter(item => {
    // v40: تقييم الأداء يظهر أيضاً لمدير النظام — استثناء وحيد، باقي الأقسام المالية تبقى محجوبة عنه
    if (item.id === 'performance' && !canViewPricing(user) && (user.email || '').toLowerCase().trim() !== SYSTEM_ADMIN_EMAIL) return false
    // v51: الملف الشخصي ليس قسماً — حُذف من قائمة الأقسام (الشريط الجانبي والشريط السفلي)
    // ويُفتح من بطاقة المستخدم أسفل الشريط بجانب زر تسجيل الخروج فقط؛
    // بقاءه في navItems يحفظ عنوان الصفحة في الشريط العلوي
    if (item.id === 'profile') return false
    return hasPermission(user.role, item.resource, user.permissions, user.email)
  })
  // لوحة التحكم لمدير النظام والإدارة العليا فقط — الموظفون يُوجّهون لأول صفحة مخوّلة
  const canSeeDashboard = canAccessDashboard(user)
  const landingPage: PageId = allowedItems.find(i => i.id !== 'dashboard')?.id ?? 'notifications'
  const effectivePage: PageId = currentPage === 'dashboard' && !canSeeDashboard ? landingPage : currentPage
  const isAdmin = user.email.toLowerCase().trim() === SYSTEM_ADMIN_EMAIL
  // v87 (قرار صاحب الموقع): إدارة المستخدمين للإدارة كافة (الإدارة العليا ومدير المشروع)
  // وللمدير المالي والإداري («المحاسب» سابقاً — v92 غيّرت التسمية المعروضة فقط)
  // — كانت لمدير النظام فقط. وإدارة حسابات الإدارة العليا ومنح دورها بقيت للنخبة فقط
  // v93 (تدقيق أمني): مصدر حقيقة واحد — استُبدلت القائمة المكتوبة يدوياً بدالة الخادم نفسها
  // (canManageUsers في auth.ts) فلا يختلف حكم الواجهة عن حكم الخادم أبداً حتى مع تغيير القائمة مستقبلاً.
  const canManageUsersUI = canManageUsers(user)
  // v93 (تدقيق أمني): مفتاح «تعديل بيانات الموظفين» (hr_manage) يمنحه مدير النظام فقط —
  // الخادم يتجاهله من بقية المحررين (users/create و users/update)، فإظهاره لهم كان مفتاً
  // ميتاً يحفظ ولا يحفظ شيئاً فيبدو أن الصلاحية مُنحت وهي ليست كذلك. يظهر الآن لمدير النظام حصراً.
  const canGrantHR = user.isSystemAdmin === true || isAdmin  // v92: canManageTopUI حُذفت — قوائم الأدوار وأزرار الإدارة تستخدم canAssignRoleTo/canManageTargetAccount (نفس بوابة الخادم)
  const isAr = language === 'ar'
  const isRtl = isAr

  // شريط التنقل السفلي للهاتف: أهم 3 أقسام متاحة حسب صلاحية المستخدم
  // (بترتيب أولوية الاستخدام الميداني) + زر "المزيد" يفتح القائمة الجانبية
  // v63: لوحة التحكم أول عنصر في الشريط السفلي لمن يملك صلاحيتها — كانت رابعًا
  // في الترتيب فتُقطع مع أول 3 عناصر، فلا تظهر للإدارة على الهاتف إطلاقًا إلا
  // عبر القائمة الجانبية (زر المزيد) وكان يُظن القسم المضاف فيها غير موجود
  const bottomNavPriority: PageId[] = canSeeDashboard
    ? ['dashboard', 'dailyReports', 'safety', 'driveLines', 'projects']
    : ['dailyReports', 'safety', 'driveLines', 'dashboard', 'projects']
  const bottomItems = bottomNavPriority
    .map(id => allowedItems.find(i => i.id === id))
    .filter((i): i is NavItem => !!i)
    .slice(0, 3)

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    clearStoredToken()
    setUser(null)
    toast.success(isAr ? 'تم تسجيل الخروج' : 'Logged out') // v80 إصلاح: كانت عربية فقط
  }

  // النقر على أي مكان فارغ (الخلفية المعتمة أو فراغ القائمة نفسها) يغلقها فوراً — للهاتف
  function handleSidebarTap(e: ReactMouseEvent<HTMLElement>) {
    if (!sidebarOpen) return
    const el = e.target as HTMLElement
    if (el.closest('button, a, input, select, textarea, label')) return
    setSidebarOpen(false)
  }

  function toggleLanguage() {
    const newLang = language === 'ar' ? 'en' : 'ar'
    setLanguage(newLang)
    document.documentElement.lang = newLang
    document.documentElement.dir = newLang === 'ar' ? 'rtl' : 'ltr'
  }

  function openUserDialog() {
    setSidebarOpen(false)
    setDialogTab('create')
    setFormData({ email: '', name: '', nameEn: '', password: '', role: 'site_engineer', phone: '', permissions: {} })
    setCreateError('')
    loadSlotInfo()
    setUserDialogOpen(true)
  }

  async function loadSlotInfo() {
    try {
      // FIX: كان يستدعي /api/users/list — مسار خفيف يُرجع id/name فقط بدون بريد/دور/صلاحيات،
      // فتنفتح نافذة التعديل بحالة فارغة خاطئة. المسار الصحيح للإدارة هو /api/users
      const res = await authedFetch('/api/users')
      const data = await res.json()
      if (res.ok) {
        const users = data.users || []
        setExistingUsers(users)
        setRemainingSlots(Math.max(0, 50 - users.length))
      }
    } catch {}
  }

  async function loadUserList() {
    setListLoading(true)
    try {
      // FIX: نفس المشكلة — /api/users/list بدل /api/users (القائمة الكاملة للإدارة)
      const res = await authedFetch('/api/users')
      const data = await res.json()
      if (res.ok) {
        const users = data.users || []
        setExistingUsers(users)
        setRemainingSlots(Math.max(0, 50 - users.length))
      }
    } catch {} finally {
      setListLoading(false)
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault()
    setCreateLoading(true)
    setCreateError('')
    if (dialogTab === 'edit') {
      // v93 (تدقيق أمني): التعديل الذاتي — كان النموذج يرسل الدور والصلاحيات مع كل حفظ،
      // وحارس الخادم (v92) يرفض أي تعديل ذاتي يمس الدور أو الصلاحيات أو كلمة المرور،
      // فصار تعديل اسمك أو هاتفك من إدارة المستخدمين مستحيلاً رغم أنه مسموح بالتصميم.
      // الآن: تعديل حسابك نفسه يرسل الاسم والهاتف فقط — بلا دور ولا صلاحيات ولا كلمة
      // مرور — فيمر الحارس وتُحدَّث الحقول الآمنة. تعديل حساب غيرك يرسل كل الحقول وتظل
      // بوابات الخادم (canAssignRoleTo / canManageTargetAccount) هي الحكم النهائي.
      const isSelf = editingUser.id === user?.id
      const { email, ...updateFields } = formData
      const updatePayload: Record<string, unknown> = { userId: editingUser.id, name: updateFields.name, nameEn: updateFields.nameEn, phone: updateFields.phone }
      if (!isSelf) {
        updatePayload.role = updateFields.role
        updatePayload.permissions = updateFields.permissions
        if (updateFields.password && String(updateFields.password).trim()) updatePayload.password = updateFields.password
      }
      try {
        const res = await authedFetch('/api/users/update', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updatePayload),
        })
        const data = await res.json()
        if (!res.ok) {
          setCreateError(data.message || data.error || (isAr ? 'فشل تحديث المستخدم' : 'Failed to update user'))
          return
        }
        toast.success(isAr ? 'تم تحديث المستخدم بنجاح' : 'User updated successfully')
        setDialogTab('list')
        setEditingUser(null)
        loadUserList()
      } catch {
        setCreateError(isAr ? 'خطأ في الاتصال' : 'Connection error')
      } finally {
        setCreateLoading(false)
      }
      return
    }
    // Create new user
    if (!formData.email || !formData.password || !formData.name || !formData.role) {
      setCreateError(isAr ? 'جميع الحقول المطلوبة يجب أن تُملأ' : 'All required fields must be filled')
      setCreateLoading(false)
      return
    }
    try {
      const res = await authedFetch('/api/users/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      })
      const data = await res.json()
      if (!res.ok) {
        setCreateError(data.message || data.error || (isAr ? 'فشل إنشاء المستخدم' : 'Failed to create user'))
        return
      }
      toast.success(isAr ? 'تم إنشاء المستخدم بنجاح' : 'User created successfully')
      if (typeof data.remainingSlots === 'number') setRemainingSlots(data.remainingSlots) // v80: حماية NaN
      setDialogTab('list')
      loadUserList()
    } catch {
      setCreateError(isAr ? 'خطأ في الاتصال' : 'Connection error')
    } finally {
      setCreateLoading(false)
    }
  }

  function openEditUser(u: any) {
    setEditingUser(u)
    setFormData({
      email: u.email,
      name: u.name,
      nameEn: u.nameEn || '',
      password: '',
      role: u.role,
      phone: u.phone || '',
      permissions: u.permissions ? { ...u.permissions } : {},
    })
    setCreateError('')
    setDialogTab('edit')
  }

  async function handleDeleteUser(userId: string) {
    try {
      const res = await authedFetch(`/api/users/delete?id=${userId}`, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error || (isAr ? 'فشل حذف المستخدم' : 'Failed to delete user'))
        return
      }
      toast.success(isAr ? 'تم حذف المستخدم بنجاح' : 'User deleted successfully')
      if (typeof data.remainingSlots === 'number') setRemainingSlots(data.remainingSlots) // v80: حماية NaN
      setDeleteConfirm(null)
      loadUserList()
    } catch {
      toast.error(isAr ? 'خطأ في الاتصال' : 'Connection error')
    }
  }

  function renderPage() {
    switch (effectivePage) {
      case 'dashboard': return <DashboardPage onNavigate={setCurrentPage} />
      case 'projects': return <ProjectsPage />
      case 'driveLines': return <DriveLinesPage />
      // v122: إصلاح — كان القسم يعرض لوحة التحكم لغياب حالته من مبدّل الصفحات
      case 'machinePlans': return <MachinePlansPage />
      case 'dailyReports': return <DailyReportsPage />
      case 'safety': return <SafetyPage />
      case 'equipment': return <EquipmentPage />
      case 'costs': return <CostsPage />
      case 'finishings': return <FinishingsPage />
      case 'tasks': return <TasksPage />
      case 'libraries': return <LibrariesPage />
      case 'performance': return <PerformancePage />
      case 'reports': return <ReportsPage />
      case 'notifications': return <NotificationsPage />
      case 'oversight': return <OversightPage />
      // v48: الملف الشخصي
      case 'profile': return <ProfilePage />
      default: return canSeeDashboard ? <DashboardPage onNavigate={setCurrentPage} /> : <ProjectsPage />
    }
  }

  return (
    <div className="min-h-screen" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* خلفية معتمة تظهر وتختفي بتدرج بدل الظهور المفاجئ */}
      <div
        className={cn(
          "fixed inset-0 bg-[rgb(40_30_18/0.4)] backdrop-blur-[2px] z-40 lg:hidden transition-opacity duration-200",
          sidebarOpen ? "opacity-100" : "opacity-0 pointer-events-none"
        )}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside
        onClick={handleSidebarTap}
        className={cn(
        "mobile-safe-y fixed top-0 bottom-0 z-50 w-80 lg:w-[272px] lg:top-3 lg:bottom-3 bg-sidebar text-sidebar-foreground border-sidebar-border flex flex-col overflow-hidden backdrop-blur-2xl shadow-[0_24px_60px_-24px_rgb(50_30_12/0.6)] transition-transform duration-300 ease-[var(--ease-drawer)] lg:translate-x-0",
        isRtl ? "right-0 lg:right-3 rounded-l-[28px] lg:rounded-[28px] border-l lg:border" : "left-0 lg:left-3 rounded-r-[28px] lg:rounded-[28px] border-r lg:border",
        sidebarOpen ? "translate-x-0" : (isRtl ? "translate-x-full" : "-translate-x-full")
      )}>
        <div className="px-5 pt-5 pb-4">
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0 flex items-center">
              <img
                src="/brand/axis-logo-light.svg"
                alt="AXIS"
                className="h-12 w-auto object-contain select-none"
                draggable={false}
              />
            </div>
            <Button variant="ghost" size="icon" className={cn("lg:hidden shrink-0 h-9 w-9 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground", isRtl ? "-mr-1" : "-ml-1")} onClick={() => setSidebarOpen(false)}>
              <X className="h-4 w-4" />
            </Button>
          </div>
          <p lang="en" className="text-[11px] text-sidebar-foreground/55 mt-2 leading-tight tracking-wide">Pipe Jacking Management System</p>
        </div>
        <div className="mx-5 h-px bg-gradient-to-l from-transparent via-sidebar-foreground/15 to-transparent" />

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5 lg:space-y-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {canManageUsersUI && (
            <button
              onClick={openUserDialog}
              className="pressable w-full flex items-center gap-3 px-3.5 py-3.5 lg:py-2.5 rounded-2xl text-base lg:text-sm font-medium bg-brand-gold/15 text-brand-cream hover:bg-brand-gold/25 border border-brand-gold/35 border-dashed"
            >
              <span className="grid place-items-center h-8 w-8 lg:h-7 lg:w-7 rounded-full bg-brand-gold/25 shrink-0"><UserPlus className="h-[18px] w-[18px] lg:h-4 lg:w-4" /></span>
              <span className="flex-1 text-start">{isAr ? 'إدارة المستخدمين' : 'User Management'}</span>
            </button>
          )}
          <div className="h-2 lg:h-1" />
          {allowedItems.map((item) => {
            const Icon = item.icon
            const isActive = effectivePage === item.id
            const label = isRtl ? item.labelAr : item.labelEn
            const unreadCount = item.id === 'notifications' ? notifications.length : 0
            return (
              <button key={item.id} onClick={() => { setCurrentPage(item.id); setSidebarOpen(false) }} onMouseEnter={() => preloadPageChunk(item.id)} onTouchStart={() => preloadPageChunk(item.id)} className={cn(
                "pressable group w-full flex items-center gap-3 px-3 py-3 lg:py-[9px] rounded-2xl text-base lg:text-[13.5px] font-medium",
                isActive ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-[0_6px_18px_-8px_rgb(0_0_0/0.45)]" : "text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent"
              )}>
                <span className={cn("grid place-items-center h-8 w-8 lg:h-7 lg:w-7 rounded-full shrink-0 transition-colors duration-200", isActive ? "bg-primary/10" : "bg-white/[0.06] group-hover:bg-white/10")}>
                  <Icon className={cn("h-[18px] w-[18px] lg:h-4 lg:w-4", isActive ? "text-primary" : "text-sidebar-foreground/75")} strokeWidth={isActive ? 2.25 : 2} />
                </span>
                <span className="flex-1 text-start truncate">{label}</span>
                {unreadCount > 0 && <Badge variant="destructive" className="badge-pop h-6 min-w-6 lg:h-5 lg:min-w-5 flex items-center justify-center px-1.5 text-[12px] lg:text-[11px] tabular-nums border-0 shadow-sm">{unreadCount > 99 ? '99+' : unreadCount}</Badge>}
                {isActive && <ChevronLeft className={cn("h-4 w-4 opacity-60", isRtl ? "" : "rotate-180")} />}
              </button>
            )
          })}
        </nav>

        <div className="p-3 pt-2">
          {/* v48: علامة الإصدار — إن لم تظهر هنا فالنشر الأخير لم يتم بعد */}
          <p className="text-center text-[10px] text-sidebar-foreground/40 select-none mb-1.5 tabular-nums">v132</p>
          {/* v48: بطاقة المستخدم قابلة للنقر — تفتح الملف الشخصي */}
          <div className="pressable flex items-center gap-3 p-2 rounded-2xl cursor-pointer bg-white/[0.06] hover:bg-white/10 border border-white/[0.08]"
            onClick={function() { setSidebarOpen(false); setCurrentPage('profile') }}
            onMouseEnter={() => preloadPageChunk('profile')}
            onTouchStart={() => preloadPageChunk('profile')}
            title={isRtl ? 'فتح الملف الشخصي' : 'Open profile'}>
            <Avatar className="h-11 w-11 lg:h-9 lg:w-9 ring-2 ring-brand-gold/40 shrink-0">
              {user.avatar && <AvatarImage src={user.avatar} alt={isRtl ? user.name : (user.nameEn || user.name)} />}
              <AvatarFallback className="bg-gradient-to-br from-brand-gold to-brand-tan text-brand-rust font-bold">
                {(isRtl ? user.name : (user.nameEn || user.name)).charAt(0)}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1 min-w-0">
              <p className="text-[15px] lg:text-sm font-medium truncate">{isRtl ? user.name : (user.nameEn || user.name)}</p>
              <p className="text-xs text-sidebar-foreground/55 truncate">{isRtl ? roleLabels[user.role]?.ar : roleLabels[user.role]?.en}</p>
            </div>
            <Button variant="ghost" size="icon" className="h-10 w-10 lg:h-9 lg:w-9 text-sidebar-foreground/60 hover:text-red-300 hover:bg-white/10 shrink-0" onClick={function(e) { e.stopPropagation(); handleLogout() }} title={isRtl ? 'تسجيل الخروج' : 'Logout'}>
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </aside>

      <div className={isRtl ? "lg:pr-[288px]" : "lg:pl-[288px]"}>
        <header className="header-elevate mobile-safe-top sticky top-0 z-30 h-16 bg-[color-mix(in_oklab,var(--background)_72%,transparent)] backdrop-blur-xl border-b border-[var(--glass-border)] lg:mx-4 lg:mt-3 lg:rounded-[22px] lg:border lg:shadow-[var(--glass-shadow)] lg:top-3 flex items-center px-3 lg:px-5 gap-2">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setSidebarOpen(true)}>
            <Menu className="h-5 w-5" />
          </Button>

          <div className="flex-1 min-w-0">
            <h2 key={effectivePage} className="title-swap text-lg lg:text-xl font-bold tracking-tight truncate">
              {isRtl ? navItems.find(i => i.id === effectivePage)?.labelAr : navItems.find(i => i.id === effectivePage)?.labelEn}
            </h2>
            <p className="hidden sm:block text-xs text-muted-foreground truncate">
              {new Date().toLocaleDateString(isAr ? 'ar-OM' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
          </div>

          <Button variant="outline" size="sm" onClick={toggleLanguage} className="gap-1.5 h-9">
            <Globe className="h-4 w-4" />
            <span className="text-sm font-semibold">{isRtl ? 'EN' : 'ع'}</span>
          </Button>

          {/* زر التنبيهات في الأعلى — متاح لكل المستخدمين.
              التنبيهات نفسها موجّهة: الخادم يُرجع لكل مستخدم فقط
              تنبيهاته الموجهة إليه أو العامة حسب الصلاحيات */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="relative" aria-label={isAr ? 'التنبيهات' : 'Notifications'}>
                <Bell className="h-[18px] w-[18px]" />
                {notifications.length > 0 && (
                  <span className={cn("badge-pop absolute -top-1 h-5 min-w-5 px-1 rounded-full bg-destructive text-white text-[10px] font-bold tabular-nums flex items-center justify-center ring-2 ring-background", isRtl ? "-left-1" : "-right-1")}>
                    {notifications.length > 9 ? '9+' : notifications.length}
                  </span>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align={isRtl ? "start" : "end"} className="w-80 max-w-[calc(100vw-2rem)]">
              <DropdownMenuLabel className="flex items-center justify-between">
                <span>{isAr ? 'التنبيهات' : 'Notifications'}</span>
                {notifications.length > 0 && <Badge variant="secondary">{notifications.length}</Badge>}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {notifications.length === 0 ? (
                <div className="p-4 text-center text-sm text-muted-foreground">{isAr ? 'لا توجد تنبيهات جديدة' : 'No new notifications'}</div>
              ) : (
                notifications.slice(0, 5).map((n) => (
                  <DropdownMenuItem
                    key={n.id}
                    className="flex-col items-start p-3"
                    onClick={() => { if (n.link) setCurrentPage(n.link as PageId) }}
                  >
                    <div className="flex items-center gap-2 w-full">
                      {n.severity === 'critical' && <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />}
                      {n.severity === 'warning' && <AlertTriangle className="h-4 w-4 text-yellow-500 shrink-0" />}
                      {n.severity === 'info' && <Bell className="h-4 w-4 text-blue-500 shrink-0" />}
                      <span className="font-medium text-sm flex-1 min-w-0">{n.title}</span>
                      {!n.read && <span className="h-2 w-2 rounded-full bg-primary shrink-0" />}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{n.message}</p>
                    <p className="text-[10px] text-muted-foreground/70 mt-1">
                      {n.project?.name ? n.project.name + ' · ' : ''}
                      {new Date(n.createdAt).toLocaleString(isAr ? 'ar-EG' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}
                    </p>
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setCurrentPage('notifications')}>{isAr ? 'عرض الكل' : 'View all'}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Avatar className="h-9 w-9 ring-2 ring-white/80 shadow-sm shrink-0">
            <AvatarFallback className="bg-gradient-to-br from-brand-gold to-brand-tan text-brand-rust text-sm font-bold">
              {(isRtl ? user.name : (user.nameEn || user.name)).charAt(0)}
            </AvatarFallback>
          </Avatar>
        </header>

        <main className="p-3 pb-28 lg:px-4 lg:pt-5 lg:pb-8 max-w-[1600px] mx-auto">
          {/* v80: حدود خطأ لكل قسم — خطأ رسم في صفحة واحدة لا يأسقط التطبيق كله */}
          <SectionErrorBoundary
            key={effectivePage}
            sectionName={(isRtl ? navItems.find(i => i.id === effectivePage)?.labelAr : navItems.find(i => i.id === effectivePage)?.labelEn) || effectivePage}
          >
            {/* v129: دخول هادئ للقسم عند كل تبديل (المفتاح يعيد تشغيل الحركة) */}
            <div key={effectivePage} className="page-enter">
              {renderPage()}
            </div>
          </SectionErrorBoundary>
        </main>
      </div>


      {/* شريط التنقل السفلي السريع — للهاتف فقط (يخفى على شاشات lg وأكبر) */}
      <nav
        className="mobile-bottom-nav fixed bottom-2 inset-x-2.5 z-30 lg:hidden rounded-[26px] bg-[color-mix(in_oklab,var(--sidebar)_100%,transparent)] text-sidebar-foreground backdrop-blur-2xl border border-white/10 shadow-[0_18px_40px_-16px_rgb(40_25_10/0.55)] flex items-stretch justify-around px-1.5"
        dir={isRtl ? 'rtl' : 'ltr'}
      >
        {bottomItems.map((item) => {
          const Icon = item.icon
          const isActive = effectivePage === item.id
          return (
            <button
              key={item.id}
              onClick={() => setCurrentPage(item.id)}
              onMouseEnter={() => preloadPageChunk(item.id)}
              onTouchStart={() => preloadPageChunk(item.id)}
              className={cn(
                'pressable flex flex-col items-center justify-center gap-1 min-h-[60px] flex-1 px-1 text-[11px] font-medium',
                isActive ? 'text-sidebar-foreground' : 'text-sidebar-foreground/60'
              )}
            >
              <span className={cn('grid place-items-center h-8 w-12 rounded-full transition-colors duration-200', isActive ? 'bg-sidebar-primary text-sidebar-primary-foreground' : '')}>
                <Icon className="h-5 w-5 shrink-0" />
              </span>
              <span className="truncate max-w-full">{isRtl ? item.labelAr : item.labelEn}</span>
            </button>
          )
        })}
        <button
          onClick={() => setSidebarOpen(true)}
          className="pressable flex flex-col items-center justify-center gap-1 min-h-[60px] flex-1 px-1 text-[11px] font-medium text-sidebar-foreground/60"
        >
          <span className="grid place-items-center h-8 w-12 rounded-full"><Menu className="h-5 w-5 shrink-0" /></span>
          <span>{isRtl ? 'المزيد' : 'More'}</span>
        </button>
      </nav>
      {canManageUsersUI && (
        <Dialog open={userDialogOpen} onOpenChange={(v) => setUserDialogOpen(v)}>
          <DialogContent className="sm:max-w-[680px] max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Shield className="h-5 w-5 text-primary" />
                {isAr ? 'إدارة المستخدمين' : 'User Management'}
              </DialogTitle>
              <DialogDescription>
                {dialogTab === 'edit'
                  ? (isAr ? 'تعديل بيانات المستخدم' : 'Edit user information')
                  : dialogTab === 'create'
                  ? (isAr ? 'أضف مستخدم جديد (الحد الأقصى 50)' : 'Add a new user (max 50)')
                  : (isAr ? 'قائمة المستخدمين في النظام' : 'Users list')}
              </DialogDescription>
            </DialogHeader>

            <div className="flex border rounded-lg overflow-hidden">
              <button onClick={() => { setDialogTab('create'); setEditingUser(null); setFormData({ email: '', name: '', nameEn: '', password: '', role: 'site_engineer', phone: '', permissions: {} }); setCreateError(''); }} className={`flex-1 py-2.5 text-sm font-medium transition ${dialogTab === 'create' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>
                <UserPlus className="h-4 w-4 inline-block mr-1.5" />
                {isAr ? 'إنشاء مستخدم' : 'Create User'}
              </button>
              <button onClick={() => { setDialogTab('list'); setEditingUser(null); loadUserList(); }} className={`flex-1 py-2.5 text-sm font-medium transition ${dialogTab === 'list' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>
                <Users className="h-4 w-4 inline-block mr-1.5" />
                {isAr ? 'المستخدمون' : 'Users'}
              </button>
            </div>

            {dialogTab !== 'edit' && (
              <div className="flex items-center gap-3 text-sm">
                <div className="flex-1 h-2.5 bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${((50 - remainingSlots) / 50) * 100}%` }} />
                </div>
                <span className="text-muted-foreground shrink-0 font-medium">{remainingSlots} {isAr ? 'متبقي من 50' : 'remaining of 50'}</span>
              </div>
            )}

            {(dialogTab === 'create' || dialogTab === 'edit') ? (
              <form onSubmit={handleCreateUser} className="space-y-4">
                {dialogTab === 'edit' && (
                  <div className="space-y-2">
                    <Label>{isAr ? 'البريد الإلكتروني' : 'Email'}</Label>
                    <Input type="email" value={formData.email} disabled dir="ltr" className="h-10 bg-muted cursor-not-allowed opacity-70" />
                    <p className="text-xs text-muted-foreground">{isAr ? 'لا يمكن تغيير البريد الإلكتروني' : 'Email cannot be changed'}</p>
                  </div>
                )}
                {dialogTab === 'create' && (
                  <div className="space-y-2">
                    <Label>{isAr ? 'البريد الإلكتروني (اسم المستخدم) *' : 'Email (Username) *'}</Label>
                    <Input type="email" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} placeholder="user@axis.om" dir="ltr" className="h-10" />
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>{isAr ? 'الاسم بالعربي *' : 'Name (Arabic) *'}</Label>
                    <Input value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="محمد أحمد" className="h-10" />
                  </div>
                  <div className="space-y-2">
                    <Label>{isAr ? 'الاسم بالإنجليزي' : 'Name (English)'}</Label>
                    <Input value={formData.nameEn} onChange={(e) => setFormData({ ...formData, nameEn: e.target.value })} placeholder="Mohammed Ahmed" dir="ltr" className="h-10" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{dialogTab === 'edit'
                    ? (isAr ? 'كلمة المرور الجديدة (اتركها فارغة للإبقاء)' : 'New password (leave empty to keep current)')
                    : (isAr ? 'كلمة المرور *' : 'Password *')
                  }</Label>
                  <Input type="password" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} placeholder="••••••••" dir="ltr" className="h-10" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>{isAr ? 'نوع الحساب *' : 'Role *'}</Label>
                    <Select value={formData.role} onValueChange={(val) => setFormData({ ...formData, role: val, permissions: {} })}>
                      <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {/* v87: خيار «الإدارة العليا» لمدير النظام والإدارة العليا فقط */}
                        {/* v92: التراتب كامل — قائمة الأدوار المتاحة لكل مدير برتبته (نفس بوابة الخادم canAssignRoleTo):
                            الإدارة العليا كل الأدوار، مدير المشروع كل ما دون الإدارة العليا،
                            والمدير المالي والإداري الأدوار التشغيلية فقط (لا مدير مشروع ولا إدارة عليا) */}
                        {ROLES.filter(function(r) { return canAssignRoleTo(user, r.value) }).map((r) => (
                          <SelectItem key={r.value} value={r.value}>{isAr ? r.ar : r.en}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>{isAr ? 'رقم الهاتف' : 'Phone'}</Label>
                    <Input type="tel" value={formData.phone} onChange={(e) => setFormData({ ...formData, phone: e.target.value })} placeholder="+968XXXXXXXX" dir="ltr" className="h-10" />
                  </div>
                </div>

                {/* v67: صلاحية تعديل بيانات الموظفين — مدير النظام يمنحها ويسحبها لكل مستخدم */}
                {/* v93: يظهر لمدير النظام فقط — الخادم يتجاهل المفتاح من بقية المحررين فكان ظهوره هنا مفتاً ميتاً */}
                {canGrantHR && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Users className="h-4 w-4 text-primary" />
                    <span>{isAr ? 'صلاحية تعديل بيانات الموظفين' : 'Employee Data Editing'}</span>
                  </div>
                  <p className="text-xs text-muted-foreground -mt-1">
                    {isAr ? 'إدخال وتعديل البيانات الوظيفية وأرصدة الإجازات لكل الموظفين من الملف الشخصي — يُمنح أو يُسحب من هنا' : 'Enter and edit employment data and leave balances for all employees from the profile — grant or revoke it here'}
                  </p>
                  <div className="p-3 rounded-lg border bg-muted/30">
                    {(() => {
                      const key = HR_MANAGE_PERMISSION_KEY
                      const val = getEffective(key, formData.role, formData.permissions)
                      const isDefault = typeof formData.permissions[key] !== 'boolean'
                      return (
                        <div className="flex items-center justify-between gap-2 py-1">
                          <span className="text-xs">{isAr ? 'السماح بتعديل بيانات الموظفين' : 'Allow editing employee data'}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isDefault && (
                              <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal text-amber-600 border-amber-300">
                                {isAr ? 'مخصص' : 'custom'}
                              </Badge>
                            )}
                            <Switch
                              checked={val}
                              onCheckedChange={() => setFormData({ ...formData, permissions: togglePerm(key, formData.role, formData.permissions) })}
                              className={cn("scale-75", val ? "" : "opacity-50")}
                            />
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                </div>
                )}

                {/* ─── Permissions Section ─── */}
                <div className="space-y-3 pt-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <ShieldAlert className="h-4 w-4 text-primary" />
                    <span>{isAr ? 'صلاحيات الوصول إلى الأقسام' : 'Section Access Permissions'}</span>
                  </div>
                  <p className="text-xs text-muted-foreground -mt-1">
                    {isAr ? 'تغيير الدور يعيد الصلاحيات للقيم الافتراضية' : 'Changing role resets permissions to defaults'}
                  </p>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 p-3 rounded-lg border bg-muted/30">
                    {MODULE_PERMISSIONS.map((key) => {
                      const labels = MODULE_PERMISSION_LABELS[key]
                      const val = getEffective(key, formData.role, formData.permissions)
                      const isDefault = typeof formData.permissions[key] !== 'boolean'
                      return (
                        <div key={key} className="flex items-center justify-between gap-2 py-1">
                          <span className="text-xs truncate">{isAr ? labels.ar : labels.en}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isDefault && (
                              <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal text-amber-600 border-amber-300">
                                {isAr ? 'مخصص' : 'custom'}
                              </Badge>
                            )}
                            <Switch
                              checked={val}
                              onCheckedChange={() => setFormData({ ...formData, permissions: togglePerm(key, formData.role, formData.permissions) })}
                              className={cn("scale-75", val ? "" : "opacity-50")}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <FileBarChart className="h-4 w-4 text-primary" />
                    <span>{isAr ? 'صلاحيات التقارير' : 'Report Permissions'}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 p-3 rounded-lg border bg-muted/30">
                    {REPORT_PERMISSIONS.map((key) => {
                      const labels = REPORT_LABELS[key]
                      const val = getEffective(key, formData.role, formData.permissions)
                      const isDefault = typeof formData.permissions[key] !== 'boolean'
                      return (
                        <div key={key} className="flex items-center justify-between gap-2 py-1">
                          <span className="text-xs truncate">{isAr ? labels.ar : labels.en}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isDefault && (
                              <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal text-amber-600 border-amber-300">
                                {isAr ? 'مخصص' : 'custom'}
                              </Badge>
                            )}
                            <Switch
                              checked={val}
                              onCheckedChange={() => setFormData({ ...formData, permissions: togglePerm(key, formData.role, formData.permissions) })}
                              className={cn("scale-75", val ? "" : "opacity-50")}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {createError && (
                  <Alert variant="destructive"><AlertDescription>{createError}</AlertDescription></Alert>
                )}
                <DialogFooter className="gap-2">
                  <Button type="button" variant="outline" onClick={() => { if (dialogTab === 'edit') { setDialogTab('list'); setEditingUser(null); } else { setUserDialogOpen(false) } }}>{isAr ? 'رجوع' : 'Back'}</Button>
                  {dialogTab === 'edit' ? (
                    <Button type="submit" disabled={createLoading} className="gap-2">
                      {createLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      {createLoading ? (isAr ? 'جارٍ التحديث...' : 'Updating...') : (isAr ? 'حفظ التعديلات' : 'Save Changes')}
                    </Button>
                  ) : (
                    <Button type="submit" disabled={createLoading || remainingSlots <= 0} className="gap-2">
                      {createLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                      {createLoading ? (isAr ? 'جارٍ الإنشاء...' : 'Creating...') : (isAr ? 'إنشاء الحساب' : 'Create Account')}
                    </Button>
                  )}
                </DialogFooter>
              </form>
            ) : (
              <div className="space-y-2">
                {listLoading ? (
                  <div className="py-8 text-center text-muted-foreground">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
                    <span className="text-sm">{isAr ? 'جارٍ التحميل...' : 'Loading...'}</span>
                  </div>
                ) : existingUsers.length === 0 ? (
                  <div className="py-8 text-center text-muted-foreground">
                    <Users className="h-8 w-8 mx-auto mb-2 opacity-50" />
                    <span className="text-sm">{isAr ? 'لا يوجد مستخدمون بعد' : 'No users yet'}</span>
                  </div>
                ) : (
                  <div className="border rounded-lg divide-y max-h-72 overflow-y-auto">
                    {existingUsers.map((u) => (
                      <div key={u.id} className="flex items-center gap-3 p-3">
                        {/* v49: صورة الملف الشخصي إن وُجدت — وإلا الحرف الأول */}
                        {u.avatar ? (
                          <img src={u.avatar} alt={isAr ? u.name : (u.nameEn || u.name)} className="w-9 h-9 rounded-full object-cover border border-primary/20 shrink-0" />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <span className="text-sm font-semibold text-primary">{(isAr ? u.name : (u.nameEn || u.name)).charAt(0)}</span>
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{isAr ? u.name : (u.nameEn || u.name)}</p>
                          <p className="text-xs text-muted-foreground" dir="ltr">{u.email}</p>
                          {/* v49: آخر تغيير يخص المستخدم (صورة/كلمة مرور/تعديل إداري) */}
                          {u.lastProfileChange && u.lastProfileChange.summary ? (
                            <p className="text-[10px] text-muted-foreground/80 mt-0.5 truncate">
                              {isAr ? 'آخر تغيير: ' : 'Last change: '}
                              {u.lastProfileChange.summary}
                              {' — '}
                              {new Date(u.lastProfileChange.at).toLocaleDateString(isAr ? 'ar-EG' : 'en-US')}
                            </p>
                          ) : null}
                        </div>
                        <span className="text-xs px-2 py-1 rounded-full bg-primary/10 text-primary font-medium shrink-0">
                          {roleLabels[u.role] ? (isAr ? roleLabels[u.role].ar : roleLabels[u.role].en) : (u.roleLabel ? (isAr ? u.roleLabel.ar : u.roleLabel.en) : u.role)}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {/* v87: حسابات الإدارة العليا — إدارتها لمدير النظام والإدارة العليا فقط */}
                          {/* v92: نفس بوابة الخادم canManageTargetAccount — لا أزرار لحساب أعلى رتبة المدير
                              (المدير المالي والإداري لا يعدّل ولا يحذف حسابات مديري المشاريع)،
                              والحساب الذاتي زر تعديل فقط (الحقول الآمنة: الاسم/الهاتف —
                              الدور والصلاحيات وكلمة المرور مرفوضة خادماً، والحذف الذاتي ممنوع أصلاً) */}
                          {(() => {
                            if (!isAdmin && u.id === user.id) {
                              return (
                                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-primary" onClick={() => openEditUser(u)} title={isAr ? 'تعديل بياناتك (الاسم والهاتف)' : 'Edit your info (name & phone)'}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                              )
                            }
                            if (!isAdmin && !canManageTargetAccount(user, u.role)) return null
                            return deleteConfirm === u.id ? (
                              <>
                                <Button size="sm" variant="destructive" className="h-7 px-2 text-xs gap-1" onClick={() => handleDeleteUser(u.id)}>
                                  {isAr ? 'تأكيد' : 'Confirm'}
                                </Button>
                                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setDeleteConfirm(null)}>
                                  {isAr ? 'إلغاء' : 'No'}
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-primary" onClick={() => openEditUser(u)} title={isAr ? 'تعديل' : 'Edit'}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => setDeleteConfirm(u.id)} title={isAr ? 'حذف' : 'Delete'}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </>
                            )
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
                                          
