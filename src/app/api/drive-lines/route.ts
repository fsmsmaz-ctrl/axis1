import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { getAuthUser } from '@/lib/auth-server'
import { db } from '@/lib/db'
import { handleDbError, validateRequired, parseNumber, safeDbOp, sanitizeDriveLine, roundMeters, roundMoney } from '@/lib/api-helpers'
import { canWrite, hasPermission, canViewPricing } from '@/lib/auth'
import { ensureDriveLineDates } from '@/lib/db-selfheal'
// v116: فواتير المقاول — توليد مقترحات بانتظار الموافقة (بدون تسجيل آلي)
// + التنظيف الرجعي لفواتير v114 الآلية عند فتح القسم
import { maintainContractorInvoices } from '@/lib/contractor-invoices'
import { notifyUsers } from '@/lib/notify'

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized', message: 'يجب تسجيل الدخول' }, { status: 401 })

    // SECURITY FIX: خطوط الحفر تحمل أسعار المتر — بوابة قراءة بالصلاحية
    // v24 FIX: قائمة خطوط الحفر المنسدلة تُستهلك في نماذج التقارير اليومية
    // والسلامة والتشطيبات أيضاً — لذا يُسمح بالقراءة لمن يملك أي من هذه الصلاحيات.
    // قبل هذا الإصلاح كان hse_officer (قسم السلامة) وforeman يحصلان على 403
    // فتبقى قائمة خطوط الحفر فارغة بعد اختيار المشروع.
    // الأسعار تبقى مخفية تماماً عبر canViewPricing (طبقة مستقلة عن هذه البوابة)،
    // وظهور صفحة خطوط الحفر في القائمة الجانبية لا يتأثر بهذا التعديل.
    var canReadDriveLines =
      hasPermission(user.role, 'drive_lines', user.permissions, user.email) ||
      hasPermission(user.role, 'daily_reports', user.permissions, user.email) ||
      hasPermission(user.role, 'safety', user.permissions, user.email) ||
      hasPermission(user.role, 'finishings', user.permissions, user.email)
    if (!canReadDriveLines) {
      return NextResponse.json({ error: 'forbidden', message: 'لا تملك صلاحية عرض خطوط الحفر' }, { status: 403 })
    }

    const { searchParams } = new URL(req.url)
    const projectId = searchParams.get('projectId')
    const where: any = {}
    if (projectId) where.projectId = projectId

    // v79: ضمان جاهزية عمودَي تواريخ الحفر قبل القراءة — أول استدعاء بعد النشر
    // يُكمل المعالجة الشاملة (كل الخطوط الموجودة من تقاريرها المعتمدة) قبل العرض
    await ensureDriveLineDates()

    // v116: التنظيف الرجعي لفواتير v114 الآلية — لم تعد الخوارزمية تسجل
    // أي فاتورة تلقائياً؛ المقترحات تنتظر إدخال السعر والاعتماد من النافذة.
    // مُقيَّدة زمنياً داخلياً (60 ثانية) وأي خلل داخلي لا يمنع جلب الخطوط أبداً.
    try {
      await maintainContractorInvoices()
    } catch (e) {
      console.error('[drive-lines GET] contractor-invoices maintenance failed (non-fatal):', e)
    }

    const result = await safeDbOp(
      () => db.driveLine.findMany({
        where,
        include: { project: { select: { id: true, name: true, code: true, pricePerMeter: true } } },
        orderBy: [{ projectId: 'asc' }, { lineNumber: 'asc' }],
        take: 200,
      }), 'جلب خطوط الحفر'
    )
    if (!result.success) return result.response

    var driveLines = result.data

    // v14.2 SECURITY FIX (الثغرة الرئيسية): كان هذا المسار يُرجع سعر المتر لكل من
    // يفتح صفحة خطوط الحفر — بما في ذلك المشرف العام. التعقيم هنا يحذف
    // pricePerMeter من كل خط ومن المشروع المضمّن فيه قبل الإرسال،
    // إلا للإدارة العليا ومدير المشروع ومدير النظام (v78 — حسب canViewPricing).
    var canSeePrice = canViewPricing(user)
    for (var k = 0; k < driveLines.length; k++) {
      sanitizeDriveLine(driveLines[k], canSeePrice)
    }

    // Dynamic progress: calculate from MAX endReading of daily reports (single query)
    if (driveLines.length > 0) {
      try {
        var dlIds: string[] = driveLines.map(function(dl: any) { return dl.id })
        var maxReadings = await (db.dailyReport.groupBy as any)({
          by: ['driveLineId'],
          where: { driveLineId: { in: dlIds } },
          _max: { endReading: true },
        })
        // Build map: driveLineId -> maxEndReading
        var readingMap: Record<string, number> = {}
        for (var i = 0; i < maxReadings.length; i++) {
          var dlKey = String(maxReadings[i].driveLineId || '')
          readingMap[dlKey] = maxReadings[i]._max.endReading || 0
        }
        // Apply to each drive line
        for (var j = 0; j < driveLines.length; j++) {
          var dl = driveLines[j]
          // v103: تقريب لتفادي تلوث النقطة العائمة
          var completedLength = roundMeters(readingMap[dl.id] || 0)
          var progress = roundMoney(dl.totalLength > 0 ? (completedLength / dl.totalLength) * 100 : 0)
          dl.completedLength = completedLength
          dl.progress = Math.min(progress, 100)
          dl.status = progress >= 100 ? 'completed' : (completedLength > 0 ? 'in_progress' : dl.status)
        }
      } catch (e) {
        // Keep stored values if dynamic calc fails
      }
    }

    return NextResponse.json({ driveLines: driveLines })
  } catch (error: any) {
    return handleDbError(error, 'جلب خطوط الحفر')
  }
}

var VALID_LINE_STATUS_CREATE = ['not_started', 'in_progress', 'completed', 'suspended']

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req)
    if (!user) return NextResponse.json({ error: 'unauthorized', message: 'يجب تسجيل الدخول' }, { status: 401 })
    var rl = checkRateLimit(req, RateLimitPresets.write)
    if (rl.limited) {
      return NextResponse.json({ error: 'too_many_requests', message: 'طلبات كثيرة جداً، يرجى الانتظار قليلاً' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
    }

    if (!canWrite(user.role, 'drive_lines', user.permissions)) {
      return NextResponse.json({ error: 'forbidden', message: 'لا تملك صلاحية لإنشاء خطوط حفر' }, { status: 403 })
    }

    const body = await req.json()
    const validationError = validateRequired(body, ['projectId', 'lineNumber', 'startPoint', 'endPoint', 'totalLength', 'diameter', 'pipeType', 'soilType'])
    if (validationError) return validationError

    // v124: البند 2 من المواصفة — اسم المقاول المنفذ وتاريخ بدء العمل المخطط
    // إجباريان عند فتح خط حفر جديد (التحقق من الواجهة فقط لا يكفي — الخادم هو المصدر)
    var contractorNameInput = body.contractorName ? String(body.contractorName).trim() : ''
    if (!contractorNameInput) {
      return NextResponse.json({ error: 'bad_request', message: 'اسم المقاول المنفذ إجباري عند فتح خط حفر جديد — أدخل اسم شركة/مقاول الحفر' }, { status: 400 })
    }
    var plannedStartInput = body.plannedStartDate ? String(body.plannedStartDate).trim() : ''
    if (!plannedStartInput || isNaN(new Date(plannedStartInput).getTime())) {
      return NextResponse.json({ error: 'bad_request', message: 'تاريخ بدء العمل المخطط إجباري عند فتح خط حفر جديد — اختر تاريخاً صالحاً' }, { status: 400 })
    }

    const createResult = await safeDbOp(
      () => db.driveLine.create({
        data: {
          projectId: String(body.projectId), lineNumber: String(body.lineNumber).trim(),
          startPoint: String(body.startPoint).trim(), endPoint: String(body.endPoint).trim(),
          // v127: منع القيم السالبة — كان -500 يُخزن فيقول التقدم أطوالاً سالبة
          totalLength: Math.max(0, parseNumber(body.totalLength, 0)), diameter: String(body.diameter),
          pipeType: String(body.pipeType), soilType: String(body.soilType),
          depth: Math.max(0, parseNumber(body.depth, 0)), status: VALID_LINE_STATUS_CREATE.includes(String(body.status || 'not_started')) ? String(body.status || 'not_started') : 'not_started',
          // v13: سعر المتر الخاص بهذا الخط (فارغ = بدون سعر حتى إدخاله)
          // v14.2 SECURITY: السعر يُقبل فقط من الإدارة العليا ومدير المشروع
          // (المسموح لهم عبر canViewPricing — v78 تشمل مدير النظام) — غيرهم يُنشأ الخط بلا سعر
          pricePerMeter: canViewPricing(user) && (body.pricePerMeter !== undefined && body.pricePerMeter !== null && String(body.pricePerMeter) !== '')
            ? Math.max(0, parseNumber(body.pricePerMeter, 0))
            : null,
          // v123: عقد المقاول عند إنشاء الخط — اسم المقاول + تاريخ بدء العمل المخطط.
          // المواصفة: يجب إدخال سعر المقاول عند إنشاء الخط وقبل بدء احتساب مستحقاته،
          // والسعر خاص بذلك الخط فقط ولا يُسحب من خطوط أخرى (pricePerMeter أعلاه).
          contractorName: body.contractorName ? String(body.contractorName).trim().slice(0, 160) : null,
          plannedStartDate: (body.plannedStartDate && String(body.plannedStartDate).trim() !== '' && !isNaN(new Date(String(body.plannedStartDate).trim()).getTime()))
            ? new Date(String(body.plannedStartDate).trim())
            : null,
          completedLength: 0, progress: 0, problems: body.problems ? String(body.problems) : null,
        },
      }), 'إنشاء خط الحفر'
    )
    if (!createResult.success) return createResult.response

    Promise.all([
      safeDbOp(() => db.auditLog.create({
        data: {
          userId: user.id, projectId: String(body.projectId),
          action: 'create', entity: 'drive_line', entityId: createResult.data.id,
          details: 'إنشاء خط حفر: ' + String(body.lineNumber).trim() + ' (' + String(body.startPoint).trim() + ' → ' + String(body.endPoint).trim() + ')',
        },
      }), 'سجل التدقيق'),
    ]).catch(function() {})

    // ── تنبيه اكتمال خط الحفر إذا أُنشئ بحالة مكتملة مباشرة ──
    if (String(body.status || 'not_started') === 'completed') {
      notifyUsers({
        type: 'drive_line_completed',
        title: 'اكتمال خط حفر',
        message: 'تم اكتمال خط الحفر رقم ' + String(body.lineNumber).trim() + ' (' + String(body.startPoint).trim() + ' → ' + String(body.endPoint).trim() + ') بطول ' + parseNumber(body.totalLength, 0) + ' متر بنجاح — يمكنك مراجعة بياناته وإصدار التشطيب.',
        severity: 'info',
        projectId: String(body.projectId),
        link: 'driveLines',
        entityType: 'drive_line',
        entityId: createResult.data.id,
        permissions: ['drive_lines', 'finishings'],
        roles: ['top_management', 'project_manager'],
        excludeUserIds: [user.id],
      }).catch(function() {})
    }

    // v14.2 SECURITY: الرد مُعقّم — لا سعر مالي لمستخدم غير مصرح له
    return NextResponse.json({ driveLine: sanitizeDriveLine(createResult.data, canViewPricing(user)), success: true })
  } catch (error: any) {
    return handleDbError(error, 'إنشاء خط الحفر')
  }
}
