// ============================================================
// v116 — التشغيل اليومي لفواتير المقاول (بدون تسجيل آلي)
// ============================================================
// يُستدعى من Vercel Cron (معرَّف في vercel.json) مرة واحدة يومياً:
//  1) ينفذ التنظيف الرجعي: يحذف كل فواتير «فاتورة المقاول» التي
//     سجلتها خوارزمية v114 آلياً (إن وُجدت) بلا تدخل بشري.
//  2) يحسب مقترحات الفواتير بانتظار الموافقة ويرسل تنبيهاً واحداً
//     في اليوم لذوي صلاحية التكاليف بعددهم — التسجيل نفسه لا يتم
//     إلا بعد إدخال السعر يدوياً واعتماد الفاتورة من النافذة
//     المنبثقة بقسم الإيرادات والتكاليف.
//
// الأمان (v127 — تدقيق اختراق، بوابة معاد بناؤها):
//  1) إن ضُبط متغير البيئة CRON_SECRET في Vercel فلا يُقبل أي استدعاء إلا بتوقيع
//     Vercel الرسمي (Authorization: Bearer <CRON_SECRET>) — مقارنة بزمن ثابت
//     (timingSafeEqual) حتى لا يُكتشف السر بالقياس المتدرج.
//  2) إن لم يُضبط CRON_SECRET: يُقبل فقط مستخدم مصادق بدور الإدارة العليا أو
//     مدير النظام (تشغيل يدوي موثق في سجل التدقيق) — لا زائر ولا موظف عادي.
//  ملاحظة: المسار مستثنى من مصادقة middleware (v127) لأن Vercel Cron يرسل سراً
//  نصياً لا JWT — البوابة هنا تحل محله بشرط أقصر.
// GET /api/cron/contractor-invoices
// ============================================================

import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { maintainContractorInvoices, listPendingContractorInvoices } from '@/lib/contractor-invoices'
import { notifyUsers } from '@/lib/notify'
import { getAuthUser } from '@/lib/auth-server'
import { normalizeRole } from '@/lib/auth'
import { db } from '@/lib/db'
import { handleDbError } from '@/lib/api-helpers'

export const dynamic = 'force-dynamic'

function secretMatches(expected: string, provided: string): boolean {
  try {
    var a = Buffer.from(expected)
    var b = Buffer.from(provided)
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

export async function GET(req: NextRequest) {
  try {
    var secret = process.env.CRON_SECRET
    var caller = 'cron_secret'

    if (secret) {
      var auth = req.headers.get('authorization') || ''
      if (!auth.startsWith('Bearer ') || !secretMatches(secret, auth.substring(7))) {
        return NextResponse.json({ error: 'unauthorized', message: 'توقيع الكرون غير صحيح' }, { status: 401 })
      }
    } else {
      // v127: بلا CRON_SECRET — التشغيل اليدوي للإدارة العليا ومدير النظام فقط، موثق بالتدقيق
      var user = await getAuthUser(req)
      var isTopOrSysAdmin = !!user &&
        (user.isSystemAdmin === true || normalizeRole(user.role || '') === 'top_management')
      if (!user || !isTopOrSysAdmin) {
        return NextResponse.json(
          { error: 'forbidden', message: 'تشغيل المهمة المجدولة متاح للإدارة العليا فقط، أو عبر توقيع CRON_SECRET' },
          { status: 403 }
        )
      }
      caller = 'manual_admin'
      await db.auditLog.create({
        data: {
          userId: user.id,
          action: 'run',
          entity: 'cron',
          entityId: 'contractor-invoices',
          details: 'تشغيل يدوي لمهمة صيانة فواتير المقاول (تنظيف رجعي + تنبيهات بانتظار الاعتماد)',
        },
      }).catch(function () { /* توثيق الدخول لا يعطل المهمة */ })
    }

  // 1) التنظيف الرجعي لفواتير v114 الآلية
  var maint = await maintainContractorInvoices({ force: true })

  // 2) مقترحات بانتظار الموافقة — قراءة فقط بلا أي تسجيل
  var pendingRes = await listPendingContractorInvoices({ force: true })

  if (!pendingRes.error && pendingRes.count > 0) {
    try {
      await notifyUsers({
        type: 'contractor_invoice_approval',
        title: 'فواتير مقاول بانتظار الموافقة',
        message: 'توجد ' + pendingRes.count + ' فاتورة مقاول ولّدها النظام (فاتورة لكل 10 أمتار من خطوط الحفر) بانتظار إدخال السعر يدوياً واعتمادها في قسم التكاليف — لن تُسجل أي منها دون موافقتكم.',
        severity: 'info',
        entityType: 'cost',
        entityId: 'contractor-invoices-pending',
        permissions: ['costs'],
        roles: ['top_management', 'project_manager', 'accountant'],
        includeSystemAdmin: true,
        link: 'costs',
        dedupeHours: 24,
      })
    } catch (e) {
      console.error('[cron contractor-invoices] notify failed:', e)
    }
  }

  return NextResponse.json({
    ok: !maint.error && !pendingRes.error,
    job: 'contractor-invoices',
    caller,
    legacyDeleted: maint.deleted,
    pendingCount: pendingRes.count,
    truncated: pendingRes.truncated,
    linesChecked: pendingRes.linesChecked,
    skippedNoPrice: pendingRes.skippedNoPrice,
    error: maint.error || pendingRes.error || null,
    time: new Date().toISOString(),
  })
  } catch (error) {
    console.error('[cron contractor-invoices] fatal:', error)
    return handleDbError(error, 'مهمة صيانة فواتير المقاول')
  }
}
