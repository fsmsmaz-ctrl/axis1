// v42: شفاء ذاتي لقيد أصول الشركة في قاعدة البيانات
// قبل v42 كان القيد ON DELETE CASCADE — حذف أي مشروع كان يمسح أصوله (ملك/مستأجر/معار) نهائياً.
// v42 يحوّل القيد إلى ON DELETE SET NULL (نمط v32 للفواتير): الأصول تنجو «بدون مشروع»
// ويمكن إسنادها لمشروع آخر من صفحة المعدات.
// الدالة تعمل مرة واحدة لكل عملية تشغيل (serverless instance) وهي آمنة تماماً (idempotent):
// - إن كان القيد فعلاً SET NULL فلا يُنفَّذ أي DDL
// - أي فشل يُسجَّل في السجل ولا يعطّل الطلب الأصلي

import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { PrismaClient } from '@prisma/client'
import { db } from '@/lib/db'

// v70: أعمدة الوسائط وأعمدة/فهارس وُجدت في المخطط دون أثر في سجل المديشنات —
// أي قاعدة معاد بناؤها كانت تفقد عمود Finishing.casingSpacer وعمودي الصور وفهارس
// التنبيهات فتسقط وحدات كاملة بـ P2022. الشفاء يجعل أي قاعدة تتطابق مع المخطط.
var v70MediaChecked = false

export async function ensureMediaSupport(): Promise<void> {
  if (v70MediaChecked) return
  try {
    await db.$executeRawUnsafe('ALTER TABLE "Equipment" ADD COLUMN IF NOT EXISTS "image" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "image" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "Finishing" ADD COLUMN IF NOT EXISTS "casingSpacer" BOOLEAN NOT NULL DEFAULT false')
    await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Notification_userId_read_idx" ON "Notification"("userId", "read")')
    await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Notification_type_entityId_idx" ON "Notification"("type", "entityId")')
    v70MediaChecked = true
  } catch (e) {
    console.error('v70: media support self-heal skipped (will retry):', e)
  }
}

var v42FkChecked = false

export async function ensureCompanyAssetFk(): Promise<void> {
  if (v42FkChecked) return
  v42FkChecked = true
  try {
    // confdeltype: 'c' = CASCADE, 'n' = SET NULL, 'r' = RESTRICT, 'a' = NO ACTION
    var rows = await db.$queryRaw<Array<{ confdeltype: string }>>`
      SELECT confdeltype FROM pg_constraint
      WHERE conrelid = '"CompanyAsset"'::regclass
        AND conname = 'CompanyAsset_projectId_fkey'
      LIMIT 1`
    if (Array.isArray(rows) && rows.length > 0 && rows[0].confdeltype !== 'n') {
      await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" DROP CONSTRAINT IF EXISTS "CompanyAsset_projectId_fkey"')
      await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD CONSTRAINT "CompanyAsset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      console.warn('v42: CompanyAsset.projectId FK -> ON DELETE SET NULL (assets survive project deletion)')
    }
  } catch (e) {
    v42FkChecked = false // v70: فشل مؤقت لا يُعطّل الشفاء لهذه النسخة إلى الأبد
    console.error('v42: CompanyAsset FK self-heal skipped:', e)
  }
}

var v43RestoreMetaChecked = false

// v43: أعمدة الاستعادة — الأصل المستعاد يحتفظ بتاريخه الأصلي ومنشئه الأصلي،
// وبيانات من أجرى الاستعادة تُخزَّن في restoredBy/restoredAt (منفصلة تماماً عن المنشئ الأصلي).
export async function ensureCompanyAssetRestoreMeta(): Promise<void> {
  if (v43RestoreMetaChecked) return
  v43RestoreMetaChecked = true
  try {
    var cols = await db.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'CompanyAsset' AND column_name IN ('restoredById', 'restoredAt')`
    var found = new Set<string>((cols || []).map(function(c: any) { return c.column_name }))
    if (!found.has('restoredById')) {
      await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "restoredById" TEXT')
      await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD CONSTRAINT "CompanyAsset_restoredById_fkey" FOREIGN KEY ("restoredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
    }
    if (!found.has('restoredAt')) {
      await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "restoredAt" TIMESTAMP(3)')
    }
    if (!found.has('restoredById') || !found.has('restoredAt')) {
      console.warn('v43: CompanyAsset restore-meta columns ready (original creator/date preserved on restore)')
    }
  } catch (e) {
    v43RestoreMetaChecked = false // v70: إعادة تسليح عند فشل مؤقت
    console.error('v43: CompanyAsset restore-meta self-heal skipped:', e)
  }
}


// v48: الملف الشخصي والمشتريات — إنشاء عمود النقاط وجدول Purchase تلقائياً
// (Netlify لا يشغّل migrate deploy — درس v44: الشفاء يُربط بالمسارات المستخدمة فعلياً)
var v48PurchasesChecked = false

export async function ensurePurchasesSupport(): Promise<void> {
  if (v48PurchasesChecked) return
  v48PurchasesChecked = true
  try {
    // 1) عمود النقاط على المستخدم — تُمنح لاحقاً عبر المهام (تحديث مستقل)
    var userCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'User'"
    )
    var hasPoints = userCols.some(function(c) { return c.column_name === 'points' })
    if (!hasPoints) {
      await db.$executeRawUnsafe('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "points" INTEGER NOT NULL DEFAULT 0')
      console.warn('v48: User.points column created by self-heal')
    }
    // v50: ضمان عمود الصورة أيضاً — findUnique في مسار الدخول يقرأ كل أعمدة النموذج،
    // وأي عمود ناقص يعطّل تسجيل الدخول بالكامل بـ P2022
    var hasAvatar = userCols.some(function(c) { return c.column_name === 'avatar' })
    if (!hasAvatar) {
      await db.$executeRawUnsafe('ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatar" TEXT')
      console.warn('v50: User.avatar column created by self-heal')
    }
    // 2) جدول المشتريات
    var purchaseTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Purchase'"
    )
    if (purchaseTables.length === 0) {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "Purchase" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "notes" TEXT,
  "amount" DOUBLE PRECISION NOT NULL,
  "invoiceImage" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "projectId" TEXT,
  "reviewNote" TEXT,
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "costId" TEXT,
  "submittedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id")
)`)
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Purchase_userId_idx" ON "Purchase"("userId")')
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Purchase_status_idx" ON "Purchase"("status")')
      await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Purchase_costId_key" ON "Purchase"("costId")')
      await db.$executeRawUnsafe('ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
      await db.$executeRawUnsafe('ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      await db.$executeRawUnsafe('ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      await db.$executeRawUnsafe('ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_costId_fkey" FOREIGN KEY ("costId") REFERENCES "Cost"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      console.warn('v48: Purchase table created by self-heal')
    }
  } catch (e) {
    console.error('v48 purchases self-heal skipped:', e)
  }
}


// v52: حساب الزائر — يُنشأ تلقائياً مرة واحدة (نمط الشفاء الذاتي، مثل حساب الأدمن):
// زائر / visitor@axis.om بدور visitor — قراءة فقط لخطوط الحفر وبلا أي أسعار.
// لا يُعاد تفعيله إن عطّله المدير (الإنشاء فقط عند عدم الوجود) وكلمة المرور
// قابلة للتغيير من إدارة المستخدمين كأي مستخدم (مع إبطال الجلسات القديمة).
var v52VisitorChecked = false

export async function ensureVisitorAccount(): Promise<void> {
  if (v52VisitorChecked) return
  v52VisitorChecked = true
  try {
    var existing = await db.user.findUnique({ where: { email: 'visitor@axis.om' }, select: { id: true } })
    if (existing) return
    // v127 (تدقيق اختراق) — إغلاق كلمة المرور الافتراضية المعروفة:
    // كان الـ fallback الثابت 'visitor123' يعني أن أي شخص يقرأ الكود يجرب
    // visitor@axis.om / visitor123 ويدخل من الإنترنت، والأخطر: حساب الزائر
    // المحذوف كان يُبعث بكلمة معروفة للجميع. الآن:
    //  • إن ضُبط VISITOR_PASSWORD في بيئة النشر فالكلمة منه (طريقة التوزيع القديمة قائمة).
    //  • إن لم يُضبط فتولَّد كلمة عشوائية طويلة غير قابلة للتخمين ولا تُعرض لأحد —
    //    حساب الزائر يبقى موجوداً للتوافق مع الجلسات القائمة لكن لا يمكن الدخول به
    //    حتى يضبط المالك VISITOR_PASSWORD في Vercel ثم يعيد تعيين كلمة الزائر
    //    من إدارة المستخدمين ويوزعها على من يريد (نفس آلية أي حساب آخر).
    var visitorPassword = process.env.VISITOR_PASSWORD
    if (!visitorPassword) {
      visitorPassword = crypto.randomBytes(24).toString('base64url')
      console.warn('v127: VISITOR_PASSWORD غير مضبوط — تم إنشاء حساب الزائر بكلمة عشوائية غير معروفة. لتفعيل دخول الزائر: ضبط VISITOR_PASSWORD في Vercel ثم إعادة تعيين كلمة الزائر من إدارة المستخدمين.')
    }
    var passwordHash = await bcrypt.hash(visitorPassword, 12)
    await db.user.create({
      data: {
        email: 'visitor@axis.om',
        password: passwordHash,
        name: 'زائر',
        nameEn: 'Visitor',
        role: 'visitor',
        language: 'ar',
        active: true,
      },
    })
    console.warn('v52: visitor account created (visitor@axis.om) — read-only drive_lines, no pricing')
  } catch (e) {
    console.error('v52: visitor account seed skipped:', e)
  }
}


// v53 (مُحصَّن في v54): الموارد البشرية — أعمدة الملف الوظيفي على User + جداول الإجازات
// درس v53 الإنتاجي: نحو 35 أمر DDL عبر الاتصال المجمّع قد يتجاوز مهلة دالة Netlify (10 ثوانٍ)
// أو يفشل أحدها فيبقى قسم الملف الوظيفي والإجازات عالقاً على التحميل مع عمل بقية الأقسام.
// المنهج المُحصَّن:
//   • فحص سريع بأمرين فقط — إن اكتمل كل شيء يُثبَّت العلم وينتهي فوراً (مسار سريع دائم)
//   • أعمدة User في أمر ALTER مجمّع واحد (دورة شبكة واحدة بدل 18)
//   • عزل كل جدول في try/catch مستقل — فشل بند لا يوقف البقية (تقارب تدريجي حتى الاكتمال)
var v53HRChecked = false

export async function ensureHRSupport(): Promise<void> {
  if (v53HRChecked) return
  try {
    // فحص موحّد سريع: أعمدة User + جداول HR في أمرين فقط
    var userCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name = 'User'"
    )
    var colSet = new Set<string>((userCols || []).map(function(c) { return c.column_name }))
    var hrTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('LeaveRequest','LeaveBalance','Holiday','LeavePolicy','LeaveAdjustment')"
    )
    var tableSet = new Set<string>((hrTables || []).map(function(t) { return t.table_name }))
    // v61: عمود configured على LeaveBalance — هل حدّدت الإدارة بيانات الإجازة فعلياً؟
    var lbCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name = 'LeaveBalance'"
    )
    var lbSet = new Set<string>((lbCols || []).map(function(c) { return c.column_name }))
    var needLbCols = lbSet.has('configured') ? [] : ['configured']

    var colDefs: Record<string, string> = {
      employeeNo: 'TEXT', jobTitle: 'TEXT', department: 'TEXT', workLocation: 'TEXT',
      supervisorId: 'TEXT', joinDate: 'TIMESTAMP(3)', contractStart: 'TIMESTAMP(3)', contractEnd: 'TIMESTAMP(3)',
      baseSalary: 'DOUBLE PRECISION', allowances: 'DOUBLE PRECISION',
      passportNo: 'TEXT', passportExpiry: 'TIMESTAMP(3)', idNo: 'TEXT', idExpiry: 'TIMESTAMP(3)',
      residenceNo: 'TEXT', residenceExpiry: 'TIMESTAMP(3)',
      absenceDays: 'DOUBLE PRECISION NOT NULL DEFAULT 0', lateDays: 'DOUBLE PRECISION NOT NULL DEFAULT 0',
    }
    var needCols = Object.keys(colDefs).filter(function(c) { return !colSet.has(c) })
    var needTables = ['LeaveRequest', 'LeaveBalance', 'Holiday', 'LeavePolicy', 'LeaveAdjustment']
      .filter(function(t) { return !tableSet.has(t) })

    // المسار السريع: كل شيء موجود — ثبّت العلم وارجع فوراً
    if (needCols.length === 0 && needTables.length === 0 && needLbCols.length === 0) {
      v53HRChecked = true
      return
    }

    // 1) كل أعمدة الملف الوظيفي في أمر ALTER واحد
    if (needCols.length > 0) {
      var parts = needCols.map(function(c) { return 'ADD COLUMN IF NOT EXISTS "' + c + '" ' + colDefs[c] })
      await db.$executeRawUnsafe('ALTER TABLE "User" ' + parts.join(', '))
      console.warn('v53: User HR-file columns created by self-heal: ' + needCols.join(','))
    }
    // علاقة المسؤول المباشر — معزولة تماماً: فشلها لا يوقف الشفاء (بريزما لا يشترط قيود FK فعلية)
    try {
      await db.$executeRawUnsafe('ALTER TABLE "User" ADD CONSTRAINT "User_supervisorId_fkey" FOREIGN KEY ("supervisorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
    } catch (fkErr) {
      var fkMsg = (fkErr as { message?: string })?.message || ''
      if (fkMsg.indexOf('already exists') === -1) console.error('v53: supervisor FK skipped:', fkErr)
    }

    // 2) جداول الموارد البشرية — كل جدول معزول عن الآخر
    if (!tableSet.has('LeaveRequest')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LeaveRequest" (
  "id" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "startDate" TIMESTAMP(3) NOT NULL,
  "endDate" TIMESTAMP(3) NOT NULL,
  "days" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "reason" TEXT,
  "attachmentName" TEXT,
  "attachmentData" TEXT,
  "substituteName" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LeaveRequest_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LeaveRequest_employeeId_status_idx" ON "LeaveRequest"("employeeId", "status")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LeaveRequest_status_createdAt_idx" ON "LeaveRequest"("status", "createdAt")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
          await db.$executeRawUnsafe('ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
        } catch (fkE) {
          var m1 = (fkE as { message?: string })?.message || ''
          if (m1.indexOf('already exists') === -1) console.error('v53: LeaveRequest FK skipped:', fkE)
        }
        console.warn('v53: LeaveRequest table created by self-heal')
      } catch (e) { console.error('v53: LeaveRequest self-heal skipped:', e) }
    }

    if (!tableSet.has('LeaveBalance')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LeaveBalance" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "annualTotal" DOUBLE PRECISION NOT NULL DEFAULT 30,
  "carriedOver" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "used" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "configured" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LeaveBalance_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "LeaveBalance_userId_key" ON "LeaveBalance"("userId")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "LeaveBalance" ADD CONSTRAINT "LeaveBalance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
        } catch (fkE) {
          var m2 = (fkE as { message?: string })?.message || ''
          if (m2.indexOf('already exists') === -1) console.error('v53: LeaveBalance FK skipped:', fkE)
        }
        console.warn('v53: LeaveBalance table created by self-heal')
      } catch (e) { console.error('v53: LeaveBalance self-heal skipped:', e) }
    }

    if (!tableSet.has('Holiday')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "Holiday" (
  "id" TEXT NOT NULL,
  "date" TIMESTAMP(3) NOT NULL,
  "name" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Holiday_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "Holiday_date_key" ON "Holiday"("date")')
        console.warn('v53: Holiday table created by self-heal')
      } catch (e) { console.error('v53: Holiday self-heal skipped:', e) }
    }

    if (!tableSet.has('LeavePolicy')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LeavePolicy" (
  "id" TEXT NOT NULL,
  "singleton" TEXT NOT NULL DEFAULT 'default',
  "weekendDays" TEXT NOT NULL DEFAULT '5,6',
  "defaultAnnualDays" DOUBLE PRECISION NOT NULL DEFAULT 30,
  "sickAttachRequired" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeavePolicy_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "LeavePolicy_singleton_key" ON "LeavePolicy"("singleton")')
        // الصف الوحيد الافتراضي: نهاية الأسبوع الجمعة والسبت (5,6) و30 يوماً سنوياً
        await db.$executeRawUnsafe(`INSERT INTO "LeavePolicy" ("id", "singleton", "weekendDays", "defaultAnnualDays", "sickAttachRequired", "createdAt")
SELECT md5(random()::text || clock_timestamp()::text), 'default', '5,6', 30, true, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "LeavePolicy")`)
        console.warn('v53: LeavePolicy table + default row created by self-heal')
      } catch (e) { console.error('v53: LeavePolicy self-heal skipped:', e) }
    }

    if (!tableSet.has('LeaveAdjustment')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LeaveAdjustment" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "delta" DOUBLE PRECISION NOT NULL,
  "reason" TEXT NOT NULL,
  "byId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeaveAdjustment_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LeaveAdjustment_userId_createdAt_idx" ON "LeaveAdjustment"("userId", "createdAt")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "LeaveAdjustment" ADD CONSTRAINT "LeaveAdjustment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
          await db.$executeRawUnsafe('ALTER TABLE "LeaveAdjustment" ADD CONSTRAINT "LeaveAdjustment_byId_fkey" FOREIGN KEY ("byId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
        } catch (fkE) {
          var m3 = (fkE as { message?: string })?.message || ''
          if (m3.indexOf('already exists') === -1) console.error('v53: LeaveAdjustment FK skipped:', fkE)
        }
        console.warn('v53: LeaveAdjustment table created by self-heal')
      } catch (e) { console.error('v53: LeaveAdjustment self-heal skipped:', e) }
    }

    // v61: عمود configured على LeaveBalance — يُنفَّذ بعد إنشاء الجداول المفقودة
    // (الجدول الجديد يُنشأ بالفعل مع العمود في CREATE أعلاه، وهنا نضيفه للجداول القديمة)
    if (needLbCols.length > 0) {
      try {
        await db.$executeRawUnsafe('ALTER TABLE "LeaveBalance" ADD COLUMN IF NOT EXISTS "configured" BOOLEAN NOT NULL DEFAULT false')
        // أرصدة لها استخدام فعلي (إجازات معتمدة سابقاً) تُعدّ بياناتها مُدخلة سلفاً
        await db.$executeRawUnsafe('UPDATE "LeaveBalance" SET "configured" = true WHERE "used" > 0')
        console.warn('v61: LeaveBalance.configured column created by self-heal')
      } catch (e) {
        console.error('v61: LeaveBalance.configured self-heal skipped:', e)
      }
    }

    // إعادة الفحص: يُثبَّت العلم فقط عند اكتمال كل شيء (الفشل الجزئي يعيد المحاولة لاحقاً)
    var reTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('LeaveRequest','LeaveBalance','Holiday','LeavePolicy','LeaveAdjustment')"
    )
    var reLbCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name = 'LeaveBalance' AND column_name = 'configured'"
    )
    if ((reTables || []).length >= 5 && (reLbCols || []).length >= 1) v53HRChecked = true
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي (أعمدة User حرجة للدخول)
    console.error('v53 HR self-heal skipped (will retry):', e)
  }
}


// v57: شفاء ذاتي لقسم السلامة — عمود DailyReport.safetyLocked وجدول SafetyReport
// أُضيف بعد أن بقي عمود safetyLocked خارج ملفات الـ migrations كلها (آخر migration
// هو 20250926_profile_purchases ولا يذكره) — وأي نقص يظهر عند الحفظ كـ P2022
// «قاعدة البيانات غير مهيأة». الدالة آمنة تماماً (idempotent) وتعمل مرة واحدة لكل تشغيل.
var v57SafetyChecked = false

export async function ensureDailyReportSafety(): Promise<void> {
  if (v57SafetyChecked) return
  try {
    var cols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name = 'DailyReport'"
    )
    var colSet = new Set<string>((cols || []).map(function(c) { return c.column_name }))
    if (!colSet.has('safetyLocked')) {
      await db.$executeRawUnsafe('ALTER TABLE "DailyReport" ADD COLUMN IF NOT EXISTS "safetyLocked" BOOLEAN NOT NULL DEFAULT false')
      console.warn('v57: DailyReport.safetyLocked column created by self-heal')
    }
    var tables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'SafetyReport'"
    )
    if ((tables || []).length === 0) {
      // جدول السلامة مفقود كلياً (قاعدة معاد تهيئتها) — إنشاؤه بكل أعمدته
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "SafetyReport" (
  "id" TEXT NOT NULL,
  "dailyReportId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "reportDate" TIMESTAMP(3) NOT NULL,
  "ppeAvailable" BOOLEAN NOT NULL DEFAULT false,
  "helmetCheck" BOOLEAN NOT NULL DEFAULT false,
  "bootsCheck" BOOLEAN NOT NULL DEFAULT false,
  "glovesCheck" BOOLEAN NOT NULL DEFAULT false,
  "glassesCheck" BOOLEAN NOT NULL DEFAULT false,
  "workAreaCheck" BOOLEAN NOT NULL DEFAULT false,
  "barriersCheck" BOOLEAN NOT NULL DEFAULT false,
  "shaftCheck" BOOLEAN NOT NULL DEFAULT false,
  "ventilationCheck" BOOLEAN NOT NULL DEFAULT false,
  "electricalCheck" BOOLEAN NOT NULL DEFAULT false,
  "craneCheck" BOOLEAN NOT NULL DEFAULT false,
  "hydraulicCheck" BOOLEAN NOT NULL DEFAULT false,
  "fireExtinguishers" BOOLEAN NOT NULL DEFAULT false,
  "workPermit" BOOLEAN NOT NULL DEFAULT false,
  "toolboxTalk" BOOLEAN NOT NULL DEFAULT false,
  "hazards" TEXT,
  "observations" TEXT,
  "violations" TEXT,
  "incidentType" TEXT,
  "incidentDescription" TEXT,
  "signedBy" TEXT,
  "signedById" TEXT,
  "signedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SafetyReport_pkey" PRIMARY KEY ("id")
)`)
      await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "SafetyReport_dailyReportId_key" ON "SafetyReport"("dailyReportId")')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "SafetyReport" ADD CONSTRAINT "SafetyReport_dailyReportId_fkey" FOREIGN KEY ("dailyReportId") REFERENCES "DailyReport"("id") ON DELETE CASCADE ON UPDATE CASCADE')
        await db.$executeRawUnsafe('ALTER TABLE "SafetyReport" ADD CONSTRAINT "SafetyReport_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
        await db.$executeRawUnsafe('ALTER TABLE "SafetyReport" ADD CONSTRAINT "SafetyReport_signedById_fkey" FOREIGN KEY ("signedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      } catch (fkE) {
        var fkMsg = (fkE as { message?: string })?.message || ''
        if (fkMsg.indexOf('already exists') === -1) console.error('v57: SafetyReport FK skipped:', fkE)
      }
      console.warn('v57: SafetyReport table created by self-heal')
    }
    v57SafetyChecked = true
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v57 safety self-heal skipped (will retry):', e)
  }
}

// ─── v75: مفكرة المعدات + الحذف الناعم ────────────────────────────────
// deletedAt/deletedById على Equipment + جدول EquipmentLog (سجل ثنائي اللغة)
var v75EqLogChecked = false

export async function ensureEquipmentLogSupport(): Promise<void> {
  if (v75EqLogChecked) return
  try {
    await db.$executeRawUnsafe('ALTER TABLE "Equipment" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3)')
    await db.$executeRawUnsafe('ALTER TABLE "Equipment" ADD COLUMN IF NOT EXISTS "deletedById" TEXT')
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "EquipmentLog" (
  "id" TEXT NOT NULL,
  "equipmentId" TEXT NOT NULL,
  "equipmentName" TEXT,
  "userId" TEXT,
  "userName" TEXT,
  "userNameEn" TEXT,
  "action" TEXT NOT NULL,
  "changesAr" TEXT,
  "changesEn" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EquipmentLog_pkey" PRIMARY KEY ("id")
)`)
    await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "EquipmentLog_equipmentId_createdAt_idx" ON "EquipmentLog"("equipmentId", "createdAt")')
    await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "EquipmentLog_createdAt_idx" ON "EquipmentLog"("createdAt")')
    // v83: المفكرة الموحدة — أعمدة الأصول + تخفيف NOT NULL عن equipmentId
    // (ALTER DROP NOT NULL آمن التكرار: ينجح صامتاً إن كان العمود يقبل null أصلاً)
    await db.$executeRawUnsafe('ALTER TABLE "EquipmentLog" ALTER COLUMN "equipmentId" DROP NOT NULL')
    await db.$executeRawUnsafe('ALTER TABLE "EquipmentLog" ADD COLUMN IF NOT EXISTS "targetType" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "EquipmentLog" ADD COLUMN IF NOT EXISTS "assetId" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "EquipmentLog" ADD COLUMN IF NOT EXISTS "assetName" TEXT')
    await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "EquipmentLog_assetId_createdAt_idx" ON "EquipmentLog"("assetId", "createdAt")')
    v75EqLogChecked = true
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v75: equipment log self-heal skipped (will retry):', e)
  }
}

// ─── v79: تواريخ الحفر على خطوط الحفر ────────────────────────────────
// عمودان جديدان: drillingStartDate (أول تقرير يومي معتمد/منشور للخط)
// و drillingEndDate (آخر تقرير معتمد = آخر يوم حفر).
// درس v44: لا migrations — الشفاء الذاتي مرتبط بالمسارات المستخدمة فعلياً.
// المعالجة الشاملة (النسخ الأولى): كل خطوط الحفر الموجودة — المكتملة والجارية —
// تُحسب تواريخها من تقاريرها المعتمدة سابقاً في استعلام groupBy واحد،
// ويُصحَّح فقط ما اختلفت قيمه المخزنة (مسار سريع دائم بعد أول تشغيل).
var v79DatesChecked = false

export async function ensureDriveLineDates(): Promise<void> {
  if (v79DatesChecked) return
  try {
    // 1) العمودان في أمر ALTER واحد مجمّع (درس v53: دورة شبكة واحدة)
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "drillingStartDate" TIMESTAMP(3), ADD COLUMN IF NOT EXISTS "drillingEndDate" TIMESTAMP(3)')
    // 2) المعالجة الشاملة: تواريخ كل خط = أول/آخر تقرير معتمد (المنشور) له
    var grouped = await (db.dailyReport.groupBy as any)({
      by: ['driveLineId'],
      where: { status: 'approved', driveLineId: { not: null } },
      _min: { reportDate: true },
      _max: { reportDate: true },
    })
    var dateMap: Record<string, { start: any; end: any }> = {}
    for (var i = 0; i < (grouped || []).length; i++) {
      var g = grouped[i]
      if (g && g.driveLineId) {
        dateMap[String(g.driveLineId)] = { start: g._min?.reportDate || null, end: g._max?.reportDate || null }
      }
    }
    var lines = await db.driveLine.findMany({ select: { id: true, drillingStartDate: true, drillingEndDate: true } })
    var fixes = 0
    for (var j = 0; j < (lines || []).length; j++) {
      var line = lines[j]
      var want = dateMap[String(line.id)] || null
      var same = false
      if (want && line.drillingStartDate && line.drillingEndDate) {
        same = new Date(want.start).getTime() === new Date(line.drillingStartDate).getTime()
          && new Date(want.end).getTime() === new Date(line.drillingEndDate).getTime()
      } else if (!want && !line.drillingStartDate && !line.drillingEndDate) {
        same = true
      }
      if (!same) {
        fixes++
        await db.driveLine.update({
          where: { id: String(line.id) },
          data: want
            ? { drillingStartDate: new Date(want.start), drillingEndDate: new Date(want.end) }
            : { drillingStartDate: null, drillingEndDate: null },
        }).catch(function() {})
      }
    }
    v79DatesChecked = true
    if (fixes > 0) console.warn('v79: drive line drilling dates backfilled for ' + fixes + ' line(s) from approved reports')
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v79: drive line dates self-heal skipped (will retry):', e)
  }
}

// ─── v102: أعمدة دفع الأنبوب + مدة تشغيل الماكينة على DailyReport ──────────
// نفس أسلوب الشفاء الذاتي: علم مخزّن فلا يُنفَّذ DDL إلا مرة واحدة، وكل عنصر
// في try/catch خاص به. لا يحتاج صاحب الموقع لأي خطوة يدوية على Supabase.
var v102PipePaidChecked = false

export async function ensurePipePaidSupport(): Promise<void> {
  if (v102PipePaidChecked) return
  try {
    await db.$executeRawUnsafe('ALTER TABLE "DailyReport" ADD COLUMN IF NOT EXISTS "pipePaid" BOOLEAN NOT NULL DEFAULT false')
    await db.$executeRawUnsafe('ALTER TABLE "DailyReport" ADD COLUMN IF NOT EXISTS "machineRunningHours" DOUBLE PRECISION')
    v102PipePaidChecked = true
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v102: pipe-paid self-heal skipped (will retry):', e)
  }
}



// ─── v97: جداول المكتبات — تُنشأ تلقائياً عند أول استخدام للقسم ─────────────
// نفس أسلوب الشفاء الذاتي المُثبت (v53/v70): مسار سريع يفحص الوجود فيخرج بلا أي
// DDL بعد أول نجاح، وكل عنصر معزول في try/catch خاص به — بهذا لا يحتاج صاحب
// الموقع لأي خطوة يدوية على قاعدة Supabase، والنشر في Vercel يكفي.
var v97LibrariesChecked = false

// v100: خصوصية المكتبة نفسها + الملفات المباشرة على المكتبة — أعمدة تعمل على
// القواعد القائمة والجديدة على السواء (بعلم مستقل كنمط v98):
//   • Library.visibility  (نص، افتراضي 'public') — عام/خاص/برابط
//   • Library.linkToken   — رمز رابط وصول المكتبة
//   • LibraryFile.libraryId — إجباري على كل ملف (ترحيل من أقسامها) ثم يصير
//     sectionId اختيارياً لملفات «ملفات المكتبة» المباشرة بلا قسم
var v100LibVisChecked = false

async function ensureLibraryVisibilityColumns(): Promise<void> {
  if (v100LibVisChecked) return
  try {
    var libCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'Library'"
    )
    var libSet = new Set((libCols || []).map(function (c) { return c.column_name }))
    if (libSet.size > 0) {
      if (!libSet.has('visibility')) {
        await db.$executeRawUnsafe("ALTER TABLE \"Library\" ADD COLUMN IF NOT EXISTS \"visibility\" TEXT NOT NULL DEFAULT 'public'")
        console.warn('v100: Library.visibility column ready (library privacy)')
      }
      if (!libSet.has('linkToken')) {
        await db.$executeRawUnsafe('ALTER TABLE "Library" ADD COLUMN IF NOT EXISTS "linkToken" TEXT')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Library_linkToken_idx" ON "Library"("linkToken")')
        console.warn('v100: Library.linkToken column ready (library access link)')
      }
    }

    var fileCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'LibraryFile'"
    )
    var fileSet = new Set((fileCols || []).map(function (c) { return c.column_name }))
    if (fileSet.size > 0 && !fileSet.has('libraryId')) {
      // 1) العمود الجديد (مسموح مؤقتاً بلا قيمة لحين الترحيل)
      await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ADD COLUMN IF NOT EXISTS "libraryId" TEXT')
      // 2) ترحيل بيانات: كل ملف قسم يرث مكتبة قسمه — ثم العمود إجباري
      await db.$executeRawUnsafe('UPDATE "LibraryFile" f SET "libraryId" = s."libraryId" FROM "LibrarySection" s WHERE f."sectionId" = s.id AND f."libraryId" IS NULL')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ALTER COLUMN "libraryId" SET NOT NULL')
      } catch (nnE) {
        // ملفات يتيمة بلا قسم (نظرياً لا تحدث مع Cascade) — تبقى بلا مكتبة ولا تُقرأ
        console.error('v100: LibraryFile.libraryId NOT NULL deferred:', nnE)
      }
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibraryFile_libraryId_idx" ON "LibraryFile"("libraryId")')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ADD CONSTRAINT "LibraryFile_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "Library"("id") ON DELETE CASCADE ON UPDATE CASCADE')
      } catch (fkE) {
        var m3 = (fkE as { message?: string })?.message || ''
        if (m3.indexOf('already exists') === -1) console.error('v100: LibraryFile.libraryId FK skipped:', fkE)
      }
      // 3) sectionId يصير اختيارياً — ملفات المكتبة المباشرة بلا قسم
      await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ALTER COLUMN "sectionId" DROP NOT NULL')
      console.warn('v100: LibraryFile.libraryId ready + sectionId optional (direct library files)')
    }
    v100LibVisChecked = true
  } catch (e) {
    // لا يُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v100: library visibility self-heal skipped (will retry):', e)
  }
}

// v98: عمود «رابط الوصول» — القواعد القائمة (المنشورة قبل v98) لا تملكه،
// والقواعد الجديدة تُنشأ بعمود linkToken من أولها — الشفاء يجعل الاثنتين متطابقتين.
// بعلم مستقل عن علم الجداول حتى يعمل على القواعد القائمة والجديدة على السواء.
var v98LinkTokenChecked = false

async function ensureSectionLinkTokenColumn(): Promise<void> {
  if (v98LinkTokenChecked) return
  try {
    var cols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'LibrarySection'"
    )
    var hasLink = (cols || []).some(function (c) { return c.column_name === 'linkToken' })
    if (!hasLink) {
      await db.$executeRawUnsafe('ALTER TABLE "LibrarySection" ADD COLUMN IF NOT EXISTS "linkToken" TEXT')
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibrarySection_linkToken_idx" ON "LibrarySection"("linkToken")')
      console.warn('v98: LibrarySection.linkToken column ready (link-access mode)')
    }
    v98LinkTokenChecked = true
  } catch (e) {
    // لا يُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v98: LibrarySection.linkToken self-heal skipped (will retry):', e)
  }
}

export async function ensureLibrariesSupport(): Promise<void> {
  if (v97LibrariesChecked) return
  try {
    // v98: عمود التوكن أولاً — يعمل على القاعدة القائمة والجديدة على السواء
    await ensureSectionLinkTokenColumn()
    // v100: خصوصية المكتبة + الملفات المباشرة — بنفس النمط المستقل
    await ensureLibraryVisibilityColumns()

    // المسار السريع: الجداول الثلاثة موجودة؟ ثبّت العلم وارجع فوراً (صفر DDL)
    var existing = await db.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('Library', 'LibrarySection', 'LibraryFile')`
    var tableSet = new Set((existing || []).map((r) => r.tablename))
    if (tableSet.has('Library') && tableSet.has('LibrarySection') && tableSet.has('LibraryFile')) {
      v97LibrariesChecked = true
      return
    }

    // 1) الجداول الثلاثة — كل جدول معزول عن الآخر (تسمية مطابقة لمخطط Prisma)
    if (!tableSet.has('Library')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "Library" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "visibility" TEXT NOT NULL DEFAULT 'public',
  "linkToken" TEXT,
  "ownerId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Library_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Library_ownerId_idx" ON "Library"("ownerId")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Library_createdAt_idx" ON "Library"("createdAt")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "Library_linkToken_idx" ON "Library"("linkToken")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "Library" ADD CONSTRAINT "Library_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
        } catch (fkE) {
          var m0 = (fkE as { message?: string })?.message || ''
          if (m0.indexOf('already exists') === -1) console.error('v97: Library FK skipped:', fkE)
        }
        console.warn('v97: Library table created by self-heal')
      } catch (e) { console.error('v97: Library self-heal skipped:', e) }
    }

    if (!tableSet.has('LibrarySection')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LibrarySection" (
  "id" TEXT NOT NULL,
  "libraryId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "isPrivate" BOOLEAN NOT NULL DEFAULT false,
  "linkToken" TEXT,
  "ownerId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LibrarySection_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibrarySection_libraryId_idx" ON "LibrarySection"("libraryId")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibrarySection_ownerId_idx" ON "LibrarySection"("ownerId")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibrarySection_linkToken_idx" ON "LibrarySection"("linkToken")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "LibrarySection" ADD CONSTRAINT "LibrarySection_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "Library"("id") ON DELETE CASCADE ON UPDATE CASCADE')
          await db.$executeRawUnsafe('ALTER TABLE "LibrarySection" ADD CONSTRAINT "LibrarySection_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
        } catch (fkE) {
          var m1 = (fkE as { message?: string })?.message || ''
          if (m1.indexOf('already exists') === -1) console.error('v97: LibrarySection FK skipped:', fkE)
        }
        console.warn('v97: LibrarySection table created by self-heal')
      } catch (e) { console.error('v97: LibrarySection self-heal skipped:', e) }
    }

    if (!tableSet.has('LibraryFile')) {
      try {
        await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "LibraryFile" (
  "id" TEXT NOT NULL,
  "libraryId" TEXT NOT NULL,
  "sectionId" TEXT,
  "fileName" TEXT NOT NULL,
  "fileType" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "size" INTEGER,
  "uploaderId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LibraryFile_pkey" PRIMARY KEY ("id")
)`)
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibraryFile_sectionId_idx" ON "LibraryFile"("sectionId")')
        await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "LibraryFile_libraryId_idx" ON "LibraryFile"("libraryId")')
        try {
          await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ADD CONSTRAINT "LibraryFile_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "Library"("id") ON DELETE CASCADE ON UPDATE CASCADE')
          await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ADD CONSTRAINT "LibraryFile_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "LibrarySection"("id") ON DELETE CASCADE ON UPDATE CASCADE')
          await db.$executeRawUnsafe('ALTER TABLE "LibraryFile" ADD CONSTRAINT "LibraryFile_uploaderId_fkey" FOREIGN KEY ("uploaderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE')
        } catch (fkE) {
          var m2 = (fkE as { message?: string })?.message || ''
          if (m2.indexOf('already exists') === -1) console.error('v97: LibraryFile FK skipped:', fkE)
        }
        console.warn('v97: LibraryFile table created by self-heal')
      } catch (e) { console.error('v97: LibraryFile self-heal skipped:', e) }
    }

    v97LibrariesChecked = true
  } catch (e) {
    // لا نُثبّت العلم عند الفشل — تُعاد المحاولة في الطلب التالي
    console.error('v97: libraries tables self-heal skipped (will retry):', e)
  }
}


// ─── v106: حالة تشغيل الأصول — «هل الأصل يعمل؟» ─────────────────────────────
// قرار صاحب الموقع: الأصول والمستأجرات (CompanyAsset) لم يكن لها أي خاصية
// تشغيل — الأصل «متاح» قد يكون معطلاً في الواقع ولا أحد يعلم. أُضيف عمود
// isOperational (افتراضي true لكل الأصول القديمة والجديدة حتى لا يختل سلوكها)
// ويحدده الموظف عند التسجيل/التعديل، ويظهر في اللوحة وبطاقات الأصول.
// نفس نمط الشفاء المُثبت: ALTER آمن (idempotent) — عمود موجود = لا DDL،
// والعلم لا يُثبَّت عند الفشل فتُعاد المحاولة في الطلب التالي.
var v106AssetOperationalChecked = false

export async function ensureAssetOperationalSupport(): Promise<void> {
  if (v106AssetOperationalChecked) return
  try {
    await db.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "isOperational" BOOLEAN NOT NULL DEFAULT true')
  } catch (e1) {
    // v108: المحاولة الأولى (الاتصال المُجمّع DATABASE_URL) فشلت — بعض الاتصالات
    // المُجمّعة تُسقط أو ترفض عبارات DDL بصمت، فيبقى العمود غير مُنشأ ويفشل
    // كل استعلام يلمسه فتفرغ قائمة الأصول في القسم واللوحة. المحاولة الثانية
    // عبر الاتصال المباشر DIRECT_URL (نفس عنوان مهام الترحيل في Prisma) إن وُجد.
    console.error('v108: asset operational ALTER via pooled DATABASE_URL failed:', (e1 as { message?: string })?.message)
    var directUrl = process.env.DIRECT_URL
    if (!directUrl) {
      console.error('v108: DIRECT_URL غير مضبوط — لا توجد محاولة بديلة للعمود (سيُعاد لاحقاً)')
      return // لا نُثبّت العلم — تُعاد المحاولة في الطلب التالي
    }
    try {
      var g = globalThis as unknown as { __axisDdlClient?: PrismaClient }
      if (!g.__axisDdlClient) {
        g.__axisDdlClient = new PrismaClient({ datasources: { db: { url: directUrl } }, log: [] })
      }
      await g.__axisDdlClient.$executeRawUnsafe('ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "isOperational" BOOLEAN NOT NULL DEFAULT true')
      console.warn('v108: عمود isOperational أُنشئ عبر الاتصال المباشر DIRECT_URL')
    } catch (e2) {
      console.error('v108: asset operational ALTER via DIRECT_URL also failed (will retry):', (e2 as { message?: string })?.message)
      return // لا نُثبّت العلم — تُعاد المحاولة في الطلب التالي
    }
  }
  // v108: تحقق فعلي قبل تثبيت العلم — نجاح عبارة ALTER وحده لا يكفي؛
  // نقرأ العمود نفسه بالاتصال نفسه المستخدم في القراءة، فإن فشلت القراءة
  // لا يُثبَّت العلم وتُعاد المحاولة كاملة في الطلب التالي
  try {
    await db.$queryRawUnsafe('SELECT "isOperational" FROM "CompanyAsset" LIMIT 1')
    v106AssetOperationalChecked = true
  } catch (e3) {
    console.error('v108: isOperational probe failed — column still unreadable (will retry):', (e3 as { message?: string })?.message)
  }
}


// v120: قسم «تذكيراتي» — جدول المهام الشخصية الخاصة لكل موظف
// جدول جديد مستقل تماماً: لا يُجرى عليه أي ALTER على جدول قائم — يُنشأ مرة واحدة
// عند أول استخدام (نفس نمط v48 لجدول المشتريات). خصوصية مطلقة: كل صف مرتبط
// بمالكه الوحيد، ولا يوجد أي مسار يقرأ تذكيرات موظف آخر.
var v120PersonalChecked = false

export async function ensurePersonalRemindersSupport(): Promise<void> {
  if (v120PersonalChecked) return
  try {
    var prTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'PersonalReminder'"
    )
    if ((prTables || []).length === 0) {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "PersonalReminder" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "details" TEXT,
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "dueDate" TIMESTAMP(3) NOT NULL,
  "done" BOOLEAN NOT NULL DEFAULT false,
  "doneAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PersonalReminder_pkey" PRIMARY KEY ("id")
)`)
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "PersonalReminder_userId_done_idx" ON "PersonalReminder"("userId", "done")')
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "PersonalReminder_userId_dueDate_idx" ON "PersonalReminder"("userId", "dueDate")')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "PersonalReminder" ADD CONSTRAINT "PersonalReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE')
      } catch (fkE) {
        var fkMsg = (fkE as { message?: string })?.message || ''
        if (fkMsg.indexOf('already exists') === -1) console.error('v120: PersonalReminder FK skipped:', fkE)
      }
      console.warn('v120: PersonalReminder table created by self-heal')
    }
    // v120: تحقق فعلي قبل تثبيت العلم — نجاح الإنشاء وحده لا يكفي
    await db.$queryRawUnsafe('SELECT "id" FROM "PersonalReminder" LIMIT 1')
    v120PersonalChecked = true
  } catch (e) {
    console.error('v120: personal reminders self-heal skipped (will retry):', e)
  }
}

// ============================================================
// v121 — جداول «خطة عمل الماكينات» — الشفاء الذاتي
// إنشاء MachinePlan و MachinePlanVersion إن لم توجد مع فهرستها
// ومفتاحها الأجنبي — نفس نمط v120 تماماً (تحقق فعلي قبل تثبيت العلم).
// ============================================================
var v121MachinePlanChecked = false

export async function ensureMachinePlansSupport(): Promise<void> {
  if (v121MachinePlanChecked) return
  try {
    var mpTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'MachinePlan'"
    )
    if ((mpTables || []).length === 0) {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "MachinePlan" (
  "id" TEXT NOT NULL,
  "machineName" TEXT NOT NULL,
  "machineColor" TEXT NOT NULL DEFAULT '#2563eb',
  "projectName" TEXT NOT NULL,
  "location" TEXT,
  "chainage" TEXT,
  "tunnelLength" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "pipeDiameter" TEXT,
  "sleeveDiameter" TEXT,
  "remarks" TEXT,
  "activityType" TEXT NOT NULL DEFAULT 'digging',
  "activityName" TEXT,
  "startDate" TIMESTAMP(3) NOT NULL,
  "endDate" TIMESTAMP(3) NOT NULL,
  "planningMode" TEXT NOT NULL DEFAULT 'by_rate',
  "avgRate" DOUBLE PRECISION,
  "requiredRate" DOUBLE PRECISION,
  "diggingDays" INTEGER,
  "confidence" TEXT NOT NULL DEFAULT 'gray',
  "holidayConfig" TEXT,
  "driveLineId" TEXT,
  "statusOverride" TEXT,
  "sortIndex" INTEGER NOT NULL DEFAULT 0,
  "currentVersion" INTEGER NOT NULL DEFAULT 1,
  "createdById" TEXT,
  "createdByName" TEXT,
  "updatedById" TEXT,
  "updatedByName" TEXT,
  "lastUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MachinePlan_pkey" PRIMARY KEY ("id")
)`)
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MachinePlan_machineName_startDate_idx" ON "MachinePlan"("machineName", "startDate")')
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MachinePlan_projectName_idx" ON "MachinePlan"("projectName")')
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MachinePlan_driveLineId_idx" ON "MachinePlan"("driveLineId")')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "MachinePlan" ADD CONSTRAINT "MachinePlan_driveLineId_fkey" FOREIGN KEY ("driveLineId") REFERENCES "DriveLine"("id") ON DELETE SET NULL ON UPDATE CASCADE')
      } catch (fkE) {
        var mpFkMsg = (fkE as { message?: string })?.message || ''
        if (mpFkMsg.indexOf('already exists') === -1) console.error('v121: MachinePlan FK skipped:', fkE)
      }
      console.warn('v121: MachinePlan table created by self-heal')
    }

    var mpvTables = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'MachinePlanVersion'"
    )
    if ((mpvTables || []).length === 0) {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "MachinePlanVersion" (
  "id" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshot" TEXT NOT NULL,
  "note" TEXT,
  "changedById" TEXT,
  "changedByName" TEXT,
  "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MachinePlanVersion_pkey" PRIMARY KEY ("id")
)`)
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MachinePlanVersion_planId_version_idx" ON "MachinePlanVersion"("planId", "version")')
      try {
        await db.$executeRawUnsafe('ALTER TABLE "MachinePlanVersion" ADD CONSTRAINT "MachinePlanVersion_planId_fkey" FOREIGN KEY ("planId") REFERENCES "MachinePlan"("id") ON DELETE CASCADE ON UPDATE CASCADE')
      } catch (fkE2) {
        var mpvFkMsg = (fkE2 as { message?: string })?.message || ''
        if (mpvFkMsg.indexOf('already exists') === -1) console.error('v121: MachinePlanVersion FK skipped:', fkE2)
      }
      console.warn('v121: MachinePlanVersion table created by self-heal')
    }

    // تحقق فعلي قبل تثبيت العلم — نجاح الإنشاء وحده لا يكفي
    await db.$queryRawUnsafe('SELECT "id" FROM "MachinePlan" LIMIT 1')
    await db.$queryRawUnsafe('SELECT "id" FROM "MachinePlanVersion" LIMIT 1')
    v121MachinePlanChecked = true
  } catch (e) {
    console.error('v121: machine plans self-heal skipped (will retry):', e)
  }
}

// ─── v123: مستحقات مقاولي الحفر النفقي — جداول وأعمدة تُنشأ ذاتياً عند أول استخدام ───
// نمط v121 المجرّب نفسه: أعمدة الجداول القائمة بـ ADD COLUMN IF NOT EXISTS،
// والجداول الجديدة بـ CREATE TABLE IF NOT EXISTS ثم تحقق فعلي قبل تثبيت علم الشفاء.
var v123ContractorChecked = false

export async function ensureContractorDuesSupport(): Promise<void> {
  if (v123ContractorChecked) return
  try {
    // أعمدة عقد المقاول ودورة الاعتماد الفني على خط الحفر
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "contractorName" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "plannedStartDate" TIMESTAMP(3)')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "submittedById" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "submittedByName" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3)')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "verifiedById" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "verifiedByName" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3)')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "verificationNote" TEXT')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "settledOldLength" DOUBLE PRECISION NOT NULL DEFAULT 0')
    await db.$executeRawUnsafe('ALTER TABLE "DriveLine" ADD COLUMN IF NOT EXISTS "settledOldAmount" DOUBLE PRECISION NOT NULL DEFAULT 0')
    // عمود طول الأنابيب المدفوعة في التقرير اليومي (مستقل عن طول الحفر الفعلي)
    await db.$executeRawUnsafe('ALTER TABLE "DailyReport" ADD COLUMN IF NOT EXISTS "pipeJackedMeters" DOUBLE PRECISION')

    // جدول سجل التغييرات المعتمدة لعقد المقاول (السعر/الطول المخطط)
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ContractorLineChange" (
      "id" TEXT NOT NULL,
      "driveLineId" TEXT NOT NULL,
      "changeType" TEXT NOT NULL DEFAULT 'price',
      "oldValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "newValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "reason" TEXT NOT NULL,
      "approvedById" TEXT,
      "approvedByName" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ContractorLineChange_pkey" PRIMARY KEY ("id")
    )`)

    // جدول فواتير المقاول (مسودة واحدة لكل خط + تسويات مصرح بها فقط)
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ContractorInvoice" (
      "id" TEXT NOT NULL,
      "invoiceNo" TEXT NOT NULL,
      "driveLineId" TEXT NOT NULL,
      "contractorName" TEXT NOT NULL,
      "projectName" TEXT NOT NULL,
      "lineNumber" TEXT NOT NULL,
      "diameter" TEXT NOT NULL DEFAULT '',
      "approvedLength" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "pricePerMeter" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "totalAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "previouslyApprovedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "netAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "status" TEXT NOT NULL DEFAULT 'pending_financial',
      "techById" TEXT,
      "techByName" TEXT,
      "techAt" TIMESTAMP(3),
      "techNote" TEXT,
      "finById" TEXT,
      "finByName" TEXT,
      "finAt" TIMESTAMP(3),
      "finNote" TEXT,
      "finalById" TEXT,
      "finalByName" TEXT,
      "finalAt" TIMESTAMP(3),
      "finalNote" TEXT,
      "isSettlement" BOOLEAN NOT NULL DEFAULT false,
      "settlementReason" TEXT,
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ContractorInvoice_pkey" PRIMARY KEY ("id")
    )`)
    await db.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "ContractorInvoice_invoiceNo_key" ON "ContractorInvoice"("invoiceNo")')

    // جدول دفعات الفواتير
    await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ContractorInvoicePayment" (
      "id" TEXT NOT NULL,
      "invoiceId" TEXT NOT NULL,
      "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "note" TEXT,
      "byId" TEXT,
      "byName" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ContractorInvoicePayment_pkey" PRIMARY KEY ("id")
    )`)

    // مفاتيح أجنبية — بمعزل كامل: فشل واحد لا يمنع البقية (والجداول القائمة بلا FK تعمل)
    try {
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "ContractorLineChange_driveLineId_idx" ON "ContractorLineChange"("driveLineId")')
      await db.$executeRawUnsafe('ALTER TABLE "ContractorLineChange" ADD CONSTRAINT "ContractorLineChange_driveLineId_fkey" FOREIGN KEY ("driveLineId") REFERENCES "DriveLine"("id") ON DELETE CASCADE ON UPDATE CASCADE')
    } catch (fkE) { console.warn('v123: ContractorLineChange FK deferred:', fkE) }
    try {
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "ContractorInvoice_driveLineId_idx" ON "ContractorInvoice"("driveLineId")')
      await db.$executeRawUnsafe('ALTER TABLE "ContractorInvoice" ADD CONSTRAINT "ContractorInvoice_driveLineId_fkey" FOREIGN KEY ("driveLineId") REFERENCES "DriveLine"("id") ON DELETE CASCADE ON UPDATE CASCADE')
    } catch (fkE) { console.warn('v123: ContractorInvoice FK deferred:', fkE) }
    try {
      await db.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "ContractorInvoicePayment_invoiceId_idx" ON "ContractorInvoicePayment"("invoiceId")')
      await db.$executeRawUnsafe('ALTER TABLE "ContractorInvoicePayment" ADD CONSTRAINT "ContractorInvoicePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ContractorInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE')
    } catch (fkE) { console.warn('v123: ContractorInvoicePayment FK deferred:', fkE) }

    // تحقق فعلي قبل تثبيت العلم — نجاح الإنشاء وحده لا يكفي
    await db.$queryRawUnsafe('SELECT "id" FROM "ContractorInvoice" LIMIT 1')
    await db.$queryRawUnsafe('SELECT "id" FROM "ContractorInvoicePayment" LIMIT 1')
    await db.$queryRawUnsafe('SELECT "id" FROM "ContractorLineChange" LIMIT 1')
    v123ContractorChecked = true
  } catch (e) {
    console.error('v123: contractor-dues self-heal skipped (will retry):', e)
  }
}

// ─── v128: درع أمان قاعدة البيانات — تفعيل RLS وإغلاق باب الوصول العام ───
// المشكلة الموثقة بلوحة Supabase (Security Advisor: 12 خطأ «RLS Disabled in Public»):
//   جداول النظام كلها في المخطط public وقد وُلدت بلا Row Level Security،
//   وبصلاحيات افتراضية للدورين المجهولين anon/authenticated — أي شخص يملك
//   المفتاح العام الذي يظهر في إعدادات المشروع يستطيع نظرياً قراءة/كتابة
//   جداول الأعمال كاملة (المشتريات، سجل الدخول، فواتير المقاولين، المكتبات،
//   التذكيرات الشخصية...) متجاوزاً نظام صلاحيات التطبيق بالكامل.
// الحل (على مستوى الكود فقط — صفر مساس بأي سجل أو بيانات مُدخلة يدوياً):
//   1) ENABLE ROW LEVEL SECURITY على كل جداول public دون إنشاء أي سياسة عامة:
//      بمجرد التفعيل يُمنع الدوران المجهولان نهائياً من الجداول، بينما التطبيق
//      نفسه يتصل بدور postgres المالك للجداول (نفس الاتصال الذي ينفذ الشفاء
//      الذاتي منذ v42) والمالك لا يتأثر بـ RLS — فتعمل كل الوظائف كما هي
//      بلا أي تغيير في السلوك.
//   2) سحب صلاحيات الجداول والتسلسلات من anon/authenticated — عمق دفاعي
//      إضافي يبقى حتى لو عُطّل RLS يوماً بالخطأ.
//   3) تثبيت الحماية للجداول المستقبلية عبر ALTER DEFAULT PRIVILEGES — أي
//      جدول جديد يُنشأ بعد اليوم يُولد مقفلاً أمام المفاتيح العامة تلقائياً.
// كل العبارات idempotent آمنة للتكرار، تنفذ مرة واحدة لكل تشغيل خادم، وأي
// فشل يُسجَّل فقط ولا يعطّل الطلب الأصلي — نمط v42..v123 المجرّب نفسه.
var v128RlsChecked = false

export async function ensureRlsSecurity(): Promise<void> {
  if (v128RlsChecked) return
  try {
    // 1) تفعيل RLS على كل جداول المخطط public (يشمل أي جدول فات من القوائم)
    await db.$executeRawUnsafe(`DO $$ DECLARE t text; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t); END LOOP; END $$`)
    // 2) عمق دفاعي: سحب الوصول العام من الجداول والتسلسلات القائمة
    try {
      await db.$executeRawUnsafe('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated')
      await db.$executeRawUnsafe('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated')
    } catch (revE) { console.warn('v128: public access revoke deferred:', revE) }
    // 3) الجداول المستقبلية تولد محمية تلقائياً — لا عودة للثغرة مع أي ترقية
    try {
      await db.$executeRawUnsafe('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated')
      await db.$executeRawUnsafe('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated')
    } catch (dpe) { console.warn('v128: default privileges hardening deferred:', dpe) }
    // تحقق فعلي قبل تثبيت العلم — لا يثبت إلا وقد صار كل جدول public محمياً
    var unprotected: Array<{ n: number }> = await db.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = false")
    if (unprotected[0] && unprotected[0].n === 0) v128RlsChecked = true
  } catch (e) {
    console.error('v128: RLS security self-heal skipped (will retry):', e)
  }
}
