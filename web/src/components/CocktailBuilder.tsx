import { useState } from 'react';
import { X, Check, Blend } from 'lucide-react';
import type { ExtraItem, ShopStatus } from '../lib/types';
import { formatMoney } from '../lib/format';
import { useCart } from '../context/CartContext';

const FRUITS = [
  'فراولة',
  'موز',
  'مانجو',
  'أفوكادو',
  'كيوي',
  'أناناس',
  'توت مشكل',
  'برتقال',
  'شوفان',
  'حليب بارد',
];

const DEFAULT_SIZES = [
  { label: 'وسط', basePrice: 30000 },
  { label: 'كبير', basePrice: 42000 },
];

const LEVELS = ['بدون', 'خفيف', 'عادي', 'زيادة'];
const TEXTURES = ['خفيف', 'وسط', 'سميك'];

interface Props {
  open: boolean;
  extras: ExtraItem[];
  shopStatus?: ShopStatus | null;
  onClose: () => void;
  onAdded: (msg: string) => void;
}

export function CocktailBuilder({ open, extras, shopStatus, onClose, onAdded }: Props) {
  const { addItem } = useCart();
  const sizes = shopStatus?.customCocktailSizes?.length ? shopStatus.customCocktailSizes : DEFAULT_SIZES;
  const includedFruits = shopStatus?.customCocktailIncludedFruits ?? 3;
  const extraFruitPrice = shopStatus?.customCocktailExtraFruitPrice ?? 5000;

  const [selectedFruits, setSelectedFruits] = useState<string[]>(['فراولة', 'موز']);
  const [selectedExtras, setSelectedExtras] = useState<number[]>([]);
  const [sizeLabel, setSizeLabel] = useState(sizes[0].label);
  const [sugar, setSugar] = useState('عادي');
  const [ice, setIce] = useState('عادي');
  const [texture, setTexture] = useState('سميك');
  const [notes, setNotes] = useState('');

  if (!open) return null;

  const activeSize = sizes.find((s) => s.label === sizeLabel) ?? sizes[0];

  const toggleFruit = (f: string) => {
    setSelectedFruits((prev) =>
      prev.includes(f) ? prev.filter((x) => x !== f) : prev.length < 5 ? [...prev, f] : prev,
    );
  };

  const toggleExtra = (id: number) => {
    setSelectedExtras((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const chosenExtras = extras.filter((e) => selectedExtras.includes(e.id));
  const extraFruitCost = Math.max(selectedFruits.length - includedFruits, 0) * extraFruitPrice;
  const extrasTotal = chosenExtras.reduce((s, e) => s + Number(e.price), 0);
  const unitPrice = Number(activeSize.basePrice) + extraFruitCost + extrasTotal;

  const handleAdd = () => {
    if (selectedFruits.length === 0) return;
    addItem({
      key: `custom-${activeSize.label}-${selectedFruits.join(',')}-${selectedExtras.join(',')}-${sugar}-${ice}-${texture}-${notes}`,
      kind: 'custom_cocktail',
      fruits: selectedFruits,
      extraIds: selectedExtras,
      name: `كوكتيل مصمّم (${selectedFruits.join(' + ')})`,
      size: activeSize.label,
      unitPrice,
      sugar,
      ice,
      texture,
      extras: chosenExtras.map((e) => e.name),
      notes: notes.trim() || undefined,
      isCustomCocktail: true,
    });
    onAdded('أُضيف كوكتيلك الخاص إلى السلة');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#173a1f]/50 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-[2rem] sm:rounded-[2rem] bg-white border-2 border-[#e2e8d9] p-5 shadow-2xl text-[#182218]">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="w-11 h-11 rounded-2xl bg-[#ec2a6e] text-white flex items-center justify-center">
              <Blend className="w-5 h-5" />
            </span>
            <div>
              <h2 className="text-lg font-extrabold text-[#173a1f]">صمّم كوكتيلك الخاص</h2>
              <p className="text-xs text-[#5b695c]">
                اختر حتى 5 مكونات (+{formatMoney(extraFruitPrice)} لكل مكون بعد {includedFruits})
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 rounded-full bg-[#f1f4ea] text-[#173a1f] flex items-center justify-center hover:bg-[#e2e8d9] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Fruits */}
        <div className="mb-4">
          <div className="text-sm font-extrabold text-[#173a1f] mb-2">
            المكونات ({selectedFruits.length}/5)
          </div>
          <div className="flex flex-wrap gap-2">
            {FRUITS.map((f) => {
              const active = selectedFruits.includes(f);
              return (
                <button
                  key={f}
                  onClick={() => toggleFruit(f)}
                  className={`px-3.5 py-2 rounded-full text-sm font-bold border-2 transition cursor-pointer ${
                    active
                      ? 'bg-[#6ec425] border-[#4a8d11] text-[#112613]'
                      : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218] hover:border-[#6ec425]'
                  }`}
                >
                  {active && <Check className="w-3.5 h-3.5 inline ml-1" />}
                  {f}
                </button>
              );
            })}
          </div>
        </div>

        {/* Size */}
        <div className="mb-4">
          <div className="text-sm font-extrabold text-[#173a1f] mb-2">الحجم</div>
          <div className="grid grid-cols-2 gap-2.5">
            {sizes.map((s) => (
              <button
                key={s.label}
                onClick={() => setSizeLabel(s.label)}
                className={`p-3 rounded-2xl border-2 text-center font-extrabold transition cursor-pointer ${
                  activeSize.label === s.label
                    ? 'bg-[#fff4e5] border-[#ff6b00] text-[#c74d00]'
                    : 'bg-[#fafbf7] border-[#e2e8d9] text-[#5b695c]'
                }`}
              >
                <div>{s.label}</div>
                <div className="text-xs font-bold">{formatMoney(s.basePrice)}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Sugar, Ice, Texture */}
        <div className="space-y-3 mb-4">
          <div>
            <div className="text-sm font-extrabold text-[#173a1f] mb-1.5">السكر</div>
            <div className="grid grid-cols-4 gap-1.5">
              {LEVELS.map((l) => (
                <button
                  key={l}
                  onClick={() => setSugar(l)}
                  className={`py-2 rounded-xl text-xs font-bold border-2 cursor-pointer ${
                    sugar === l
                      ? 'bg-[#ff6b00] text-white border-[#c74d00]'
                      : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218]'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-sm font-extrabold text-[#173a1f] mb-1.5">الثلج</div>
            <div className="grid grid-cols-4 gap-1.5">
              {LEVELS.map((l) => (
                <button
                  key={l}
                  onClick={() => setIce(l)}
                  className={`py-2 rounded-xl text-xs font-bold border-2 cursor-pointer ${
                    ice === l
                      ? 'bg-[#173a1f] text-white border-[#0c2111]'
                      : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218]'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-sm font-extrabold text-[#173a1f] mb-1.5">القوام</div>
            <div className="grid grid-cols-3 gap-1.5">
              {TEXTURES.map((t) => (
                <button
                  key={t}
                  onClick={() => setTexture(t)}
                  className={`py-2 rounded-xl text-xs font-bold border-2 cursor-pointer ${
                    texture === t
                      ? 'bg-[#ec2a6e] text-white border-[#be1853]'
                      : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Paid extras */}
        {extras.length > 0 && (
          <div className="mb-4">
            <div className="text-sm font-extrabold text-[#173a1f] mb-2">إضافات مدفوعة (اختياري)</div>
            <div className="space-y-1.5">
              {extras.map((e) => {
                const active = selectedExtras.includes(e.id);
                return (
                  <button
                    key={e.id}
                    onClick={() => toggleExtra(e.id)}
                    className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border-2 text-sm font-bold cursor-pointer ${
                      active
                        ? 'bg-[#eef7e4] border-[#6ec425] text-[#173a1f]'
                        : 'bg-[#fafbf7] border-[#e2e8d9] text-[#182218]'
                    }`}
                  >
                    <span>{e.name}</span>
                    <span className="text-[#d95400]">+{formatMoney(e.price)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mb-5">
          <label className="text-sm font-extrabold text-[#173a1f] block mb-1.5">ملاحظات إضافية</label>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="مثال: بدون بذور، رشة فستق…"
            className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-3 py-2.5 text-sm outline-none focus:border-[#6ec425]"
          />
        </div>

        <button
          onClick={handleAdd}
          disabled={selectedFruits.length === 0}
          className="w-full pop-btn-orange font-display font-extrabold py-3.5 rounded-2xl text-base disabled:opacity-50 cursor-pointer"
        >
          أضف للسلة — {formatMoney(unitPrice)}
        </button>
      </div>
    </div>
  );
}
