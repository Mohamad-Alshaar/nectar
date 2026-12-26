export function formatMoney(amount: number | string | null | undefined): string {
  const num = Number(amount ?? 0);
  return `${num.toLocaleString('en-US', { maximumFractionDigits: 0 })} ل.س`;
}

/**
 * Formats an ISO timestamp into a clean, readable local Arabic time string
 * (e.g. "اليوم • 02:15 م", "أمس • 09:30 م", or "26/12 • 02:15 م").
 */
export function formatOrderTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfOrder = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfOrder.getTime()) / 86_400_000);

  const h24 = d.getHours();
  const h12 = h24 % 12 || 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  const hh = String(h12).padStart(2, '0');
  const ampm = h24 >= 12 ? 'م' : 'ص';
  const timePart = `${hh}:${mm} ${ampm}`;

  if (diffDays === 0) return `اليوم • ${timePart}`;
  if (diffDays === 1) return `أمس • ${timePart}`;

  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mo} • ${timePart}`;
}

/**
 * Generates a neutral, non-sequential customer-facing reference code from a DB order ID
 * so customers never see the shop's sequential total order count.
 */
export function formatCustomerOrderCode(orderId: number): string {
  const mixed = ((Math.abs(Math.trunc(orderId)) * 2654435761 + 104729) >>> 0) % 1679616;
  return `NC-${mixed.toString(36).toUpperCase().padStart(4, '0')}`;
}

/**
 * Builds a concise readable summary of order items for notifications.
 */
export function formatOrderItemsSummary(items: unknown, maxLen = 180): string {
  if (!Array.isArray(items) || items.length === 0) return '';
  const parts = items.map((raw) => {
    const it = raw as { qty?: number | string; name?: string; size?: string; notes?: string };
    const qty = Number(it.qty ?? 1) || 1;
    const name = (it.name || 'صنف').trim();
    const size = it.size ? ` (${it.size})` : '';
    const note = it.notes && it.notes.trim() ? ` [${it.notes.trim().slice(0, 35)}]` : '';
    return `${qty}× ${name}${size}${note}`;
  });
  const joined = parts.join('، ');
  return joined.length > maxLen ? `${joined.slice(0, maxLen - 1)}…` : joined;
}

export const ORDER_STATUS_META: Record<
  'prep' | 'driver' | 'completed' | 'cancelled',
  { label: string; color: string; bg: string; step: number }
> = {
  prep: {
    label: 'قيد التحضير',
    color: 'text-[#9a4b00]',
    bg: 'bg-[#fff3d6] border-[#ffc65c]',
    step: 1,
  },
  driver: {
    label: 'مع شب التوصيل',
    color: 'text-[#0c568c]',
    bg: 'bg-[#e3f4ff] border-[#7cc6fa]',
    step: 2,
  },
  completed: {
    label: 'تم التسليم',
    color: 'text-[#1f5c11]',
    bg: 'bg-[#e7f8d6] border-[#8fd64c]',
    step: 3,
  },
  cancelled: {
    label: 'ملغى',
    color: 'text-[#9b1c3f]',
    bg: 'bg-[#ffe6ed] border-[#f693b0]',
    step: 0,
  },
};
