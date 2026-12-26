import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Clock,
  CupSoda,
  Gift,
  PlusCircle,
  Phone,
  ClipboardList,
  BookOpen,
  BarChart3,
  Users,
  Trash2,
  Pencil,
  Check,
  X,
  Plus,
  RefreshCw,
  ShieldAlert,
  Store,
  Lock,
  Unlock,
  LogOut,
  Bell,
  BellRing,
  ChevronRight,
} from 'lucide-react';
import { callRpc, supabase, translateError } from '../lib/supabase';
import { formatMoney, formatOrderTime, ORDER_STATUS_META } from '../lib/format';
import { assetUrl, getMenuImage, getOfferImage } from '../lib/media';
import type { ContactItem, CustomerUser, ExtraItem, MenuItem, OfferItem, OrderRecord, ShopStatus } from '../lib/types';
import { StaffAuthGate, type StaffProfile } from '../components/StaffAuthGate';
import { OrderItemsList } from '../components/OrderItemsList';
import {
  getBrowserNotificationPermission,
  enableStaffNotifications,
  syncExistingStaffPush,
  notifyStaffOrder,
  type BrowserNotifPermission,
} from '../lib/notifications';

type StaffOrder = OrderRecord & {
  source?: string;
  phone?: string | null;
  pickup_time?: string | null;
  assigned_driver_id?: string | null;
  items?: unknown;
};

type AdminSection = 'home' | 'shop' | 'menu' | 'offers' | 'extras' | 'contacts' | 'orders' | 'debts' | 'report' | 'people';

interface StaffDevice {
  device_id: string;
  label: string | null;
  role: 'owner' | 'assistant' | 'driver';
  permissions: Record<string, boolean>;
}

interface SettingsRow {
  open_time: string;
  close_time: string;
  manual_status: 'open' | 'closed' | 'auto';
  first_order_discount_on: boolean;
  first_order_discount_pct: number;
  invite_reward_type: 'percentage' | 'free_delivery';
  invite_reward_pct: number;
  stamp_goal: number;
  default_delivery_fee?: number;
}

interface DailyReport {
  date: string;
  total_sales: number;
  cash_in_drawer: number;
  old_debt_collected: number;
  new_debt_today: number;
  orders_count: number;
}

interface DebtRow {
  id: number;
  customer_name: string;
  phone: string | null;
  total_debt: number;
  history: Array<{ date: string; desc: string; total: number; paid: number; balance: number; type: string }>;
}

interface OwnerBundle {
  settings: SettingsRow;
  shopStatus: ShopStatus;
  menu: MenuItem[];
  extras: ExtraItem[];
  offers: OfferItem[];
  contacts: ContactItem[];
  customers: CustomerUser[];
  devices: StaffDevice[];
  todayReport: DailyReport;
}

const PRESET_CATEGORIES = ['عصائر طبيعية', 'كوكتيلات', 'جيم وطاقة', 'وافل وبوظة', 'قشاطي'];
const PRESET_MOODS = ['منعش', 'صباحي', 'خفيف', 'حلو', 'مروق', 'فخم', 'طاقة', 'رياضي', 'شبعان', 'سعيد', 'سهرات'];
const STUDIO_PHOTOS = [
  { label: 'برتقال وجزر', path: '/images/menu-orange-carrot.png' },
  { label: 'كوكتيل نكتار', path: '/images/menu-nectar-cocktail.png' },
  { label: 'سموذي بروتين', path: '/images/menu-protein-smoothie.png' },
  { label: 'وافل لوتس', path: '/images/menu-waffle-lotus.png' },
  { label: 'كوب ولاء', path: '/images/loyalty-card-cup.png' },
  { label: 'عرض ثنائي', path: '/images/offer-duo.png' },
  { label: 'باقة عائلية', path: '/images/offer-family-pack.png' },
];

export function AdminDashboard() {
  return (
    <StaffAuthGate portalTitle="دخول لوحة المعلم" allowedRoles={['owner']}>
      {({ profile, signOut }) => <AdminDashboardInner staff={profile} signOut={signOut} />}
    </StaffAuthGate>
  );
}

function AdminDashboardInner({ staff, signOut }: { staff: StaffProfile; signOut: () => Promise<void> }) {
  const navigate = useNavigate();
  const deviceId = staff.deviceId;
  const [section, setSection] = useState<AdminSection>('home');
  const sectionHistoryRef = useRef<AdminSection[]>(['home']);

  const openSection = (next: AdminSection) => {
    if (next === section) return;
    sectionHistoryRef.current = [...sectionHistoryRef.current.slice(-10), next];
    setSection(next);
  };

  const goBackSection = () => {
    if (section !== 'home') {
      if (sectionHistoryRef.current.length <= 1) {
        sectionHistoryRef.current = ['home'];
        setSection('home');
        return;
      }
      sectionHistoryRef.current = sectionHistoryRef.current.slice(0, -1);
      setSection(sectionHistoryRef.current[sectionHistoryRef.current.length - 1]);
      return;
    }
    const st = window.history.state as { idx?: number } | null;
    if (typeof st?.idx === 'number' && st.idx > 0) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };
  const [bundle, setBundle] = useState<OwnerBundle | null>(null);
  const [orders, setOrders] = useState<StaffOrder[]>([]);
  const [notifPerm, setNotifPerm] = useState<BrowserNotifPermission>(() => getBrowserNotificationPermission());
  const seenOrderIdsRef = useRef<Set<number> | null>(null);
  const [debts, setDebts] = useState<DebtRow[]>([]);
  const [report, setReport] = useState<DailyReport | null>(null);
  const [reportDate, setReportDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [needsSqlMigration, setNeedsSqlMigration] = useState(false);

  // Settings form state
  const [sOpenTime, setSOpenTime] = useState('09:00');
  const [sCloseTime, setSCloseTime] = useState('23:30');
  const [sManual, setSManual] = useState<'open' | 'closed' | 'auto'>('auto');
  const [sDiscOn, setSDiscOn] = useState(true);
  const [sDiscPct, setSDiscPct] = useState('10');
  const [sInvType, setSInvType] = useState<'percentage' | 'free_delivery'>('free_delivery');
  const [sInvPct, setSInvPct] = useState('0');
  const [sStampGoal, setSStampGoal] = useState('6');
  const [sDeliveryFee, setSDeliveryFee] = useState('10000');

  // Menu Item Editor modal
  const [editItem, setEditItem] = useState<Partial<MenuItem> | null>(null);
  const [mName, setMName] = useState('');
  const [mCategory, setMCategory] = useState('عصائر طبيعية');
  const [mIngredients, setMIngredients] = useState('');
  const [mImage, setMImage] = useState('');
  const [mCalories, setMCalories] = useState('');
  const [mProtein, setMProtein] = useState('');
  const [mMoods, setMMoods] = useState<string[]>([]);
  const [mSizes, setMSizes] = useState<Array<{ label: string; price: string }>>([
    { label: 'وسط', price: '25000' },
  ]);

  // Offer editor
  const [editOffer, setEditOffer] = useState<Partial<OfferItem> | null>(null);
  const [oType, setOType] = useState<'offer' | 'package'>('offer');
  const [oTitle, setOTitle] = useState('');
  const [oDesc, setODesc] = useState('');
  const [oOldPrice, setOOldPrice] = useState('');
  const [oPrice, setOPrice] = useState('');
  const [oImage, setOImage] = useState('');
  const [oActive, setOActive] = useState(true);

  // Extra editor
  const [editExtra, setEditExtra] = useState<Partial<ExtraItem> | null>(null);
  const [eName, setEName] = useState('');
  const [ePrice, setEPrice] = useState('');
  const [eAvail, setEAvail] = useState(true);

  // Contact editor
  const [editContact, setEditContact] = useState<Partial<ContactItem> | null>(null);
  const [cLabel, setCLabel] = useState('');
  const [cPhone, setCPhone] = useState('');

  // Debt payment modal
  const [payDebt, setPayDebt] = useState<DebtRow | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [renameDebt, setRenameDebt] = useState<DebtRow | null>(null);
  const [newDebtName, setNewDebtName] = useState('');

  const notify = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setBanner({ kind, text });
    window.clearTimeout((window as unknown as { _admt?: number })._admt);
    (window as unknown as { _admt?: number })._admt = window.setTimeout(() => setBanner(null), 4000);
  };

  const syncSettingsForm = (s: SettingsRow) => {
    setSOpenTime((s.open_time || '09:00').slice(0, 5));
    setSCloseTime((s.close_time || '23:30').slice(0, 5));
    setSManual(s.manual_status);
    setSDiscOn(Boolean(s.first_order_discount_on));
    setSDiscPct(String(s.first_order_discount_pct ?? 0));
    setSInvType(s.invite_reward_type);
    setSInvPct(String(s.invite_reward_pct ?? 0));
    setSStampGoal(String(s.stamp_goal ?? 6));
    setSDeliveryFee(String(s.default_delivery_fee ?? 10000));
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const b = await callRpc<OwnerBundle>('get_owner_admin_bundle', { p_device_id: deviceId });
      setBundle(b);
      setNeedsSqlMigration(false);
      syncSettingsForm(b.settings);
      setReport(b.todayReport);
      setReportDate(b.todayReport.date);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('get_owner_admin_bundle') || msg.includes('Could not find the function')) {
        setNeedsSqlMigration(true);
      } else {
        notify(translateError(err), 'err');
      }
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  const loadOrders = useCallback(async () => {
    try {
      const res = await callRpc<{ orders: StaffOrder[] }>('get_orders_for_staff', {
        p_device_id: deviceId,
        p_limit: 50,
      });
      const list = res.orders ?? [];
      setOrders(list);

      if (seenOrderIdsRef.current === null) {
        seenOrderIdsRef.current = new Set(list.map((o) => o.id));
      } else {
        const newAppOrders = list.filter(
          (o) => o.source === 'app' && o.status === 'prep' && !seenOrderIdsRef.current!.has(o.id),
        );
        list.forEach((o) => seenOrderIdsRef.current!.add(o.id));
        if (newAppOrders.length > 0) {
          const newest = newAppOrders[0];
          notifyStaffOrder({
            title: `طلب تطبيق جديد #${newest.id}`,
            customerName: newest.customer_name,
            phone: newest.phone,
            items: newest.items,
            createdAt: newest.created_at,
            total: newest.total,
            area: newest.area,
            type: newest.type,
            tag: `nectar-order-${newest.id}`,
            hashRoute: '#/admin',
          });
          notify(`وصل طلب جديد #${newest.id}!`);
        }
      }
    } catch (err) {
      notify(translateError(err), 'err');
    }
  }, [deviceId]);

  const loadDebts = useCallback(async () => {
    try {
      const res = await callRpc<{ debts: DebtRow[] }>('get_debts', {
        p_device_id: deviceId,
        p_only_open: false,
      });
      setDebts(res.debts);
    } catch (err) {
      notify(translateError(err), 'err');
    }
  }, [deviceId]);

  const loadReport = async (dateStr?: string) => {
    try {
      const res = await callRpc<DailyReport>('get_daily_report', {
        p_device_id: deviceId,
        p_date: dateStr || null,
      });
      setReport(res);
    } catch (err) {
      notify(translateError(err), 'err');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void syncExistingStaffPush(deviceId);
    void loadOrders();
    const ch = supabase
      .channel('nectar-admin-orders-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void loadOrders();
      })
      .subscribe();
    const poll = window.setInterval(() => {
      void loadOrders();
    }, 15000);
    return () => {
      void supabase.removeChannel(ch);
      window.clearInterval(poll);
    };
  }, [deviceId, loadOrders]);

  const handleEnableNotif = async () => {
    const res = await enableStaffNotifications(deviceId);
    setNotifPerm(res.permission);
    if (res.permission === 'granted') {
      notify(
        res.pushSubscribed
          ? 'تم تفعيل إشعارات الخلفية الحقيقية وصوت الرنّة بنجاح!'
          : 'تم تفعيل إشعارات المتصفح وصوت الرنّة!',
      );
    } else if (res.permission === 'denied') {
      notify('الإشعارات محظورة من المتصفح — اسمح بها من إعدادات الموقع.', 'err');
    }
  };

  useEffect(() => {
    if (section === 'orders') void loadOrders();
    if (section === 'debts') void loadDebts();
    if (section === 'report') void loadReport(reportDate || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  // Adjust time helper (+/- 30 min) — super easy for older users!
  const shiftTime = (val: string, deltaMin: number) => {
    const [h, m] = val.split(':').map(Number);
    const total = (h * 60 + m + deltaMin + 1440) % 1440;
    const nh = String(Math.floor(total / 60)).padStart(2, '0');
    const nm = String(total % 60).padStart(2, '0');
    return `${nh}:${nm}`;
  };

  const saveSettings = async () => {
    setBusy(true);
    try {
      await callRpc('update_shop_settings', {
        p_device_id: deviceId,
        p_open_time: sOpenTime,
        p_close_time: sCloseTime,
        p_manual_status: sManual,
        p_first_order_discount_on: sDiscOn,
        p_first_order_discount_pct: Number(sDiscPct || 0),
        p_invite_reward_type: sInvType,
        p_invite_reward_pct: Number(sInvPct || 0),
        p_stamp_goal: Math.max(Number(sStampGoal || 6), 1),
        p_default_delivery_fee: Math.max(Number(sDeliveryFee || 0), 0),
      });
      await loadAll();
      notify('تم حفظ إعدادات المحل والدوام — ظهرت فوراً عند الزبائن!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const openMenuEditor = (item?: MenuItem) => {
    setEditItem(item ?? {});
    setMName(item?.name ?? '');
    setMCategory(item?.category ?? 'عصائر طبيعية');
    setMIngredients(item?.ingredients ?? '');
    setMImage(item?.image_url ?? '');
    setMCalories(item?.calories != null ? String(item.calories) : '');
    setMProtein(item?.protein != null ? String(item.protein) : '');
    setMMoods(item?.mood_tags ?? []);
    setMSizes(
      item?.sizes?.length
        ? item.sizes.map((s) => ({ label: s.label, price: String(s.price) }))
        : [
            { label: 'وسط', price: '25000' },
            { label: 'كبير', price: '35000' },
          ],
    );
  };

  const saveMenuItem = async () => {
    const cleanSizes = mSizes
      .filter((s) => s.label.trim() && Number(s.price) >= 0)
      .map((s) => ({ label: s.label.trim(), price: Number(s.price) }));
    if (!mName.trim() || !cleanSizes.length) {
      notify('اكتب اسم الصنف وسعر واحد على الأقل.', 'err');
      return;
    }
    setBusy(true);
    try {
      await callRpc('upsert_menu_item', {
        p_device_id: deviceId,
        p_id: editItem?.id ?? null,
        p_category: mCategory,
        p_name: mName.trim(),
        p_ingredients: mIngredients.trim() || null,
        p_image_url: mImage.trim() || null,
        p_sizes: cleanSizes,
        p_calories: mCalories ? Number(mCalories) : null,
        p_protein: mProtein ? Number(mProtein) : null,
        p_out_of_stock: editItem?.out_of_stock ?? false,
        p_mood_tags: mMoods,
      });
      setEditItem(null);
      await loadAll();
      notify('تم حفظ الصنف بنجاح — ظهر فوراً بالمنيو!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleStock = async (item: MenuItem) => {
    setBusy(true);
    try {
      await callRpc('toggle_menu_item_stock_staff', {
        p_device_id: deviceId,
        p_item_id: item.id,
        p_out_of_stock: !item.out_of_stock,
      });
      await loadAll();
      notify(item.out_of_stock ? `رجّعنا «${item.name}» متوفر للطلب` : `تم إخفاء «${item.name}» مؤقتاً (خلص اليوم)`);
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeMenuItem = async (item: MenuItem) => {
    if (!window.confirm(`هل أنت متأكد من حذف «${item.name}» نهائياً؟`)) return;
    setBusy(true);
    try {
      await callRpc('delete_menu_item', { p_device_id: deviceId, p_id: item.id });
      await loadAll();
      notify(`تم حذف «${item.name}»`);
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const openOfferEditor = (offer?: OfferItem) => {
    setEditOffer(offer ?? {});
    setOType(offer?.type ?? 'offer');
    setOTitle(offer?.title ?? '');
    setODesc(offer?.description ?? '');
    setOOldPrice(offer?.old_price != null ? String(offer.old_price) : '');
    setOPrice(offer?.price != null ? String(offer.price) : '');
    setOImage(offer?.image_url ?? '');
    setOActive(offer?.active ?? true);
  };

  const saveOffer = async () => {
    if (!oTitle.trim() || !oPrice) {
      notify('اكتب اسم العرض والسعر الجديد.', 'err');
      return;
    }
    setBusy(true);
    try {
      await callRpc('upsert_offer_package', {
        p_device_id: deviceId,
        p_id: editOffer?.id ?? null,
        p_type: oType,
        p_title: oTitle.trim(),
        p_description: oDesc.trim() || null,
        p_image_url: oImage.trim() || null,
        p_old_price: oOldPrice ? Number(oOldPrice) : null,
        p_price: Number(oPrice),
        p_active: oActive,
      });
      setEditOffer(null);
      await loadAll();
      notify('تم حفظ العرض بنجاح!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeOffer = async (offer: OfferItem) => {
    if (!window.confirm(`هل أنت متأكد من حذف عرض «${offer.title}»؟`)) return;
    setBusy(true);
    try {
      await callRpc('delete_offer_package', { p_device_id: deviceId, p_id: offer.id });
      await loadAll();
      notify('تم حذف العرض');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveExtra = async () => {
    if (!eName.trim() || !ePrice) {
      notify('اكتب اسم الإضافة والسعر.', 'err');
      return;
    }
    setBusy(true);
    try {
      await callRpc('upsert_extra', {
        p_device_id: deviceId,
        p_id: editExtra?.id ?? null,
        p_name: eName.trim(),
        p_price: Number(ePrice),
        p_available: eAvail,
      });
      setEditExtra(null);
      await loadAll();
      notify('تم حفظ الإضافة بنجاح!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeExtra = async (ex: ExtraItem) => {
    if (!window.confirm(`هل أنت متأكد من حذف إضافة «${ex.name}»؟`)) return;
    setBusy(true);
    try {
      await callRpc('delete_extra', { p_device_id: deviceId, p_id: ex.id });
      await loadAll();
      notify('تم حذف الإضافة');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const saveContact = async () => {
    if (!cLabel.trim() || !cPhone.trim()) {
      notify('اكتب وصف الرقم ورقم الهاتف.', 'err');
      return;
    }
    setBusy(true);
    try {
      await callRpc('upsert_contact', {
        p_device_id: deviceId,
        p_id: editContact?.id ?? null,
        p_label: cLabel.trim(),
        p_phone: cPhone.trim(),
        p_order_index: editContact?.order_index ?? (bundle?.contacts.length ?? 0) + 1,
      });
      setEditContact(null);
      await loadAll();
      notify('تم حفظ رقم التواصل!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeContact = async (c: ContactItem) => {
    if (!window.confirm(`هل أنت متأكد من حذف رقم «${c.label}»؟`)) return;
    setBusy(true);
    try {
      await callRpc('delete_contact', { p_device_id: deviceId, p_id: c.id });
      await loadAll();
      notify('تم حذف رقم التواصل');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleOrderAction = async (
    orderId: number,
    status: 'driver' | 'completed' | 'cancelled',
    driverId?: string,
    paidOverride?: number,
  ) => {
    if (status === 'cancelled' && !window.confirm(`هل أنت متأكد من إلغاء الطلب #${orderId}؟`)) {
      return;
    }
    setBusy(true);
    try {
      await callRpc('update_order_status', {
        p_device_id: deviceId,
        p_order_id: orderId,
        p_new_status: status,
        p_driver_id: driverId || null,
        p_paid: paidOverride !== undefined ? paidOverride : null,
      });
      await loadOrders();
      await loadAll();
      notify(
        status === 'driver'
          ? `تم إرسال الطلب #${orderId} مع شب التوصيل`
          : status === 'completed'
            ? `تم تسليم الطلب #${orderId} وترحيله للجرد تلقائياً`
            : `تم إلغاء الطلب #${orderId}`,
      );
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const submitDebtPayment = async () => {
    if (!payDebt || !payAmount || Number(payAmount) <= 0) {
      notify('اكتب مبلغ الدفعة.', 'err');
      return;
    }
    setBusy(true);
    try {
      await callRpc('record_debt_payment', {
        p_device_id: deviceId,
        p_debt_id: payDebt.id,
        p_amount: Number(payAmount),
        p_note: payNote.trim() || 'دفعة نقدية من الدين',
      });
      setPayDebt(null);
      setPayAmount('');
      setPayNote('');
      await loadDebts();
      await loadAll();
      notify('تم تسجيل الدفعة وإضافتها للكاش بالدرج فقط!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const submitRenameDebt = async () => {
    if (!renameDebt || !newDebtName.trim()) return;
    setBusy(true);
    try {
      await callRpc('update_debt_customer_name', {
        p_device_id: deviceId,
        p_debt_id: renameDebt.id,
        p_new_name: newDebtName.trim(),
      });
      setRenameDebt(null);
      await loadDebts();
      notify('تم تعديل الاسم بنجاح!');
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleBlock = async (u: CustomerUser) => {
    setBusy(true);
    try {
      await callRpc('set_customer_blocked', {
        p_device_id: deviceId,
        p_customer_id: u.id,
        p_is_blocked: !u.is_blocked,
      });
      await loadAll();
      notify(u.is_blocked ? `تم فك الحظر عن «${u.name}»` : `تم حظر «${u.name}»`);
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const redeemStampReward = async (u: CustomerUser) => {
    const goal = bundle?.shopStatus.stampGoal ?? 6;
    if (!window.confirm(`صرف مكافأة الأختام للزبون «${u.name}» وخصم ${goal} أختام؟`)) return;
    setBusy(true);
    try {
      await callRpc('redeem_customer_stamp_reward', {
        p_device_id: deviceId,
        p_customer_id: u.id,
        p_note: 'صرف مكافأة بطاقة الولاء',
      });
      await loadAll();
      notify(`تم صرف مكافأة الأختام للزبون «${u.name}»!`);
    } catch (err) {
      notify(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const drivers = (bundle?.devices ?? []).filter((d) => d.role === 'driver');
  const openOrdersCount = orders.filter((o) => o.status === 'prep' || o.status === 'driver').length;
  const prepOrdersCount = orders.filter((o) => o.status === 'prep').length;

  return (
    <div className="min-h-screen bg-[#fafbf7] text-[#182218] pb-14">
      {/* Big Clear Banner Toast */}
      {banner && (
        <div
          className={`fixed top-4 left-4 right-4 max-w-lg mx-auto z-[100] px-5 py-4 rounded-2xl text-base font-extrabold shadow-2xl flex items-center justify-between gap-3 ${
            banner.kind === 'ok'
              ? 'bg-[#173a1f] text-[#d5ff9d] border-2 border-[#6ec425]'
              : 'bg-[#9b1c3f] text-white border-2 border-[#f693b0]'
          }`}
        >
          <span>{banner.text}</span>
          <button onClick={() => setBanner(null)} className="shrink-0 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Simple Large Top Header */}
      <header className="sticky top-0 z-30 bg-white border-b-2 border-[#e2e8d9]">
        <div className="max-w-5xl mx-auto px-3 sm:px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={goBackSection}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#f1f4ea] border-2 border-[#e2e8d9] hover:border-[#6ec425] text-[#173a1f] font-extrabold text-xs cursor-pointer"
              aria-label="رجوع"
              title="رجوع"
            >
              <ChevronRight className="w-4 h-4" />
              <span className="hidden sm:inline">رجوع</span>
            </button>
            <div className="w-10 h-10 sm:w-11 sm:h-11 shrink-0 rounded-2xl bg-[#6ec425] flex items-center justify-center shadow-[0_3px_0_#4a8d11]">
              <Store className="w-5 h-5 sm:w-6 sm:h-6 text-[#112613]" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-xl font-black text-[#173a1f] whitespace-nowrap">
                لوحة المعلم<span className="hidden sm:inline"> — نكتار</span>
              </h1>
              <div className="text-[11px] sm:text-xs font-bold text-[#5b695c] whitespace-nowrap">
                {bundle?.shopStatus.isOpen ? 'المحل الآن: مفتوح' : 'المحل الآن: مغلق'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {notifPerm !== 'unsupported' && (
              notifPerm === 'granted' ? (
                <span
                  className="inline-flex items-center gap-1 px-2.5 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#2c6610] font-extrabold text-xs whitespace-nowrap"
                  title="إشعارات الطلبات مفعّلة"
                >
                  <BellRing className="w-4 h-4" />
                  <span className="hidden md:inline">الإشعارات شغّالة</span>
                </span>
              ) : (
                <button
                  onClick={() => void handleEnableNotif()}
                  className="inline-flex items-center gap-1 px-2.5 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-[#fff8d6] border-2 border-[#f0c419] text-[#7c3f1c] font-extrabold text-xs whitespace-nowrap cursor-pointer"
                  title="تفعيل إشعارات الطلبات"
                >
                  <Bell className="w-4 h-4" />
                  <span className="hidden md:inline">تفعيل الإشعارات</span>
                </button>
              )
            )}
            {section !== 'home' && (
              <button
                onClick={() => openSection('home')}
                className="px-3 sm:px-4 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] font-extrabold text-xs sm:text-sm cursor-pointer whitespace-nowrap"
              >
                الرئيسية
              </button>
            )}
            <Link
              to="/"
              className="inline-flex items-center gap-1 px-3 sm:px-4 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-[#173a1f] text-white font-extrabold text-xs sm:text-sm whitespace-nowrap"
            >
              <ArrowRight className="w-4 h-4" />
              <span className="hidden sm:inline">شاهد الموقع</span>
              <span className="sm:hidden">الموقع</span>
            </Link>
            <button
              onClick={() => void signOut()}
              className="inline-flex items-center gap-1 px-2.5 sm:px-3.5 py-2 sm:py-2.5 rounded-xl sm:rounded-2xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-xs sm:text-sm whitespace-nowrap cursor-pointer"
              title="تسجيل خروج"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">خروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 pt-6 space-y-6">
        {/* Friendly setup notice if SQL 009 hasn't been executed yet */}
        {needsSqlMigration && (
          <div className="rounded-3xl bg-[#fff8d6] border-2 border-[#f0c419] p-6 space-y-3">
            <div className="flex items-center gap-2 text-lg font-black text-[#7c3f1c]">
              <ShieldAlert className="w-6 h-6 shrink-0" />
              خطوة وحدة سريعة لتفعيل التعديل الكامل
            </div>
            <p className="text-base text-[#173a1f] font-semibold">
              شغّل ملف <code dir="ltr" className="bg-white px-2 py-0.5 rounded font-mono text-sm">sql/009_phase7_owner_cms.sql</code> داخل <strong>Supabase SQL Editor</strong> لمرّة واحدة، وبعدها اضغط زر «إعادة المحاولة» بالأسفل.
            </p>
            <button
              onClick={() => void loadAll()}
              className="pop-btn-green px-6 py-3 rounded-2xl font-display font-extrabold text-base inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-5 h-5" />
              إعادة المحاولة
            </button>
          </div>
        )}

        {loading && !bundle && !needsSqlMigration && (
          <div className="text-center py-16 text-lg font-extrabold text-[#5b695c]">
            جاري فتح لوحة المعلم…
          </div>
        )}

        {/* HOME: GIANT COLORFUL EASY TILES (perfect for simple/older owner!) */}
        {bundle && section === 'home' && (
          <div className="space-y-6">
            {/* Giant One-Tap Open / Close Quick Switch */}
            <div className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-5 pop-shadow flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-center sm:text-right">
                <div className="text-sm font-bold text-[#5b695c]">حالة المحل للزبائن الآن</div>
                <div className="text-2xl sm:text-3xl font-black text-[#173a1f] mt-0.5">
                  {bundle.shopStatus.isOpen ? '🟢 مفتوح ويستقبل طلبات' : '🔴 مغلق حالياً'}
                </div>
                <div className="text-sm font-bold text-[#5b695c] mt-1">
                  الدوام: من {sOpenTime} إلى {sCloseTime}
                </div>
              </div>
              <div className="flex gap-2.5 flex-wrap justify-center">
                <button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await callRpc('update_shop_settings', { p_device_id: deviceId, p_manual_status: 'open' });
                      setSManual('open');
                      await loadAll();
                      notify('المحل الآن مفتوح أمام كل الزبائن!');
                    } catch (err) {
                      notify(translateError(err), 'err');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="pop-btn-green px-6 py-4 rounded-2xl font-display font-black text-base cursor-pointer disabled:opacity-55"
                >
                  افتح المحل الآن
                </button>
                <button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await callRpc('update_shop_settings', { p_device_id: deviceId, p_manual_status: 'closed' });
                      setSManual('closed');
                      await loadAll();
                      notify('تم إغلاق المحل مؤقتاً');
                    } catch (err) {
                      notify(translateError(err), 'err');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="px-6 py-4 rounded-2xl bg-[#ec2a6e] text-white font-display font-black text-base shadow-[0_4px_0_#a8164b] cursor-pointer disabled:opacity-55"
                >
                  أغلق المحل
                </button>
              </div>
            </div>

            {/* Giant Touch-Friendly Section Cards (Live Orders First!) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {[
                {
                  id: 'orders' as const,
                  title: 'الطلبات المباشرة',
                  desc:
                    openOrdersCount > 0
                      ? `${prepOrdersCount} قيد التحضير • ${openOrdersCount} طلب مفتوح الآن`
                      : 'لا توجد طلبات مفتوحة حالياً — اضغط للعرض',
                  bg: openOrdersCount > 0 ? 'bg-[#fff0dc] border-[#ff6b00]' : 'bg-white border-[#e2e8d9]',
                  iconBg: 'bg-[#ff6b00] text-white',
                  icon: ClipboardList,
                  badge: openOrdersCount,
                },
                {
                  id: 'shop' as const,
                  title: 'أوقات الدوام والخصومات',
                  desc: `من ${sOpenTime} إلى ${sCloseTime} • خصم أول طلب ${sDiscPct}%`,
                  bg: 'bg-[#fff0dc] border-[#ff9d4d]',
                  iconBg: 'bg-[#ff6b00] text-white',
                  icon: Clock,
                  badge: 0,
                },
                {
                  id: 'menu' as const,
                  title: 'أصناف المنيو والأسعار',
                  desc: `${bundle.menu.length} أصناف — أضف أو عدّل أو أخفِ صنف`,
                  bg: 'bg-[#eaf7da] border-[#7ec937]',
                  iconBg: 'bg-[#6ec425] text-[#112613]',
                  icon: CupSoda,
                  badge: 0,
                },
                {
                  id: 'offers' as const,
                  title: 'العروض والباقات',
                  desc: `${bundle.offers.length} عروض — عدّل السعر أو أضف عرضاً جديداً`,
                  bg: 'bg-[#fff8d6] border-[#f0c419]',
                  iconBg: 'bg-[#ffd000] text-[#173a1f]',
                  icon: Gift,
                  badge: 0,
                },
                {
                  id: 'extras' as const,
                  title: 'الإضافات المدفوعة',
                  desc: `${bundle.extras.length} إضافات (قشطة، مكسرات، عسل…)`,
                  bg: 'bg-[#fdebf2] border-[#f472a1]',
                  iconBg: 'bg-[#ec2a6e] text-white',
                  icon: PlusCircle,
                  badge: 0,
                },
                {
                  id: 'contacts' as const,
                  title: 'أرقام التواصل بالموقع',
                  desc: `${bundle.contacts.length} أرقام هاتف ظاهرة للزبائن`,
                  bg: 'bg-[#e8f4ff] border-[#7ab8f5]',
                  iconBg: 'bg-[#173a1f] text-white',
                  icon: Phone,
                  badge: 0,
                },
                {
                  id: 'debts' as const,
                  title: 'دفتر الديون',
                  desc: 'عدّل الأسماء وسجّل الدفعات المستلمة',
                  bg: 'bg-white border-[#e2e8d9]',
                  iconBg: 'bg-[#ec2a6e] text-white',
                  icon: BookOpen,
                  badge: 0,
                },
                {
                  id: 'report' as const,
                  title: 'الجرد اليومي',
                  desc: `مبيعات اليوم: ${formatMoney(bundle.todayReport.total_sales)}`,
                  bg: 'bg-[#eef7e4] border-[#6ec425]',
                  iconBg: 'bg-[#173a1f] text-[#ffd000]',
                  icon: BarChart3,
                  badge: 0,
                },
                {
                  id: 'people' as const,
                  title: 'الزبائن والموظفين',
                  desc: `${bundle.customers.length} زبون • حظر أو إدارة الصلاحيات`,
                  bg: 'bg-white border-[#e2e8d9]',
                  iconBg: 'bg-[#5b695c] text-white',
                  icon: Users,
                  badge: 0,
                },
              ].map((tile) => {
                const Icon = tile.icon;
                return (
                  <button
                    key={tile.id}
                    onClick={() => openSection(tile.id)}
                    className={`relative text-right rounded-3xl border-2 ${tile.bg} p-5 pop-shadow transition hover:-translate-y-1 cursor-pointer flex items-start gap-4`}
                  >
                    {tile.badge > 0 && (
                      <span className="absolute top-3 left-3 min-w-7 h-7 px-2 rounded-full bg-[#ec2a6e] text-white text-xs font-black inline-flex items-center justify-center shadow-md animate-pulse">
                        {tile.badge}
                      </span>
                    )}
                    <span className={`w-14 h-14 shrink-0 rounded-2xl flex items-center justify-center ${tile.iconBg}`}>
                      <Icon className="w-7 h-7" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-display font-black text-lg text-[#173a1f]">{tile.title}</div>
                      <div className="text-sm text-[#4a574b] font-semibold mt-1">{tile.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 1. SHOP HOURS & DISCOUNTS */}
        {bundle && section === 'shop' && (
          <section className="max-w-2xl mx-auto rounded-3xl bg-white border-2 border-[#e2e8d9] p-6 space-y-6 pop-shadow">
            <h2 className="text-2xl font-black text-[#173a1f]">أوقات الدوام والخصومات</h2>

            {/* Manual Status Big Buttons */}
            <div className="space-y-2">
              <div className="text-base font-extrabold text-[#173a1f]">طريقة فتح المحل:</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {[
                  { id: 'auto' as const, label: 'تلقائي حسب الساعة' },
                  { id: 'open' as const, label: 'مفتوح دائماً' },
                  { id: 'closed' as const, label: 'مغلق مؤقتاً' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setSManual(opt.id)}
                    className={`py-4 px-3 rounded-2xl border-2 font-extrabold text-base cursor-pointer ${
                      sManual === opt.id
                        ? 'bg-[#6ec425] border-[#4a8d11] text-[#112613]'
                        : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Easy Open / Close Time Pickers with +/- 30 min buttons! */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                { label: 'ساعة الفتح الصباحية', val: sOpenTime, set: setSOpenTime },
                { label: 'ساعة الإغلاق', val: sCloseTime, set: setSCloseTime },
              ].map((t) => (
                <div key={t.label} className="rounded-2xl bg-[#fafbf7] border-2 border-[#e2e8d9] p-4 space-y-3">
                  <div className="text-base font-extrabold text-[#173a1f]">{t.label}</div>
                  <input
                    type="time"
                    value={t.val}
                    onChange={(e) => t.set(e.target.value)}
                    className="w-full text-center text-2xl font-black bg-white border-2 border-[#e2e8d9] rounded-xl py-2.5"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => t.set(shiftTime(t.val, -30))}
                      className="py-2.5 rounded-xl bg-white border-2 border-[#e2e8d9] font-extrabold text-sm cursor-pointer hover:border-[#ff6b00]"
                    >
                      − نصف ساعة
                    </button>
                    <button
                      onClick={() => t.set(shiftTime(t.val, 30))}
                      className="py-2.5 rounded-xl bg-white border-2 border-[#e2e8d9] font-extrabold text-sm cursor-pointer hover:border-[#6ec425]"
                    >
                      + نصف ساعة
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* First Order Discount */}
            <div className="rounded-2xl bg-[#fff8d6] border-2 border-[#f0c419] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-base font-black text-[#173a1f]">خصم أول طلبية للزبون الجديد</span>
                <button
                  onClick={() => setSDiscOn((v) => !v)}
                  className={`px-5 py-2 rounded-full font-extrabold text-sm cursor-pointer ${
                    sDiscOn ? 'bg-[#6ec425] text-[#112613]' : 'bg-white border-2 border-[#d4dcc8] text-[#5b695c]'
                  }`}
                >
                  {sDiscOn ? 'شغّال ✓' : 'موقوف'}
                </button>
              </div>
              {sDiscOn && (
                <div>
                  <label className="text-sm font-bold text-[#4a574b]">نسبة الخصم (% على الأصناف فقط):</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={sDiscPct}
                    onChange={(e) => setSDiscPct(e.target.value)}
                    className="mt-1 w-full bg-white border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-xl font-black"
                  />
                </div>
              )}
            </div>

            {/* Stamp Goal & Invite Reward */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-2xl bg-[#fafbf7] border-2 border-[#e2e8d9] p-4">
                <label className="text-base font-extrabold text-[#173a1f] block mb-2">
                  أجرة التوصيل الافتراضية (ل.س)
                </label>
                <input
                  type="number"
                  min="0"
                  value={sDeliveryFee}
                  onChange={(e) => setSDeliveryFee(e.target.value)}
                  className="w-full bg-white border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-xl font-black text-center"
                />
              </div>
              <div className="rounded-2xl bg-[#fafbf7] border-2 border-[#e2e8d9] p-4">
                <label className="text-base font-extrabold text-[#173a1f] block mb-2">
                  عدد الأختام للهدية المجانية
                </label>
                <input
                  type="number"
                  min="1"
                  value={sStampGoal}
                  onChange={(e) => setSStampGoal(e.target.value)}
                  className="w-full bg-white border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-xl font-black text-center"
                />
              </div>
              <div className="rounded-2xl bg-[#fafbf7] border-2 border-[#e2e8d9] p-4 space-y-2">
                <div className="text-base font-extrabold text-[#173a1f]">مكافأة دعوة صديق</div>
                <select
                  value={sInvType}
                  onChange={(e) => setSInvType(e.target.value as 'percentage' | 'free_delivery')}
                  className="w-full bg-white border-2 border-[#e2e8d9] rounded-xl px-3 py-3 text-base font-bold"
                >
                  <option value="free_delivery">توصيل مجاني لأول طلب</option>
                  <option value="percentage">نسبة خصم على الأصناف</option>
                </select>
                {sInvType === 'percentage' && (
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={sInvPct}
                    onChange={(e) => setSInvPct(e.target.value)}
                    placeholder="نسبة الخصم %"
                    className="w-full bg-white border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-lg font-black"
                  />
                )}
              </div>
            </div>

            <button
              disabled={busy}
              onClick={() => void saveSettings()}
              className="w-full pop-btn-green py-4 rounded-2xl font-display font-black text-lg cursor-pointer"
            >
              {busy ? 'جاري الحفظ…' : 'حفظ كل التعديلات الآن ✓'}
            </button>
          </section>
        )}

        {/* 2. MENU ITEMS CMS */}
        {bundle && section === 'menu' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-black text-[#173a1f]">أصناف المنيو والأسعار</h2>
              <button
                onClick={() => openMenuEditor()}
                className="pop-btn-orange px-6 py-3.5 rounded-2xl font-display font-black text-base inline-flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-5 h-5" />
                أضف صنف جديد
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {bundle.menu.map((item) => (
                <div
                  key={item.id}
                  className={`rounded-3xl bg-white border-2 border-[#e2e8d9] p-4 pop-shadow flex flex-col gap-3 ${
                    item.out_of_stock ? 'opacity-70' : ''
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <img
                      src={getMenuImage(item)}
                      alt={item.name}
                      className="w-20 h-20 rounded-2xl bg-[#f1f4ea] object-contain p-1 shrink-0 mix-blend-multiply"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-extrabold text-[#4f9612]">{item.category}</div>
                      <div className="text-lg font-black text-[#173a1f] leading-snug">{item.name}</div>
                      <div className="text-sm font-bold text-[#d95400] mt-0.5">
                        {(item.sizes ?? []).map((s) => `${s.label}: ${formatMoney(s.price)}`).join(' • ')}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <button
                      onClick={() => void toggleStock(item)}
                      className={`py-3 rounded-xl font-extrabold text-sm cursor-pointer ${
                        item.out_of_stock
                          ? 'bg-[#6ec425] text-[#112613]'
                          : 'bg-[#fff0dc] text-[#9a4b00] border border-[#ff9d4d]'
                      }`}
                    >
                      {item.out_of_stock ? 'رجّعه متوفر' : 'خلص اليوم'}
                    </button>
                    <button
                      onClick={() => openMenuEditor(item)}
                      className="py-3 rounded-xl bg-[#eef7e4] text-[#173a1f] font-extrabold text-sm inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Pencil className="w-4 h-4" />
                      تعديل
                    </button>
                    <button
                      onClick={() => void removeMenuItem(item)}
                      className="py-3 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 3. OFFERS & PACKAGES */}
        {bundle && section === 'offers' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-black text-[#173a1f]">العروض والباقات</h2>
              <button
                onClick={() => openOfferEditor()}
                className="pop-btn-orange px-6 py-3.5 rounded-2xl font-display font-black text-base inline-flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-5 h-5" />
                أضف عرض جديد
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {bundle.offers.map((o) => (
                <div key={o.id} className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-4 space-y-3 pop-shadow">
                  <img
                    src={getOfferImage(o)}
                    alt={o.title}
                    className="w-full h-40 object-cover rounded-2xl bg-[#fff8d6]"
                  />
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[#ec2a6e]">
                        {o.type === 'offer' ? 'عرض خاص' : 'باقة عائلية'}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${
                          o.active ? 'bg-[#eef7e4] text-[#2c6610]' : 'bg-[#ffe6ed] text-[#9b1c3f]'
                        }`}
                      >
                        {o.active ? 'ظاهر للزبائن' : 'مخفي'}
                      </span>
                    </div>
                    <h3 className="text-lg font-black text-[#173a1f] mt-1">{o.title}</h3>
                    <div className="text-base font-black text-[#d95400] mt-1">
                      {formatMoney(o.price)}{' '}
                      {o.old_price && (
                        <span className="text-sm line-through text-[#8c998d] mr-2">{formatMoney(o.old_price)}</span>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => openOfferEditor(o)}
                      className="py-3 rounded-xl bg-[#eef7e4] text-[#173a1f] font-extrabold text-sm cursor-pointer"
                    >
                      تعديل
                    </button>
                    <button
                      onClick={() => void removeOffer(o)}
                      className="py-3 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm cursor-pointer"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 4. EXTRAS */}
        {bundle && section === 'extras' && (
          <section className="max-w-2xl mx-auto space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-black text-[#173a1f]">الإضافات المدفوعة</h2>
              <button
                onClick={() => {
                  setEditExtra({});
                  setEName('');
                  setEPrice('');
                  setEAvail(true);
                }}
                className="pop-btn-orange px-5 py-3 rounded-2xl font-display font-black text-base inline-flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-5 h-5" />
                إضافة جديدة
              </button>
            </div>
            <div className="space-y-3">
              {bundle.extras.map((ex) => (
                <div
                  key={ex.id}
                  className="rounded-2xl bg-white border-2 border-[#e2e8d9] p-4 flex flex-wrap items-center justify-between gap-3 pop-shadow"
                >
                  <div>
                    <div className="text-lg font-black text-[#173a1f]">{ex.name}</div>
                    <div className="text-base font-extrabold text-[#d95400]">
                      {formatMoney(ex.price)} • {ex.available ? 'متوفر' : 'موقوف'}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        setEditExtra(ex);
                        setEName(ex.name);
                        setEPrice(String(ex.price));
                        setEAvail(ex.available);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-[#eef7e4] font-extrabold text-sm cursor-pointer"
                    >
                      تعديل
                    </button>
                    <button
                      onClick={() => void removeExtra(ex)}
                      className="px-4 py-2.5 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm cursor-pointer"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 5. CONTACTS */}
        {bundle && section === 'contacts' && (
          <section className="max-w-2xl mx-auto space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-black text-[#173a1f]">أرقام التواصل بالموقع</h2>
              <button
                onClick={() => {
                  setEditContact({});
                  setCLabel('');
                  setCPhone('');
                }}
                className="pop-btn-orange px-5 py-3 rounded-2xl font-display font-black text-base inline-flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-5 h-5" />
                أضف رقم جديد
              </button>
            </div>
            <div className="space-y-3">
              {bundle.contacts.map((c) => (
                <div
                  key={c.id}
                  className="rounded-2xl bg-white border-2 border-[#e2e8d9] p-4 flex flex-wrap items-center justify-between gap-3 pop-shadow"
                >
                  <div>
                    <div className="text-lg font-black text-[#173a1f]">{c.label}</div>
                    <div dir="ltr" className="text-base font-mono font-extrabold text-[#4f9612] text-right">
                      {c.phone}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        setEditContact(c);
                        setCLabel(c.label);
                        setCPhone(c.phone);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-[#eef7e4] font-extrabold text-sm cursor-pointer"
                    >
                      تعديل
                    </button>
                    <button
                      onClick={() => void removeContact(c)}
                      className="px-4 py-2.5 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm cursor-pointer"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 6. LIVE ORDERS */}
        {bundle && section === 'orders' && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-black text-[#173a1f]">الطلبات المباشرة</h2>
              <button
                onClick={() => void loadOrders()}
                className="px-4 py-2.5 rounded-xl bg-white border-2 border-[#e2e8d9] font-extrabold text-sm inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                تحديث
              </button>
            </div>
            <div className="space-y-3">
              {orders.map((o) => (
                <div key={o.id} className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-5 space-y-3 pop-shadow">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xl font-black text-[#173a1f]">
                          طلب #{o.id} — {o.customer_name}
                        </span>
                        {o.source && (
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${
                              o.source === 'app'
                                ? 'bg-[#eef7e4] text-[#2c6610] border border-[#6ec425]'
                                : 'bg-[#f1f4ea] text-[#4a574b] border border-[#d4dcc8]'
                            }`}
                          >
                            {o.source === 'app' ? 'طلب تطبيق' : 'كاشير'}
                          </span>
                        )}
                      </div>
                      {o.created_at && (
                        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#5b695c]">
                          <Clock className="w-3.5 h-3.5 text-[#ff6b00]" />
                          <span>{formatOrderTime(o.created_at)}</span>
                        </div>
                      )}
                      {o.phone && (
                        <a
                          href={`tel:${o.phone.replace(/[^0-9+]/g, '')}`}
                          className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[#4f9612]"
                        >
                          <Phone className="w-4 h-4" />
                          <span dir="ltr" className="font-mono">{o.phone}</span>
                        </a>
                      )}
                    </div>
                    <span
                      className={`px-3 py-1 rounded-full text-sm font-extrabold border-2 ${ORDER_STATUS_META[o.status].bg} ${ORDER_STATUS_META[o.status].color}`}
                    >
                      {ORDER_STATUS_META[o.status].label}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-[#4a574b]">
                    {o.type === 'delivery' ? `توصيل: ${o.area ?? ''} ${o.address_detail ?? ''}` : 'استلام من المحل'} • الإجمالي:{' '}
                    <span className="text-[#d95400]">{formatMoney(o.total)}</span> • المدفوع: {formatMoney(o.paid)}
                  </div>
                  <OrderItemsList items={o.items} />
                  {o.status !== 'completed' && o.status !== 'cancelled' && (
                    <div className="flex flex-wrap gap-2">
                      {drivers.map((d) => (
                        <button
                          key={d.device_id}
                          disabled={busy}
                          onClick={() => void handleOrderAction(o.id, 'driver', d.device_id)}
                          className="px-4 py-2.5 rounded-xl bg-[#e3f4ff] border-2 border-[#7cc6fa] text-[#0c568c] font-extrabold text-sm cursor-pointer"
                        >
                          أرسله مع {d.label || d.device_id}
                        </button>
                      ))}
                      <button
                        disabled={busy}
                        onClick={() => void handleOrderAction(o.id, 'completed', undefined, Number(o.total))}
                        className="pop-btn-green px-4 py-2.5 rounded-xl font-extrabold text-sm cursor-pointer"
                      >
                        تم التسليم (مقبوض كاش) ✓
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => void handleOrderAction(o.id, 'completed', undefined, Number(o.paid))}
                        className="px-4 py-2.5 rounded-xl bg-[#fff8d6] border-2 border-[#f0c419] text-[#7c3f1c] font-extrabold text-sm cursor-pointer"
                      >
                        تسليم بالدين
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => void handleOrderAction(o.id, 'cancelled')}
                        className="px-4 py-2.5 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm cursor-pointer"
                      >
                        إلغاء الطلب
                      </button>
                    </div>
                  )}
                </div>
              ))}
              {orders.length === 0 && (
                <div className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-8 text-center font-bold text-[#5b695c]">
                  لا توجد طلبات حتى الآن.
                </div>
              )}
            </div>
          </section>
        )}

        {/* 7. DEBTS */}
        {bundle && section === 'debts' && (
          <section className="max-w-2xl mx-auto space-y-4">
            <h2 className="text-2xl font-black text-[#173a1f]">دفتر الديون الإلكتروني</h2>
            <div className="space-y-3">
              {debts.map((d) => (
                <div key={d.id} className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-5 space-y-3 pop-shadow">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xl font-black text-[#173a1f]">{d.customer_name}</div>
                      {d.phone && <div className="text-sm font-mono text-[#5b695c]">{d.phone}</div>}
                    </div>
                    <div className="text-2xl font-black text-[#ec2a6e]">{formatMoney(d.total_debt)}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {d.total_debt > 0 && (
                      <button
                        onClick={() => {
                          setPayDebt(d);
                          setPayAmount('');
                          setPayNote('');
                        }}
                        className="pop-btn-green px-5 py-3 rounded-xl font-extrabold text-sm cursor-pointer"
                      >
                        تسجيل دفعة مستلمة
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setRenameDebt(d);
                        setNewDebtName(d.customer_name);
                      }}
                      className="px-5 py-3 rounded-xl bg-[#f1f4ea] font-extrabold text-sm cursor-pointer"
                    >
                      تعديل الاسم / اللقب
                    </button>
                  </div>
                </div>
              ))}
              {debts.length === 0 && (
                <div className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-8 text-center font-bold text-[#5b695c]">
                  ما في أي ديون مسجلة حالياً.
                </div>
              )}
            </div>
          </section>
        )}

        {/* 8. DAILY REPORT */}
        {bundle && section === 'report' && report && (
          <section className="max-w-2xl mx-auto space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-black text-[#173a1f]">الجرد اليومي</h2>
              <input
                type="date"
                value={reportDate}
                onChange={(e) => {
                  setReportDate(e.target.value);
                  void loadReport(e.target.value);
                }}
                className="bg-white border-2 border-[#e2e8d9] rounded-xl px-4 py-2 font-bold text-base"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                { label: 'مجموع المبيعات الكلي', val: formatMoney(report.total_sales), bg: 'bg-[#eef7e4] border-[#6ec425]' },
                { label: 'الكاش الموجود بالدرج الآن', val: formatMoney(report.cash_in_drawer), bg: 'bg-[#fff0dc] border-[#ff9d4d]' },
                { label: 'تحصيل ديون قديمة اليوم', val: formatMoney(report.old_debt_collected), bg: 'bg-[#e8f4ff] border-[#7ab8f5]' },
                { label: 'ديون جديدة اليوم', val: formatMoney(report.new_debt_today), bg: 'bg-[#fdebf2] border-[#f472a1]' },
              ].map((k) => (
                <div key={k.label} className={`rounded-3xl border-2 ${k.bg} p-5 pop-shadow`}>
                  <div className="text-sm font-extrabold text-[#4a574b]">{k.label}</div>
                  <div className="text-3xl font-black text-[#173a1f] mt-1">{k.val}</div>
                </div>
              ))}
            </div>
            <div className="rounded-3xl bg-[#173a1f] text-white p-5 flex items-center justify-between">
              <span className="text-lg font-extrabold">عدد الطلبات المكتملة اليوم</span>
              <span className="text-3xl font-black text-[#ffd000]">{report.orders_count}</span>
            </div>
          </section>
        )}

        {/* 9. CUSTOMERS & STAFF */}
        {bundle && section === 'people' && (
          <section className="max-w-2xl mx-auto space-y-6">
            <div className="space-y-3">
              <h2 className="text-2xl font-black text-[#173a1f]">الزبائن ({bundle.customers.length})</h2>
              {bundle.customers.map((u) => (
                <div
                  key={u.id}
                  className="rounded-2xl bg-white border-2 border-[#e2e8d9] p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-lg font-black text-[#173a1f]">{u.name}</div>
                    <div className="text-sm font-bold text-[#5b695c]">
                      {u.phone} • طلبات: {u.orders_count} • أختام: {u.stamps}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {u.stamps >= (bundle?.shopStatus.stampGoal ?? 6) && (
                      <button
                        disabled={busy}
                        onClick={() => void redeemStampReward(u)}
                        className="pop-btn-orange px-4 py-2.5 rounded-xl font-extrabold text-sm cursor-pointer"
                      >
                        صرف مكافأة الأختام 🎁
                      </button>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => void toggleBlock(u)}
                      className={`px-4 py-2.5 rounded-xl font-extrabold text-sm inline-flex items-center gap-1.5 cursor-pointer ${
                        u.is_blocked ? 'bg-[#6ec425] text-[#112613]' : 'bg-[#ffe6ed] text-[#9b1c3f]'
                      }`}
                    >
                      {u.is_blocked ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                      {u.is_blocked ? 'فك الحظر' : 'حظر الزبون'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-3">
              <h2 className="text-2xl font-black text-[#173a1f]">أجهزة الموظفين ({bundle.devices.length})</h2>
              {bundle.devices.map((d) => (
                <div key={d.device_id} className="rounded-2xl bg-white border-2 border-[#e2e8d9] p-4">
                  <div className="text-lg font-black text-[#173a1f]">{d.label || d.device_id}</div>
                  <div className="text-sm font-bold text-[#4f9612]">
                    الدور: {d.role === 'owner' ? 'المعلم الرئيسي' : d.role === 'assistant' ? 'كاشير مساعد' : 'شب توصيل'} •{' '}
                    <span dir="ltr" className="font-mono text-[#5b695c]">{d.device_id}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      {/* MENU ITEM MODAL */}
      {editItem && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto bg-white rounded-t-[2rem] sm:rounded-[2rem] border-2 border-[#e2e8d9] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-black text-[#173a1f]">
                {editItem.id ? 'تعديل صنف' : 'إضافة صنف جديد'}
              </h3>
              <button onClick={() => setEditItem(null)} className="w-10 h-10 rounded-full bg-[#f1f4ea] flex items-center justify-center cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="text-sm font-extrabold text-[#173a1f]">اسم الصنف</label>
              <input
                value={mName}
                onChange={(e) => setMName(e.target.value)}
                placeholder="مثال: عصير مانجو فريش"
                className="mt-1 w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
              />
            </div>

            <div>
              <label className="text-sm font-extrabold text-[#173a1f] block mb-1.5">القسم</label>
              <div className="flex flex-wrap gap-2">
                {PRESET_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setMCategory(cat)}
                    className={`px-3.5 py-2 rounded-full text-sm font-extrabold border-2 cursor-pointer ${
                      mCategory === cat ? 'bg-[#6ec425] border-[#4a8d11] text-[#112613]' : 'bg-[#fafbf7] border-[#e2e8d9]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-sm font-extrabold text-[#173a1f]">المكوّنات</label>
              <input
                value={mIngredients}
                onChange={(e) => setMIngredients(e.target.value)}
                placeholder="مثال: مانجو طبيعي، حليب، عسل"
                className="mt-1 w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-sm font-extrabold text-[#173a1f]">الأحجام والأسعار (ل.س)</label>
                <button
                  onClick={() => setMSizes((p) => [...p, { label: '', price: '' }])}
                  className="text-sm font-extrabold text-[#4f9612] cursor-pointer"
                >
                  + أضف حجم آخر
                </button>
              </div>
              {mSizes.map((sz, i) => (
                <div key={i} className="flex gap-2">
                  <input
                    value={sz.label}
                    onChange={(e) =>
                      setMSizes((p) => p.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x)))
                    }
                    placeholder="الحجم (وسط)"
                    className="w-1/2 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base font-bold"
                  />
                  <input
                    type="number"
                    value={sz.price}
                    onChange={(e) =>
                      setMSizes((p) => p.map((x, idx) => (idx === i ? { ...x, price: e.target.value } : x)))
                    }
                    placeholder="السعر"
                    className="flex-1 min-w-0 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base font-bold"
                  />
                  {mSizes.length > 1 && (
                    <button
                      onClick={() => setMSizes((p) => p.filter((_, idx) => idx !== i))}
                      className="px-3 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-extrabold text-[#173a1f]">السعرات (اختياري)</label>
                <input
                  type="number"
                  value={mCalories}
                  onChange={(e) => setMCalories(e.target.value)}
                  className="mt-1 w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base"
                />
              </div>
              <div>
                <label className="text-sm font-extrabold text-[#173a1f]">البروتين g (اختياري)</label>
                <input
                  type="number"
                  value={mProtein}
                  onChange={(e) => setMProtein(e.target.value)}
                  className="mt-1 w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base"
                />
              </div>
            </div>

            <div>
              <label className="text-sm font-extrabold text-[#173a1f] block mb-1.5">كلمات «مزاجي اليوم؟»</label>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_MOODS.map((m) => {
                  const on = mMoods.includes(m);
                  return (
                    <button
                      key={m}
                      onClick={() => setMMoods((p) => (on ? p.filter((x) => x !== m) : [...p, m]))}
                      className={`px-3 py-1.5 rounded-full text-xs font-extrabold border-2 cursor-pointer ${
                        on ? 'bg-[#ec2a6e] text-white border-[#be1853]' : 'bg-[#fafbf7] border-[#e2e8d9]'
                      }`}
                    >
                      {on && <Check className="w-3 h-3 inline ml-1" />}
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="text-sm font-extrabold text-[#173a1f] block mb-1.5">اختر صورة جاهزة أو الصق رابط صورة</label>
              <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar">
                {STUDIO_PHOTOS.map((ph) => (
                  <button
                    key={ph.path}
                    onClick={() => setMImage(ph.path)}
                    className={`shrink-0 w-16 rounded-xl border-2 p-1 cursor-pointer ${
                      mImage === ph.path ? 'border-[#6ec425] bg-[#eef7e4]' : 'border-[#e2e8d9]'
                    }`}
                  >
                    <img src={assetUrl(ph.path)} alt={ph.label} className="w-full h-12 object-contain" />
                    <div className="text-[9px] font-bold truncate mt-0.5">{ph.label}</div>
                  </button>
                ))}
              </div>
              <input
                value={mImage}
                onChange={(e) => setMImage(e.target.value)}
                placeholder="أو الصق رابط صورة خارجي هنا (اختياري)"
                className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-sm"
              />
            </div>

            <button
              disabled={busy}
              onClick={() => void saveMenuItem()}
              className="w-full pop-btn-green py-4 rounded-2xl font-display font-black text-lg cursor-pointer"
            >
              {busy ? 'جاري الحفظ…' : 'حفظ الصنف ✓'}
            </button>
          </div>
        </div>
      )}

      {/* OFFER MODAL */}
      {editOffer && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-md bg-white rounded-t-[2rem] sm:rounded-[2rem] border-2 border-[#e2e8d9] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-black text-[#173a1f]">
                {editOffer.id ? 'تعديل عرض' : 'إضافة عرض جديد'}
              </h3>
              <button onClick={() => setEditOffer(null)} className="w-10 h-10 rounded-full bg-[#f1f4ea] flex items-center justify-center cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(['offer', 'package'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setOType(t)}
                  className={`py-2.5 rounded-xl border-2 font-extrabold cursor-pointer ${
                    oType === t ? 'bg-[#ffd000] border-[#c99f00]' : 'bg-[#fafbf7] border-[#e2e8d9]'
                  }`}
                >
                  {t === 'offer' ? 'عرض خاص' : 'باقة'}
                </button>
              ))}
            </div>
            <input
              value={oTitle}
              onChange={(e) => setOTitle(e.target.value)}
              placeholder="عنوان العرض"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
            />
            <textarea
              rows={2}
              value={oDesc}
              onChange={(e) => setODesc(e.target.value)}
              placeholder="وصف العرض"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-2.5 text-base"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                value={oOldPrice}
                onChange={(e) => setOOldPrice(e.target.value)}
                placeholder="السعر القديم"
                className="bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base"
              />
              <input
                type="number"
                value={oPrice}
                onChange={(e) => setOPrice(e.target.value)}
                placeholder="السعر الجديد *"
                className="bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2.5 text-base font-bold"
              />
            </div>
            <label className="flex items-center gap-2 text-base font-bold">
              <input type="checkbox" checked={oActive} onChange={(e) => setOActive(e.target.checked)} className="w-5 h-5" />
              ظاهر للزبائن في الموقع
            </label>
            <button
              disabled={busy}
              onClick={() => void saveOffer()}
              className="w-full pop-btn-green py-3.5 rounded-2xl font-display font-black text-lg cursor-pointer"
            >
              حفظ العرض ✓
            </button>
          </div>
        </div>
      )}

      {/* EXTRA MODAL */}
      {editExtra && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl border-2 border-[#e2e8d9] p-5 space-y-3">
            <h3 className="text-xl font-black text-[#173a1f]">{editExtra.id ? 'تعديل إضافة' : 'إضافة جديدة'}</h3>
            <input
              value={eName}
              onChange={(e) => setEName(e.target.value)}
              placeholder="اسم الإضافة (مثال: مكسرات)"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
            />
            <input
              type="number"
              value={ePrice}
              onChange={(e) => setEPrice(e.target.value)}
              placeholder="السعر (ل.س)"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
            />
            <label className="flex items-center gap-2 text-base font-bold">
              <input type="checkbox" checked={eAvail} onChange={(e) => setEAvail(e.target.checked)} className="w-5 h-5" />
              متوفرة الآن
            </label>
            <div className="flex gap-2">
              <button onClick={() => setEditExtra(null)} className="flex-1 py-3 rounded-xl bg-[#f1f4ea] font-bold cursor-pointer">
                إلغاء
              </button>
              <button disabled={busy} onClick={() => void saveExtra()} className="flex-1 pop-btn-green py-3 rounded-xl font-black cursor-pointer">
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONTACT MODAL */}
      {editContact && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl border-2 border-[#e2e8d9] p-5 space-y-3">
            <h3 className="text-xl font-black text-[#173a1f]">{editContact.id ? 'تعديل رقم' : 'إضافة رقم جديد'}</h3>
            <input
              value={cLabel}
              onChange={(e) => setCLabel(e.target.value)}
              placeholder="الوصف (مثال: واتساب المحل)"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
            />
            <input
              value={cPhone}
              onChange={(e) => setCPhone(e.target.value)}
              placeholder="رقم الهاتف"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-mono font-bold"
            />
            <div className="flex gap-2">
              <button onClick={() => setEditContact(null)} className="flex-1 py-3 rounded-xl bg-[#f1f4ea] font-bold cursor-pointer">
                إلغاء
              </button>
              <button disabled={busy} onClick={() => void saveContact()} className="flex-1 pop-btn-green py-3 rounded-xl font-black cursor-pointer">
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DEBT PAYMENT MODAL */}
      {payDebt && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl border-2 border-[#e2e8d9] p-5 space-y-3">
            <h3 className="text-xl font-black text-[#173a1f]">تسجيل دفعة — {payDebt.customer_name}</h3>
            <div className="text-sm font-bold text-[#ec2a6e]">الرصيد الحالي: {formatMoney(payDebt.total_debt)}</div>
            <input
              type="number"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              placeholder="المبلغ المستلم (ل.س)"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-lg font-black"
            />
            <input
              value={payNote}
              onChange={(e) => setPayNote(e.target.value)}
              placeholder="ملاحظة (اختياري)"
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-2.5 text-base"
            />
            <div className="flex gap-2">
              <button onClick={() => setPayDebt(null)} className="flex-1 py-3 rounded-xl bg-[#f1f4ea] font-bold cursor-pointer">
                إلغاء
              </button>
              <button disabled={busy} onClick={() => void submitDebtPayment()} className="flex-1 pop-btn-green py-3 rounded-xl font-black cursor-pointer">
                تسجيل الدفعة
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RENAME DEBT MODAL */}
      {renameDebt && (
        <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl border-2 border-[#e2e8d9] p-5 space-y-3">
            <h3 className="text-xl font-black text-[#173a1f]">تعديل الاسم أو اللقب</h3>
            <input
              value={newDebtName}
              onChange={(e) => setNewDebtName(e.target.value)}
              className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-4 py-3 text-base font-bold"
            />
            <div className="flex gap-2">
              <button onClick={() => setRenameDebt(null)} className="flex-1 py-3 rounded-xl bg-[#f1f4ea] font-bold cursor-pointer">
                إلغاء
              </button>
              <button disabled={busy} onClick={() => void submitRenameDebt()} className="flex-1 pop-btn-green py-3 rounded-xl font-black cursor-pointer">
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
