# نكتار — Nectar

نظام متكامل لمحل عصائر طبيعية، كوكتيلات، عصائر جيم وطاقة، قشاطي، ووافل وبوظة.
مبني بـ **Supabase (PostgreSQL + Auth + Realtime + RPC + RLS)** في الباك إند، و **React + Vite + TypeScript + Tailwind CSS v4 (PWA)** في الفرونت إند.

---

## المميزات

### الباك إند (`sql/` + `supabase/`)
- **14 جدولاً** مع **Row Level Security (RLS)** مفعّل على الجميع.
- **تسعير كامل على السيرفر (`011_phase9_security_integrity_fixes.sql`)**:
  - لا يُعتمد أبداً على أي سعر أو أجرة توصيل مبعوتة من المتصفح (`unitPrice` أو `p_delivery_fee`).
  - التحقق من `qty` (`1..50`)، حد الأصناف (`20`)، دوام المحل (`isOpen`)، وتوفر الصنف/الإضافة/العرض (`out_of_stock` / `available` / `active`).
- **مصادقة حقيقية (`auth.uid()`)**:
  - الموظفون عبر Supabase Auth (`owner`, `cashier`, `delivery`).
  - الزبائن عبر Supabase Anonymous Auth (بدون تسريب أرقام هواتف أو تتبّع طلبات الغير).
- **محاسبة دقيقة**:
  - الأختام ومكافأة الدعوة تُحتسب عند **`completed`** فقط (لا تُحتسب للطلبات الملغاة أو غير المدفوعة).
  - صرف مكافأة الأختام (`redeem_customer_stamp_reward`) مع سجل `stamp_redemptions`.
  - دمج الديون عبر `customer_id` أو الهاتف غير الفارغ فقط (لا تُدمج الأسماء المتشابهة أبداً).
  - ترحيل تلقائي للجرد اليومي (`daily_reports`) ومنع تكرار المبيعات عند سداد الديون القديمة.
- **مزامنة لحظية (Realtime)** مع سياسات `SELECT` مقصورة لكل زبون/دلفري/معلم + polling احتياطي كل 15 ثانية.
- **دالة FCM مقفولة** (`supabase/functions/send-push-fcm/index.ts`): تولّد OAuth2 token تلقائياً من `FCM_SERVICE_ACCOUNT_JSON` مع حجز صفوف ذري (`processing`) وحماية `CRON_SECRET`.

### الواجهة الأمامية (`web/` — PWA)
- تصميم مستوحى من **Boost Juice** بخطوط **Alexandria** + **IBM Plex Sans Arabic** وصور استوديو مضغوطة في `web/public/images/`.
- أنيميشن افتتاحي + بطاقات منيو متراكبة قابلة للسحب + مصمّم كوكتيل خاص + سلة + ولاء + تتبّع لايف.
- **4 مسارات منفصلة** (تمت إزالة كل روابط الإدارة من واجهة الزبون):
  - `/`: متجر الزبون (نظيف 100%).
  - `/#/admin`: لوحة المعلم المبسّطة (مخصّصة لكبار السن — محمية بتسجيل دخول).
  - `/#/pos`: الكاشير وطباعة فاتورة حرارية `80mm` (محمية بتسجيل دخول).
  - `/#/driver`: شب التوصيل (طلباته المسندة فقط — محمية بتسجيل دخول).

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

## اختبارات الأمان والمحاسبة
```bash
node tests/security_audit.mjs
```

## النسخ الاحتياطي (Backup)
- **الخطة المجانية في Supabase لا تشمل نسخاً يومية تلقائية.**
- احفظ نسخة دورية يدوياً عبر:
  - `Supabase Dashboard → Settings → Database → Backups` (عند الترقية لخطة Pro: نسخ يومية تلقائية لـ 7 أيام).
  - أو عبر `pg_dump` باستخدام رابط الاتصال الخاص بالمشروع (لا تحفظه في Git أبداً).
