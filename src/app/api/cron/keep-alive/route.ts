// ============================================================
// v128 — نبضة قاعدة البيانات اليومية (منع التوقف التلقائي)
// AXIS Pipe Jacking Management System
// ============================================================
// المشكلة الجذرية التي وثّقها التشخيص (فحص مباشر على النظام الحي):
//   مشروع Supabase المجاني يتوقف تلقائياً (Paused) بعد ~7 أيام بلا
//   أي نشاط. مهام الموقع الآلية الوحيدة التي تلمس قاعدة البيانات
//   كانت كرون فواتير المقاول — لكن بوابته تشترط CRON_SECRET، وبدون
//   هذا المتغير في Vercel يُرد كل استدعاء مجدول بـ403 قبل أن يلمس
//   قاعدة البيانات أصلاً (مُثبت بالفحص: الرد 403 للاستدعاء غير
//   المصادق). النتيجة: أيام الهدوء الطويلة = صفر نشاط = يتوقف
//   المشروع تلقائياً فيفشل الموقع كله برسالة «تعذر الاتصال بقاعدة
//   البيانات» حتى يُعاد تشغيله يدوياً من لوحة Supabase.
//
// الحل (بدون أي مساس بالبيانات أو الوظائف):
//   نبضة يومية مجدولة عبر Vercel Cron (vercel.json) تنفذ SELECT 1
//   فقط — قراءة لا تكتب ولا تغير أي سجل — فتبقى قاعدة البيانات
//   «نشطة» لدى Supabase ولا تتوقف أبداً مهما طالت فترات الهدوء.
//
// الأمان (مطابق لمستوى تدقيق v127):
//   1) المسار داخل /api/cron المُستثنى من مصادقة الجلسة في
//      middleware (لأن Vercel Cron لا يرسل JWT) — والحماية هنا
//      ذاتية: حد معدل صارم 10 طلبات/دقيقة لكل IP يمنع تحويل
//      النبضة إلى مطرقة على قاعدة البيانات.
//   2) الرد لا يكشف شيئاً: لا إصدار ولا جداول ولا أعمدة ولا عدادات
//      — فقط ok/ts. لا oracle معلوماتي إطلاقاً.
//   3) لا كتابة في قاعدة البيانات ولا سجل تدقيق (لا ضجيج) —
//      النبضة قراءة خالصة SELECT 1.
// GET /api/cron/keep-alive
// ============================================================

import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/rate-limit'
import { db } from '@/lib/db'
// v128: النبضة اليومية تفرض درع RLS أيضاً — أي جدول جديد يُنشأ لاحقاً يُحمى خلال يوم واحد
import { ensureRlsSecurity } from '@/lib/db-selfheal'

export const dynamic = 'force-dynamic'

// نفس نمط auth/route.ts — مهلة قصيرة حتى لا يعلق الطلب إن كانت
// القاعدة متوقفة فعلاً (فشل سريع ونظيف بدل انتظار طويل)
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>(function (_, reject) {
      setTimeout(function () { reject(new Error(label + ' timeout')) }, ms)
    }),
  ])
}

export async function GET(req: NextRequest) {
  // بوابة ذاتية: حد معدل صارم — نفس نمط GET /api/init بعد v127
  var rl = checkRateLimit(req, { maxRequests: 10, windowSeconds: 60, keyPrefix: 'keepalive' })
  if (rl.limited) {
    return NextResponse.json(
      { ok: false, error: 'too_many_requests' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } }
    )
  }

  try {
    // النبضة نفسها: قراءة واحدة لا أكثر — تكفي لتسجيل نشاط لدى Supabase
    await withTimeout(db.$queryRaw`SELECT 1`, 8000, 'KEEPALIVE_PING')
    // v128: فرض درع RLS يومياً — الدالة داخلها try/catch ولا تعطل النبضة أبداً
    await ensureRlsSecurity()
    return NextResponse.json({ ok: true, ts: new Date().toISOString() })
  } catch {
    // بلا أي تفاصيل داخلية — رسالة عامة فقط (التفاصيل التشخيصية
    // تبقى في /api/system-status خلف الجلسة كما هي)
    return NextResponse.json(
      { ok: false, error: 'db_unreachable' },
      { status: 503 }
    )
  }
}
