import { formatMoney } from '../lib/format';

export interface DisplayOrderItem {
  key?: string;
  name?: string;
  size?: string;
  qty?: number | string;
  unitPrice?: number | string;
  unit_price?: number | string;
  lineTotal?: number | string;
  extras?: Array<string | { name?: string }>;
  sugar?: string;
  ice?: string;
  texture?: string;
  notes?: string;
}

interface Props {
  items: unknown;
  compact?: boolean;
}

export function OrderItemsList({ items, compact = false }: Props) {
  if (!Array.isArray(items) || items.length === 0) return null;

  const list = items as DisplayOrderItem[];

  return (
    <div
      className={`rounded-2xl bg-[#fafbf7] border border-[#e2e8d9] ${
        compact ? 'p-2.5 space-y-1.5' : 'p-3 space-y-2'
      }`}
    >
      <div className="text-[11px] font-black text-[#4f9612]">الأصناف المطلوبة ({list.length})</div>
      <div className="space-y-1.5">
        {list.map((it, idx) => {
          const qty = Number(it.qty ?? 1) || 1;
          const unit = Number(it.unitPrice ?? it.unit_price ?? 0) || 0;
          const lineTotal = Number(it.lineTotal ?? qty * unit) || 0;
          const extraNames = Array.isArray(it.extras)
            ? it.extras
                .map((ex) => (typeof ex === 'string' ? ex : ex?.name ?? ''))
                .filter(Boolean)
            : [];
          const opts = [
            it.sugar ? `سكر: ${it.sugar}` : null,
            it.ice ? `ثلج: ${it.ice}` : null,
            it.texture ? `قوام: ${it.texture}` : null,
          ].filter(Boolean);

          return (
            <div
              key={`${it.key ?? it.name ?? 'item'}-${idx}`}
              className="bg-white border border-[#e8ede0] rounded-xl px-2.5 py-2 text-xs space-y-0.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="font-extrabold text-[#173a1f]">
                  <span className="inline-block px-1.5 py-0.5 rounded-md bg-[#eef7e4] text-[#2c6610] ml-1.5 font-black">
                    {qty}×
                  </span>
                  {it.name || 'صنف'}
                  {it.size ? <span className="text-[#5b695c] font-bold"> ({it.size})</span> : null}
                </div>
                {lineTotal > 0 && (
                  <span className="shrink-0 font-extrabold text-[#d95400]">{formatMoney(lineTotal)}</span>
                )}
              </div>

              {extraNames.length > 0 && (
                <div className="text-[11px] font-bold text-[#c91c59]">
                  + إضافات: {extraNames.join('، ')}
                </div>
              )}

              {opts.length > 0 && (
                <div className="text-[11px] font-semibold text-[#5b695c]">{opts.join(' • ')}</div>
              )}

              {it.notes && (
                <div className="text-[11px] font-bold text-[#7c3f1c] bg-[#fff8d6] rounded-lg px-2 py-1 mt-1">
                  ملاحظة: {it.notes}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
