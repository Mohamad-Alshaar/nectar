# نكتار — Nectar

نظام متكامل لمحل عصائر طبيعية، كوكتيلات، عصائر جيم وطاقة، قشاطي، ووافل وبوظة.
مبني بـ **Supabase (PostgreSQL + Auth + Realtime + RPC + RLS)** في الباك إند، و **React + Vite + TypeScript + Tailwind CSS v4 (PWA)** في الفرونت إند.

---

## المميزات

### الباك إند (`sql/` + `supabase/`)
- **14 جدولاً** مع **Row Level Security (RLS)** مفعّل ومبدأ أقل صلاحية (`REVOKE ALL` على كل جداول `public` مع منح `SELECT` صريح فقط للكتالوج العام، و`orders` لـ `authenticated` عبر دوال `SECURITY DEFINER`).
- **تسعير كامل على السيرفر (`011`–`013`)**:
  - لا يُعتمد أبداً على أي سعر أو أجرة توصيل مبعوتة من المتصفح (`unitPrice` أو `p_delivery_fee`).
  - منع إرفاق `extraIds` على صنف `kind='extra'`، وحد أقصى `qty` (`1..50`)، `20` صنف بالطلب، و`3` طلبات نشطة للزبون الواحد، وفحص دوام المحل (`isOpen`) وتوفر الأصناف والإضافات والعروض.
  - تطبيع أرقام الهواتف (`_normalize_phone`) لدعم الأرقام العربية و`+963`/`00963`/`+963 09...` ومنع التكرار أو سرقة الرقم.
- **مصادقة حقيقية (`auth.uid()`)**:
  - الموظفون عبر Supabase Auth (`owner`, `cashier`, `delivery`).
  - الزبائن عبر Supabase Anonymous Auth (مع حماية جلسة الزبون من الضياع بالخروج العرضي).
- **محاسبة دقيقة**:
  - إنشاء + ترحيل فوري ذري في `create_pos_order(..., p_complete_now => true)`.
  - الأختام ومكافأة الدعوة تُحتسب عند **`completed`** فقط (لا تُحتسب للطلبات الملغاة أو غير المدفوعة).
  - صرف مكافأة الأختام (`redeem_customer_stamp_reward`) محصور بالمعلم (`owner` / صلاحية `loyalty`) مع سجل `stamp_redemptions`.
  - منع الدين الصامت عند إكمال طلبات التطبيق، ومنع الدلفري/المساعد من خفض `paid` أو فتح دين بدون صلاحية `debts`.
  - دمج الديون عبر `customer_id` أو الهاتف المطبَّع غير الفارغ فقط (لا تُدمج الأسماء المتشابهة أبداً).
  - ترحيل تلقائي للجرد اليومي (`daily_reports`) ومنع تكرار المبيعات عند سداد الديون القديمة.
- **مزامنة لحظية (Realtime)** مع سياسات `SELECT` مقصورة لكل زبون/دلفري/معلم عبر `SECURITY DEFINER` helpers + polling احتياطي كل 15 ثانية.
- **دالة FCM مقفولة** (`supabase/functions/send-push-fcm/index.ts`): Bearer regex صارم، مقارنة ثابتة الزمن، `AbortSignal.timeout(8000)`، استرداد صفوف `processing` العالقة، منع البث الجماعي عند حذف الهدف، وتعطيل التوكنات `404`/`UNREGISTERED` تلقائياً.

### الواجهة الأمامية (`web/` — PWA)
- تصميم مستوحى من **Boost Juice** بخطوط **Alexandria** + **IBM Plex Sans Arabic** وصور استوديو مضغوطة في `web/public/images/` (`-87%`).
- `build.sourcemap: false`، `npm audit: 0 vulnerabilities`، ومعالج عالمي لاستعادة كلمة سر المعلم (`GlobalPasswordRecovery`) أعلى `HashRouter`.
- **4 مسارات منفصلة** (تمت إزالة كل روابط الإدارة من واجهة الزبون):
  - `/`: متجر الزبون (نظيف 100%).
  - `/#/admin`: لوحة المعلم المبسّطة (محمية بدخول).
  - `/#/pos`: الكاشير وطباعة فاتورة حرارية `80mm` تشمل الإضافات والملاحظات (محمية بدخول).
  - `/#/driver`: شب التوصيل (طلباته المسندة فقط — محمية بدخول).

---

## التشغيل المحلي

```bash
cd web
cp .env.example .env   # أضف VITE_SUPABASE_URL و VITE_SUPABASE_PUBLISHABLE_KEY
npm install
npm run dev
```

## النشر التلقائي (GitHub Pages)
أي push على `main` يبني `web/` تلقائياً عبر `.github/workflows/deploy-pages.yml` وينشره على GitHub Pages.

## ترتيب ملفات SQL
1. `sql/001_phase1_schema.sql`
2. `sql/002_phase1_seed_menu.sql`
3. `sql/003_phase2_read_apis.sql`
4. `sql/004_phase2_seed_catalog.sql`
5. `sql/005_phase3_customers_orders_realtime.sql`
6. `sql/006_phase4_admin_pos_delivery.sql`
7. `sql/007_phase5_debts_daily_reports.sql`
8. `sql/008_phase6_security_admin_notifications.sql`
9. `sql/009_phase7_owner_cms.sql`
10. `sql/010_phase8_staff_auth.sql`
11. `sql/011_phase9_security_integrity_fixes.sql`
12. `sql/012_phase10_audit_patches.sql`
13. `sql/013_phase11_final_hardening.sql`

## اختبارات الأمان والمحاسبة (على بيئة محلية معزولة فقط)
```bash
SUPABASE_URL=http://127.0.0.1:54321 \
SUPABASE_PUBLISHABLE_KEY=<local anon key> \
node tests/security_audit.mjs
```
*(يرفض السكربت العمل بدون متغيرات بيئة صريحة حتى لا يُشغَّل على الإنتاج بالخطأ.)*

## النسخ الاحتياطي (Backup)
- **الخطة المجانية في Supabase لا تشمل نسخاً يومية تلقائية.**
- احفظ نسخة دورية يدوياً عبر `Supabase Dashboard → Settings → Database → Backups` أو عبر `pg_dump` (ولا تحفظ رابط الاتصال في Git أبداً).
