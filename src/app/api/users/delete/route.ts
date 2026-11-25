import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-server'
import { db } from '@/lib/db'
import { handleDbError, safeDbOp } from '@/lib/api-helpers'
import { checkRateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { normalizeRole, canManageUsers, canManageTargetAccount } from '@/lib/auth'

// FIX-3.2: Removed hardcoded ADMIN_EMAIL — now uses role-based check

export async function DELETE(req: NextRequest) {
  var rl = checkRateLimit(req, RateLimitPresets.auth)
  if (rl.limited) {
    return NextResponse.json(
      { error: 'too_many_requests', message: 'طلبات كثيرة جداً، يرجى الانتظار' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
    )
  }

  try {
    var authUser = await getAuthUser(req)
    // FIX-3.2: Use role check instead of hardcoded email
    // v87 (قرار صاحب الموقع): حذف الحسابات للإدارة كافة والمدير المالي والإداري
    // («المحاسب» سابقاً) — كانت للإدارة
    // العليا فقط. الحماية أدناه تمنع حذف حسابات «الإدارة العليا» كلياً (باستثناء
    // لا أحد) والحذف الذاتي — فلن يتمكن أحد من حذف إداري عليا مهما كان.
    if (!authUser || !canManageUsers(authUser)) {
      return NextResponse.json({ error: 'forbidden', message: 'هذه العملية متاحة للإدارة فقط' }, { status: 403 })
    }

    var searchParams = new URL(req.url).searchParams
    var userId = searchParams.get('id')

    if (!userId) {
      return NextResponse.json({ error: 'missing_fields', message: 'معرف المستخدم مطلوب' }, { status: 400 })
    }

    var targetResult = await safeDbOp(
      () => db.user.findUnique({ where: { id: userId as string }, select: { id: true, role: true, email: true } }),
      'البحث عن المستخدم'
    )
    if (!targetResult.success) return targetResult.response
    if (!targetResult.data) {
      return NextResponse.json({ error: 'not_found', message: 'المستخدم غير موجود' }, { status: 404 })
    }

    // FIX-3.2: Protect top_management accounts by role, not email
    // v65 إصلاح: دور هذا السجل يُقرأ من قاعدة البيانات مباشرة — كان يقارن
    // حرفياً فتنكشف حسابات إدارية دورُها في قاعدتها يحمل مسافة/حرفاً كبيراً
    // (v63 صلّح users/update وترك users/delete بنفس الفجوة)
    if (normalizeRole(targetResult.data.role) === 'top_management') {
      return NextResponse.json({ error: 'forbidden', message: 'لا يمكن حذف حسابات الإدارة العليا' }, { status: 403 })
    }

    if (userId === authUser.id) {
      return NextResponse.json({ error: 'forbidden', message: 'لا يمكنك حذف حسابك الخاص' }, { status: 403 })
    }

    // v92 (تدقيق أمني): تراتب الحذف — كان المدير المالي والإداري يستطيع تعطيل
    // (حذف) حسابات مديري المشاريع وإقفال الإدارة خارج النظام. الآن كل مدير
    // يحذف حسابات أدنى رتبته فقط، ومدير النظام يتجاوز (والإدارة العليا محمية
    // كلياً بالفحص الأعلى كما كانت).
    if (!canManageTargetAccount(authUser, targetResult.data.role)) {
      return NextResponse.json({ error: 'forbidden', message: 'لا يمكنك حذف حسابات هذه الرتبة — إدارتها لمدير النظام والإدارة الأعلى' }, { status: 403 })
    }

    // Soft delete — prevents orphaned records and DB constraint errors
    // SECURITY: رفع tokenVersion يبطل كل جلسات المستخدم المحذوف فوراً
    // v127 (تدقيق اختراق): حساب الزائر لا يُحرر بريده عند الحذف الناعم —
    // كان تحرير البريد (deleted_<id>) يجعل visitor@axis.om حراً، فتعيد
    // آلية الشفاء الذاتي إنشاء الحساب من جديد بكلمة مرور افتراضية معروفة
    // (بُعث الحساب المحذوف دون علم الإدارة). بإبقاء البريد مشغولاً بالسجل
    // المعطل يُتخطى الإنشاء دائماً — إعادة إنشاء الزائر بعد حذفه لا تصبح ممكنة.
    var visitorSoftDelete = String(targetResult.data.email || '').toLowerCase().trim() === 'visitor@axis.om'
    var deleteResult = await safeDbOp(
      () => db.user.update({
        where: { id: userId as string },
        data: visitorSoftDelete
          ? { active: false, role: 'deleted', tokenVersion: { increment: 1 } }
          : { active: false, email: 'deleted_' + userId, role: 'deleted', tokenVersion: { increment: 1 } },
      }),
      'حذف المستخدم'
    )
    if (!deleteResult.success) return deleteResult.response

    // SECURITY FIX: حذف المستخدمين لم يكن يُوثق — الآن يُسجل
    await safeDbOp(
      () => db.auditLog.create({
        data: {
          userId: authUser!.id,
          action: 'delete',
          entity: 'user',
          entityId: userId as string,
          details: 'تعطيل مستخدم (حذف ناعم) — معرف: ' + userId,
        },
      }),
      'سجل التدقيق'
    )

    var remainingResult = await safeDbOp(
      () => db.user.count({ where: { active: true } }),
      'عد المستخدمين المتبقين'
    )
    var remaining = remainingResult.success ? remainingResult.data : 0

    return NextResponse.json({
      message: 'تم حذف المستخدم بنجاح',
      remainingSlots: 50 - remaining
    })
  } catch (error) {
    console.error('Delete user error:', error)
    return handleDbError(error, 'حذف المستخدم')
  }
}

