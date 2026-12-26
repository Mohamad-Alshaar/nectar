import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShoppingBag,
  LayoutDashboard,
  Blend,
  User,
  Package,
  Home,
  Phone,
  Star,
  Copy,
  Check,
  Plus,
  Flame,
  Dumbbell,
  RefreshCw,
  ArrowLeft,
  ChevronRight,
  Clock,
} from 'lucide-react';
import { callRpc, supabase, translateError } from '../lib/supabase';
import type { HomeCatalog, MenuItem, OrderTracking } from '../lib/types';
import { formatCustomerOrderCode, formatMoney, formatOrderTime, ORDER_STATUS_META } from '../lib/format';
import { getCategoryTheme, getMenuImage, getOfferImage, STATIC_IMAGES } from '../lib/media';
import { useCart } from '../context/CartContext';
import { useCustomer } from '../context/CustomerContext';
import { CocktailBuilder } from '../components/CocktailBuilder';
import { CartDrawer } from '../components/CartDrawer';
import { SmartImage } from '../components/SmartImage';
import { IntroSplash } from '../components/IntroSplash';
import { FeaturedDrinkDeck } from '../components/FeaturedDrinkDeck';
import { OrderItemsList } from '../components/OrderItemsList';

type ViewTab = 'home' | 'account' | 'track';

export function CustomerApp() {
  const { count, subtotal, addItem } = useCart();
  const { customer, profile, lastOrderId, registerOrLogin, refreshProfile, setLastOrderId } = useCustomer();

  const [tab, setTab] = useState<ViewTab>('home');
  const tabHistoryRef = useRef<ViewTab[]>(['home']);

  const goToTab = (next: ViewTab) => {
    if (next === tab) return;
    tabHistoryRef.current = [...tabHistoryRef.current.slice(-10), next];
    setTab(next);
  };

  const goBackTab = () => {
    if (tabHistoryRef.current.length <= 1) {
      tabHistoryRef.current = ['home'];
      setTab('home');
      return;
    }
    tabHistoryRef.current = tabHistoryRef.current.slice(0, -1);
    setTab(tabHistoryRef.current[tabHistoryRef.current.length - 1]);
  };
  const [catalog, setCatalog] = useState<HomeCatalog | null>(null);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [menuLoading, setMenuLoading] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedMood, setSelectedMood] = useState('');
  const [realtimeLive, setRealtimeLive] = useState(false);

  const [builderOpen, setBuilderOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [showSplash, setShowSplash] = useState(true);
  const [staffPortal, setStaffPortal] = useState<{ label: string; to: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const checkStaff = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const session = data.session;
        if (!session || session.user?.is_anonymous) {
          if (!cancelled) setStaffPortal(null);
          return;
        }
        const prof = await callRpc<{ role: 'owner' | 'assistant' | 'driver' }>('get_my_staff_profile');
        if (cancelled) return;
        if (prof?.role === 'owner') {
          setStaffPortal({ label: 'لوحة المعلم', to: '/admin' });
        } else if (prof?.role === 'assistant') {
          setStaffPortal({ label: 'واجهة الكاشير', to: '/pos' });
        } else if (prof?.role === 'driver') {
          setStaffPortal({ label: 'واجهة الدلفري', to: '/driver' });
        } else {
          setStaffPortal(null);
        }
      } catch {
        if (!cancelled) setStaffPortal(null);
      }
    };

    void checkStaff();
    const { data: sub } = supabase.auth.onAuthStateChange(() => {
      void checkStaff();
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Auth form
  const [regName, setRegName] = useState(customer?.name ?? '');
  const [regPhone, setRegPhone] = useState(customer?.phone ?? '');
  const [regInvite, setRegInvite] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  // Tracking
  const [tracked, setTracked] = useState<OrderTracking | null>(null);
  const [trackError, setTrackError] = useState('');
  const [trackBusy, setTrackBusy] = useState(false);
  const [ratingVal, setRatingVal] = useState(5);
  const [ratingNote, setRatingNote] = useState('');
  const [ratingSaved, setRatingSaved] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout((window as unknown as { _nt?: number })._nt);
    (window as unknown as { _nt?: number })._nt = window.setTimeout(() => setToast(''), 2400);
  };

  const loadCatalog = useCallback(async () => {
    try {
      const data = await callRpc<HomeCatalog>('get_home_catalog');
      setCatalog(data);
      if (!selectedCategory && !selectedMood) setMenuItems(data.menu);
    } catch (err) {
      showToast(translateError(err));
    } finally {
      setLoading(false);
    }
  }, [selectedCategory, selectedMood]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Smooth scroll-reveal observer for editorial sections
  useEffect(() => {
    if (tab !== 'home') return;
    const els = document.querySelectorAll<HTMLElement>('.reveal-on-scroll');
    const obs = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            obs.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 },
    );
    els.forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [tab, catalog, menuItems.length]);

  useEffect(() => {
    const channel = supabase
      .channel('nectar-customer-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, () => {
        void loadCatalog();
        showToast('تم تحديث المنيو لحظياً');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, () => {
        void loadCatalog();
        showToast('تم تحديث حالة المحل');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'offers_packages' }, () => {
        void loadCatalog();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'extras' }, () => {
        void loadCatalog();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contacts' }, () => {
        void loadCatalog();
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders' }, (payload) => {
        const updatedId = (payload.new as { id?: number })?.id;
        if (updatedId && tracked?.id === updatedId && customer?.id) {
          void fetchOrderTracking(updatedId, customer.id);
        }
      })
      .subscribe((status) => setRealtimeLive(status === 'SUBSCRIBED'));

    return () => {
      void supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracked?.id, customer?.id]);

  const filterMenu = async (cat: string, mood: string) => {
    setSelectedCategory(cat);
    setSelectedMood(mood);
    setMenuLoading(true);
    try {
      const rows = await callRpc<MenuItem[]>('get_menu', {
        p_category: cat || null,
        p_mood: mood || null,
        p_only_available: false,
      });
      setMenuItems(rows);
    } catch (err) {
      showToast(translateError(err));
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    if (!regName.trim() || !regPhone.trim()) {
      setAuthError('يرجى إدخال الاسم ورقم الهاتف.');
      return;
    }
    setAuthBusy(true);
    try {
      const { isNew } = await registerOrLogin(regName, regPhone, regInvite);
      showToast(isNew ? 'أهلاً بك في نكتار!' : 'تم تسجيل دخولك بنجاح');
    } catch (err) {
      setAuthError(translateError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const fetchOrderTracking = async (orderId: number, custId: number) => {
    setTrackError('');
    setTrackBusy(true);
    setRatingSaved(false);
    try {
      const res = await callRpc<OrderTracking>('get_order_tracking', {
        p_order_id: orderId,
        p_customer_id: custId,
      });
      setTracked(res);
      setLastOrderId(res.id);
      if (res.rating) setRatingVal(res.rating);
      if (res.feedbackNote) setRatingNote(res.feedbackNote);
    } catch (err) {
      setTracked(null);
      setTrackError(translateError(err));
    } finally {
      setTrackBusy(false);
    }
  };

  const handleRate = async () => {
    if (!tracked || !customer) return;
    try {
      await callRpc('submit_order_rating', {
        p_order_id: tracked.id,
        p_rating: ratingVal,
        p_feedback_note: ratingNote.trim() || null,
      });
      setRatingSaved(true);
      showToast('شكراً لتقييمك!');
      await fetchOrderTracking(tracked.id, customer.id);
    } catch (err) {
      showToast(translateError(err));
    }
  };

  // Polling fallback every 15s while tracking an active order (in case mobile WS drops)
  useEffect(() => {
    if (tab !== 'track' || !tracked?.id || !customer?.id) return;
    if (tracked.status === 'completed' || tracked.status === 'cancelled') return;
    const t = window.setInterval(() => {
      void fetchOrderTracking(tracked.id, customer.id);
    }, 15000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, tracked?.id, tracked?.status, customer?.id]);

  const allCategories = [...new Set((catalog?.menu ?? []).map((m) => m.category))];
  const allMoods = [...new Set((catalog?.menu ?? []).flatMap((m) => m.mood_tags ?? []))];
  const s = catalog?.shopStatus;

  return (
    <div className="min-h-screen bg-[#fafbf7] text-[#182218] pb-24">
      {/* Juicy opening animation curtain */}
      {showSplash && <IntroSplash onDone={() => setShowSplash(false)} />}

      {/* Toast */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] bg-[#173a1f] text-white px-5 py-2.5 rounded-full text-sm font-bold shadow-xl">
          {toast}
        </div>
      )}

      {/* Top Promo Strip (Boost Juice signature!) */}
      {s?.firstOrderDiscountOn && (
        <div className="bg-[#173a1f] text-white text-center text-xs font-bold py-2 px-4">
          خصم <span className="text-[#ffd000]">{s.firstOrderDiscountPct}%</span> على أول طلبية من نكتار (على الأصناف فقط)
          <button
            onClick={() => goToTab('account')}
            className="underline mr-2 text-[#b4f26b] cursor-pointer"
          >
            سجّل الآن
          </button>
        </div>
      )}

      {/* Crisp White Navbar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b-2 border-[#e2e8d9]">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {tab !== 'home' && (
              <button
                onClick={goBackTab}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] font-extrabold text-xs cursor-pointer"
                aria-label="رجوع"
                title="رجوع للخطوة السابقة"
              >
                <ChevronRight className="w-4 h-4" />
                <span>رجوع</span>
              </button>
            )}
            <button
              onClick={() => goToTab('home')}
              className="flex items-center gap-2 cursor-pointer min-w-0"
            >
            <div className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-2xl bg-[#6ec425] flex items-center justify-center shadow-[0_3px_0_#4a8d11]">
              <span className="font-display font-black text-[#112613] text-base sm:text-lg">ن</span>
            </div>
            <div className="text-right min-w-0">
              <div className="font-display font-black text-lg sm:text-xl leading-none text-[#173a1f] whitespace-nowrap">
                نكتار <span className="text-[#6ec425]">.</span>
              </div>
              <div className="flex items-center gap-1 text-[10px] sm:text-[11px] text-[#5b695c] font-semibold mt-0.5 whitespace-nowrap">
                <span className={`w-1.5 h-1.5 sm:w-2 sm:h-2 shrink-0 rounded-full ${realtimeLive ? 'bg-[#6ec425]' : 'bg-[#ffd000]'}`} />
                {s ? `${s.openTime} – ${s.closeTime}` : 'NECTAR'}
              </div>
            </div>
            </button>
          </div>

          {/* Desktop nav */}
          <nav className="hidden md:flex items-center gap-2 text-sm font-bold">
            <button
              onClick={() => goToTab('home')}
              className={`px-4 py-2 rounded-full cursor-pointer transition ${
                tab === 'home' ? 'bg-[#eef7e4] text-[#173a1f]' : 'text-[#5b695c] hover:text-[#173a1f]'
              }`}
            >
              المنيو
            </button>
            <button
              onClick={() => setBuilderOpen(true)}
              className="px-4 py-2 rounded-full text-[#ec2a6e] hover:bg-[#fdebf2] cursor-pointer transition"
            >
              صمّم كوكتيلك
            </button>
            <button
              onClick={() => {
                goToTab('track');
                if (customer && lastOrderId) {
                  void fetchOrderTracking(lastOrderId, customer.id);
                }
              }}
              className={`px-4 py-2 rounded-full cursor-pointer transition ${
                tab === 'track' ? 'bg-[#eef7e4] text-[#173a1f]' : 'text-[#5b695c] hover:text-[#173a1f]'
              }`}
            >
              تتبّع الطلب
            </button>
            <button
              onClick={() => {
                goToTab('account');
                void refreshProfile();
              }}
              className={`px-4 py-2 rounded-full cursor-pointer transition ${
                tab === 'account' ? 'bg-[#eef7e4] text-[#173a1f]' : 'text-[#5b695c] hover:text-[#173a1f]'
              }`}
            >
              نادي الولاء
            </button>
          </nav>

          <div className="flex items-center gap-2">
            {s && (
              <span
                className={`hidden sm:inline-flex items-center px-3 py-1.5 rounded-full text-xs font-extrabold border-2 ${
                  s.isOpen
                    ? 'bg-[#eef7e4] border-[#6ec425] text-[#173a1f]'
                    : 'bg-[#ffe6ed] border-[#f693b0] text-[#9b1c3f]'
                }`}
              >
                {s.isOpen ? 'مفتوح الآن' : 'مغلق الآن'}
              </span>
            )}
            {staffPortal && (
              <Link
                to={staffPortal.to}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-full bg-[#173a1f] text-[#ffd000] font-display font-extrabold text-xs sm:text-sm whitespace-nowrap shadow-[0_3px_0_#0b1f10]"
              >
                <LayoutDashboard className="w-4 h-4 shrink-0" />
                <span>{staffPortal.label}</span>
              </Link>
            )}
            <button
              onClick={() => setCartOpen(true)}
              className="pop-btn-orange shrink-0 inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-full font-display font-extrabold text-xs sm:text-sm cursor-pointer whitespace-nowrap"
            >
              <ShoppingBag className="w-4 h-4 shrink-0" />
              <span>{count > 0 ? `${count} • ${formatMoney(subtotal)}` : 'السلة'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 pt-5 space-y-8">
        {/* HOME */}
        {tab === 'home' && (
          <>
            {/* Boost-style bold lime-green Hero Banner */}
            <section className="rounded-[2rem] bg-[#6ec425] overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-center pop-shadow">
              <div className="lg:col-span-6 p-6 sm:p-10 space-y-4">
                <div className="inline-block px-3.5 py-1 rounded-full bg-[#173a1f] text-[#ffd000] text-xs font-extrabold anim-rise" style={{ animationDelay: '0.05s' }}>
                  عصائر طبيعية 100% يومياً
                </div>
                <h1 className="text-3xl sm:text-5xl font-black text-[#112613] leading-[1.15] anim-rise" style={{ animationDelay: '0.14s' }}>
                  طعم الفريش<br />يلي بيفرفش يومك
                </h1>
                <p className="text-sm sm:text-base font-semibold text-[#173a1f]/90 max-w-md anim-rise" style={{ animationDelay: '0.22s' }}>
                  كوكتيلات، عصائر طبيعية، سموذي بروتين وطاقة، قشاطي، ووافل وبوظة — جاهزة توصلك أو بتاخدها بدقيقة.
                </p>
                <div className="flex flex-wrap gap-3 pt-1 anim-rise" style={{ animationDelay: '0.3s' }}>
                  <a
                    href="#menu-section"
                    className="pop-btn-orange font-display font-extrabold px-6 py-3.5 rounded-full text-sm inline-flex items-center gap-2"
                  >
                    اطلب من المنيو
                    <ArrowLeft className="w-4 h-4" />
                  </a>
                  <button
                    onClick={() => setBuilderOpen(true)}
                    className="pop-btn-dark font-display font-extrabold px-6 py-3.5 rounded-full text-sm inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Blend className="w-4 h-4 text-[#ffd000]" />
                    صمّم كوكتيلك
                  </button>
                </div>
              </div>

              <div className="lg:col-span-6 h-64 sm:h-80 lg:h-full min-h-[260px] overflow-hidden">
                <SmartImage
                  src={STATIC_IMAGES.heroDrinks}
                  alt="مجموعة عصائر نكتار الطازجة"
                  fallbackBg="bg-[#5bb018]"
                  fallbackLabel="صورة الهيرو الرئيسية (أكواب عصائر نكتار)"
                  darkFallback
                  eager
                  className="w-full h-full anim-float"
                  imgClassName="object-cover"
                />
              </div>
            </section>

            {/* Scrolling Brand Ribbon (international juice-bar feel) */}
            <div className="overflow-hidden rounded-full bg-[#173a1f] text-[#ffd000] py-2.5 select-none">
              <div className="flex whitespace-nowrap gap-8 font-display font-extrabold text-xs sm:text-sm anim-marquee w-max">
                <span>عصائر طبيعية 100%</span>
                <span className="text-[#6ec425]">•</span>
                <span>كوكتيلات طبقات فخمة</span>
                <span className="text-[#6ec425]">•</span>
                <span>سموذي جيم وبروتين</span>
                <span className="text-[#6ec425]">•</span>
                <span>وافل لوتس وبوظة</span>
                <span className="text-[#6ec425]">•</span>
                <span>توصيل سريع أو استلام من المحل</span>
                <span className="text-[#6ec425]">•</span>
                <span>عصائر طبيعية 100%</span>
                <span className="text-[#6ec425]">•</span>
                <span>كوكتيلات طبقات فخمة</span>
                <span className="text-[#6ec425]">•</span>
                <span>سموذي جيم وبروتين</span>
                <span className="text-[#6ec425]">•</span>
                <span>وافل لوتس وبوظة</span>
                <span className="text-[#6ec425]">•</span>
                <span>توصيل سريع أو استلام من المحل</span>
              </div>
            </div>

            {/* Interactive Swipeable Stacked Card Deck */}
            {catalog && catalog.menu.length > 0 && (
              <div className="reveal-on-scroll is-visible">
                <FeaturedDrinkDeck
                  items={catalog.menu}
                  onAdd={(item, sizeLabel, unitPrice) => {
                    addItem({
                      key: `item-${item.id}-${sizeLabel}`,
                      kind: 'menu',
                      itemId: item.id,
                      name: item.name,
                      size: sizeLabel,
                      unitPrice,
                    });
                    showToast(`أُضيف "${item.name}" (${sizeLabel})`);
                  }}
                />
              </div>
            )}

            {/* Menu Section */}
            <section id="menu-section" className="space-y-4 reveal-on-scroll">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <span className="text-xs font-extrabold text-[#4f9612]">القائمة اليومية</span>
                  <h2 className="text-2xl sm:text-3xl font-black text-[#173a1f]">اختر مشروبك المفضّل</h2>
                </div>
                <button
                  onClick={() => void loadCatalog()}
                  className="text-xs font-bold text-[#5b695c] hover:text-[#173a1f] inline-flex items-center gap-1.5 bg-white border-2 border-[#e2e8d9] px-3 py-1.5 rounded-full cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  تحديث القائمة
                </button>
              </div>

              {/* Bold category pills */}
              <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                <button
                  onClick={() => void filterMenu('', selectedMood)}
                  className={`shrink-0 px-5 py-2.5 rounded-full text-sm font-extrabold border-2 cursor-pointer transition ${
                    !selectedCategory
                      ? 'bg-[#173a1f] text-white border-[#173a1f]'
                      : 'bg-white border-[#e2e8d9] text-[#182218] hover:border-[#6ec425]'
                  }`}
                >
                  الكل
                </button>
                {allCategories.map((cat) => {
                  const th = getCategoryTheme(cat);
                  return (
                    <button
                      key={cat}
                      onClick={() => void filterMenu(cat, selectedMood)}
                      className={`shrink-0 px-5 py-2.5 rounded-full text-sm font-extrabold border-2 cursor-pointer transition ${
                        selectedCategory === cat
                          ? th.chipActive
                          : 'bg-white border-[#e2e8d9] text-[#182218] hover:border-[#6ec425]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              {/* Mood Bar */}
              {allMoods.length > 0 && (
                <div className="bg-white border-2 border-[#e2e8d9] rounded-2xl p-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
                  <span className="shrink-0 text-xs font-black text-[#ec2a6e] px-2">مزاجي اليوم؟</span>
                  <button
                    onClick={() => void filterMenu(selectedCategory, '')}
                    className={`shrink-0 px-3 py-1 rounded-full text-xs font-bold border cursor-pointer ${
                      !selectedMood
                        ? 'bg-[#173a1f] text-white border-[#173a1f]'
                        : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                    }`}
                  >
                    الكل
                  </button>
                  {allMoods.map((mood) => (
                    <button
                      key={mood}
                      onClick={() => void filterMenu(selectedCategory, mood)}
                      className={`shrink-0 px-3 py-1 rounded-full text-xs font-bold border cursor-pointer ${
                        selectedMood === mood
                          ? 'bg-[#ec2a6e] text-white border-[#ec2a6e]'
                          : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218] hover:border-[#ec2a6e]'
                      }`}
                    >
                      {mood}
                    </button>
                  ))}
                </div>
              )}

              {/* Boost-style Product Cards */}
              {loading || menuLoading ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-80 rounded-[1.75rem] bg-[#eef2e6] animate-pulse" />
                  ))}
                </div>
              ) : menuItems.length === 0 ? (
                <div className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-10 text-center text-[#5b695c] font-bold">
                  لا توجد أصناف مطابقة للفلتر الحالي.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {menuItems.map((item) => {
                    const th = getCategoryTheme(item.category);
                    return (
                      <article
                        key={item.id}
                        className={`rounded-[1.75rem] bg-white border-2 border-[#e2e8d9] overflow-hidden flex flex-col justify-between pop-shadow transition hover:-translate-y-1 hover:border-[#6ec425] ${
                          item.out_of_stock ? 'opacity-60' : ''
                        }`}
                      >
                        <div>
                          <div className="relative">
                            <SmartImage
                              src={getMenuImage(item)}
                              alt={item.name}
                              fallbackBg={th.bg}
                              fallbackLabel={item.name}
                              blendCutout
                              className="w-full aspect-square p-3"
                              imgClassName="object-contain"
                            />
                            <span
                              className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[10px] font-extrabold ${th.badge}`}
                            >
                              {item.out_of_stock ? 'نفذ مؤقتاً' : th.label}
                            </span>
                          </div>

                          <div className="px-4 pt-3 pb-2">
                            <div className={`text-[11px] font-extrabold ${th.accentText}`}>
                              {item.category}
                            </div>
                            <h3 className="text-base font-black text-[#173a1f] mt-0.5 leading-snug">
                              {item.name}
                            </h3>
                            {item.ingredients && (
                              <p className="text-xs text-[#5b695c] mt-1 line-clamp-2">
                                {item.ingredients}
                              </p>
                            )}
                            <div className="flex flex-wrap gap-1.5 mt-2 text-[11px] font-bold text-[#173a1f]">
                              {item.calories != null && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#f1f4ea]">
                                  <Flame className="w-3 h-3 text-[#ff6b00]" />
                                  {item.calories} سعرة
                                </span>
                              )}
                              {item.protein != null && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#eef7e4]">
                                  <Dumbbell className="w-3 h-3 text-[#4f9612]" />
                                  {item.protein}g
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="px-4 pb-4 pt-2 space-y-1.5">
                          {(item.sizes ?? []).map((sz) => (
                            <div
                              key={sz.label}
                              className="flex items-center justify-between bg-[#fafbf7] border border-[#e2e8d9] rounded-xl px-2.5 py-1.5 text-xs"
                            >
                              <div className="font-bold">
                                <span className="text-[#173a1f]">{sz.label}</span>
                                <span className="text-[#9aa59a] mx-1">•</span>
                                <span className="text-[#d95400] font-extrabold">{formatMoney(sz.price)}</span>
                              </div>
                              <button
                                disabled={item.out_of_stock}
                                onClick={() => {
                                  addItem({
                                    key: `item-${item.id}-${sz.label}`,
                                    kind: 'menu',
                                    itemId: item.id,
                                    name: item.name,
                                    size: sz.label,
                                    unitPrice: Number(sz.price),
                                  });
                                  showToast(`أُضيف "${item.name}" (${sz.label})`);
                                }}
                                className="w-7 h-7 rounded-lg bg-[#6ec425] text-[#112613] hover:bg-[#5eb01b] flex items-center justify-center disabled:opacity-40 cursor-pointer"
                              >
                                <Plus className="w-4 h-4" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Offers Band (Boost yellow color-block!) */}
            {catalog && catalog.offers.length > 0 && (
              <section className="rounded-[2rem] bg-[#ffd000] p-5 sm:p-8 space-y-4 pop-shadow reveal-on-scroll">
                <div>
                  <span className="inline-block px-3 py-1 rounded-full bg-[#173a1f] text-white text-[11px] font-extrabold">
                    عروض نكتار
                  </span>
                  <h2 className="text-2xl sm:text-3xl font-black text-[#173a1f] mt-2">
                    وفّر أكثر مع الباقات الجاهزة
                  </h2>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {catalog.offers.map((offer) => (
                    <div
                      key={offer.id}
                      className="rounded-3xl bg-white overflow-hidden border-2 border-[#173a1f]/10 flex flex-col pop-shadow"
                    >
                      <SmartImage
                        src={getOfferImage(offer)}
                        alt={offer.title}
                        fallbackBg={offer.type === 'offer' ? 'bg-[#fff4e5]' : 'bg-[#fdebf2]'}
                        fallbackLabel={offer.title}
                        className="w-full aspect-video"
                        imgClassName="object-cover"
                      />
                      <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                        <div>
                          <span className="text-[11px] font-extrabold text-[#ec2a6e]">
                            {offer.type === 'offer' ? 'عرض خاص' : 'باقة عائلية'}
                          </span>
                          <h3 className="text-lg font-black text-[#173a1f]">{offer.title}</h3>
                          <p className="text-xs text-[#5b695c] mt-1">{offer.description}</p>
                        </div>
                        <div className="flex items-center justify-between pt-2 border-t border-[#e2e8d9]">
                          <div>
                            {offer.old_price && (
                              <span className="text-xs line-through text-[#8c998d] ml-2">
                                {formatMoney(offer.old_price)}
                              </span>
                            )}
                            <span className="text-lg font-black text-[#d95400]">
                              {formatMoney(offer.price)}
                            </span>
                          </div>
                          <button
                            onClick={() => {
                              addItem({
                                key: `offer-${offer.id}`,
                                kind: 'offer',
                                offerId: offer.id,
                                name: offer.title,
                                size: offer.type === 'offer' ? 'عرض' : 'باقة',
                                unitPrice: Number(offer.price),
                              });
                              showToast(`أُضيف "${offer.title}" للسلة`);
                            }}
                            className="pop-btn-orange px-4 py-2 rounded-full font-display font-extrabold text-xs cursor-pointer"
                          >
                            + أضف للسلة
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Custom Cocktail CTA Banner (Boost berry-pink block!) */}
            <section className="rounded-[2rem] bg-[#ec2a6e] text-white overflow-hidden grid grid-cols-1 md:grid-cols-12 items-center pop-shadow reveal-on-scroll">
              <div className="md:col-span-7 p-6 sm:p-9 space-y-3">
                <span className="inline-block px-3 py-1 rounded-full bg-white text-[#ec2a6e] text-xs font-black">
                  على كيفك تماماً
                </span>
                <h2 className="text-2xl sm:text-4xl font-black leading-tight">
                  اصنع خلطتك الخاصة بلمسة واحدة
                </h2>
                <p className="text-sm text-white/90 max-w-md">
                  اختر الفواكه يلي بتحبها، درجة السكر والثلج، القوام، وضيف الإضافات المفضّلة — وسنحضّره فريش فوراً!
                </p>
                <button
                  onClick={() => setBuilderOpen(true)}
                  className="bg-[#ffd000] text-[#173a1f] font-display font-black px-6 py-3 rounded-full text-sm shadow-[0_4px_0_#c99f00] hover:bg-[#ffda2b] cursor-pointer mt-1"
                >
                  افتح مصمّم الكوكتيل
                </button>
              </div>
              <div className="md:col-span-5 h-56 md:h-full min-h-[220px]">
                <SmartImage
                  src={STATIC_IMAGES.customCocktailBanner}
                  alt="مكونات الكوكتيل الطازجة"
                  fallbackBg="bg-[#d61f60]"
                  fallbackLabel="بانر مصمّم الكوكتيل"
                  darkFallback
                  className="w-full h-full"
                  imgClassName="object-cover"
                />
              </div>
            </section>

            {/* Contacts */}
            {catalog && catalog.contacts.length > 0 && (
              <section className="rounded-3xl bg-white border-2 border-[#e2e8d9] p-5 pop-shadow">
                <h3 className="text-base font-black text-[#173a1f] mb-3 flex items-center gap-2">
                  <Phone className="w-4 h-4 text-[#ff6b00]" />
                  تواصل معنا مباشرة
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {catalog.contacts.map((c) => (
                    <a
                      key={c.id}
                      href={`tel:${c.phone.replace(/[^0-9+]/g, '')}`}
                      className="flex items-center justify-between bg-[#fafbf7] border-2 border-[#e2e8d9] hover:border-[#6ec425] rounded-2xl px-4 py-3 text-sm"
                    >
                      <span className="font-bold text-[#173a1f]">{c.label}</span>
                      <span dir="ltr" className="font-mono font-extrabold text-[#4f9612]">
                        {c.phone}
                      </span>
                    </a>
                  ))}
                </div>
              </section>
            )}

            {/* Clean customer-only footer (NO admin/staff links exposed!) */}
            <footer className="pt-2 pb-6 text-center text-xs font-bold text-[#5b695c]">
              <div className="text-[11px] opacity-80">نكتار - Nectar • عصائر طبيعية يومياً</div>
            </footer>
          </>
        )}

        {/* ACCOUNT / LOYALTY (Vibe Club inspired!) */}
        {tab === 'account' && (
          <section className="max-w-xl mx-auto space-y-4">
            <div className="rounded-[2rem] bg-white border-2 border-[#e2e8d9] p-6 pop-shadow">
              <div className="flex items-center gap-4 mb-5">
                <SmartImage
                  src={STATIC_IMAGES.loyaltyCup}
                  alt="نادي نكتار"
                  fallbackBg="bg-[#eef7e4]"
                  fallbackLabel="كوب الولاء"
                  blendCutout
                  className="w-20 h-20 rounded-2xl shrink-0"
                  imgClassName="object-contain p-1"
                />
                <div>
                  <span className="text-xs font-extrabold text-[#4f9612]">نادي نكتار</span>
                  <h2 className="text-2xl font-black text-[#173a1f]">حسابي وبطاقة الأختام</h2>
                  <p className="text-xs text-[#5b695c]">اجمع الأختام وشارك كودك مع أصدقائك</p>
                </div>
              </div>

              {!customer ? (
                <form onSubmit={handleAuth} className="space-y-3">
                  <div>
                    <label className="text-xs font-extrabold text-[#173a1f]">الاسم</label>
                    <input
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="مثال: محمد"
                      className="mt-1 w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-extrabold text-[#173a1f]">رقم الهاتف</label>
                    <input
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      placeholder="مثال: 0988112233"
                      className="mt-1 w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-extrabold text-[#173a1f]">كود دعوة صديق (اختياري)</label>
                    <input
                      value={regInvite}
                      onChange={(e) => setRegInvite(e.target.value.toUpperCase())}
                      placeholder="مثال: NCA6AB36"
                      className="mt-1 w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm uppercase outline-none focus:border-[#6ec425]"
                    />
                  </div>
                  {authError && (
                    <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-xs font-bold p-3">
                      {authError}
                    </div>
                  )}
                  <button
                    disabled={authBusy}
                    className="w-full pop-btn-green font-display font-extrabold py-3.5 rounded-2xl cursor-pointer disabled:opacity-60"
                  >
                    {authBusy ? 'جاري التسجيل…' : 'تسجيل / دخول'}
                  </button>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between bg-[#fafbf7] border-2 border-[#e2e8d9] rounded-2xl p-4">
                    <div>
                      <div className="font-black text-lg text-[#173a1f]">{customer.name}</div>
                      <div dir="ltr" className="text-xs text-[#5b695c] font-mono text-right">
                        {customer.phone}
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#2c6610] bg-[#eef7e4] border border-[#6ec425]/50 px-3 py-1.5 rounded-xl shrink-0">
                      <Check className="w-3.5 h-3.5" />
                      محفوظ تلقائياً
                    </span>
                  </div>

                  {/* Vibe Club style Stamp Card */}
                  <div className="rounded-2xl bg-[#6ec425] p-5 text-[#112613] pop-shadow">
                    <div className="flex items-center justify-between mb-3">
                      <span className="font-black text-base">بطاقة الأختام</span>
                      <span className="px-2.5 py-0.5 rounded-full bg-[#173a1f] text-[#ffd000] text-xs font-extrabold">
                        {customer.stamps} / {profile?.stampGoal ?? s?.stampGoal ?? 6}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {Array.from({ length: profile?.stampGoal ?? s?.stampGoal ?? 6 }).map((_, idx) => {
                        const filled = idx < customer.stamps;
                        return (
                          <div
                            key={idx}
                            className={`w-11 h-11 rounded-full flex items-center justify-center font-black text-base ${
                              filled
                                ? 'bg-[#173a1f] text-[#ffd000]'
                                : 'bg-white/40 border-2 border-dashed border-[#173a1f]/40 text-[#173a1f]/60'
                            }`}
                          >
                            {filled ? <Star className="w-5 h-5 fill-[#ffd000]" /> : idx + 1}
                          </div>
                        );
                      })}
                    </div>
                    <div className="text-xs font-bold mt-3">
                      {profile?.stampRewardReady
                        ? 'بطاقتك مكتملة! اطلب مكافأتك من المحل.'
                        : `باقي ${profile?.stampsRemaining ?? Math.max((s?.stampGoal ?? 6) - customer.stamps, 0)} ختم للهدية.`}
                    </div>
                  </div>

                  <div className="bg-[#fff9e0] border-2 border-[#ffd000] rounded-2xl p-4 flex items-center justify-between gap-2 min-w-0">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#7c3f1c]">
                        كود الدعوة الخاص فيك ({profile?.invitedCount ?? 0} دعوة)
                      </div>
                      <div dir="ltr" className="font-mono text-lg sm:text-xl font-black text-[#173a1f] text-right truncate">
                        {customer.invite_code}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        void navigator.clipboard.writeText(customer.invite_code);
                        setCopiedCode(true);
                        showToast('تم نسخ كود الدعوة');
                        setTimeout(() => setCopiedCode(false), 1800);
                      }}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#173a1f] text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      {copiedCode ? <Check className="w-4 h-4 text-[#b4f26b]" /> : <Copy className="w-4 h-4" />}
                      نسخ
                    </button>
                  </div>

                  {profile?.eligibleForFirstOrderDiscount && (
                    <div className="rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] text-xs p-3 font-extrabold">
                      حسابك مؤهل لخصم أول طلبية ({profile.firstOrderDiscountPct}% على الأصناف فقط).
                    </div>
                  )}

                  {customer.is_blocked && (
                    <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-xs p-3 font-extrabold">
                      هذا الحساب محظور حالياً ولا يمكنه إنشاء طلبات جديدة.
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {/* TRACK ORDER */}
        {tab === 'track' && (
          <section className="max-w-xl mx-auto space-y-4">
            <div className="rounded-[2rem] bg-white border-2 border-[#e2e8d9] p-6 space-y-4 pop-shadow">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-2xl font-black text-[#173a1f]">تتبّع طلبك مباشرة</h2>
                {customer && lastOrderId && (
                  <button
                    onClick={() => void fetchOrderTracking(lastOrderId, customer.id)}
                    disabled={trackBusy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] font-extrabold text-xs cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${trackBusy ? 'animate-spin' : ''}`} />
                    {trackBusy ? 'جاري التحديث…' : 'تحديث الحالة'}
                  </button>
                )}
              </div>

              {!customer ? (
                <div className="text-sm text-[#5b695c] space-y-3">
                  <p>سجّل دخولك أولاً لتتبّع طلباتك وتقييمها.</p>
                  <button
                    onClick={() => goToTab('account')}
                    className="pop-btn-green font-display font-extrabold px-5 py-2.5 rounded-full text-sm cursor-pointer"
                  >
                    الذهاب لحسابي
                  </button>
                </div>
              ) : !lastOrderId && !tracked ? (
                <div className="rounded-2xl bg-[#fafbf7] border-2 border-dashed border-[#d4dcc8] p-6 text-center space-y-3">
                  <p className="text-sm font-bold text-[#5b695c]">
                    لا يوجد طلب نشط حالياً على هذا الجهاز — تصفّح المنيو واطلب مشروبك المفضّل!
                  </p>
                  <button
                    onClick={() => goToTab('home')}
                    className="pop-btn-orange font-display font-extrabold px-5 py-2.5 rounded-full text-sm cursor-pointer"
                  >
                    تصفّح المنيو
                  </button>
                </div>
              ) : (
                <>
                  {trackError && (
                    <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-xs font-bold p-3">
                      {trackError}
                    </div>
                  )}

                  {tracked && (
                    <div className="rounded-2xl bg-[#fafbf7] border-2 border-[#e2e8d9] p-4 space-y-4">
                      <div className="flex items-start justify-between gap-2 flex-wrap">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black text-lg text-[#173a1f]">
                              {tracked.status === 'completed' || tracked.status === 'cancelled'
                                ? 'آخر طلب لك'
                                : 'طلبك الحالي'}
                            </span>
                            <span
                              dir="ltr"
                              className="px-2 py-0.5 rounded-lg bg-white border border-[#d4dcc8] text-[11px] font-mono font-extrabold text-[#5b695c]"
                            >
                              {formatCustomerOrderCode(tracked.id)}
                            </span>
                          </div>
                          {tracked.createdAt && (
                            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#5b695c]">
                              <Clock className="w-3.5 h-3.5 text-[#4f9612]" />
                              <span>وقت الطلب: {formatOrderTime(tracked.createdAt)}</span>
                            </div>
                          )}
                        </div>
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-extrabold border-2 ${ORDER_STATUS_META[tracked.status].bg} ${ORDER_STATUS_META[tracked.status].color}`}
                        >
                          {ORDER_STATUS_META[tracked.status].label}
                        </span>
                      </div>

                      {tracked.status !== 'cancelled' && (
                        <div className="grid grid-cols-3 gap-2 text-center text-[11px] font-extrabold">
                          {[
                            { step: 1, label: 'قيد التحضير' },
                            { step: 2, label: 'مع التوصيل' },
                            { step: 3, label: 'تم التسليم' },
                          ].map((st) => {
                            const active = ORDER_STATUS_META[tracked.status].step >= st.step;
                            return (
                              <div key={st.step} className="space-y-1.5">
                                <div className={`h-2.5 rounded-full ${active ? 'bg-[#6ec425]' : 'bg-[#e2e8d9]'}`} />
                                <div className={active ? 'text-[#173a1f]' : 'text-[#8c998d]'}>{st.label}</div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      <OrderItemsList items={(tracked as { items?: unknown }).items} compact />

                      <div className="text-xs space-y-1.5 bg-white border border-[#e2e8d9] rounded-xl p-3">
                        <div className="flex justify-between">
                          <span className="text-[#5b695c]">قيمة الأصناف</span>
                          <span className="font-bold">{formatMoney(tracked.subtotal)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#5b695c]">الخصم</span>
                          <span className="font-bold">{formatMoney(tracked.discount)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#5b695c]">التوصيل</span>
                          <span className="font-bold">{formatMoney(tracked.deliveryFee)}</span>
                        </div>
                        <div className="flex justify-between text-sm font-black border-t border-[#e2e8d9] pt-2 mt-1">
                          <span>الإجمالي</span>
                          <span className="text-[#d95400]">{formatMoney(tracked.total)}</span>
                        </div>
                      </div>

                      {tracked.status === 'completed' && (
                        <div className="border-t border-[#e2e8d9] pt-3 space-y-2.5">
                          <div className="text-sm font-extrabold text-[#173a1f]">
                            {tracked.rating ? 'تقييمك لهذا الطلب:' : 'قيّم تجربتك معنا'}
                          </div>
                          <div className="flex gap-1">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <button key={n} onClick={() => setRatingVal(n)} className="p-1 cursor-pointer">
                                <Star
                                  className={`w-7 h-7 ${
                                    n <= ratingVal ? 'fill-[#ffd000] text-[#e0b200]' : 'text-[#d4dcc8]'
                                  }`}
                                />
                              </button>
                            ))}
                          </div>
                          <textarea
                            rows={2}
                            value={ratingNote}
                            onChange={(e) => setRatingNote(e.target.value)}
                            placeholder="اكتب رأيك أو ملاحظتك (اختياري)…"
                            className="w-full rounded-xl bg-white border-2 border-[#e2e8d9] px-3 py-2 text-sm outline-none focus:border-[#6ec425]"
                          />
                          <button
                            onClick={handleRate}
                            className="w-full pop-btn-green font-display font-extrabold py-2.5 rounded-xl text-sm cursor-pointer"
                          >
                            {ratingSaved ? 'تم حفظ التقييم' : 'إرسال التقييم'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        )}
      </main>

      {/* Mobile Bottom Nav */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t-2 border-[#e2e8d9]">
        <div className="max-w-lg mx-auto grid grid-cols-5 py-1.5 px-1">
          <button
            onClick={() => goToTab('home')}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-extrabold py-1 cursor-pointer ${
              tab === 'home' ? 'text-[#4f9612]' : 'text-[#5b695c]'
            }`}
          >
            <Home className="w-5 h-5" />
            المنيو
          </button>
          <button
            onClick={() => setBuilderOpen(true)}
            className="flex flex-col items-center gap-0.5 text-[10px] font-extrabold py-1 text-[#ec2a6e] cursor-pointer"
          >
            <Blend className="w-5 h-5" />
            صمّم
          </button>
          <button
            onClick={() => setCartOpen(true)}
            className="relative flex flex-col items-center -mt-4 cursor-pointer"
          >
            <div className="w-12 h-12 rounded-2xl pop-btn-orange flex items-center justify-center border-2 border-white">
              <ShoppingBag className="w-5 h-5" />
              {count > 0 && (
                <span className="absolute -top-1 left-2 min-w-5 h-5 px-1 rounded-full bg-[#173a1f] text-white text-[10px] font-black flex items-center justify-center">
                  {count}
                </span>
              )}
            </div>
            <span className="text-[10px] font-extrabold text-[#d95400] mt-0.5">السلة</span>
          </button>
          <button
            onClick={() => {
              goToTab('track');
              if (customer && lastOrderId) {
                void fetchOrderTracking(lastOrderId, customer.id);
              }
            }}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-extrabold py-1 cursor-pointer ${
              tab === 'track' ? 'text-[#4f9612]' : 'text-[#5b695c]'
            }`}
          >
            <Package className="w-5 h-5" />
            طلباتي
          </button>
          <button
            onClick={() => {
              goToTab('account');
              void refreshProfile();
            }}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-extrabold py-1 cursor-pointer ${
              tab === 'account' ? 'text-[#4f9612]' : 'text-[#5b695c]'
            }`}
          >
            <User className="w-5 h-5" />
            حسابي
          </button>
        </div>
      </nav>

      <CocktailBuilder
        open={builderOpen}
        extras={catalog?.extras ?? []}
        shopStatus={catalog?.shopStatus ?? null}
        onClose={() => setBuilderOpen(false)}
        onAdded={showToast}
      />
      <CartDrawer
        open={cartOpen}
        shopStatus={catalog?.shopStatus ?? null}
        onClose={() => setCartOpen(false)}
        onRequireAuth={() => goToTab('account')}
        onOrderCreated={(orderId) => {
          goToTab('track');
          if (customer) void fetchOrderTracking(orderId, customer.id);
        }}
      />
    </div>
  );
}
