import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Flame, Dumbbell, Plus, Hand, Play, Pause } from 'lucide-react';
import type { MenuItem } from '../lib/types';
import { getCategoryTheme, getMenuImage } from '../lib/media';
import { formatMoney } from '../lib/format';
import { SmartImage } from './SmartImage';

interface Props {
  items: MenuItem[];
  onAdd: (item: MenuItem, sizeLabel: string, unitPrice: number) => void;
}

const ACCENT_BACKDROPS = [
  { panel: 'bg-[#fff0dc]', border: 'border-[#ff9d4d]', accent: '#d95400', badge: 'bg-[#ff6b00] text-white' },
  { panel: 'bg-[#fdebf2]', border: 'border-[#f472a1]', accent: '#c91c59', badge: 'bg-[#ec2a6e] text-white' },
  { panel: 'bg-[#eaf7da]', border: 'border-[#7ec937]', accent: '#2c6610', badge: 'bg-[#173a1f] text-[#b4f26b]' },
  { panel: 'bg-[#fff8d6]', border: 'border-[#f0c419]', accent: '#7c3f1c', badge: 'bg-[#7c3f1c] text-[#ffe9b3]' },
];

/**
 * Responsive swipeable stacked card deck:
 * - Mobile (< lg): Image + title + calories + protein + size add buttons + arrows ALL fit in ONE viewport.
 * - Desktop (lg+): Editorial 2-column showcase with spacious card stack.
 * - Auto-play is OFF by default so drinks never flip away while the customer is reading or ordering.
 */
export function FeaturedDrinkDeck({ items, onAdd }: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [leavingDir, setLeavingDir] = useState<'left' | 'right' | null>(null);
  const [autoPlay, setAutoPlay] = useState(false);
  const startXRef = useRef<number | null>(null);
  const total = items.length;

  const advance = (dir: 'left' | 'right' = 'left') => {
    if (total <= 1 || leavingDir) return;
    setLeavingDir(dir);
    setDragX(0);
    window.setTimeout(() => {
      setActiveIndex((prev) => (prev + (dir === 'left' ? 1 : -1) + total) % total);
      setLeavingDir(null);
    }, 260);
  };

  useEffect(() => {
    if (!autoPlay || total <= 1 || dragging || leavingDir) return;
    const timer = window.setInterval(() => advance('left'), 4800);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, total, dragging, leavingDir, activeIndex]);

  if (!total) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow clicking buttons inside the card without triggering drag capture
    if ((e.target as HTMLElement).closest('button')) return;
    setAutoPlay(false);
    startXRef.current = e.clientX;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || startXRef.current === null) return;
    setDragX(e.clientX - startXRef.current);
  };

  const onPointerUp = () => {
    if (!dragging) return;
    setDragging(false);
    if (dragX < -65) {
      advance('left');
    } else if (dragX > 65) {
      advance('right');
    } else {
      setDragX(0);
    }
    startXRef.current = null;
  };

  const activeItem = items[activeIndex % total];
  const activeStyle = ACCENT_BACKDROPS[activeIndex % ACCENT_BACKDROPS.length];

  return (
    <section
      className={`rounded-[2rem] border-2 ${activeStyle.border} ${activeStyle.panel} p-4 sm:p-6 lg:p-9 transition-colors duration-500 pop-shadow overflow-hidden`}
    >
      {/* Top compact bar (shows on mobile & desktop) */}
      <div className="flex items-center justify-between gap-2 mb-4 lg:hidden">
        <span className={`px-3 py-1 rounded-full text-[11px] font-extrabold ${activeStyle.badge}`}>
          {String((activeIndex % total) + 1).padStart(2, '0')} / {String(total).padStart(2, '0')} • مختارات نكتار
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#5b695c]">
          <Hand className="w-3.5 h-3.5" />
          اسحب للتبديل
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-8 items-center">
        {/* Desktop Right Column (RTL): Editorial drink info & controls */}
        <div className="hidden lg:block lg:col-span-5 space-y-4 text-right">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`px-3 py-1 rounded-full text-xs font-extrabold ${activeStyle.badge}`}>
              الأكثر مبيعاً • {String((activeIndex % total) + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#5b695c]">
              <Hand className="w-3.5 h-3.5" />
              اسحب البطاقة لتبديل الصنف
            </span>
          </div>

          <div key={activeItem.id} className="space-y-2 anim-rise">
            <div className="text-xs font-black" style={{ color: activeStyle.accent }}>
              {activeItem.category}
            </div>
            <h2 className="text-3xl xl:text-4xl font-black text-[#173a1f] leading-tight">
              {activeItem.name}
            </h2>
            {activeItem.ingredients && (
              <p className="text-sm text-[#4a574b] font-medium leading-relaxed">
                {activeItem.ingredients}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2 text-xs font-extrabold text-[#173a1f]">
            {activeItem.calories != null && (
              <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-[#e2e8d9]">
                <Flame className="w-3.5 h-3.5 text-[#ff6b00]" />
                {activeItem.calories} سعرة
              </span>
            )}
            {activeItem.protein != null && (
              <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-[#e2e8d9]">
                <Dumbbell className="w-3.5 h-3.5 text-[#4f9612]" />
                {activeItem.protein}g بروتين
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {(activeItem.sizes ?? []).map((sz) => (
              <button
                key={sz.label}
                disabled={activeItem.out_of_stock}
                onClick={() => onAdd(activeItem, sz.label, Number(sz.price))}
                className="pop-btn-orange inline-flex items-center gap-2 px-4 py-2.5 rounded-full font-display font-extrabold text-sm cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-4 h-4" />
                {sz.label} • {formatMoney(sz.price)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5 pt-3">
            <button
              onClick={() => { setAutoPlay(false); advance('right'); }}
              aria-label="الصنف السابق"
              className="w-11 h-11 rounded-full bg-white border-2 border-[#173a1f]/15 hover:border-[#173a1f] flex items-center justify-center text-[#173a1f] cursor-pointer transition"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            <button
              onClick={() => { setAutoPlay(false); advance('left'); }}
              aria-label="الصنف التالي"
              className="w-11 h-11 rounded-full bg-[#173a1f] hover:bg-[#0f2915] flex items-center justify-center text-white cursor-pointer transition"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={() => setAutoPlay((p) => !p)}
              title={autoPlay ? 'إيقاف التقليب التلقائي' : 'تشغيل التقليب التلقائي'}
              className="px-3 h-11 rounded-full bg-white border-2 border-[#173a1f]/15 hover:border-[#173a1f] inline-flex items-center gap-1.5 text-xs font-extrabold text-[#173a1f] cursor-pointer"
            >
              {autoPlay ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {autoPlay ? 'إيقاف' : 'تلقائي'}
            </button>
            <div className="flex items-center gap-1.5 mr-1">
              {items.map((it, idx) => (
                <button
                  key={it.id}
                  onClick={() => { setAutoPlay(false); setActiveIndex(idx); }}
                  aria-label={it.name}
                  className={`h-2.5 rounded-full transition-all duration-300 cursor-pointer ${
                    idx === activeIndex % total ? 'w-7 bg-[#173a1f]' : 'w-2.5 bg-[#173a1f]/25 hover:bg-[#173a1f]/50'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Stacked Card Deck (unified self-contained card on mobile, sleek photo deck on desktop!) */}
        <div className="lg:col-span-7 flex flex-col items-center">
          <div className="relative w-full max-w-[340px] sm:max-w-[400px] h-[445px] sm:h-[455px] lg:h-[420px]">
            {[2, 1, 0].map((offset) => {
              const idx = (activeIndex + offset) % total;
              const item = items[idx];
              const th = getCategoryTheme(item.category);
              const isFront = offset === 0;

              let transform = '';
              let opacity = 1;

              if (isFront) {
                if (leavingDir === 'left') {
                  transform = 'translateX(-122%) rotate(-12deg) scale(0.92)';
                  opacity = 0;
                } else if (leavingDir === 'right') {
                  transform = 'translateX(122%) rotate(12deg) scale(0.92)';
                  opacity = 0;
                } else {
                  const rot = dragX * 0.04;
                  transform = `translateX(${dragX}px) rotate(${rot}deg) scale(1)`;
                }
              } else if (offset === 1) {
                const lift = leavingDir || Math.abs(dragX) > 40 ? 0.99 : 0.94;
                const shiftX = leavingDir ? 0 : -14;
                const shiftY = leavingDir ? 0 : 12;
                const tilt = leavingDir ? 0 : -4;
                transform = `translate(${shiftX}px, ${shiftY}px) rotate(${tilt}deg) scale(${lift})`;
                opacity = 0.94;
              } else {
                transform = 'translate(-26px, 22px) rotate(-8deg) scale(0.88)';
                opacity = 0.65;
              }

              return (
                <div
                  key={`${item.id}-${offset}`}
                  onPointerDown={isFront ? onPointerDown : undefined}
                  onPointerMove={isFront ? onPointerMove : undefined}
                  onPointerUp={isFront ? onPointerUp : undefined}
                  onPointerCancel={isFront ? onPointerUp : undefined}
                  style={{
                    transform,
                    opacity,
                    zIndex: 30 - offset * 10,
                  }}
                  className={`deck-card absolute inset-0 rounded-[1.85rem] bg-white border-2 border-[#e2e8d9] shadow-[0_14px_32px_rgba(23,58,31,0.14)] overflow-hidden flex flex-col ${
                    isFront ? 'cursor-grab' : 'pointer-events-none'
                  } ${isFront && dragging ? 'is-dragging' : ''}`}
                >
                  {/* Image container with min-h-0 so it NEVER crushes or clips the footer! */}
                  <div className={`relative flex-1 min-h-0 ${th.bg} flex items-center justify-center p-3`}>
                    <SmartImage
                      src={getMenuImage(item)}
                      alt={item.name}
                      fallbackBg="bg-transparent"
                      fallbackLabel={item.name}
                      blendCutout
                      eager
                      className="w-full h-full flex items-center justify-center"
                      imgClassName="object-contain pointer-events-none"
                    />
                    <span className={`absolute top-3 right-3 px-2.5 py-1 rounded-full text-[10px] font-extrabold ${th.badge}`}>
                      {item.out_of_stock ? 'نفذ مؤقتاً' : th.label}
                    </span>
                  </div>

                  {/* Desktop crisp footer (fixed shrink-0 height — zero slicing!) */}
                  <div className="hidden lg:flex shrink-0 px-5 py-3.5 bg-white border-t border-[#eef2e6] items-center justify-between gap-2">
                    <span className="font-display font-black text-base text-[#173a1f] truncate min-w-0">
                      {item.name}
                    </span>
                    <span className="text-sm font-black text-[#ff6b00] shrink-0">
                      {item.sizes?.[0] ? `من ${formatMoney(item.sizes[0].price)}` : ''}
                    </span>
                  </div>

                  {/* Mobile unified card footer: title + macros + size buttons ALL visible with the image! */}
                  <div className="lg:hidden shrink-0 px-3.5 py-3 bg-white border-t border-[#eef2e6] space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className={`text-[10px] font-extrabold ${th.accentText}`}>{item.category}</div>
                        <h3 className="font-display font-black text-[14.5px] text-[#173a1f] leading-snug line-clamp-2">
                          {item.name}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 text-[10px] font-extrabold text-[#173a1f]">
                        {item.calories != null && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[#f1f4ea]">
                            <Flame className="w-3 h-3 text-[#ff6b00]" />
                            {item.calories}
                          </span>
                        )}
                        {item.protein != null && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[#eef7e4]">
                            <Dumbbell className="w-3 h-3 text-[#4f9612]" />
                            {item.protein}g
                          </span>
                        )}
                      </div>
                    </div>

                    {item.ingredients && (
                      <p className="text-[11px] text-[#5b695c] truncate">{item.ingredients}</p>
                    )}

                    <div
                      className={`grid gap-1.5 ${
                        (item.sizes?.length ?? 0) === 1
                          ? 'grid-cols-1'
                          : (item.sizes?.length ?? 0) === 2
                            ? 'grid-cols-2'
                            : 'grid-cols-3'
                      }`}
                    >
                      {(item.sizes ?? []).map((sz) => (
                        <button
                          key={sz.label}
                          disabled={item.out_of_stock}
                          onClick={(e) => {
                            e.stopPropagation();
                            onAdd(item, sz.label, Number(sz.price));
                          }}
                          className="min-w-0 pop-btn-orange flex flex-col items-center justify-center gap-0.5 px-1.5 py-2 rounded-xl font-display cursor-pointer disabled:opacity-45 leading-tight text-center"
                        >
                          <span className="text-[11px] font-black truncate max-w-full">+ {sz.label}</span>
                          <span className="text-[10px] font-extrabold opacity-95 whitespace-nowrap">
                            {formatMoney(sz.price)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Mobile compact arrows right below the card (zero scrolling!) */}
          <div className="flex lg:hidden items-center justify-center gap-3 mt-7">
            <button
              onClick={() => { setAutoPlay(false); advance('right'); }}
              aria-label="الصنف السابق"
              className="w-10 h-10 rounded-full bg-white border-2 border-[#173a1f]/15 flex items-center justify-center text-[#173a1f] cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-1.5">
              {items.map((it, idx) => (
                <button
                  key={it.id}
                  onClick={() => { setAutoPlay(false); setActiveIndex(idx); }}
                  aria-label={it.name}
                  className={`h-2 rounded-full transition-all duration-300 cursor-pointer ${
                    idx === activeIndex % total ? 'w-6 bg-[#173a1f]' : 'w-2 bg-[#173a1f]/25'
                  }`}
                />
              ))}
            </div>
            <button
              onClick={() => { setAutoPlay(false); advance('left'); }}
              aria-label="الصنف التالي"
              className="w-10 h-10 rounded-full bg-[#173a1f] flex items-center justify-center text-white cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
