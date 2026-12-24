import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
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
} from 'lucide-react';
import { callRpc, translateError } from '../lib/supabase';
import { formatMoney } from '../lib/format';
import { getCategoryTheme, getMenuImage } from '../lib/media';
import type { HomeCatalog, OrderRecord } from '../lib/types';
import { StaffAuthGate, type StaffProfile } from '../components/StaffAuthGate';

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
  const deviceId = staff.deviceId;
  const canOverridePrice = staff.role === 'owner' || Boolean(staff.permissions?.manualPriceOverride);
  const canEditDelivery = staff.role === 'owner' || Boolean(staff.permissions?.deliveryPricing);
  const canCreateDebt = staff.role === 'owner' || Boolean(staff.permissions?.debts);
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
  const [lastOrder, setLastOrder] = useState<OrderRecord | null>(null);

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

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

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
      const res = await callRpc<{ order: OrderRecord }>('create_pos_order', {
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
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#ff6b00] flex items-center justify-center shadow-[0_3px_0_#c74d00]">
                <ShoppingBag className="w-5 h-5 text-white" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-black text-[#173a1f]">كاشير نكتار (POS)</h1>
                <div className="text-[11px] font-bold text-[#5b695c]">بيع مباشر • تعديل سعر حسب الصلاحية • فاتورة 80mm</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="bg-[#eef7e4] border-2 border-[#6ec425] rounded-xl px-3 py-2 text-xs font-extrabold text-[#173a1f]">
                {staff.label || staff.role}
              </span>
              <button
                onClick={() => void loadCatalog()}
                className="p-2 rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] cursor-pointer"
                title="تحديث المنيو"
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
