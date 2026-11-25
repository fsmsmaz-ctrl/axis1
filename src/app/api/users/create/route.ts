import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth-server'
import { db } from '@/lib/db'
import bcrypt from 'bcryptjs'
import { handleDbError, safeDbOp } from '@/lib/api-helpers'
import { checkRateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { VALID_ROLES, normalizeRole, SYSTEM_ADMIN_EMAIL, canManageUsers, canAssignRoleTo } from '@/lib/auth'

// FIX-3.2: Removed hardcoded ADMIN_EMAIL — now uses role-based check

var ALL_PERMISSIONS = [
  'projects', 'drive_lines', 'daily_reports', 'safety', 'equipment', 'costs', 'finishings', 'tasks', 'performance',
  // v91: «التقارير» صلاحية قسم قابلة للمنح من إدارة المستخدمين (مطابقة لـ MODULE_PERMISSIONS)
  'reports', 'notifications', 'oversight',
  'rpt_daily_site', 'rpt_production', 'rpt_safety', 'rpt_attendance',
  'rpt_revenue', 'rpt_costs', 'rpt_profit', 'rpt_equipment',
  'rpt_weekly', 'rpt_monthly', 'rpt_handover',
  // v127 (تدقيق اختراق) — إغلاق «المسح الصامت»: مطابقة ALL_PERMISSIONS في users/update —
  // مفاتيح v97/v121/v123 (المكتبات + خطة الماكينات + سلسلة اعتماد المقاول) كانت
  // مفقودة هنا فتُسقط من خريطة صلاحيات أي حساب جديد رغم إرسالها من الواجهة.
  'libraries', 'machine_plans', 'machine_plans_edit',
  'contractor_tech_review', 'contractor_finance_review', 'contractor_owner_final',
]

export async function POST(req: NextRequest) {
  var rl = checkRateLimit(req, RateLimitPresets.auth)
  if (rl.limited) {
    return NextResponse.json({ error: 'too_many_requests', message: 'طلبات كثيرة جداً، يرجى الانتظار' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } })
  }

  try {
    var authUser = await getAuthUser(req)
    // FIX-3.2: Use role check instead of hardcoded email
    // v67: مدير النظام (العلم أو البريد) ينشئ المستخدمين أيضاً — لم يعد مقيّداً بدوره
    var editorIsSysAdmin = authUser != null &&
      (authUser.isSystemAdmin === true || (authUser.email || '').toLowerCase().trim() === SYSTEM_ADMIN_EMAIL)
    // v87 (قرار صاحب الموقع): إنشاء الحسابات للإدارة كافة والمدير المالي والإداري
    // («المحاسب» سابقاً) — كانت للإدارة العليا فقط. الصمام الأمني أدناه يفصل الأدوار.
    if (!authUser || !canManageUsers(authUser)) {
      return NextResponse.json({ error: 'forbidden', message: 'هذه العملية متاحة للإدارة فقط' }, { status: 403 })
    }

    var body = await req.json()
    var name = body.name
    var nameEn = body.nameEn
    var email = body.email
    var phone = body.phone
    // v63: تطبيع الدور قبل التحقق والحفظ — لا مسافات ولا اختلاف أحرف يدخل قاعدة البيانات
    var role = normalizeRole(body.role)
    var password = body.password
    var permissions = body.permissions

    if (!name?.trim() || !email?.trim() || !password?.trim() || !role) {
      return NextResponse.json({ error: 'missing_fields', message: 'الاسم والبريد الإلكتروني وكلمة المرور والدور مطلوبون' }, { status: 400 })
    }

    // H-5 FIX: Validate role
    if (!(VALID_ROLES as readonly string[]).includes(role)) {
      return NextResponse.json({ error: 'invalid_value', message: 'دور غير صالح' }, { status: 400 })
    }

    // v87 (قرار صاحب الموقع): إنشاء الحسابات للإدارة كافة والمدير المالي والإداري
    // («المحاسب» سابقاً) — كانت للإدارة العليا فقط.
    // v92 (تدقيق أمني): تراتب الأدوار — المحرر ينشئ حسابات أدنى رتبته فقط.
    // كان الفحص يمنع «الإدارة العليا» حصراً، فبقي المدير المالي والإداري
    // يستطيع إنشاء حساب «مدير مشروع» بكلمة مرور يعرفها — ترقية غير مباشرة
    // إلى رؤية الأسعار السرية وإدارة المهام. الآن canAssignRoleTo تحصر
    // الأدوار المتاحة لكل رتبة (والإدارة العليا ومدير النظام بلا تغيير).
    if (!canAssignRoleTo(authUser, role)) {
      return NextResponse.json({ error: 'forbidden', message: 'لا يمكنك إنشاء حسابات بهذا الدور — الأدوار المتاحة لك محدودة برتبتك' }, { status: 403 })
    }

    // M-6 FIX: Password minimum length
    if (password.trim().length < 6) {
      return NextResponse.json({ error: 'invalid_value', message: 'كلمة المرور قصيرة جداً (6 أحرف على الأقل)' }, { status: 400 })
    }

    var normalizedEmail = email.toLowerCase().trim()

    var existingResult = await safeDbOp(
      () => db.user.findUnique({ where: { email: normalizedEmail } }),
      'التحقق من البريد المكرر'
    )
    if (!existingResult.success) return existingResult.response
    if (existingResult.data) {
      return NextResponse.json({ error: 'duplicate_entry', message: 'البريد الإلكتروني مستخدم بالفعل' }, { status: 409 })
    }

    var countResult = await safeDbOp(() => db.user.count(), 'عد المستخدمين')
    var userCount = countResult.success ? countResult.data : 0
    if (userCount >= 50) {
      return NextResponse.json({ error: 'max_users', message: 'تم بلوغ الحد الأقصى للمستخدمين (50)' }, { status: 400 })
    }

    var cleanPerms: Record<string, boolean> = {}
    if (permissions && typeof permissions === 'object') {
      // v67: صلاحية تعديل بيانات الموظفين ('hr_manage') تُقبل هنا من مدير النظام فقط
      var allowKeys = editorIsSysAdmin ? ALL_PERMISSIONS.concat(['hr_manage']) : ALL_PERMISSIONS
      for (var i = 0; i < allowKeys.length; i++) {
        var key = allowKeys[i]
        if (typeof permissions[key] === 'boolean') {
          cleanPerms[key] = permissions[key]
        }
      }
    }

    var passwordHash = await bcrypt.hash(password.trim(), 12)

    var createResult = await safeDbOp(
      () => db.user.create({
        data: {
          email: normalizedEmail, password: passwordHash, name: name.trim(),
          nameEn: nameEn?.trim() || null, phone: phone?.trim() || null,
          role, language: 'ar', active: true,
          permissions: Object.keys(cleanPerms).length > 0 ? cleanPerms : undefined,
        },
        select: { id: true, email: true, name: true, nameEn: true, role: true, phone: true, permissions: true, active: true, createdAt: true },
      }),
      'إنشاء المستخدم'
    )
    if (!createResult.success) return createResult.response

    // SECURITY FIX: إنشاء المستخدمين أخطر عمليات النظام — لم يكن يُسجل إطلاقاً
    // في سجل التدقيق (من أنشأ من؟ بأي دور؟) — الآن يُوثق
    await safeDbOp(
      () => db.auditLog.create({
        data: {
          userId: authUser!.id,
          action: 'create',
          entity: 'user',
          entityId: createResult.data.id,
          details: 'إنشاء مستخدم جديد: ' + createResult.data.email + ' بالدور ' + role,
        },
      }),
      'سجل التدقيق'
    )

    var totalResult = await safeDbOp(() => db.user.count(), 'عد المستخدمين')
    var total = totalResult.success ? totalResult.data : 0
    var remainingSlots = Math.max(0, 50 - total)

    return NextResponse.json({ user: createResult.data, remainingSlots, message: 'تم إنشاء المستخدم بنجاح' })
  } catch (error) {
    console.error('Create user error:', error)
    return handleDbError(error, 'إنشاء المستخدم')
  }
}
