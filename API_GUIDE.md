# دليل ربط الواجهة الأمامية بباك إند «نكتار - Nectar» (Supabase API Guide)

هذا الدليل جاهز لتسليمه لمطوّر الواجهة الأمامية (Flutter / React / React Native / Web) للربط المباشر مع الباك إند المكتمل.

---

## 1. بيانات الاتصال العامة (Client Config)
- **Project URL:** `https://eovbbdispfgduokaxnkm.supabase.co`
- **Publishable Key:** موجود في `.env` المحلي باسم `SUPABASE_PUBLISHABLE_KEY` *(آمن للاستخدام في الفرونت مع تفعيل RLS)*.
- **الترويسات المطلوبة لأي طلب REST/RPC:**
  ```http
  apikey: <SUPABASE_PUBLISHABLE_KEY>
  Authorization: Bearer <SUPABASE_PUBLISHABLE_KEY>
  Content-Type: application/json
  ```
- **نقطة استدعاء أي دالة RPC:**
  ```http
  POST https://eovbbdispfgduokaxnkm.supabase.co/rest/v1/rpc/<function_name>
  ```

---

## 2. الجداول (12 جدولاً — RLS مفعّل على الجميع)
| الجدول | الوصف | وصول القراءة المباشر |
| :--- | :--- | :--- |
| `settings` | إعدادات المحل والدوام والخصومات | عام (قراءة فقط) |
| `contacts` | أرقام التواصل المباشر | عام (قراءة فقط) |
| `menu_items` | أصناف المنيو والأحجام ومزاج اليوم | عام (قراءة فقط) |
| `extras` | الإضافات المدفوعة | عام (قراءة فقط) |
| `offers_packages` | العروض والباقات | عام (`active = true` فقط) |
| `users` | الزبائن والأختام والدعوات والحظر | مقفول (عبر RPC فقط) |
| `devices_roles` | أجهزة الموظفين والصلاحيات | مقفول (عبر RPC فقط) |
| `orders` | الطلبات (التطبيق + POS) | مقفول (عبر RPC فقط) |
| `debts` | دفتر الديون الإلكتروني | مقفول (عبر RPC فقط) |
| `daily_reports` | الجرد اليومي | مقفول (عبر RPC فقط) |
| `push_tokens` | توكنات FCM للإشعارات | مقفول (عبر RPC فقط) |
| `notifications_queue` | طابور الإشعارات التلقائية | مقفول (عبر RPC فقط) |

---

## 3. المزامنة اللحظية (Supabase Realtime)
الجداول المفعّلة في `supabase_realtime`:
- **`orders`** (`REPLICA IDENTITY FULL`)
- **`menu_items`**
- **`settings`**

مثال اشتراك بـ `supabase-js`:
```js
supabase
  .channel("nectar-live")
  .on("postgres_changes", { event: "*", schema: "public", table: "menu_items" }, payload => {
    // تحديث المنيو وحالة Out of Stock فوراً
  })
  .on("postgres_changes", { event: "*", schema: "public", table: "settings" }, payload => {
    // تحديث حالة المحل مفتوح/مغلق فوراً
  })
  .subscribe();
```

---

## 4. مرجع الدوال الكامل (RPC Endpoints)

### أ) تطبيق الزبون — القراءة والكتالوج
| الدالة | المدخلات | الوصف |
| :--- | :--- | :--- |
| `get_home_catalog` | `{}` | يجلب كل بيانات الشاشة الرئيسية بطلب واحد (`shopStatus`, `contacts`, `menu`, `extras`, `offers`). |
| `get_shop_status` | `{}` | حالة المحل لايف (`isOpen`, `effectiveStatus`, `openTime`, `closeTime`, `timezone`, `currentLocalTime`, إعدادات الخصم والدعوات والأختام). |
| `get_menu` | `{ p_category?, p_mood?, p_only_available? }` | فلترة المنيو حسب القسم، زر «مزاجي اليوم؟»، أو المتوفر فقط. |
| `get_extras` | `{ p_only_available? }` | قائمة الإضافات المدفوعة. |
| `get_offers_and_packages` | `{ p_type? }` | العروض والباقات الفعّالة (`offer` أو `package`). |
| `get_contacts` | `{}` | أرقام التواصل مرتّبة. |

### ب) تطبيق الزبون — الحساب والطلبات والولاء
| الدالة | المدخلات | الوصف |
| :--- | :--- | :--- |
| `register_customer` | `{ p_name, p_phone, p_invite_code? }` | تسجيل/دخول بالهاتف، توليد `invite_code`، وربط `invited_by`. |
| `get_customer_profile` | `{ p_customer_id }` | الأختام، المتبقي للمكافأة، أهلية خصم أول طلب، وعدد المدعوين. |
| `create_customer_order` | `{ p_customer_id, p_type, p_items, p_address_type?, p_area?, p_address_detail?, p_shop_name?, p_pickup_time?, p_delivery_fee? }` | إنشاء طلب مع منع المحظورين وحساب `subtotal` و**خصم أول طلب على الأصناف فقط** ومكافأة الدعوة وختم الداعي على السيرفر. |
| `get_order_tracking` | `{ p_order_id, p_customer_id }` | تتبّع حالة الطلب (مع عزل كل زبون بطلبه فقط). |
| `submit_order_rating` | `{ p_order_id, p_customer_id, p_rating, p_feedback_note? }` | تقييم طلب مكتمل (1–5 نجوم + ملاحظة). |
| `register_push_token` | `{ p_target_type, p_fcm_token, p_platform, p_customer_id?, p_device_id? }` | تسجيل توكن FCM للإشعارات الفورية. |

### ج) الكاشير (POS) والطلبات والتوصيل
| الدالة | الصلاحية | الوصف |
| :--- | :--- | :--- |
| `create_pos_order` | `pos` (+ `manualPriceOverride` لتعديل السعر) | إنشاء طلب مباشر بالكاشير وحفظ `{originalPrice, finalPrice, diff}` للرقابة عند تعديل السعر. |
| `update_order_status` | `orders` (أو `driver` لطلبه المسند فقط) | دورة الحياة `prep → driver → completed / cancelled` + **ترحيل تلقائي للجرد والديون عند `completed`**. |
| `get_orders_for_staff` | `orders` أو `driver` | المعلم/المساعد يرى الكل؛ شب التوصيل يرى **طلباته المسندة فقط**. |
| `get_thermal_invoice_80mm` | `pos` / `orders` / `driver` المخصّص | بيانات ونص فاتورة حرارية `80mm` جاهز للطباعة + خيار `p_mark_sent: true`. |

### د) الديون والجرد اليومي والإدارة
| الدالة | الصلاحية | الوصف |
| :--- | :--- | :--- |
| `get_debts` | `debts` | عرض الديون المفتوحة ومجموعها الكلي. |
| `record_debt_payment` | `debts` | سداد دفعة دين قديم (+`cash_in_drawer` و +`old_debt_collected` **بدون** إضافة على `total_sales`). |
| `update_debt_customer_name` | `debts` | تعديل اسم/لقب الزبون أو هاتفه في دفتر الديون. |
| `get_daily_report` | `dailyReport` | جرد يوم محدد (الافتراضي: اليوم بتوقيت `Asia/Damascus`). |
| `get_daily_reports_range` | `dailyReport` | ملخص الجرد لفترة أيام. |
| `toggle_menu_item_stock_staff` | `menu` | تشغيل/إيقاف توفر صنف (`out_of_stock`). |
| `set_customer_blocked` | `owner` فقط | حظر أو فك حظر زبون. |
| `update_shop_settings` | `owner` فقط | تعديل أوقات الدوام، الحالة اليدوية، الخصومات، وهدف الأختام. |
| `set_staff_device_permissions` | `owner` فقط | إضافة/تعديل أجهزة الموظفين وصلاحياتهم. |
| `get_pending_notifications` | `owner` فقط | عرض الإشعارات بالانتظار في `notifications_queue`. |

---

## 5. قائمة التحقق قبل الإطلاق الرسمي (Pre-Launch Checklist)
1. **تدوير كلمة سر قاعدة البيانات:** من `Supabase Dashboard → Settings → Database` (لأنها انكتبت أثناء التأسيس).
2. **ربط Supabase Auth قبل الإطلاق العام:** ربط `p_device_id` و `p_customer_id` بجلسات موثّقة (`auth.uid()`) لعدم إمكانية انتحال معرّف جهاز أو زبون آخر.
3. **تفعيل إشعارات FCM الفعلية:** إنشاء مشروع Firebase للإشعارات فقط، ثم نشر دالة [`supabase/functions/send-push-fcm/index.ts`](supabase/functions/send-push-fcm/index.ts) وضبط الأسرار `FCM_PROJECT_ID` و `FCM_ACCESS_TOKEN`.
4. **تنظيف البيانات التجريبية:** حذف السجلات التي تحمل كلمة `(تجريبي)` من `users`، `orders`، `debts`، و`daily_reports` قبل أول يوم عمل.
5. **حذف مجلد `preview/`** عند اكتمال الواجهة الأمامية الرسمية (اختياري).
6. **تفعيل إشعار دوري أو خطة Pro:** لمنع النوم التلقائي في الخطة المجانية بعد 7 أيام دون نشاط.

---

## 6. ترتيب ملفات SQL المنفّذة
1. `sql/001_phase1_schema.sql`
2. `sql/002_phase1_seed_menu.sql`
3. `sql/003_phase2_read_apis.sql`
4. `sql/004_phase2_seed_catalog.sql`
5. `sql/005_phase3_customers_orders_realtime.sql`
6. `sql/006_phase4_admin_pos_delivery.sql`
7. `sql/007_phase5_debts_daily_reports.sql`
8. `sql/008_phase6_security_admin_notifications.sql`
