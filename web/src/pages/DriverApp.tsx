import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Phone, MapPin, CheckCircle2, RefreshCw, Bike, LogOut } from 'lucide-react';
import { callRpc, supabase, translateError } from '../lib/supabase';
import { formatMoney, ORDER_STATUS_META } from '../lib/format';
import type { OrderRecord } from '../lib/types';
import { StaffAuthGate, type StaffProfile } from '../components/StaffAuthGate';

export function DriverApp() {
  return (
    <StaffAuthGate portalTitle="دخول شب التوصيل (الدلفري)" allowedRoles={['driver', 'owner']}>
      {({ profile, signOut }) => <DriverAppInner staff={profile} signOut={signOut} />}
    </StaffAuthGate>
  );
}

function DriverAppInner({ staff, signOut }: { staff: StaffProfile; signOut: () => Promise<void> }) {
  const driverId = staff.deviceId;
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout((window as unknown as { _drvt?: number })._drvt);
    (window as unknown as { _drvt?: number })._drvt = window.setTimeout(() => setToast(''), 3200);
  };

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res = await callRpc<{ orders: OrderRecord[] }>('get_orders_for_staff', {
        p_device_id: driverId,
        p_limit: 50,
      });
      setOrders(res.orders);
    } catch (err) {
      showToast(translateError(err));
    } finally {
      setLoading(false);
    }
  }, [driverId]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    const ch = supabase
      .channel('nectar-driver-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => {
        void loadOrders();
      })
      .subscribe();
    // Polling fallback every 15s for mobile connections where Realtime sockets may drop
    const poll = window.setInterval(() => {
      void loadOrders();
    }, 15000);
    return () => {
      void supabase.removeChannel(ch);
      window.clearInterval(poll);
    };
  }, [loadOrders]);

  const markDelivered = async (o: OrderRecord, collectFull: boolean) => {
    setBusyId(o.id);
    try {
      await callRpc('update_order_status', {
        p_device_id: driverId,
        p_order_id: o.id,
        p_new_status: 'completed',
        p_paid: collectFull ? o.total : o.paid,
      });
      showToast(`تم تسليم الطلب #${o.id} بنجاح!`);
      await loadOrders();
    } catch (err) {
      showToast(translateError(err));
    } finally {
      setBusyId(null);
    }
  };

  const activeOrders = orders.filter((o) => o.status === 'driver');
  const pastOrders = orders.filter((o) => o.status !== 'driver');

  return (
    <div className="min-h-screen bg-[#fafbf7] text-[#182218] pb-14">
      {toast && (
        <div className="fixed top-4 left-4 right-4 max-w-md mx-auto z-[100] bg-[#173a1f] text-[#d5ff9d] border-2 border-[#6ec425] px-5 py-3 rounded-2xl text-sm font-extrabold shadow-xl text-center">
          {toast}
        </div>
      )}

      <header className="sticky top-0 z-30 bg-white border-b-2 border-[#e2e8d9]">
        <div className="max-w-xl mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 shrink-0 rounded-2xl bg-[#173a1f] flex items-center justify-center text-[#ffd000]">
              <Bike className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-black text-[#173a1f] truncate">واجهة شب التوصيل</h1>
              <div className="text-[11px] font-bold text-[#5b695c]">تظهر الطلبات المسندة لك فقط</div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => void loadOrders()}
              className="p-2 rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] cursor-pointer"
              aria-label="تحديث"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              onClick={() => void signOut()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-xs cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              خروج
            </button>
            <Link
              to="/"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#6ec425] text-[#112613] font-extrabold text-xs"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              المتجر
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 pt-5 space-y-5">
        <div className="rounded-2xl bg-white border-2 border-[#e2e8d9] px-4 py-3 flex items-center justify-between gap-2 text-sm font-extrabold text-[#173a1f]">
          <span>{staff.label || 'الدلفري'}</span>
          <span dir="ltr" className="text-xs font-mono text-[#5b695c]">{driverId}</span>
        </div>

        <section className="space-y-3">
          <h2 className="text-xl font-black text-[#173a1f]">طلباتك الحالية ({activeOrders.length})</h2>
          {loading ? (
            <div className="py-10 text-center font-bold text-[#5b695c]">جاري التحميل…</div>
          ) : activeOrders.length === 0 ? (
            <div className="rounded-3xl bg-white border-2 border-dashed border-[#d4dcc8] p-8 text-center font-bold text-[#5b695c]">
              لا توجد طلبات توصيل مسندة لك حالياً — أي طلب جديد رح يظهر هنا فوراً!
            </div>
          ) : (
            activeOrders.map((o) => {
              const due = Math.max(Number(o.total) - Number(o.paid), 0);
              return (
                <article
                  key={o.id}
                  className="rounded-3xl bg-white border-2 border-[#7cc6fa] p-5 space-y-4 pop-shadow"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-extrabold text-[#0c568c]">طلب #{o.id}</div>
                      <h3 className="text-xl font-black text-[#173a1f]">{o.customer_name}</h3>
                    </div>
                    <span className="px-3 py-1 rounded-full bg-[#e3f4ff] border border-[#7cc6fa] text-[#0c568c] text-xs font-extrabold">
                      معك للتوصيل
                    </span>
                  </div>

                  <div className="bg-[#fafbf7] rounded-2xl p-3 space-y-1.5 text-sm font-bold">
                    <div className="flex items-start gap-2 text-[#173a1f]">
                      <MapPin className="w-4 h-4 text-[#ec2a6e] shrink-0 mt-0.5" />
                      <span>
                        {o.address_type ? `${o.address_type} • ` : ''}
                        {o.area ?? '—'} {o.shop_name ? `(${o.shop_name})` : ''}{' '}
                        {o.address_detail ?? ''}
                      </span>
                    </div>
                    {o.phone && (
                      <a
                        href={`tel:${o.phone.replace(/[^0-9+]/g, '')}`}
                        className="inline-flex items-center gap-2 text-[#4f9612] font-extrabold pt-1"
                      >
                        <Phone className="w-4 h-4" />
                        <span dir="ltr" className="font-mono">{o.phone}</span>
                        <span>(اضغط للاتصال)</span>
                      </a>
                    )}
                  </div>

                  <div className="flex items-center justify-between bg-[#fff8d6] border border-[#f0c419] rounded-2xl px-4 py-3">
                    <span className="text-sm font-extrabold text-[#7c3f1c]">المطلوب تحصيله</span>
                    <span className="text-xl font-black text-[#d95400]">{formatMoney(due)}</span>
                  </div>

                  <div className="grid grid-cols-1 gap-2">
                    <button
                      disabled={busyId === o.id}
                      onClick={() => void markDelivered(o, true)}
                      className="pop-btn-green py-3.5 rounded-2xl font-display font-black text-base inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                    >
                      <CheckCircle2 className="w-5 h-5" />
                      تم التسليم والتحصيل ({formatMoney(due)})
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </section>

        {pastOrders.length > 0 && (
          <section className="space-y-2.5">
            <h3 className="text-base font-black text-[#5b695c]">الطلبات السابقة ({pastOrders.length})</h3>
            {pastOrders.map((o) => (
              <div
                key={o.id}
                className="rounded-2xl bg-white border border-[#e2e8d9] p-3.5 flex items-center justify-between gap-2 text-sm"
              >
                <div>
                  <div className="font-extrabold text-[#173a1f]">
                    #{o.id} — {o.customer_name}
                  </div>
                  <div className="text-xs text-[#5b695c]">{formatMoney(o.total)}</div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-xs font-extrabold border ${ORDER_STATUS_META[o.status].bg} ${ORDER_STATUS_META[o.status].color}`}
                >
                  {ORDER_STATUS_META[o.status].label}
                </span>
              </div>
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
