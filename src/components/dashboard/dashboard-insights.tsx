'use client'

// v133: ملخصات لوحة التحكم — بطاقات مختصرة لكل قسم لم يكن له حضور في اللوحة.
// القراءة من /api/dashboard/insights فقط (لا كتابة). كل بطاقة تفتح قسمها عند
// الضغط، والأرقام المالية مخفية افتراضياً بزر العين مثل بطاقتي الإيرادات والربح.

import { useCallback, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { authedFetch } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import {
  Inbox, FileCheck2, Receipt, Banknote, ListChecks, CheckCircle2, CalendarDays, ChevronLeft,
  ArrowUpRight, ArrowDownRight, Minus, GitBranch, Truck, ShieldCheck, Wrench, PiggyBank,
  ShoppingCart, Hourglass, Flag, ClipboardList, Eye, EyeOff, MapPin, AlertTriangle, Timer, RefreshCw,
} from 'lucide-react'

type Nav = (page: any) => void

export function useDashboardInsights() {
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState(false)
  const load = useCallback(async function () {
    setError(false)
    try {
      const r = await authedFetch('/api/dashboard/insights?_t=' + Date.now(), { cache: 'no-store' })
      if (!r.ok) throw new Error('' + r.status)
      const d = await r.json()
      if (d && d.error) throw new Error(d.error)
      setData(d)
    } catch {
      setError(true)
    }
  }, [])
  return { data, error, reload: load }
}

// ─────────────── أدوات عرض مشتركة ───────────────

function useFmt() {
  const isRtl = useAppStore((s) => s.language) === 'ar'
  const num = (n: number, d = 1) => (n || 0).toLocaleString(isRtl ? 'ar-EG' : 'en-US', { maximumFractionDigits: d })
  const money = (n: number) => num(n, 1) + ' ' + (isRtl ? 'ر.ع' : 'OMR')
  const date = (d: any) => d ? new Date(d).toLocaleDateString(isRtl ? 'ar-EG' : 'en-US', { day: 'numeric', month: 'short' }) : '—'
  const t = (ar: string, en: string) => (isRtl ? ar : en)
  return { isRtl, num, money, date, t }
}

function Panel({ icon: Icon, title, action, onOpen, children, className, tone }: {
  icon: any; title: string; action?: React.ReactNode; onOpen?: () => void; children: React.ReactNode; className?: string; tone?: string
}) {
  const { t, isRtl } = useFmt()
  return (
    <Card className={'py-0 h-full ' + (className || '')}>
      <CardContent className="p-5 h-full flex flex-col">
        <div className="flex items-center gap-2.5 mb-4">
          <span className={'grid place-items-center h-9 w-9 rounded-full shrink-0 bg-white shadow-[0_2px_8px_-2px_rgb(82_66_40/0.18)] ring-1 ring-black/[0.03] ' + (tone || 'text-primary')}>
            <Icon className="h-[18px] w-[18px]" />
          </span>
          <h3 className="flex-1 min-w-0 text-[15px] font-bold truncate">{title}</h3>
          {action}
          {onOpen && (
            <button type="button" onClick={onOpen} className="pressable inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground hover:text-foreground rounded-full px-2 py-1 hover:bg-foreground/[0.05]">
              {t('فتح', 'Open')}
              <ChevronLeft className={'h-3.5 w-3.5 ' + (isRtl ? '' : 'rotate-180')} />
            </button>
          )}
        </div>
        <div className="flex-1 min-h-0">{children}</div>
      </CardContent>
    </Card>
  )
}

function EyeToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const { t } = useFmt()
  const label = shown ? t('إخفاء الأرقام', 'Hide amounts') : t('إظهار الأرقام', 'Show amounts')
  return (
    <button type="button" onClick={onToggle} aria-pressed={shown} aria-label={label} title={label}
      className="pressable grid place-items-center h-8 w-8 rounded-full text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] shrink-0">
      {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
    </button>
  )
}

function Masked({ shown, children }: { shown: boolean; children: React.ReactNode }) {
  return shown ? <>{children}</> : <span className="select-none tracking-[0.12em]" aria-label="hidden">••••</span>
}

function Bar({ value, tone }: { value: number; tone?: string }) {
  return (
    <div className="h-1.5 rounded-full bg-foreground/[0.07] overflow-hidden">
      <div className={'h-full rounded-full transition-[width] duration-700 ease-[var(--ease-out-strong)] ' + (tone || 'bg-gradient-to-l from-brand-gold to-brand-rust')} style={{ width: Math.max(0, Math.min(100, value)) + '%' }} />
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="text-sm text-muted-foreground py-6 text-center">{text}</p>
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-2xl bg-white/55 dark:bg-white/[0.04] ring-1 ring-black/[0.04] px-3 py-2.5 min-w-0">
      <p className={'text-lg font-extrabold leading-tight tabular-nums truncate ' + (tone || '')}>{value}</p>
      <p className="text-[11.5px] text-muted-foreground mt-0.5 truncate">{label}</p>
    </div>
  )
}

function Skeleton({ h }: { h: string }) {
  return <div className={'skeleton-shimmer rounded-[22px] ' + h} />
}

// ─────────────── 13) يحتاج قرارك الآن ───────────────

const DECISION_META: Record<string, { ar: string; en: string; icon: any }> = {
  reports: { ar: 'تقارير بانتظار الاعتماد', en: 'Reports to approve', icon: FileCheck2 },
  purchases: { ar: 'فواتير مشتريات للمراجعة', en: 'Purchases to review', icon: Receipt },
  contractorInvoices: { ar: 'مستخلصات مقاولين معلقة', en: 'Contractor invoices pending', icon: Banknote },
  tasksReview: { ar: 'مهام بانتظار المراجعة', en: 'Tasks awaiting review', icon: ListChecks },
  finishings: { ar: 'تشطيبات بانتظار الاعتماد', en: 'Finishings to approve', icon: CheckCircle2 },
  leave: { ar: 'طلبات إجازة معلقة', en: 'Pending leave requests', icon: CalendarDays },
}

export function DecisionBar({ data, onNavigate }: { data: any; onNavigate: Nav }) {
  const { t, num } = useFmt()
  if (!data) return <Skeleton h="h-[74px]" />
  const items = (data.decisions || []).filter((d: any) => d.count > 0)
  function open(d: any) {
    if (d.anchor) {
      const el = document.getElementById(d.anchor)
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return }
    }
    onNavigate(d.page)
  }
  return (
    <Card className="py-0">
      <CardContent className="p-4 lg:p-5 flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="relative grid place-items-center h-9 w-9 rounded-full bg-primary text-primary-foreground">
            <Inbox className="h-[18px] w-[18px]" />
            {items.length > 0 && <span className="absolute -top-0.5 -end-0.5 h-2.5 w-2.5 rounded-full bg-brand-gold ring-2 ring-white" />}
          </span>
          <div>
            <h3 className="text-[15px] font-bold leading-tight">{t('يحتاج قرارك الآن', 'Needs your decision')}</h3>
            <p className="text-xs text-muted-foreground">{items.length > 0 ? t('اضغط أي عنصر لفتحه مباشرة', 'Tap an item to open it') : t('لا شيء ينتظر قرارك — كل شيء مُنجز', 'Nothing is waiting on you')}</p>
          </div>
        </div>
        {items.length > 0 && (
          <div className="flex flex-wrap gap-2 lg:ms-auto">
            {items.map((d: any) => {
              const m = DECISION_META[d.key]
              if (!m) return null
              const Icon = m.icon
              return (
                <button key={d.key} type="button" onClick={() => open(d)}
                  className="pressable lift inline-flex items-center gap-2 rounded-full bg-white/80 dark:bg-white/[0.06] ring-1 ring-black/[0.06] ps-1.5 pe-3.5 py-1.5 text-[13px] font-medium hover:bg-white">
                  <span className="grid place-items-center min-w-7 h-7 px-1.5 rounded-full bg-primary/10 text-primary text-xs font-extrabold tabular-nums">{num(d.count, 0)}</span>
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <span>{t(m.ar, m.en)}</span>
                </button>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ─────────────── 14 + 4) ملخص الأسبوع والوتيرة ───────────────

function Delta({ now, prev, invert }: { now: number; prev: number; invert?: boolean }) {
  const { num, t } = useFmt()
  if (!prev && !now) return <span className="text-[11px] text-muted-foreground">—</span>
  if (!prev) return <span className="text-[11px] text-muted-foreground">{t('جديد هذا الأسبوع', 'new this week')}</span>
  const pct = ((now - prev) / Math.abs(prev)) * 100
  const flat = Math.abs(pct) < 1
  const up = pct > 0
  const good = flat ? null : (invert ? !up : up)
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight
  return (
    <span className={'inline-flex items-center gap-0.5 text-[11.5px] font-semibold tabular-nums ' + (good === null ? 'text-muted-foreground' : good ? 'text-emerald-600' : 'text-red-600')}>
      <Icon className="h-3.5 w-3.5" />
      {flat ? t('ثابت', 'flat') : num(Math.abs(pct), 0) + '%'}
    </span>
  )
}

function WeekCard({ data, shown }: { data: any; shown: boolean }) {
  const { t, num, money } = useFmt()
  const w = data.week
  const rows = [
    { label: t('الأمتار المحفورة', 'Meters drilled'), now: w.meters.now, prev: w.meters.prev, show: num(w.meters.now) + ' ' + t('م', 'm') },
    { label: t('التكاليف', 'Costs'), now: w.costs.now, prev: w.costs.prev, show: <Masked shown={shown}>{money(w.costs.now)}</Masked>, invert: true },
    { label: t('التقارير المسلّمة', 'Reports delivered'), now: w.reports.now, prev: w.reports.prev, show: num(w.reports.now, 0) },
    { label: t('الحوادث', 'Incidents'), now: w.incidents.now, prev: w.incidents.prev, show: num(w.incidents.now, 0), invert: true },
  ]
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {rows.map((r) => (
        <div key={r.label} className="rounded-2xl bg-white/55 dark:bg-white/[0.04] ring-1 ring-black/[0.04] px-3.5 py-3 min-w-0">
          <p className="text-[11.5px] text-muted-foreground truncate">{r.label}</p>
          <p className="text-xl font-extrabold tabular-nums leading-tight mt-1 truncate">{r.show}</p>
          <div className="mt-1 flex items-center gap-1.5">
            <Delta now={r.now} prev={r.prev} invert={r.invert} />
            <span className="text-[10.5px] text-muted-foreground truncate">{t('عن الأسبوع الماضي', 'vs last week')}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

// ─────────────── البطاقات ───────────────

const ACTIVITY: Record<string, { ar: string; en: string }> = {
  mobilization: { ar: 'تجهيز ونقل', en: 'Mobilization' },
  pit_prep: { ar: 'تجهيز الحفرة', en: 'Pit preparation' },
  digging: { ar: 'حفر', en: 'Digging' },
  demobilization: { ar: 'فك ونقل', en: 'Demobilization' },
}
const SAFETY_LABEL: Record<string, { ar: string; en: string }> = {
  ppeAvailable: { ar: 'معدات الوقاية', en: 'PPE' }, helmetCheck: { ar: 'الخوذ', en: 'Helmets' },
  bootsCheck: { ar: 'الأحذية', en: 'Boots' }, glovesCheck: { ar: 'القفازات', en: 'Gloves' },
  glassesCheck: { ar: 'النظارات', en: 'Glasses' }, workAreaCheck: { ar: 'منطقة العمل', en: 'Work area' },
  barriersCheck: { ar: 'الحواجز', en: 'Barriers' }, shaftCheck: { ar: 'البئر', en: 'Shaft' },
  ventilationCheck: { ar: 'التهوية', en: 'Ventilation' }, electricalCheck: { ar: 'الكهرباء', en: 'Electrical' },
  craneCheck: { ar: 'الرافعة', en: 'Crane' }, hydraulicCheck: { ar: 'الهيدروليك', en: 'Hydraulics' },
  fireExtinguishers: { ar: 'طفايات الحريق', en: 'Extinguishers' }, workPermit: { ar: 'تصريح العمل', en: 'Work permit' },
  toolboxTalk: { ar: 'اجتماع السلامة', en: 'Toolbox talk' },
}
const LEAVE_TYPE: Record<string, { ar: string; en: string }> = {
  annual: { ar: 'سنوية', en: 'Annual' }, sick: { ar: 'مرضية', en: 'Sick' }, emergency: { ar: 'طارئة', en: 'Emergency' },
  unpaid: { ar: 'بدون راتب', en: 'Unpaid' }, other: { ar: 'أخرى', en: 'Other' },
}

export function InsightsGrid({ data, error, reload, onNavigate }: { data: any; error: boolean; reload: () => void; onNavigate: Nav }) {
  const { t, num, money, date, isRtl } = useFmt()
  const [showWeek, setShowWeek] = useState(false)
  const [showDues, setShowDues] = useState(false)
  const [showProfit, setShowProfit] = useState(false)
  const [showPurch, setShowPurch] = useState(false)
  const [showMaint, setShowMaint] = useState(false)

  if (error && !data) {
    return (
      <Card className="py-0"><CardContent className="p-5 flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t('تعذر تحميل ملخصات الأقسام', 'Could not load section summaries')}</p>
        <button type="button" onClick={reload} className="pressable inline-flex items-center gap-1.5 text-sm font-medium rounded-full px-3 py-1.5 bg-white/70 ring-1 ring-black/[0.06]">
          <RefreshCw className="h-3.5 w-3.5" />{t('إعادة المحاولة', 'Retry')}
        </button>
      </CardContent></Card>
    )
  }
  if (!data) {
    return (
      <div className="grid gap-4 xl:grid-cols-3">
        <Skeleton h="h-56 xl:col-span-2" /><Skeleton h="h-56" />
        <Skeleton h="h-64 xl:col-span-2" /><Skeleton h="h-64" />
      </div>
    )
  }

  const L = data.lines, C = data.compliance, S = data.safety, M = data.maintenance, D = data.dues
  const P = data.purchases, T = data.tasks, LV = data.leave, F = data.finishings
  const doneLenPct = L.totalLength > 0 ? (L.completedLength / L.totalLength) * 100 : 0

  return (
    <div className="space-y-4">
      {/* الأسبوع + التزام التقارير */}
      <div className="stagger-children grid gap-4 xl:grid-cols-3">
        <Panel icon={Timer} className="xl:col-span-2" title={t('ملخص الأسبوع', 'This week')}
          action={<EyeToggle shown={showWeek} onToggle={() => setShowWeek(!showWeek)} />}>
          <WeekCard data={data} shown={showWeek} />
          <p className="text-xs text-muted-foreground mt-3">
            {t('وتيرة الحفر: ', 'Drilling pace: ')}
            <span className="font-semibold text-foreground tabular-nums">{num(data.week.avgPerWorkDay)} {t('م لكل يوم عمل', 'm per work day')}</span>
            {t(' — آخر 7 أيام مقارنةً بالسبعة السابقة', ' — last 7 days vs the 7 before')}
          </p>
        </Panel>

        <Panel icon={ClipboardList} title={t('التزام التقارير اليوم', "Today's report compliance")} onOpen={() => onNavigate('dailyReports')}>
          {C.expected === 0 ? <Empty text={t('لا توجد خطوط جارية اليوم', 'No running lines today')} /> : (
            <div>
              <div className="flex items-end gap-2">
                <p className="text-3xl font-extrabold tabular-nums leading-none">{num(C.delivered, 0)}<span className="text-base text-muted-foreground font-bold"> / {num(C.expected, 0)}</span></p>
                <p className="text-xs text-muted-foreground mb-0.5">{t('خط سلّم تقريره', 'lines reported')}</p>
              </div>
              <div className="mt-3"><Bar value={(C.delivered / C.expected) * 100} tone={C.delivered === C.expected ? 'bg-emerald-500' : undefined} /></div>
              {C.missing.length > 0 ? (
                <div className="mt-3.5 space-y-1.5">
                  <p className="text-[11.5px] font-semibold text-muted-foreground">{t('بانتظار التقرير:', 'Still missing:')}</p>
                  {C.missing.map((m: any) => (
                    <div key={m.id} className="flex items-center gap-2 text-[13px]">
                      <span className={'h-1.5 w-1.5 rounded-full shrink-0 ' + (m.draft ? 'bg-amber-500' : 'bg-red-500')} />
                      <span className="font-medium truncate">{t('خط ', 'Line ')}{m.lineNumber}</span>
                      <span className="text-muted-foreground truncate flex-1">· {m.project}</span>
                      {m.draft && <span className="text-[11px] text-amber-700 shrink-0">{t('مسودة', 'draft')}</span>}
                    </div>
                  ))}
                </div>
              ) : <p className="mt-3 text-sm text-emerald-700 font-medium">{t('كل الخطوط الجارية سلّمت تقريرها ✓', 'All running lines reported ✓')}</p>}
            </div>
          )}
        </Panel>
      </div>

      {/* خطوط الحفر + الماكينات */}
      <div className="stagger-children grid gap-4 xl:grid-cols-3">
        <Panel icon={GitBranch} className="xl:col-span-2" title={t('تقدم خطوط الحفر', 'Drive lines progress')} onOpen={() => onNavigate('driveLines')}>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Stat label={t('جارية', 'In progress')} value={num(L.counts.in_progress, 0)} />
            <Stat label={t('مكتملة', 'Completed')} value={num(L.counts.completed, 0)} tone="text-emerald-700" />
            <Stat label={t('لم تبدأ', 'Not started')} value={num(L.counts.not_started, 0)} />
            <Stat label={t('متوقفة', 'Suspended')} value={num(L.counts.suspended, 0)} tone={L.counts.suspended ? 'text-red-600' : ''} />
          </div>
          <div className="mt-4">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="text-muted-foreground">{t('الإنجاز الكلي', 'Overall')}</span>
              <span className="font-semibold tabular-nums">{num(L.completedLength)} / {num(L.totalLength)} {t('م', 'm')} · {num(doneLenPct, 0)}%</span>
            </div>
            <Bar value={doneLenPct} />
          </div>
          {L.active.length > 0 && (
            <div className="mt-4 space-y-3">
              {L.active.map((l: any) => (
                <div key={l.id}>
                  <div className="flex items-center gap-2 text-[13px] mb-1.5">
                    <span className="font-semibold">{t('خط ', 'Line ')}{l.lineNumber}</span>
                    <span className="text-muted-foreground truncate flex-1 min-w-0">· {l.project}</span>
                    <span className="text-[11.5px] text-muted-foreground tabular-nums shrink-0">
                      {l.rate > 0 ? num(l.rate) + t(' م/يوم', ' m/day') : t('بلا وتيرة حديثة', 'no recent pace')}
                      {l.eta ? ' · ' + t('الإنهاء ~', 'ETA ~') + date(l.eta) : ''}
                    </span>
                    <span className="text-[12px] font-bold tabular-nums shrink-0 w-10 text-end">{num(l.progress, 0)}%</span>
                  </div>
                  <Bar value={l.progress} />
                </div>
              ))}
            </div>
          )}
          {L.late.length > 0 && (
            <div className="mt-4 rounded-2xl bg-amber-50/80 ring-1 ring-amber-200/70 px-3.5 py-2.5">
              <p className="text-[12px] font-semibold text-amber-800 flex items-center gap-1.5"><Flag className="h-3.5 w-3.5" />{t('متأخرة عن بدايتها المخططة', 'Behind planned start')}</p>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                {L.late.map((l: any) => (
                  <span key={l.id} className="text-[12.5px] text-amber-900">{t('خط ', 'Line ')}{l.lineNumber} · {l.project} <span className="font-bold tabular-nums">({num(l.daysLate, 0)} {t('يوم', 'd')})</span></span>
                ))}
              </div>
            </div>
          )}
        </Panel>

        <Panel icon={Truck} title={t('أين الماكينات الآن', 'Machines now')} onOpen={() => onNavigate('machinePlans')}>
          {data.machines.length === 0 ? <Empty text={t('لا توجد خطة ماكينات بعد', 'No machine plan yet')} /> : (
            <div className="space-y-2.5">
              {data.machines.map((m: any) => {
                const cur = m.current, nx = m.next
                const act = (a: any) => a ? (a.activityType === 'custom' ? (a.activityName || '—') : t((ACTIVITY[a.activityType] || { ar: a.activityType }).ar, (ACTIVITY[a.activityType] || { en: a.activityType }).en)) : ''
                return (
                  <div key={m.name} className="rounded-2xl bg-white/55 dark:bg-white/[0.04] ring-1 ring-black/[0.04] px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full shrink-0 ring-2 ring-white" style={{ background: m.color || 'var(--color-brand-tan)' }} />
                      <span className="font-semibold text-[13.5px] truncate flex-1">{m.name}</span>
                      {cur ? (
                        <span className={'text-[11px] font-semibold rounded-full px-2 py-0.5 shrink-0 ' + (cur.stopped ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700')}>{cur.stopped ? t('متوقفة', 'Stopped') : act(cur)}</span>
                      ) : <span className="text-[11px] font-semibold rounded-full px-2 py-0.5 bg-foreground/[0.06] text-muted-foreground shrink-0">{t('بلا نشاط', 'Idle')}</span>}
                    </div>
                    {cur && (
                      <p className="text-[12px] text-muted-foreground mt-1 truncate flex items-center gap-1">
                        <MapPin className="h-3 w-3 shrink-0" />{cur.project}{cur.location ? ' · ' + cur.location : ''} · {t('حتى ', 'until ')}{date(cur.endDate)}
                      </p>
                    )}
                    {nx && <p className="text-[11.5px] text-muted-foreground/90 mt-0.5 truncate">{t('التالي: ', 'Next: ')}{act(nx)} · {nx.project} · {date(nx.startDate)}</p>}
                  </div>
                )
              })}
            </div>
          )}
        </Panel>
      </div>

      {/* السلامة + الصيانة + المهام */}
      <div className="stagger-children grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel icon={ShieldCheck} tone="text-emerald-700" title={t('مؤشر السلامة', 'Safety')} onOpen={() => onNavigate('safety')}>
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label={t('يوم بلا حوادث', 'days w/o incident')} value={S.daysSinceIncident === null ? '—' : num(S.daysSinceIncident, 0)} tone="text-emerald-700" />
            <Stat label={t('اكتمال الفحوص (7 أيام)', 'Checks done (7d)')} value={S.completion === null ? '—' : num(S.completion, 0) + '%'} />
          </div>
          {S.completion !== null && <div className="mt-3"><Bar value={S.completion} tone="bg-emerald-500" /></div>}
          {S.topMissing.length > 0 && (
            <div className="mt-3">
              <p className="text-[11.5px] font-semibold text-muted-foreground mb-1.5">{t('أكثر البنود نقصاً هذا الأسبوع', 'Most missed checks')}</p>
              <div className="flex flex-wrap gap-1.5">
                {S.topMissing.map((m: any) => (
                  <span key={m.key} className="text-[12px] rounded-full bg-amber-50 text-amber-800 ring-1 ring-amber-200/70 px-2.5 py-0.5">
                    {t((SAFETY_LABEL[m.key] || { ar: m.key }).ar, (SAFETY_LABEL[m.key] || { en: m.key }).en)} · {num(m.count, 0)}
                  </span>
                ))}
              </div>
            </div>
          )}
          {S.lastIncident && <p className="text-[12px] text-muted-foreground mt-3 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5 text-red-500" />{t('آخر حادثة: ', 'Last incident: ')}{date(S.lastIncident.date)}{S.lastIncident.project ? ' · ' + S.lastIncident.project : ''}</p>}
          {S.weekReports === 0 && <p className="text-[12px] text-muted-foreground mt-3">{t('لا تقارير سلامة خلال آخر 7 أيام', 'No safety reports in the last 7 days')}</p>}
        </Panel>

        <Panel icon={Wrench} title={t('صيانة المعدات', 'Equipment maintenance')} onOpen={() => onNavigate('equipment')}
          action={<EyeToggle shown={showMaint} onToggle={() => setShowMaint(!showMaint)} />}>
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label={t('عمليات هذا الشهر', 'Jobs this month')} value={num(M.monthCount, 0)} />
            <Stat label={t('تكلفة الشهر', 'Month cost')} value={<Masked shown={showMaint}>{money(M.monthCost)}</Masked>} />
          </div>
          {M.recent.length === 0 ? <Empty text={t('لا صيانة مسجلة بعد', 'No maintenance yet')} /> : (
            <div className="mt-3 divide-y divide-border/60">
              {M.recent.map((m: any) => (
                <div key={m.id} className="py-2 flex items-center gap-2 text-[13px]">
                  <span className="font-medium truncate flex-1 min-w-0">{m.equipment || m.description}</span>
                  <span className="text-[11.5px] text-muted-foreground shrink-0">{date(m.date)}</span>
                  <span className="text-[12px] font-semibold tabular-nums shrink-0"><Masked shown={showMaint}>{money(m.cost)}</Masked></span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel icon={ListChecks} className="md:col-span-2 xl:col-span-1" title={t('المهام', 'Tasks')} onOpen={() => onNavigate('tasks')}>
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label={t('متأخرة', 'Overdue')} value={num(T.overdue, 0)} tone={T.overdue ? 'text-red-600' : ''} />
            <Stat label={t('مستحقة اليوم', 'Due today')} value={num(T.dueToday, 0)} tone={T.dueToday ? 'text-amber-700' : ''} />
            <Stat label={t('بانتظار المراجعة', 'Awaiting review')} value={num(T.readyReview, 0)} />
            <Stat label={t('مفتوحة كلها', 'Open total')} value={num(T.open, 0)} />
          </div>
          {T.topAssignees.length > 0 && (
            <div className="mt-3">
              <p className="text-[11.5px] font-semibold text-muted-foreground mb-1.5">{t('الأكثر مهاماً مفتوحة', 'Most open tasks')}</p>
              {T.topAssignees.map((a: any) => (
                <div key={a.name} className="flex items-center justify-between text-[13px] py-0.5">
                  <span className="truncate">{a.name}</span><span className="font-semibold tabular-nums">{num(a.count, 0)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* المال: المستحقات + الربحية + المشتريات */}
      <div className="stagger-children grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel icon={Banknote} title={t('مستحقات المقاولين', 'Contractor dues')} onOpen={() => onNavigate('costs')}
          action={<EyeToggle shown={showDues} onToggle={() => setShowDues(!showDues)} />}>
          <div className="space-y-2">
            {[
              { label: t('بانتظار الاعتماد المالي', 'Awaiting financial'), v: D.pendingFinancial },
              { label: t('بانتظار الاعتماد النهائي', 'Awaiting final'), v: D.pendingFinal },
              { label: t('معتمدة ولم تُدفع بالكامل', 'Approved, unpaid'), v: D.payable },
            ].map((r) => (
              <div key={r.label} className="flex items-center gap-2 rounded-2xl bg-white/55 dark:bg-white/[0.04] ring-1 ring-black/[0.04] px-3.5 py-2.5">
                <span className="text-[13px] flex-1 min-w-0 truncate">{r.label}</span>
                <span className="text-[11.5px] text-muted-foreground tabular-nums">{num(r.v.count, 0)}</span>
                <span className="text-[13.5px] font-bold tabular-nums"><Masked shown={showDues}>{money(r.v.amount)}</Masked></span>
              </div>
            ))}
          </div>
          {D.approvedTotal > 0 && (
            <div className="mt-3.5">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-muted-foreground">{t('المدفوع من المعتمد', 'Paid of approved')}</span>
                <span className="font-semibold tabular-nums"><Masked shown={showDues}>{num((D.paidTotal / D.approvedTotal) * 100, 0)}%</Masked></span>
              </div>
              <Bar value={showDues ? (D.paidTotal / D.approvedTotal) * 100 : 0} tone="bg-emerald-500" />
            </div>
          )}
        </Panel>

        <Panel icon={PiggyBank} title={t('ربحية المشاريع', 'Project profitability')} onOpen={() => onNavigate('projects')}
          action={<EyeToggle shown={showProfit} onToggle={() => setShowProfit(!showProfit)} />}>
          {data.profitability.length === 0 ? <Empty text={t('لا إيرادات أو تكاليف مسجلة بعد', 'No revenue or costs yet')} /> : (
            <div className="space-y-2.5">
              {data.profitability.map((p: any) => (
                <div key={p.id}>
                  <div className="flex items-center gap-2 text-[13px]">
                    <span className="font-medium truncate flex-1 min-w-0">{p.name}</span>
                    <span className={'font-bold tabular-nums shrink-0 ' + (p.profit >= 0 ? 'text-emerald-700' : 'text-red-600')}><Masked shown={showProfit}>{money(p.profit)}</Masked></span>
                  </div>
                  <p className="text-[11.5px] text-muted-foreground tabular-nums mt-0.5">
                    <Masked shown={showProfit}>{t('إيراد ', 'Rev ')}{money(p.revenue)} · {t('تكلفة ', 'Cost ')}{money(p.cost)}{p.margin !== null ? ' · ' + t('هامش ', 'margin ') + num(p.margin) + '%' : ''}</Masked>
                  </p>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel icon={ShoppingCart} className="md:col-span-2 xl:col-span-1" title={t('المشتريات هذا الشهر', 'Purchases this month')}
          onOpen={() => { const el = document.getElementById('purchase-review'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else onNavigate('costs') }}
          action={<EyeToggle shown={showPurch} onToggle={() => setShowPurch(!showPurch)} />}>
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label={t('طلبات الشهر', 'Requests')} value={num(P.submittedMonth.count, 0)} />
            <Stat label={t('بانتظار المراجعة', 'Pending review')} value={num(P.pending.count, 0)} tone={P.pending.count ? 'text-amber-700' : ''} />
          </div>
          <div className="mt-3 space-y-1.5 text-[13px]">
            <div className="flex items-center justify-between"><span className="text-muted-foreground">{t('مجموع طلبات الشهر', 'Month total')}</span><span className="font-semibold tabular-nums"><Masked shown={showPurch}>{money(P.submittedMonth.amount)}</Masked></span></div>
            <div className="flex items-center justify-between"><span className="text-muted-foreground">{t('المعتمد هذا الشهر', 'Approved this month')}</span><span className="font-semibold tabular-nums"><Masked shown={showPurch}>{money(P.approvedMonth.amount)}</Masked></span></div>
            <div className="flex items-center justify-between"><span className="text-muted-foreground">{t('قيمة المعلّق', 'Pending value')}</span><span className="font-semibold tabular-nums"><Masked shown={showPurch}>{money(P.pending.amount)}</Masked></span></div>
          </div>
        </Panel>
      </div>

      {/* الإجازات + التشطيبات */}
      <div className="stagger-children grid gap-4 md:grid-cols-2">
        <Panel icon={CalendarDays} title={t('الإجازات', 'Leave')} onOpen={() => onNavigate('profile')}>
          <div className="grid grid-cols-3 gap-2.5">
            <Stat label={t('في إجازة اليوم', 'On leave today')} value={num(LV.onLeaveToday.length, 0)} />
            <Stat label={t('تبدأ هذا الأسبوع', 'Starting soon')} value={num(LV.startingSoon.length, 0)} />
            <Stat label={t('طلبات معلقة', 'Pending')} value={num(LV.pending, 0)} tone={LV.pending ? 'text-amber-700' : ''} />
          </div>
          {LV.onLeaveToday.length + LV.startingSoon.length === 0 ? <Empty text={t('لا أحد في إجازة اليوم أو هذا الأسبوع', 'Nobody on leave today or this week')} /> : (
            <div className="mt-3 divide-y divide-border/60">
              {[...LV.onLeaveToday.map((l: any) => ({ ...l, now: true })), ...LV.startingSoon].map((l: any, i: number) => (
                <div key={i} className="py-2 flex items-center gap-2 text-[13px]">
                  <span className={'h-1.5 w-1.5 rounded-full shrink-0 ' + (l.now ? 'bg-brand-rust' : 'bg-brand-tan')} />
                  <span className="font-medium truncate flex-1 min-w-0">{l.name}</span>
                  <span className="text-[11.5px] text-muted-foreground shrink-0">{t((LEAVE_TYPE[l.type] || { ar: l.type }).ar, (LEAVE_TYPE[l.type] || { en: l.type }).en)}</span>
                  <span className="text-[11.5px] tabular-nums shrink-0">{date(l.startDate)} – {date(l.endDate)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel icon={Hourglass} title={t('التشطيبات والتسليم', 'Finishing & handover')} onOpen={() => onNavigate('finishings')}>
          <div className="grid grid-cols-3 gap-2.5">
            <Stat label={t('خطوط بانتظار التسليم', 'Awaiting handover')} value={num(F.awaitingCount, 0)} tone={F.awaitingCount ? 'text-amber-700' : ''} />
            <Stat label={t('بانتظار الاعتماد', 'To approve')} value={num(F.submitted, 0)} />
            <Stat label={t('تشطيبات معتمدة', 'Approved')} value={num(F.approved, 0)} tone="text-emerald-700" />
          </div>
          {F.awaitingHandover.length === 0 ? <Empty text={t('كل الخطوط المكتملة سُلّمت', 'All completed lines handed over')} /> : (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {F.awaitingHandover.map((l: any) => (
                <span key={l.id} className="text-[12px] rounded-full bg-white/70 ring-1 ring-black/[0.06] px-2.5 py-1">{t('خط ', 'Line ')}{l.lineNumber} · {l.project}</span>
              ))}
            </div>
          )}
        </Panel>
      </div>
      <p className={'text-[11px] text-muted-foreground/80 ' + (isRtl ? 'text-left' : 'text-right')}>{t('آخر تحديث للملخصات: ', 'Summaries updated: ')}{new Date(data.generatedAt).toLocaleTimeString(isRtl ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit' })}</p>
    </div>
  )
}
