import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { getAuthUser } from '@/lib/auth-server'
import { hasPermission, canWrite, canViewPricing, SYSTEM_ADMIN_EMAIL } from '@/lib/auth'
import { db } from '@/lib/db'
import { handleDbError, validateRequired, parseNumber, safeDbOp, parseDateRange, sanitizeDailyReport, recalcProgress, recalcDrillingDates, roundMeters, roundMoney } from '@/lib/api-helpers'
import { ensureDriveLineDates, ensurePipePaidSupport } from '@/lib/db-selfheal'
import { notifyUsers } from '@/lib/notify'

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req)

  if (!user) {
    return NextResponse.json({ error: 'unauthorized', message: 'يجب تسجيل الدخول' }, { status: 401 })
  }

  // v13.1 SECURITY: فرض صلاحية قراءة التقارير اليومية (أو تقارير الموقع/الإنتاج/الحضور لصفحة التقارير)
  const canReadReports = hasPermission(user.role, 'daily_reports', user.permissions, user.email)
    || hasPermission(user.role, 'rpt_daily_site', user.permissions, user.email)
    || hasPermission(user.role, 'rpt_production', user.permissions, user.email)
    || hasPermission(user.role, 'rpt_attendance', user.permissions, user.email)
  if (!canReadReports) {
    return NextResponse.json({ error: 'forbidden', message: 'لا تملك صلاحية عرض التقارير اليومية' }, { status: 403 })
  }

  // v102: ضمان عمودَي دفع الأنبوب قبل قراءة التقارير (القراءة بلا select تُرجع كل الأعمدة)
  await ensurePipePaidSupport()

  const { searchParams } = new URL(req.url)
  const projectId = searchParams.get('projectId')
  const date = searchParams.get('date')
  // v125: السقف 500 كان يقصّ تقارير الفترات الطويلة بصمت — تقرير إيراد/ربح
  // لفترة تفوق 500 تقرير يوماً كان يُبنى من أحدث 500 فقط دون أي تحذير فتنخفض
  // المجاميع خطأً. 5000 يغطي ~13 سنة من التقارير اليومية (مطابق لسقف التكاليف).
  // v127: حارس NaN — ?limit=abc كان ينتج take: NaN وخطأ خادم 500
  const limitRaw = parseInt(searchParams.get('limit') || '50')
  const limit = Math.min(isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50, 5000)

  const where: any = {}
  // v59: فلتر الحالة — يقود قسم «تقارير بانتظار الاعتماد» في لوحة التحكم
  // (status=submitted يجلب فقط التقارير المسلّمة التي تحتاج قراراً)
  const statusFilter = searchParams.get('status')
  if (statusFilter && ['draft', 'submitted', 'approved', 'rejected'].includes(statusFilter)) {
    where.status = statusFilter
  }
  if (projectId) where.projectId = projectId
  // Normalize date filter to a UTC-midnight range so the comparison works
  // regardless of the server's local timezone. Previously `new Date(date)`
  // interpreted "2026-09-02" as local-midnight → could shift the date
  // forward/backward by up to ~14 hours on servers in non-UTC timezones.
  if (date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
    if (m) {
      const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)
      where.reportDate = { gte: start, lt: end }
    } else {
      // Fall back to whatever Date() does for non-ISO inputs.
      where.reportDate = new Date(date)
    }
  }

  // Period range filter (from/to) — used by the Reports section so the
  // selected period actually filters the data. Ignored when a single
  // "date" filter is present (single-day filter takes precedence).
  if (!date) {
    const range = parseDateRange(searchParams.get('from'), searchParams.get('to'))
    if (range.gte || range.lt) where.reportDate = range
  }

  const result = await safeDbOp(
    () => db.dailyReport.findMany({
      where,
      take: limit,
      // Sort by reportDate DESC, then by createdAt DESC as a tiebreaker
      // so reports created on the same day show newest-entry-first.
      orderBy: [{ reportDate: 'desc' }, { createdAt: 'desc' }],
      include: {
        project: { select: { id: true, name: true, code: true } },
        // v25: نقاط البداية والنهاية لعرض خط الحفر بصيغته الكاملة في عنوان التقرير
        driveLine: { select: { id: true, lineNumber: true, totalLength: true, startPoint: true, endPoint: true } },
        safety: true,
        createdBy: { select: { name: true, nameEn: true } },
        approver: { select: { name: true, nameEn: true } },
      },
    }),
    'جلب التقارير اليومية'
  )

  if (!result.success) return result.response
  return NextResponse.json({
    // v14.2 SECURITY: الإيراد اليومي مشتق من سعر المتر السري — يُحذف من كل تقرير
    // إلا للإدارة العليا ومدير المشروع ومدير النظام (v78 — حسب canViewPricing)
    reports: (result.data || []).map(function(r: any) { return sanitizeDailyReport(r, canViewPricing(user)) }),
  })
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req)

  if (!user) {
    return NextResponse.json({ error: 'unauthorized', message: 'يجب تسجيل الدخول' }, { status: 401 })
  }
  var rl = checkRateLimit(req, RateLimitPresets.write)
  if (rl.limited) {
    return NextResponse.json({ error: 'too_many_requests', message: 'طلبات كثيرة جداً، يرجى الانتظار قليلاً' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
  }

  // التقارير اليومية تُنشأ من قسم السلامة — الإنشاء المباشر من هنا لمدير النظام فقط
  const isSystemAdmin = (user.email || '').toLowerCase().trim() === SYSTEM_ADMIN_EMAIL
  if (!isSystemAdmin) {
    return NextResponse.json(
      { error: 'forbidden', message: 'إنشاء التقارير اليومية يتم من قسم السلامة — الإنشاء المباشر متاح لمدير النظام فقط' },
      { status: 403 }
    )
  }

  // v79: ضمان جاهزية عمودَي تواريخ الحفر قبل أي كتابة عليهما (علم مخزّن — استدعاءات لاحقة شبه مجانية)
  await ensureDriveLineDates()
  // v102: ضمان عمودَي دفع الأنبوب + مدة تشغيل الماكينة
  await ensurePipePaidSupport()

  try {
    const body = await req.json()

    const validationError = validateRequired(body, ['projectId', 'reportDate'])
    if (validationError) return validationError

    // SECURITY FIX: حدود القراءات — كانت تقبل أي قيمة (سالبة/عملاقة) مما يسمح
    // بتضخيم الإيراد أو إكمال الخط وهمياً. الآن: قراءات غير سالبة ومنطقية الترتيب
    const startReading = parseNumber(body.startReading, 0)
    const endReading = parseNumber(body.endReading, 0)
    if (startReading < 0 || endReading < 0) {
      return NextResponse.json(
        { error: 'invalid_reading', message: 'قراءات العدّاد يجب أن تكون أرقاماً غير سالبة' },
        { status: 400 }
      )
    }
    if (endReading < startReading) {
      return NextResponse.json(
        { error: 'invalid_reading', message: 'قراءة النهاية يجب أن تكون أكبر من أو تساوي قراءة البداية' },
        { status: 400 }
      )
    }
    if (endReading > 1000000) {
      return NextResponse.json(
        { error: 'invalid_reading', message: 'قيمة قراءة غير معقولة (الحد الأقصى 1,000,000 متر)' },
        { status: 400 }
      )
    }
    const dailyMeters = roundMeters(Math.max(0, endReading - startReading))

    // SECURITY FIX: منع القيم السالبة لساعات العمل/التوقف وعدد العمال والأنابيب
    var operatingHours = Math.max(0, parseNumber(body.operatingHours, 0))
    var stoppageHours = Math.max(0, parseNumber(body.stoppageHours, 0))
    var workersCount = Math.max(0, parseInt(body.workersCount) || 0)
    var pipesInstalled = Math.max(0, parseInt(body.pipesInstalled) || 0)

    // v102: هل تم دفع الأنبوب اليوم؟ + مدة تشغيل الماكينة (فقط عند نعم)
    var pipePaid = body.pipePaid === true || body.pipePaid === 'true' || body.pipePaid === 'yes'
    var machineRunningHours = pipePaid ? Math.max(0, parseNumber(body.machineRunningHours, 0)) : null

    // IMPORTANT: store reportDate as UTC midnight of the calendar date
    // the user picked. If body.reportDate is "2026-09-02" we want to store
    // 2026-09-02T00:00:00.000Z (not local-midnight-converted-to-UTC which
    // can shift the date backwards by up to ~14 hours depending on the
    // server's timezone). This keeps the dashboard's `reportDate: { gte: todayUTC, lt: tomorrowUTC }`
    // filter working correctly.
    const rawDate = String(body.reportDate || '')
    let reportDate: Date
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      // "YYYY-MM-DD" — split into parts to avoid Date() interpreting it as
      // local time.
      const [y, m, d] = rawDate.split('-').map(Number)
      reportDate = new Date(Date.UTC(y, (m || 1) - 1, d || 1))
    } else {
      // Fall back to whatever Date() does for non-ISO inputs.
      reportDate = new Date(rawDate || Date.now())
    }

    // Run drive line and project queries in parallel
    const [dlResult, projResult] = await Promise.all([
      body.driveLineId
        ? safeDbOp(
            () => db.driveLine.findUnique({ where: { id: body.driveLineId } }),
            'جلب خط الحفر'
          )
        : Promise.resolve({ success: false as const, response: NextResponse.json({ skip: true }) }),
      safeDbOp(
        () => db.project.findUnique({ where: { id: body.projectId }, select: { id: true, pricePerMeter: true } }),
        'جلب بيانات المشروع'
      ),
    ])

    // === Validate drive line: must exist, belong to the project, and have actually started ===
    if (body.driveLineId) {
      if (!dlResult.success || !dlResult.data) {
        return NextResponse.json(
          { error: 'invalid_drive_line', message: 'خط الحفر المحدد غير موجود' },
          { status: 400 }
        )
      }
      if (dlResult.data.projectId !== String(body.projectId)) {
        return NextResponse.json(
          { error: 'invalid_drive_line', message: 'خط الحفر المحدد لا ينتمي إلى المشروع المختار' },
          { status: 400 }
        )
      }
      if (dlResult.data.status === 'not_started') {
        // نتحقق من وجود قراءات فعلية (نفس منطق /api/drive-lines الديناميكي)
        const progressCheck = await safeDbOp(
          () => db.dailyReport.findFirst({
            where: { driveLineId: dlResult.data!.id, endReading: { gt: 0 } },
            select: { id: true },
          }),
          'التحقق من بدء خط الحفر'
        )
        if (!progressCheck.success || !progressCheck.data) {
          return NextResponse.json(
            { error: 'drive_line_not_started', message: 'لا يمكن تسجيل تقرير لخط حفر لم يبدأ العمل عليه بعد' },
            { status: 400 }
          )
        }
      }
    }
    // === End of drive line validation ===

    const totalLength = dlResult.success && dlResult.data ? dlResult.data.totalLength : 0
    // v103: تقريب الأمتار لتفادي تلوث النقطة العائمة (100.35-99≠1.3500000000000014)
    const totalMeters = roundMeters(endReading)
    const remainingMeters = roundMeters(Math.max(0, totalLength - totalMeters))
    // SECURITY FIX: حصر نسبة التقدم بـ 100% كحد أعلى
    const progressPercent = roundMoney(totalLength > 0 ? Math.min((totalMeters / totalLength) * 100, 100) : 0)

    // v13: الإيراد = الأمتار المحفورة اليوم × سعر متر خط الحفر (أو سعر المشروع احتياطياً للتقارير بلا خط)
    const driveLinePrice = dlResult.success && dlResult.data && dlResult.data.pricePerMeter != null ? dlResult.data.pricePerMeter : null
    const projectPrice = projResult.success && projResult.data && projResult.data.pricePerMeter != null ? projResult.data.pricePerMeter : 0
    const effectivePrice = driveLinePrice != null ? driveLinePrice : projectPrice
    const dailyRevenue = roundMoney(dailyMeters * effectivePrice)

    const createResult = await safeDbOp(
      () => db.dailyReport.create({
        data: {
          projectId: String(body.projectId),
          driveLineId: body.driveLineId || null,
          reportDate,
          weather: (body.weather ? String(body.weather).slice(0, 50) : null),
          workStartTime: (body.workStartTime ? String(body.workStartTime).slice(0, 20) : null),
          workEndTime: (body.workEndTime ? String(body.workEndTime).slice(0, 20) : null),
          operatingHours: operatingHours,
          stoppageHours: stoppageHours,
          stoppageReason: (body.stoppageReason ? String(body.stoppageReason).slice(0, 1000) : null),
          workersCount: workersCount,
          attendees: (body.attendees ? String(body.attendees).slice(0, 2000) : null),
          startReading,
          endReading,
          dailyMeters,
          dailyRevenue,
          totalMeters,
          remainingMeters,
          progressPercent,
          soilExcavated: (body.soilExcavated ? String(body.soilExcavated).slice(0, 50) : null),
          pipesInstalled: pipesInstalled,
          // v102: دفع الأنبوب + مدة تشغيل الماكينة
          pipePaid: pipePaid,
          machineRunningHours: machineRunningHours,
          // v123: طول الأنابيب المدفوعة اليوم (م) — مستقل عن طول الحفر الفعلي،
          // للمراجعة الفنية فقط ولا يدخل احتساب مستحقات المقاول إطلاقاً
          pipeJackedMeters: (body.pipeJackedMeters !== undefined && body.pipeJackedMeters !== null && String(body.pipeJackedMeters).trim() !== '')
            ? Math.max(0, parseNumber(body.pipeJackedMeters, 0))
            : null,
          productionNotes: (body.productionNotes ? String(body.productionNotes).slice(0, 2000) : null),
          problems: (body.problems ? String(body.problems).slice(0, 2000) : null),
          // SECURITY FIX: قائمة سماح للحالة — كان يقبل 'approved'/'rejected' مباشرة
          // عند الإنشاء بدون معتمِد مسجل
          status: ['draft', 'submitted'].includes(body.status) ? body.status : 'draft',
          createdById: user.id,
        },
      }),
      'إنشاء التقرير اليومي'
    )
    if (!createResult.success) return createResult.response

    // Run non-critical updates in parallel (fire-and-forget style)
    const updatePromises: Promise<void>[] = []

    // ── تنبيهات موجّهة حسب الصلاحيات (غير حرجة — لا تُفشل العملية) ──
    // 1) تقرير بحاجة إلى اعتماد: يصل لأصحاب صلاحية الاعتماد
    //    (الإدارة العليا + مديرو المشاريع + مدير النظام) ما عدا المنشئ نفسه
    if ((body.status || 'draft') === 'submitted') {
      updatePromises.push(
        notifyUsers({
          type: 'report_pending_approval',
          title: 'تقرير يومي بحاجة إلى اعتماد',
          message: 'تم إنشاء تقرير يومي بتاريخ ' + reportDate.toISOString().split('T')[0] + ' بواسطة ' + user.name + ' وهو بانتظار الاعتماد.',
          severity: 'info',
          projectId: String(body.projectId),
          link: 'dailyReports',
          entityType: 'daily_report',
          entityId: createResult.data.id + ':pending',
          permissions: ['daily_reports'],
          roles: ['top_management', 'project_manager'],
          includeSystemAdmin: true,
          excludeUserIds: [user.id],
        }).then(() => {})
      )
    }

    // 2) اكتمال خط الحفر: عندما يصل التقدم إلى 100% عبر قراءات التقرير
    if (body.driveLineId && progressPercent >= 100) {
      const lineNo = dlResult.success && dlResult.data ? dlResult.data.lineNumber : ''
      updatePromises.push(
        notifyUsers({
          type: 'drive_line_completed',
          title: 'اكتمال خط حفر',
          message: 'تم اكتمال خط الحفر ' + (lineNo ? 'رقم ' + lineNo + ' ' : '') + 'بطول ' + totalLength + ' متر بنجاح — يمكنك مراجعة بياناته وإصدار التشطيب.',
          severity: 'info',
          projectId: String(body.projectId),
          link: 'driveLines',
          entityType: 'drive_line',
          entityId: String(body.driveLineId),
          permissions: ['drive_lines', 'finishings'],
          roles: ['top_management', 'project_manager'],
          excludeUserIds: [user.id],
        }).then(() => {})
      )
    }

    // v70 FIX: إعادة الحساب القياسية (أقصى قراءة عبر كل التقارير) — الكتابة المباشرة بقراءة
    // هذا التقرير كانت تُرجع تقدم خط الحفر للخلف عند إدخال تقرير مؤرَّخ أقل قراءة
    if (body.driveLineId) {
      updatePromises.push(recalcProgress(db, String(body.projectId), String(body.driveLineId)))
      // v79: تحديث تاريخَي بدء/آخر يوم حفر للخط تلقائياً (من التقارير المعتمدة — غير حاجب)
      updatePromises.push(recalcDrillingDates(db, String(body.driveLineId)))
    }

    // Update project progress
    if (projResult.success && projResult.data) {
      updatePromises.push(
        (async () => {
          const allLinesResult = await safeDbOp(
            () => db.driveLine.findMany({
              where: { projectId: body.projectId },
              select: { totalLength: true, completedLength: true },
            }),
            'جلب جميع خطوط الحفر'
          )
          if (allLinesResult.success) {
            const totalAll = allLinesResult.data.reduce((s, l) => s + l.totalLength, 0)
            const completedAll = allLinesResult.data.reduce((s, l) => s + l.completedLength, 0)
            const projectProgress = totalAll > 0 ? (completedAll / totalAll) * 100 : 0

            await safeDbOp(
              () => db.project.update({
                where: { id: body.projectId },
                data: { progress: projectProgress },
              }),
              'تحديث تقدم المشروع'
            )
          }
        })()
      )
    }

    // Audit log
    updatePromises.push(
      safeDbOp(
        () => db.auditLog.create({
          data: {
            userId: user.id,
            projectId: body.projectId,
            dailyReportId: createResult.data.id,
            action: 'create',
            entity: 'daily_report',
            entityId: createResult.data.id,
            details: `Created daily report for ${body.reportDate}`,
          },
        }),
        'سجل التدقيق'
      ).then(() => {})
    )

    // Fire all non-critical updates in parallel (don't await - let them run in background)
    Promise.all(updatePromises).catch(() => {})

    // v14.2 SECURITY: الرد مُعقّم — لا إيراد لمستخدم غير مصرح له
    return NextResponse.json({ report: sanitizeDailyReport(createResult.data, canViewPricing(user)), success: true })
  } catch (error: any) {
    return handleDbError(error, 'إنشاء التقرير اليومي')
  }
}
