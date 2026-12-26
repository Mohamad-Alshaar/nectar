import { useState } from 'react';
import { X, Plus, Minus, Trash2, Truck, Store, CheckCircle2, ShoppingBag, Clock, MessageSquare } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';
import { callRpc, translateError, supabase } from '../lib/supabase';
import { formatCustomerOrderCode, formatMoney, formatOrderTime } from '../lib/format';
import { toServerItemPayload, type OrderRecord, type ShopStatus } from '../lib/types';

interface Props {
  open: boolean;
  shopStatus: ShopStatus | null;
  onClose: () => void;
  onRequireAuth: () => void;
  onOrderCreated: (orderId: number) => void;
}

interface OrderResult {
  order: OrderRecord;
  discountBreakdown: {
    firstOrderDiscount: number;
    inviteDiscount: number;
    totalDiscount: number;
    inviteRewardApplied: string | null;
  };
  loyalty: {
    stamps: number;
    stampGoal: number;
    stampRewardReady: boolean;
  };
}

export function CartDrawer({ open, shopStatus, onClose, onRequireAuth, onOrderCreated }: Props) {
  const { items, subtotal, updateQty, updateNotes, removeItem, clearCart } = useCart();
  const { customer, profile, refreshProfile, setLastOrderId } = useCustomer();

  const [type, setType] = useState<'delivery' | 'pickup'>('delivery');
  const [addressType, setAddressType] = useState<'بيت' | 'محل'>('بيت');
  const [area, setArea] = useState('');
  const [addressDetail, setAddressDetail] = useState('');
  const [shopName, setShopName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<OrderResult | null>(null);

  if (!open) return null;

  const matchedArea = shopStatus?.deliveryAreas?.find(
    (a) => a.name.trim().toLowerCase() === area.trim().toLowerCase(),
  );
  const serverBaseFee = matchedArea ? Number(matchedArea.fee) : Number(shopStatus?.defaultDeliveryFee ?? 10000);
  const isFirstOrderEligible = Boolean(
    profile?.eligibleForFirstOrderDiscount ??
      (shopStatus?.firstOrderDiscountOn && customer && customer.orders_count === 0),
  );
  const estimatedDiscount = isFirstOrderEligible
    ? Math.round(subtotal * ((shopStatus?.firstOrderDiscountPct ?? 0) / 100))
    : 0;
  const effectiveFee = type === 'delivery' ? serverBaseFee : 0;
  const estimatedTotal = Math.max(subtotal - estimatedDiscount, 0) + effectiveFee;

  const submitOrder = async () => {
    setError('');
    if (!customer) {
      const { data: sessData } = await supabase.auth.getSession();
      if (!sessData.session) {
        await refreshProfile();
        onClose();
        onRequireAuth();
        return;
      }
      onClose();
      onRequireAuth();
      return;
    }
    if (shopStatus && !shopStatus.isOpen) {
      setError('عذراً، المحل مغلق حالياً ولا يستقبل طلبات جديدة.');
      return;
    }
    if (!items.length) return;
    if (type === 'delivery' && !area.trim()) {
      setError('يرجى كتابة المنطقة للتوصيل.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await callRpc<OrderResult>('create_customer_order', {
        p_customer_id: customer.id,
        p_type: type,
        p_items: items.map(toServerItemPayload),
        p_address_type: type === 'delivery' ? addressType : null,
        p_area: type === 'delivery' ? area.trim() : null,
        p_address_detail: type === 'delivery' ? addressDetail.trim() || null : null,
        p_shop_name: type === 'delivery' && addressType === 'محل' ? shopName.trim() || null : null,
      });
      setResult(res);
      setLastOrderId(res.order.id);
      clearCart();
      await refreshProfile();
    } catch (err) {
      setError(translateError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#173a1f]/50 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-[2rem] sm:rounded-[2rem] bg-white border-2 border-[#e2e8d9] p-5 shadow-2xl text-[#182218]">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-extrabold text-[#173a1f]">السلة وإتمام الطلب</h2>
          <button
            onClick={() => {
              setResult(null);
              setError('');
              onClose();
            }}
            className="w-9 h-9 rounded-full bg-[#f1f4ea] text-[#173a1f] flex items-center justify-center hover:bg-[#e2e8d9] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {result ? (
          <div className="rounded-2xl bg-[#eef7e4] border-2 border-[#6ec425] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-[#173a1f] font-extrabold text-lg">
                <CheckCircle2 className="w-6 h-6 text-[#4f9612] shrink-0" />
                وصل طلبك بنجاح!
              </div>
              <span
                dir="ltr"
                className="px-2.5 py-1 rounded-full bg-white border border-[#6ec425] text-[11px] font-mono font-black text-[#173a1f]"
              >
                {formatCustomerOrderCode(result.order.id)}
              </span>
            </div>
            {result.order.created_at && (
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#4a574b]">
                <Clock className="w-3.5 h-3.5 text-[#4f9612]" />
                <span>{formatOrderTime(result.order.created_at)}</span>
              </div>
            )}
            <div className="text-sm space-y-1.5 bg-white rounded-xl p-3 border border-[#d6e9c2]">
              <div className="flex justify-between">
                <span className="text-[#5b695c]">قيمة الأصناف</span>
                <span className="font-bold">{formatMoney(result.order.subtotal)}</span>
              </div>
              {Number(result.order.discount) > 0 && (
                <div className="flex justify-between text-[#2c6610] font-bold">
                  <span>الخصم (على الأصناف فقط)</span>
                  <span>- {formatMoney(result.order.discount)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[#5b695c]">
                  التوصيل {result.discountBreakdown.inviteRewardApplied === 'free_delivery' ? '(مجاني بمكافأة الدعوة!)' : ''}
                </span>
                <span className="font-bold">{formatMoney(result.order.delivery_fee)}</span>
              </div>
              <div className="flex justify-between text-base border-t border-[#e2e8d9] pt-2 mt-2">
                <span className="font-extrabold">الإجمالي النهائي</span>
                <span className="font-extrabold text-[#d95400]">{formatMoney(result.order.total)}</span>
              </div>
            </div>
            <div className="text-xs font-bold text-[#173a1f]">
              أختامك الآن: {result.loyalty.stamps} / {result.loyalty.stampGoal}
              {result.loyalty.stampRewardReady && ' — بطاقتك مكتملة وجاهزة للمكافأة!'}
            </div>
            <button
              onClick={() => {
                const id = result.order.id;
                setResult(null);
                onClose();
                onOrderCreated(id);
              }}
              className="w-full pop-btn-green font-display font-extrabold py-3 rounded-2xl cursor-pointer"
            >
              تتبّع طلبي الآن
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-[#5b695c]">
            <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-[#f1f4ea] text-[#4f9612] flex items-center justify-center">
              <ShoppingBag className="w-7 h-7" />
            </div>
            <div className="font-extrabold text-[#173a1f]">السلة فاضية حالياً</div>
            <div className="text-xs mt-1">أضف عصائر من المنيو أو صمّم كوكتيلك الخاص.</div>
          </div>
        ) : (
          <>
            <div className="space-y-2.5 mb-4">
              {items.map((item) => (
                <div
                  key={item.key}
                  className="bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-2xl p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-extrabold text-sm text-[#173a1f] truncate">{item.name}</div>
                      <div className="text-xs text-[#5b695c]">
                        {item.size}
                        {item.sugar ? ` • سكر: ${item.sugar}` : ''}
                        {item.ice ? ` • ثلج: ${item.ice}` : ''}
                        {item.texture ? ` • ${item.texture}` : ''}
                      </div>
                      {item.extras && item.extras.length > 0 && (
                        <div className="text-xs text-[#d95400] font-semibold">+ {item.extras.join('، ')}</div>
                      )}
                      <div className="text-xs font-extrabold text-[#173a1f] mt-1">
                        {formatMoney(item.unitPrice * item.qty)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => updateQty(item.key, -1)}
                        className="w-8 h-8 rounded-lg bg-white border-2 border-[#e2e8d9] flex items-center justify-center cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-6 text-center font-extrabold text-sm">{item.qty}</span>
                      <button
                        onClick={() => updateQty(item.key, 1)}
                        className="w-8 h-8 rounded-lg bg-[#6ec425] text-[#112613] flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => removeItem(item.key)}
                        className="w-8 h-8 rounded-lg bg-[#ffe6ed] text-[#be1853] flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Optional note for EVERY item (menu, offer, extra, custom cocktail) */}
                  <div className="flex items-center gap-2 bg-white border border-[#e2e8d9] rounded-xl px-2.5 py-1.5 focus-within:border-[#6ec425]">
                    <MessageSquare className="w-3.5 h-3.5 text-[#5b695c] shrink-0" />
                    <input
                      type="text"
                      maxLength={200}
                      value={item.notes ?? ''}
                      onChange={(e) => updateNotes(item.key, e.target.value)}
                      placeholder="ملاحظة لهذا الصنف (اختياري: بدون ثلج، سكر خفيف…)"
                      className="w-full min-w-0 bg-transparent text-xs font-semibold text-[#173a1f] placeholder:text-[#8c998d] outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Pickup vs Delivery */}
            <div className="grid grid-cols-2 gap-2 mb-3">
              <button
                onClick={() => setType('delivery')}
                className={`flex items-center justify-center gap-2 py-2.5 rounded-xl border-2 font-extrabold text-sm cursor-pointer ${
                  type === 'delivery'
                    ? 'bg-[#fff4e5] border-[#ff6b00] text-[#c74d00]'
                    : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                }`}
              >
                <Truck className="w-4 h-4" />
                توصيل
              </button>
              <button
                onClick={() => setType('pickup')}
                className={`flex items-center justify-center gap-2 py-2.5 rounded-xl border-2 font-extrabold text-sm cursor-pointer ${
                  type === 'pickup'
                    ? 'bg-[#fff4e5] border-[#ff6b00] text-[#c74d00]'
                    : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                }`}
              >
                <Store className="w-4 h-4" />
                استلام من المحل
              </button>
            </div>

            {type === 'delivery' && (
              <div className="space-y-2.5 mb-4">
                <div className="grid grid-cols-2 gap-2">
                  {(['بيت', 'محل'] as const).map((t) => (
                    <button
                      key={t}
                      onClick={() => setAddressType(t)}
                      className={`py-2 rounded-xl text-xs font-extrabold border-2 cursor-pointer ${
                        addressType === t
                          ? 'bg-[#eef7e4] border-[#6ec425] text-[#173a1f]'
                          : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                      }`}
                    >
                      {t === 'بيت' ? 'بيت' : 'محل'}
                    </button>
                  ))}
                </div>
                <input
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  placeholder="المنطقة (مثال: وسط المدينة)"
                  className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
                />
                {addressType === 'محل' && (
                  <input
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder="اسم المحل"
                    className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
                  />
                )}
                <input
                  value={addressDetail}
                  onChange={(e) => setAddressDetail(e.target.value)}
                  placeholder="تفاصيل العنوان (الشارع، البناء، الطابق…)"
                  className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
                />
              </div>
            )}

            {/* Totals summary */}
            <div className="bg-[#f1f4ea] border-2 border-[#e2e8d9] rounded-2xl p-3.5 text-sm space-y-1.5 mb-3">
              <div className="flex justify-between">
                <span className="text-[#5b695c]">مجموع الأصناف</span>
                <span className="font-bold">{formatMoney(subtotal)}</span>
              </div>
              {estimatedDiscount > 0 && (
                <div className="flex justify-between text-[#2c6610] font-bold">
                  <span>خصم أول طلب تقديري ({shopStatus?.firstOrderDiscountPct}%)</span>
                  <span>- {formatMoney(estimatedDiscount)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[#5b695c]">أجرة التوصيل</span>
                <span className="font-bold">{formatMoney(effectiveFee)}</span>
              </div>
              <div className="flex justify-between text-base border-t border-[#d8e1cb] pt-2 mt-1">
                <span className="font-extrabold text-[#173a1f]">الإجمالي التقديري</span>
                <span className="font-extrabold text-[#d95400]">{formatMoney(estimatedTotal)}</span>
              </div>
              <div className="text-[11px] text-[#5b695c] pt-1">
                * الحساب النهائي والخصومات ومكافآت الدعوة تُعتمد تلقائياً من السيرفر عند التأكيد.
              </div>
            </div>

            {error && (
              <div className="mb-3 rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-sm font-bold p-3">
                {error}
              </div>
            )}

            <button
              onClick={submitOrder}
              disabled={submitting || (shopStatus !== null && !shopStatus.isOpen)}
              className="w-full pop-btn-orange font-display font-extrabold py-3.5 rounded-2xl text-base disabled:opacity-60 cursor-pointer"
            >
              {shopStatus && !shopStatus.isOpen
                ? 'المحل مغلق حالياً'
                : customer
                  ? submitting
                    ? 'جاري إرسال الطلب…'
                    : 'تأكيد وإرسال الطلب'
                  : 'سجّل دخولك أولاً لإتمام الطلب'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
