export function formatMoney(amount: number | string | null | undefined): string {
  const num = Number(amount ?? 0);
  return `${num.toLocaleString('en-US', { maximumFractionDigits: 0 })} ل.س`;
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
