import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Plus,
  Minus,
  Trash2,
  Printer,
  ShoppingBag,
  ShieldAlert,
  CheckCircle2,
  X,
  RefreshCw,
  LogOut,
  Bell,
  BellRing,
  ClipboardList,
  Phone,
  MapPin,
  Clock,
  ChevronRight,
} from 'lucide-react';
import { callRpc, supabase, translateError } from '../lib/supabase';
import { formatMoney, formatOrderTime, ORDER_STATUS_META } from '../lib/format';
import { getCategoryTheme, getMenuImage } from '../lib/media';
import type { HomeCatalog, OrderRecord } from '../lib/types';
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
  pickup_time?: string | null;
  assigned_driver_id?: string | null;
  items?: unknown;
};

interface DriverSummary {
  device_id: string;
  label: string | null;
}

interface TicketItem {
  key: string;
  kind: 'menu' | 'offer' | 'extra';
  itemId?: number;
  offerId?: number;
  extraId?: number;
  name: string;
  size: string;
  unitPrice: number;
  qty: number;
}

interface ThermalInvoice {
  paperWidthMm: number;
  orderId: number;
  receiptText: string;
  totals: {
    subtotal: number;
    discount: number;
    deliveryFee: number;
    manualPriceOverride: { originalPrice: number; finalPrice: number; diff: number } | null;
    total: number;
    paid: number;
    remaining: number;
  };
}

export function PosCashier() {
  return (
    <StaffAuthGate portalTitle="دخول الكاشير (POS)" allowedRoles={['owner', 'assistant']}>
      {({ profile, signOut }) => <PosCashierInner staff={profile} signOut={signOut} />}
    </StaffAuthGate>
  );
}

function PosCashierInner({ staff, signOut }: { staff: StaffProfile; signOut: () => Promise<void> }) {
  const navigate = useNavigate();
  const deviceId = staff.deviceId;
  const canOverridePrice = staff.role === 'owner' || Boolean(staff.permissions?.manualPriceOverride);
  const canEditDelivery = staff.role === 'owner' || Boolean(staff.permissions?.deliveryPricing);
  const canCreateDebt = staff.role === 'owner' || Boolean(staff.permissions?.debts);

  const [activeTab, setActiveTab] = useState<'pos' | 'incoming'>('pos');
  const [catalog, setCatalog] = useState<HomeCatalog | null>(null);
  const [ticket, setTicket] = useState<TicketItem[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [type, setType] = useState<'pickup' | 'delivery'>('pickup');
  const [area, setArea] = useState('');
  const [deliveryFee, setDeliveryFee] = useState('10000');

  const [overrideOn, setOverrideOn] = useState(false);
  const [overridePrice, setOverridePrice] = useState('');

  const [payMode, setPayMode] = useState<'cash' | 'partial' | 'debt'>('cash');
  const [partialPaid, setPartialPaid] = useState('');
  const [completeNow, setCompleteNow] = useState(true);

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [invoice, setInvoice] = useState<ThermalInvoice | null>(null);
  const [lastOrder, setLastOrder] = useState<StaffOrder | null>(null);

  // Incoming app/staff orders state
  const [staffOrders, setStaffOrders] = useState<StaffOrder[]>([]);
  const [drivers, setDrivers] = useState<DriverSummary[]>([]);
  const [ordersBusyId, setOrdersBusyId] = useState<number | null>(null);
  const [ordersError, setOrdersError] = useState('');
  const [notifPerm, setNotifPerm] = useState<BrowserNotifPermission>(() => getBrowserNotificationPermission());
  const seenOrderIdsRef = useRef<Set<number> | null>(null);

  const showToast = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ kind, text });
    window.clearTimeout((window as unknown as { _post?: number })._post);
    (window as unknown as { _post?: number })._post = window.setTimeout(() => setToast(null), 4000);
  };

  const loadCatalog = useCallback(async () => {
    try {
      const data = await callRpc<HomeCatalog>('get_home_catalog');
      setCatalog(data);
      if (data.shopStatus?.defaultDeliveryFee != null) {
        setDeliveryFee(String(data.shopStatus.defaultDeliveryFee));
      }
    } catch (err) {
      showToast(translateError(err), 'err');
    }
  }, []);

  const loadStaffOrders = useCallback(async () => {
    try {
      const res = await callRpc<{ orders: StaffOrder[]; drivers?: DriverSummary[] }>('get_orders_for_staff', {
        p_device_id: deviceId,
        p_limit: 50,
      });
      const list = res.orders ?? [];
      setStaffOrders(list);
      setDrivers(res.drivers ?? []);
      setOrdersError('');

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
            hashRoute: '#/pos',
          });
          showToast(`وصل طلب تطبيق جديد #${newest.id}!`);
        }
      }
    } catch (err) {
      setOrdersError(translateError(err));
    }
  }, [deviceId]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    void syncExistingStaffPush(deviceId);
    void loadStaffOrders();
    const ch = supabase
      .channel('nectar-pos-orders-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void loadStaffOrders();
      })
      .subscribe();
    const poll = window.setInterval(() => {
      void loadStaffOrders();
    }, 15000);
    return () => {
      void supabase.removeChannel(ch);
      window.clearInterval(poll);
    };
  }, [deviceId, loadStaffOrders]);

  const handleEnableNotif = async () => {
    const res = await enableStaffNotifications(deviceId);
    setNotifPerm(res.permission);
    if (res.permission === 'granted') {
      showToast(
        res.pushSubscribed
          ? 'تم تفعيل إشعارات الخلفية الحقيقية وصوت الرنّة بنجاح!'
          : 'تم تفعيل إشعارات المتصفح وصوت الرنّة!',
      );
    } else if (res.permission === 'denied') {
      showToast('الإشعارات محظورة من المتصفح — اسمح بها من إعدادات الموقع.', 'err');
    }
  };

  const handleInAppBack = () => {
    if (activeTab !== 'pos') {
      setActiveTab('pos');
      return;
    }
    const st = window.history.state as { idx?: number } | null;
    if (typeof st?.idx === 'number' && st.idx > 0) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  const handleIncomingAction = async (
    orderId: number,
    status: 'driver' | 'completed' | 'cancelled',
    targetDriverId?: string,
    paidOverride?: number,
  ) => {
    if (status === 'cancelled' && !window.confirm(`هل أنت متأكد من إلغاء الطلب #${orderId}؟`)) {
      return;
    }
    setOrdersBusyId(orderId);
    try {
      await callRpc('update_order_status', {
        p_device_id: deviceId,
        p_order_id: orderId,
        p_new_status: status,
        p_driver_id: targetDriverId || null,
        p_paid: paidOverride !== undefined ? paidOverride : null,
      });
      await loadStaffOrders();
      showToast(
        status === 'driver'
          ? `تم إرسال الطلب #${orderId} مع شب التوصيل`
          : status === 'completed'
            ? `تم تسليم الطلب #${orderId} وترحيله للجرد بنجاح`
            : `تم إلغاء الطلب #${orderId}`,
      );
    } catch (err) {
      showToast(translateError(err), 'err');
    } finally {
      setOrdersBusyId(null);
    }
  };

  const openOrderInvoice = async (order: StaffOrder) => {
    setOrdersBusyId(order.id);
    try {
      const inv = await callRpc<ThermalInvoice>('get_thermal_invoice_80mm', {
        p_device_id: deviceId,
        p_order_id: order.id,
        p_mark_sent: true,
      });
      setLastOrder(order);
      setInvoice(inv);
    } catch (err) {
      showToast(translateError(err), 'err');
    } finally {
      setOrdersBusyId(null);
    }
  };

  const addTicketItem = (entry: Omit<TicketItem, 'qty'>) => {
    setTicket((prev) => {
      const idx = prev.findIndex((x) => x.key === entry.key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { ...entry, qty: 1 }];
    });
  };

  const updateQty = (key: string, delta: number) => {
    setTicket((prev) =>
      prev.map((x) => (x.key === key ? { ...x, qty: x.qty + delta } : x)).filter((x) => x.qty > 0),
    );
  };

  const subtotal = ticket.reduce((s, i) => s + i.unitPrice * i.qty, 0);
  const fee = type === 'delivery' ? Math.max(Number(deliveryFee || 0), 0) : 0;
  const originalTotal = subtotal + fee;
  const finalTotal = overrideOn && overridePrice !== '' ? Math.max(Number(overridePrice), 0) : originalTotal;
  const paidAmount =
    payMode === 'cash' ? finalTotal : payMode === 'debt' ? 0 : Math.min(Math.max(Number(partialPaid || 0), 0), finalTotal);
  const remainingDebt = Math.max(finalTotal - paidAmount, 0);

  const submitPosOrder = async () => {
    if (!ticket.length) {
      showToast('أضف صنفاً واحداً على الأقل للفاتورة.', 'err');
      return;
    }
    if (remainingDebt > 0 && !customerName.trim()) {
      showToast('يرجى كتابة اسم الزبون لتسجيل الدين أو الدفع الجزئي.', 'err');
      return;
    }

    setBusy(true);
    try {
      const res = await callRpc<{ order: StaffOrder }>('create_pos_order', {
        p_device_id: deviceId,
        p_items: ticket.map((t) => ({
          kind: t.kind,
          itemId: t.kind === 'menu' ? t.itemId : undefined,
          offerId: t.kind === 'offer' ? t.offerId : undefined,
          extraId: t.kind === 'extra' ? t.extraId : undefined,
          size: t.kind === 'menu' ? t.size : undefined,
          qty: t.qty,
        })),
        p_customer_name: customerName.trim() || 'زبون مباشر',
        p_phone: phone.trim() || null,
        p_type: type,
        p_delivery_fee: type === 'delivery' && canEditDelivery ? fee : null,
        p_manual_final_price: overrideOn && overridePrice !== '' ? Number(overridePrice) : null,
        p_paid: payMode === 'cash' ? null : paidAmount,
        p_area: type === 'delivery' ? area.trim() || null : null,
        p_complete_now: completeNow,
      });

      const finalOrder = res.order;

      const inv = await callRpc<ThermalInvoice>('get_thermal_invoice_80mm', {
        p_device_id: deviceId,
        p_order_id: finalOrder.id,
        p_mark_sent: true,
      });

      setLastOrder(finalOrder);
      setInvoice(inv);
      setTicket([]);
      setCustomerName('');
      setPhone('');
      setArea('');
      setOverrideOn(false);
      setOverridePrice('');
      setPartialPaid('');
      setPayMode('cash');
      void loadStaffOrders();
      showToast(
        completeNow
          ? `تم حفظ الطلب #${finalOrder.id} وترحيله للجرد تلقائياً!`
          : `تم إنشاء الطلب #${finalOrder.id} (قيد التحضير)`,
      );
    } catch (err) {
      showToast(translateError(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const prepCount = staffOrders.filter((o) => o.status === 'prep').length;
  const openOrders = staffOrders.filter((o) => o.status === 'prep' || o.status === 'driver');
  const closedOrders = staffOrders.filter((o) => o.status === 'completed' || o.status === 'cancelled');

  return (
    <div className="min-h-screen bg-[#fafbf7] text-[#182218]">
      {/* Printable 80mm Receipt Area (hidden except during print OR inside modal) */}
      {invoice && (
        <div className="hidden print:block print-only-80mm">
          <pre
            dir="rtl"
            className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-black text-right"
          >
            {invoice.receiptText}
          </pre>
        </div>
      )}

      <div className="no-print pb-10">
        {toast && (
          <div
            className={`fixed top-4 left-4 right-4 max-w-lg mx-auto z-[100] px-5 py-3.5 rounded-2xl text-sm font-extrabold shadow-2xl flex items-center justify-between gap-2 ${
              toast.kind === 'ok'
                ? 'bg-[#173a1f] text-[#d5ff9d] border-2 border-[#6ec425]'
                : 'bg-[#9b1c3f] text-white border-2 border-[#f693b0]'
            }`}
          >
            <span>{toast.text}</span>
            <button onClick={() => setToast(null)} className="cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Header */}
        <header className="sticky top-0 z-30 bg-white border-b-2 border-[#e2e8d9]">
          <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <button
                onClick={handleInAppBack}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#f1f4ea] border-2 border-[#e2e8d9] hover:border-[#6ec425] text-[#173a1f] font-extrabold text-xs cursor-pointer"
                aria-label="رجوع"
                title="رجوع"
              >
                <ChevronRight className="w-4 h-4" />
                <span>رجوع</span>
              </button>
              <div className="w-10 h-10 rounded-2xl bg-[#ff6b00] flex items-center justify-center shadow-[0_3px_0_#c74d00]">
                <ShoppingBag className="w-5 h-5 text-white" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-black text-[#173a1f]">كاشير نكتار (POS)</h1>
                <div className="text-[11px] font-bold text-[#5b695c]">بيع مباشر • طلبات التطبيق الواردة • فاتورة 80mm</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {notifPerm !== 'unsupported' && (
                notifPerm === 'granted' ? (
                  <span className="inline-flex items-center gap-1.5 bg-[#eef7e4] border-2 border-[#6ec425] rounded-xl px-3 py-2 text-xs font-extrabold text-[#2c6610]">
                    <BellRing className="w-3.5 h-3.5" />
                    الإشعارات شغّالة
                  </span>
                ) : (
                  <button
                    onClick={() => void handleEnableNotif()}
                    className="inline-flex items-center gap-1.5 bg-[#fff8d6] border-2 border-[#f0c419] rounded-xl px-3 py-2 text-xs font-extrabold text-[#7c3f1c] cursor-pointer"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    تفعيل الإشعارات
                  </button>
                )
              )}
              <span className="bg-[#eef7e4] border-2 border-[#6ec425] rounded-xl px-3 py-2 text-xs font-extrabold text-[#173a1f]">
                {staff.label || staff.role}
              </span>
              <button
                onClick={() => {
                  void loadCatalog();
                  void loadStaffOrders();
                }}
                className="p-2 rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] cursor-pointer"
                title="تحديث المنيو والطلبات"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              {staff.role === 'owner' && (
                <Link
                  to="/admin"
                  className="px-3.5 py-2 rounded-xl bg-[#fff8d6] border-2 border-[#f0c419] text-[#173a1f] font-extrabold text-xs"
                >
                  لوحة المعلم
                </Link>
              )}
              <Link
                to="/"
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#173a1f] text-white font-extrabold text-xs"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                المتجر
              </Link>
              <button
                onClick={() => void signOut()}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-xs cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                خروج
              </button>
            </div>
          </div>
        </header>

        {/* Big Clear Mode Switcher: Direct POS vs Incoming App Orders */}
        <div className="max-w-7xl mx-auto px-4 pt-4">
          <div className="grid grid-cols-2 gap-3 bg-white border-2 border-[#e2e8d9] rounded-2xl p-1.5 pop-shadow">
            <button
              onClick={() => setActiveTab('pos')}
              className={`py-3 px-4 rounded-xl font-display font-black text-sm sm:text-base inline-flex items-center justify-center gap-2 cursor-pointer transition ${
                activeTab === 'pos'
                  ? 'bg-[#173a1f] text-white shadow-sm'
                  : 'text-[#5b695c] hover:bg-[#fafbf7]'
              }`}
            >
              <ShoppingBag className="w-4 h-4 sm:w-5 sm:h-5" />
              البيع المباشر (POS)
            </button>
            <button
              onClick={() => {
                setActiveTab('incoming');
                void loadStaffOrders();
              }}
              className={`py-3 px-4 rounded-xl font-display font-black text-sm sm:text-base inline-flex items-center justify-center gap-2 cursor-pointer transition ${
                activeTab === 'incoming'
                  ? 'bg-[#ff6b00] text-white shadow-sm'
                  : 'text-[#173a1f] hover:bg-[#fff0dc]'
              }`}
            >
              <ClipboardList className="w-4 h-4 sm:w-5 sm:h-5" />
              <span>طلبات التطبيق الواردة</span>
              {prepCount > 0 && (
                <span className="min-w-6 h-6 px-1.5 rounded-full bg-[#ec2a6e] text-white text-xs font-black inline-flex items-center justify-center animate-pulse">
                  {prepCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* TAB 1: DIRECT POS */}
        {activeTab === 'pos' && (
          <main className="max-w-7xl mx-auto px-4 pt-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Right: Menu + Offers + Extras Quick-Tap Grid */}
            <div className="lg:col-span-7 space-y-5">
              <section className="space-y-3">
                <h2 className="text-lg font-black text-[#173a1f]">الأصناف (اضغط للإضافة فوراً)</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(catalog?.menu ?? []).map((item) => {
                    const th = getCategoryTheme(item.category);
                    return (
                      <div
                        key={item.id}
                        className={`rounded-2xl bg-white border-2 border-[#e2e8d9] p-3.5 space-y-2.5 pop-shadow ${
                          item.out_of_stock ? 'opacity-50' : ''
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <img
                            src={getMenuImage(item)}
                            alt={item.name}
                            className={`w-16 h-16 rounded-xl ${th.bg} object-contain p-1 shrink-0 mix-blend-multiply`}
                          />
                          <div className="min-w-0">
                            <div className={`text-[10px] font-extrabold ${th.accentText}`}>{item.category}</div>
                            <div className="font-display font-black text-sm text-[#173a1f] leading-snug">
                              {item.name}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(item.sizes ?? []).map((sz) => (
                            <button
                              key={sz.label}
                              disabled={item.out_of_stock}
                              onClick={() =>
                                addTicketItem({
                                  key: `item-${item.id}-${sz.label}`,
                                  kind: 'menu',
                                  itemId: item.id,
                                  name: item.name,
                                  size: sz.label,
                                  unitPrice: Number(sz.price),
                                })
                              }
                              className="flex-1 min-w-[95px] py-2 px-2.5 rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] hover:border-[#6ec425] hover:bg-[#eef7e4] text-xs font-extrabold cursor-pointer disabled:opacity-40"
                            >
                              {sz.label} • <span className="text-[#d95400]">{formatMoney(sz.price)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Offers & Extras */}
              {catalog && catalog.offers.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-base font-black text-[#173a1f]">العروض والباقات</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {catalog.offers.map((o) => (
                      <button
                        key={o.id}
                        onClick={() =>
                          addTicketItem({
                            key: `offer-${o.id}`,
                            kind: 'offer',
                            offerId: o.id,
                            name: o.title,
                            size: o.type === 'offer' ? 'عرض' : 'باقة',
                            unitPrice: Number(o.price),
                          })
                        }
                        className="text-right rounded-2xl bg-[#fff8d6] border-2 border-[#f0c419] p-3 hover:bg-[#fff2ad] cursor-pointer"
                      >
                        <div className="font-black text-sm text-[#173a1f]">{o.title}</div>
                        <div className="text-xs font-extrabold text-[#d95400]">{formatMoney(o.price)}</div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {catalog && catalog.extras.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-base font-black text-[#173a1f]">الإضافات</h3>
                  <div className="flex flex-wrap gap-2">
                    {catalog.extras.map((e) => (
                      <button
                        key={e.id}
                        onClick={() =>
                          addTicketItem({
                            key: `extra-${e.id}`,
                            kind: 'extra',
                            extraId: e.id,
                            name: `إضافة: ${e.name}`,
                            size: 'إضافة',
                            unitPrice: Number(e.price),
                          })
                        }
                        className="px-3.5 py-2 rounded-xl bg-white border-2 border-[#e2e8d9] hover:border-[#ff6b00] text-xs font-extrabold cursor-pointer"
                      >
                        + {e.name} ({formatMoney(e.price)})
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>

            {/* Left: Current Cashier Ticket */}
            <aside className="lg:col-span-5 rounded-3xl bg-white border-2 border-[#e2e8d9] p-5 space-y-4 pop-shadow lg:sticky lg:top-20">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-black text-[#173a1f]">الفاتورة الحالية</h2>
                {ticket.length > 0 && (
                  <button
                    onClick={() => setTicket([])}
                    className="text-xs font-bold text-[#9b1c3f] cursor-pointer"
                  >
                    تفريغ
                  </button>
                )}
              </div>

              {ticket.length === 0 ? (
                <div className="py-8 text-center text-sm font-bold text-[#5b695c] bg-[#fafbf7] rounded-2xl border-2 border-dashed border-[#d4dcc8]">
                  اضغط على أي صنف لإضافته إلى الفاتورة
                </div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {ticket.map((t) => (
                    <div
                      key={t.key}
                      className="flex items-center justify-between gap-2 bg-[#fafbf7] border border-[#e2e8d9] rounded-xl px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-extrabold text-[#173a1f] truncate">{t.name}</div>
                        <div className="text-xs text-[#5b695c]">
                          {t.size} • <span className="text-[#d95400] font-bold">{formatMoney(t.unitPrice * t.qty)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => updateQty(t.key, -1)}
                          className="w-7 h-7 rounded-lg bg-white border border-[#e2e8d9] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-6 text-center text-sm font-black">{t.qty}</span>
                        <button
                          onClick={() => updateQty(t.key, 1)}
                          className="w-7 h-7 rounded-lg bg-[#6ec425] text-[#112613] flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setTicket((p) => p.filter((x) => x.key !== t.key))}
                          className="w-7 h-7 rounded-lg bg-[#ffe6ed] text-[#9b1c3f] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Order Type + Customer */}
              <div className="grid grid-cols-2 gap-2">
                {(['pickup', 'delivery'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setType(t)}
                    className={`py-2 rounded-xl border-2 font-extrabold text-sm cursor-pointer ${
                      type === t ? 'bg-[#173a1f] text-white border-[#173a1f]' : 'bg-[#fafbf7] border-[#e2e8d9]'
                    }`}
                  >
                    {t === 'pickup' ? 'استلام مباشر' : 'توصيل'}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="اسم الزبون (إلزامي للدين)"
                  className="min-w-0 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-sm font-bold"
                />
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="الهاتف (اختياري)"
                  className="min-w-0 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-sm"
                />
              </div>

              {type === 'delivery' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    placeholder="المنطقة"
                    className="min-w-0 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    min="0"
                    disabled={!canEditDelivery}
                    value={deliveryFee}
                    onChange={(e) => setDeliveryFee(e.target.value)}
                    placeholder="أجرة التوصيل"
                    title={canEditDelivery ? 'أجرة التوصيل' : 'يحددها المعلم من إعدادات المحل'}
                    className="min-w-0 bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-sm font-bold disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                </div>
              )}

              {/* Manual Price Override */}
              <div className="rounded-2xl bg-[#fdebf2] border-2 border-[#f472a1]/60 p-3 space-y-2">
                <label className="flex items-center justify-between gap-2 text-sm font-extrabold text-[#9b1c3f] cursor-pointer">
                  <span>تعديل السعر النهائي يدوياً (رقابة)</span>
                  <input
                    type="checkbox"
                    checked={overrideOn}
                    onChange={(e) => setOverrideOn(e.target.checked)}
                    className="w-5 h-5"
                  />
                </label>
                {overrideOn && (
                  <>
                    <input
                      type="number"
                      min="0"
                      value={overridePrice}
                      onChange={(e) => setOverridePrice(e.target.value)}
                      placeholder={`السعر النهائي (الأصلي: ${originalTotal})`}
                      className="w-full bg-white border-2 border-[#f472a1] rounded-xl px-3 py-2 text-base font-black"
                    />
                    {!canOverridePrice && (
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#9b1c3f]">
                        <ShieldAlert className="w-4 h-4 shrink-0" />
                        تنبيه: حسابك لا يملك صلاحية تعديل السعر وسيرفض السيرفر العملية!
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Payment Mode */}
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { id: 'cash' as const, label: 'كاش كامل', locked: false },
                    { id: 'partial' as const, label: 'دفع جزئي', locked: !canCreateDebt },
                    { id: 'debt' as const, label: 'دين كامل', locked: !canCreateDebt },
                  ].map((m) => (
                    <button
                      key={m.id}
                      disabled={m.locked}
                      onClick={() => setPayMode(m.id)}
                      title={m.locked ? 'يتطلب صلاحية دفتر الديون' : m.label}
                      className={`py-2 rounded-xl border-2 text-xs font-extrabold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        payMode === m.id ? 'bg-[#6ec425] border-[#4a8d11] text-[#112613]' : 'bg-[#fafbf7] border-[#e2e8d9]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {payMode === 'partial' && (
                  <input
                    type="number"
                    min="0"
                    max={finalTotal}
                    value={partialPaid}
                    onChange={(e) => setPartialPaid(e.target.value)}
                    placeholder="المبلغ المدفوع الآن (ل.س)"
                    className="w-full bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-xl px-3 py-2 text-base font-black"
                  />
                )}
              </div>

              {/* Totals */}
              <div className="rounded-2xl bg-[#f1f4ea] p-3.5 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#5b695c]">الأصلي</span>
                  <span className="font-bold">{formatMoney(originalTotal)}</span>
                </div>
                {overrideOn && overridePrice !== '' && (
                  <div className="flex justify-between text-[#c91c59] font-extrabold">
                    <span>فرق التعديل اليدوي</span>
                    <span>{formatMoney(finalTotal - originalTotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-black border-t border-[#d8e1cb] pt-2">
                  <span>الإجمالي</span>
                  <span className="text-[#d95400]">{formatMoney(finalTotal)}</span>
                </div>
                <div className="flex justify-between text-xs font-bold">
                  <span className="text-[#2c6610]">مدفوع الآن: {formatMoney(paidAmount)}</span>
                  <span className="text-[#9b1c3f]">متبقي (دين): {formatMoney(remainingDebt)}</span>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-bold text-[#173a1f] cursor-pointer">
                <input
                  type="checkbox"
                  checked={completeNow}
                  onChange={(e) => setCompleteNow(e.target.checked)}
                  className="w-4 h-4"
                />
                تسليم فوري وترحيل للجرد والديون الآن
              </label>

              <button
                disabled={busy || ticket.length === 0}
                onClick={() => void submitPosOrder()}
                className="w-full pop-btn-orange py-4 rounded-2xl font-display font-black text-base cursor-pointer disabled:opacity-50"
              >
                {busy ? 'جاري التنفيذ…' : 'إصدار الفاتورة 80mm'}
              </button>
            </aside>
          </main>
        )}

        {/* TAB 2: INCOMING APP & LIVE ORDERS */}
        {activeTab === 'incoming' && (
          <main className="max-w-5xl mx-auto px-4 pt-5 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl sm:text-2xl font-black text-[#173a1f]">
                  الطلبات المفتوحة ({openOrders.length})
                </h2>
                <div className="text-xs font-bold text-[#5b695c]">
                  تحديث فوري تلقائي مع صوت تنبيه عند وصول أي طلب جديد من التطبيق
                </div>
              </div>
              <button
                onClick={() => void loadStaffOrders()}
                className="px-4 py-2.5 rounded-xl bg-white border-2 border-[#e2e8d9] font-extrabold text-sm inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                تحديث الآن
              </button>
            </div>

            {ordersError && (
              <div className="rounded-2xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-sm font-bold p-4">
                {ordersError}
              </div>
            )}

            {openOrders.length === 0 ? (
              <div className="rounded-3xl bg-white border-2 border-dashed border-[#d4dcc8] p-10 text-center font-bold text-[#5b695c]">
                لا توجد طلبات مفتوحة قيد التحضير أو التوصيل حالياً — أي طلب جديد سيظهر هنا فوراً!
              </div>
            ) : (
              <div className="space-y-4">
                {openOrders.map((o) => {
                  const remaining = Math.max(Number(o.total) - Number(o.paid), 0);
                  const isBusy = ordersBusyId === o.id;
                  return (
                    <article
                      key={o.id}
                      className={`rounded-3xl bg-white border-2 p-5 space-y-3.5 pop-shadow ${
                        o.status === 'prep' ? 'border-[#ff9d4d]' : 'border-[#7cc6fa]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xl font-black text-[#173a1f]">طلب #{o.id}</span>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${
                                o.source === 'app'
                                  ? 'bg-[#eef7e4] text-[#2c6610] border border-[#6ec425]'
                                  : 'bg-[#f1f4ea] text-[#4a574b] border border-[#d4dcc8]'
                              }`}
                            >
                              {o.source === 'app' ? 'طلب تطبيق' : 'كاشير'}
                            </span>
                            <span className="text-lg font-black text-[#173a1f]">— {o.customer_name}</span>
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
                          className={`px-3 py-1 rounded-full text-xs sm:text-sm font-extrabold border-2 ${ORDER_STATUS_META[o.status].bg} ${ORDER_STATUS_META[o.status].color}`}
                        >
                          {ORDER_STATUS_META[o.status].label}
                        </span>
                      </div>

                      <div className="bg-[#fafbf7] rounded-2xl p-3 text-sm font-bold text-[#173a1f] flex items-start gap-2">
                        <MapPin className="w-4 h-4 text-[#ec2a6e] shrink-0 mt-0.5" />
                        <span>
                          {o.type === 'delivery'
                            ? `توصيل: ${o.address_type ? `${o.address_type} • ` : ''}${o.area ?? '—'} ${o.shop_name ? `(${o.shop_name})` : ''} ${o.address_detail ?? ''}`
                            : `استلام من المحل${o.pickup_time ? ` — وقت الاستلام: ${o.pickup_time}` : ''}`}
                        </span>
                      </div>

                      <OrderItemsList items={o.items} />

                      <div className="rounded-2xl bg-[#f1f4ea] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm font-extrabold">
                        <span>
                          الإجمالي: <span className="text-[#d95400]">{formatMoney(o.total)}</span>
                        </span>
                        <span className="text-[#2c6610]">المدفوع: {formatMoney(o.paid)}</span>
                        <span className="text-[#9b1c3f]">المتبقي: {formatMoney(remaining)}</span>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {drivers.map((d) => (
                          <button
                            key={d.device_id}
                            disabled={isBusy}
                            onClick={() => void handleIncomingAction(o.id, 'driver', d.device_id)}
                            className="px-4 py-2.5 rounded-xl bg-[#e3f4ff] border-2 border-[#7cc6fa] text-[#0c568c] font-extrabold text-sm cursor-pointer disabled:opacity-50"
                          >
                            أرسله مع {d.label || d.device_id}
                          </button>
                        ))}
                        <button
                          disabled={isBusy}
                          onClick={() => void handleIncomingAction(o.id, 'completed', undefined, Number(o.total))}
                          className="pop-btn-green px-4 py-2.5 rounded-xl font-extrabold text-sm cursor-pointer disabled:opacity-50"
                        >
                          تم التسليم (مقبوض كاش) ✓
                        </button>
                        {canCreateDebt && (
                          <button
                            disabled={isBusy}
                            onClick={() => void handleIncomingAction(o.id, 'completed', undefined, Number(o.paid))}
                            className="px-4 py-2.5 rounded-xl bg-[#fff8d6] border-2 border-[#f0c419] text-[#7c3f1c] font-extrabold text-sm cursor-pointer disabled:opacity-50"
                          >
                            تسليم بالدين
                          </button>
                        )}
                        <button
                          disabled={isBusy}
                          onClick={() => void openOrderInvoice(o)}
                          className="px-4 py-2.5 rounded-xl bg-[#173a1f] text-white font-extrabold text-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Printer className="w-4 h-4" />
                          طباعة 80mm
                        </button>
                        <button
                          disabled={isBusy}
                          onClick={() => void handleIncomingAction(o.id, 'cancelled')}
                          className="px-4 py-2.5 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm cursor-pointer disabled:opacity-50"
                        >
                          إلغاء الطلب
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {closedOrders.length > 0 && (
              <section className="space-y-3 pt-2">
                <h3 className="text-base font-black text-[#5b695c]">الطلبات السابقة ({closedOrders.length})</h3>
                <div className="space-y-2.5">
                  {closedOrders.map((o) => (
                    <div
                      key={o.id}
                      className="rounded-2xl bg-white border border-[#e2e8d9] p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-extrabold text-[#173a1f]">
                          #{o.id} — {o.customer_name}{' '}
                          <span className="text-xs font-bold text-[#5b695c]">
                            ({o.source === 'app' ? 'تطبيق' : 'كاشير'})
                          </span>
                          {o.created_at && (
                            <div className="inline-flex items-center gap-1 text-[11px] font-bold text-[#5b695c] mt-0.5 mr-2">
                              <Clock className="w-3 h-3 text-[#4f9612]" />
                              <span>{formatOrderTime(o.created_at)}</span>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-[#d95400]">{formatMoney(o.total)}</span>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold border ${ORDER_STATUS_META[o.status].bg} ${ORDER_STATUS_META[o.status].color}`}
                          >
                            {ORDER_STATUS_META[o.status].label}
                          </span>
                          <button
                            disabled={ordersBusyId === o.id}
                            onClick={() => void openOrderInvoice(o)}
                            className="p-2 rounded-lg bg-[#f1f4ea] text-[#173a1f] cursor-pointer"
                            title="طباعة الفاتورة"
                          >
                            <Printer className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <OrderItemsList items={o.items} compact />
                    </div>
                  ))}
                </div>
              </section>
            )}
          </main>
        )}

        {/* Printable 80mm Thermal Invoice Preview Modal */}
        {invoice && (
          <div className="fixed inset-0 z-50 bg-[#173a1f]/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="w-full max-w-sm bg-white rounded-3xl border-2 border-[#e2e8d9] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[#173a1f] font-black text-lg">
                  <CheckCircle2 className="w-5 h-5 text-[#4f9612]" />
                  فاتورة #{invoice.orderId} ({invoice.paperWidthMm}mm)
                </div>
                <button
                  onClick={() => setInvoice(null)}
                  className="w-9 h-9 rounded-full bg-[#f1f4ea] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <pre
                dir="rtl"
                className="bg-[#fafbf7] border-2 border-dashed border-[#c8d1bc] rounded-2xl p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-right overflow-auto max-h-80"
              >
                {invoice.receiptText}
              </pre>
              {lastOrder && (
                <div className="text-xs font-bold text-[#4f9612] text-center">
                  الحالة: {lastOrder.status === 'completed' ? 'مكتمل ومرحّل للجرد' : 'قيد التحضير'}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => setInvoice(null)}
                  className="flex-1 py-3 rounded-xl bg-[#f1f4ea] font-bold cursor-pointer"
                >
                  إغلاق
                </button>
                <button
                  onClick={() => window.print()}
                  className="flex-1 pop-btn-green py-3 rounded-xl font-black inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  طباعة 80mm
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
