import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Flame, Dumbbell, Plus, Hand } from 'lucide-react';
import type { MenuItem } from '../lib/types';
import { getCategoryTheme, getMenuImage } from '../lib/media';
import { formatMoney } from '../lib/format';
import { SmartImage } from './SmartImage';

interface Props {
  items: MenuItem[];
  onAdd: (item: MenuItem, sizeLabel: string, unitPrice: number) => void;
}

const ACCENT_BACKDROPS = [
  { panel: 'bg-[#fff0dc]', border: 'border-[#ff9d4d]', accent: '#ff6b00', badge: 'bg-[#ff6b00] text-white' },
  { panel: 'bg-[#fdebf2]', border: 'border-[#f472a1]', accent: '#ec2a6e', badge: 'bg-[#ec2a6e] text-white' },
  { panel: 'bg-[#eaf7da]', border: 'border-[#7ec937]', accent: '#4f9612', badge: 'bg-[#173a1f] text-[#b4f26b]' },
  { panel: 'bg-[#fff8d6]', border: 'border-[#f0c419]', accent: '#b88200', badge: 'bg-[#7c3f1c] text-[#ffe9b3]' },
];

/**
 * World-class interactive stacked card deck:
 * Drag/swipe or tap arrows so the top drink card glides & tilts away,
 * smoothly pulling the next drink card up from behind it.
 */
export function FeaturedDrinkDeck({ items, onAdd }: Props) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [leavingDir, setLeavingDir] = useState<'left' | 'right' | null>(null);
  const startXRef = useRef<number | null>(null);
  const total = items.length;

  const advance = (dir: 'left' | 'right' = 'left') => {
    if (total <= 1 || leavingDir) return;
    setLeavingDir(dir);
    setDragX(0);
    window.setTimeout(() => {
      setActiveIndex((prev) => (prev + (dir === 'left' ? 1 : -1) + total) % total);
      setLeavingDir(null);
    }, 280);
  };

  // Gentle auto-play when idle so the user immediately sees the depth motion
  useEffect(() => {
    if (total <= 1 || dragging || leavingDir) return;
    const timer = window.setInterval(() => advance('left'), 5200);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total, dragging, leavingDir, activeIndex]);

  if (!total) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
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
    if (dragX < -75) {
      advance('left');
    } else if (dragX > 75) {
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
      className={`rounded-[2.25rem] border-2 ${activeStyle.border} ${activeStyle.panel} p-5 sm:p-8 lg:p-10 transition-colors duration-500 pop-shadow overflow-hidden`}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Right Column (RTL): Active drink info & controls */}
        <div className="lg:col-span-5 space-y-4 text-right order-2 lg:order-1">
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
            <h2 className="text-2xl sm:text-4xl font-black text-[#173a1f] leading-tight">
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

          {/* Quick add buttons for active drink sizes */}
          <div className="flex flex-wrap gap-2 pt-1">
            {(activeItem.sizes ?? []).map((sz) => (
              <button
                key={sz.label}
                disabled={activeItem.out_of_stock}
                onClick={() => onAdd(activeItem, sz.label, Number(sz.price))}
                className="pop-btn-orange inline-flex items-center gap-2 px-4 py-2.5 rounded-full font-display font-extrabold text-xs sm:text-sm cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-4 h-4" />
                {sz.label} • {formatMoney(sz.price)}
              </button>
            ))}
          </div>

          {/* Navigation Arrows + Progress dots */}
          <div className="flex items-center gap-3 pt-3">
            <button
              onClick={() => advance('right')}
              aria-label="الصنف السابق"
              className="w-11 h-11 rounded-full bg-white border-2 border-[#173a1f]/15 hover:border-[#173a1f] flex items-center justify-center text-[#173a1f] cursor-pointer transition"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            <button
              onClick={() => advance('left')}
              aria-label="الصنف التالي"
              className="w-11 h-11 rounded-full bg-[#173a1f] hover:bg-[#0f2915] flex items-center justify-center text-white cursor-pointer transition"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-1.5 mr-2">
              {items.map((it, idx) => (
                <button
                  key={it.id}
                  onClick={() => setActiveIndex(idx)}
                  aria-label={it.name}
                  className={`h-2.5 rounded-full transition-all duration-300 cursor-pointer ${
                    idx === activeIndex % total ? 'w-8 bg-[#173a1f]' : 'w-2.5 bg-[#173a1f]/25 hover:bg-[#173a1f]/50'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Left Column (RTL): Swipeable Stacked Card Deck */}
        <div className="lg:col-span-7 order-1 lg:order-2 flex justify-center">
          <div className="relative w-full max-w-[360px] sm:max-w-[400px] h-[360px] sm:h-[420px]">
            {[2, 1, 0].map((offset) => {
              const idx = (activeIndex + offset) % total;
              const item = items[idx];
              const th = getCategoryTheme(item.category);
              const isFront = offset === 0;

              let transform = '';
              let opacity = 1;

              if (isFront) {
                if (leavingDir === 'left') {
                  transform = 'translateX(-125%) rotate(-14deg) scale(0.92)';
                  opacity = 0;
                } else if (leavingDir === 'right') {
                  transform = 'translateX(125%) rotate(14deg) scale(0.92)';
                  opacity = 0;
                } else {
                  const rot = dragX * 0.045;
                  transform = `translateX(${dragX}px) rotate(${rot}deg) scale(1)`;
                }
              } else if (offset === 1) {
                const lift = leavingDir || Math.abs(dragX) > 40 ? 0.99 : 0.93;
                const shiftX = leavingDir ? 0 : -26;
                const shiftY = leavingDir ? 0 : 14;
                const tilt = leavingDir ? 0 : -5;
                transform = `translate(${shiftX}px, ${shiftY}px) rotate(${tilt}deg) scale(${lift})`;
                opacity = 0.96;
              } else {
                transform = 'translate(-48px, 28px) rotate(-10deg) scale(0.86)';
                opacity = 0.72;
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
                  className={`deck-card absolute inset-0 rounded-[2rem] bg-white border-2 border-[#e2e8d9] shadow-[0_18px_40px_rgba(23,58,31,0.16)] overflow-hidden flex flex-col ${
                    isFront ? 'cursor-grab' : 'pointer-events-none'
                  } ${isFront && dragging ? 'is-dragging' : ''}`}
                >
                  <div className={`relative flex-1 ${th.bg} flex items-center justify-center p-4`}>
                    <SmartImage
                      src={getMenuImage(item)}
                      alt={item.name}
                      fallbackBg={th.bg}
                      fallbackLabel={item.name}
                      className="w-full h-full"
                      imgClassName="object-contain drop-shadow-xl pointer-events-none"
                    />
                    <span className={`absolute top-4 right-4 px-3 py-1 rounded-full text-[11px] font-extrabold ${th.badge}`}>
                      {th.label}
                    </span>
                  </div>
                  <div className="px-5 py-3.5 bg-white border-t border-[#eef2e6] flex items-center justify-between">
                    <span className="font-display font-black text-base text-[#173a1f] truncate">
                      {item.name}
                    </span>
                    <span className="text-sm font-black text-[#ff6b00] shrink-0 mr-2">
                      {item.sizes?.[0] ? formatMoney(item.sizes[0].price) : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
