import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

/**
 * Typed RPC caller using Supabase REST endpoints so errors surface cleanly in Arabic UI.
 */
export async function callRpc<T>(fnName: string, params: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fnName, params);
  if (error) {
    throw new Error(error.message || `خطأ في تنفيذ العملية (${fnName})`);
  }
  return data as T;
}

const ERROR_MESSAGES: Record<string, string> = {
  customer_blocked: 'عذراً، هذا الحساب محظور ولا يمكنه إنشاء طلبات جديدة. يرجى التواصل مع المحل.',
  customer_not_found: 'لم يتم العثور على حساب الزبون. يرجى تسجيل الدخول مجدداً.',
  items_required: 'السلة فارغة — أضف صنفاً واحداً على الأقل.',
  subtotal_must_be_positive: 'يجب أن يكون مجموع الطلب أكبر من صفر.',
  manual_price_override_forbidden: 'هذا الجهاز لا يملك صلاحية تعديل السعر يدوياً.',
  device_not_authorized: 'هذا الجهاز غير مصرّح له بهذه العملية.',
  pos_permission_required: 'هذا الجهاز لا يملك صلاحية الكاشير (POS).',
  orders_permission_required: 'هذا الجهاز لا يملك صلاحية إدارة الطلبات.',
  debts_permission_required: 'هذا الجهاز لا يملك صلاحية دفتر الديون.',
  daily_report_permission_required: 'هذا الجهاز لا يملك صلاحية الجرد اليومي.',
  menu_permission_required: 'هذا الجهاز لا يملك صلاحية تعديل المنيو.',
  owner_role_required: 'هذه العملية متاحة للمعلم الرئيسي فقط.',
  order_not_found: 'الطلب غير موجود أو لا يخص هذا الحساب.',
  order_already_closed: 'هذا الطلب مغلق مسبقاً ولا يمكن تعديل حالته.',
  order_not_assigned_to_driver: 'هذا الطلب غير مسند لهذا الشب.',
  order_not_completed: 'يمكن تقييم الطلب بعد تسليمه واكتماله فقط.',
  payment_exceeds_total_debt: 'المبلغ المدخل أكبر من إجمالي الدين المتبقي.',
  driver_not_found: 'شب التوصيل المحدد غير موجود.',
  driver_id_required: 'يرجى اختيار شب التوصيل أولاً.',
  name_required: 'يرجى كتابة الاسم.',
  category_required: 'يرجى اختيار القسم.',
  sizes_required: 'يرجى إضافة حجم وسعر واحد على الأقل.',
  title_required: 'يرجى كتابة عنوان العرض.',
  label_and_phone_required: 'يرجى كتابة الاسم ورقم الهاتف معاً.',
  invalid_price: 'السعر غير صالح.',
  extra_not_found: 'الإضافة غير موجودة.',
  offer_not_found: 'العرض غير موجود.',
  contact_not_found: 'رقم التواصل غير موجود.',
  menu_item_not_found: 'الصنف غير موجود.',
  staff_auth_required: 'يرجى تسجيل الدخول أولاً للوصول إلى هذه الصفحة.',
  customer_auth_required: 'يرجى تفعيل جلسة الزبون — تأكد من تفعيل Anonymous Sign-Ins في إعدادات Supabase.',
  phone_already_registered: 'رقم الهاتف مسجّل مسبقاً بحساب آخر.',
  forbidden_other_customer: 'غير مسموح بالوصول إلى بيانات زبون آخر.',
  forbidden_other_device: 'غير مسموح بالوصول إلى جهاز آخر.',
  shop_closed: 'عذراً، المحل مغلق حالياً ولا يستقبل طلبات جديدة.',
  item_out_of_stock: 'أحد الأصناف المختارة نفذ مؤقتاً — يرجى تحديث السلة.',
  extra_unavailable: 'إحدى الإضافات المختارة غير متوفرة حالياً.',
  offer_inactive: 'هذا العرض لم يعد فعّالاً.',
  invalid_item_qty: 'الكمية غير صالحة (المسموح من 1 إلى 50).',
  too_many_order_items: 'تجاوزت الحد الأقصى لعدد الأصناف في الطلب الواحد.',
  insufficient_stamps: 'رصيد الأختام غير كافٍ لصرف المكافأة بعد.',
  delivery_area_required: 'يرجى إدخال المنطقة للتوصيل.',
  extras_not_allowed_on_extra_item: 'لا يمكن إرفاق إضافات أخرى على صنف من نوع إضافة.',
  too_many_open_orders: 'لديك 3 طلبات نشطة حالياً — انتظر استلام أحدها قبل إرسال طلب جديد.',
  paid_amount_required_on_completion: 'يرجى تحديد المبلغ المقبوض (كاش أو دين) عند تسليم الطلب.',
  driver_must_collect_full_amount: 'لا يمكن للشب تسليم الطلب كدين — يجب تحصيل المبلغ كاملاً.',
  delivery_area_not_found: 'منطقة التوصيل غير موجودة.',
  cannot_demote_self_owner: 'لا يمكن للمعلم خفض صلاحية حسابه الشخصي.',
  invalid_phone_format: 'صيغة رقم الهاتف غير صحيحة (أدخل 7 إلى 15 رقماً).',
  text_too_long: 'النص المدخل أطول من الحد المسموح.',
  invalid_fcm_token_length: 'رمز الإشعارات طويل جداً وغير صالح.',
  cannot_lower_paid_amount: 'لا يمكن خفض المبلغ المدفوع إلا من قِبل المعلم الرئيسي.',
  loyalty_permission_required: 'صرف مكافأة الأختام متاح للمعلم الرئيسي فقط.',
  invalid_image_url: 'رابط الصورة غير صالح (يجب أن يبدأ بـ /images/ أو https://).',
  invalid_sizes_format: 'تنسيق الأحجام والأسعار غير صالح.',
  invalid_size_label: 'اسم الحجم غير صالح.',
  'Anonymous sign-ins are disabled': 'يرجى تفعيل Anonymous Sign-Ins في Supabase → Authentication → Providers.',
  'Invalid login credentials': 'اسم المستخدم أو كلمة السر غير صحيحة.',
  'Email not confirmed': 'الحساب بحاجة لتأكيد البريد من لوحة Supabase.',
};

export function translateError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw);
  for (const [code, arabic] of Object.entries(ERROR_MESSAGES)) {
    if (msg.includes(code)) return arabic;
  }
  return msg;
}
