import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { CartItem } from '../lib/types';

interface CartContextValue {
  items: CartItem[];
  count: number;
  subtotal: number;
  addItem: (item: Omit<CartItem, 'qty'>) => void;
  updateQty: (key: string, delta: number) => void;
  updateNotes: (key: string, notes: string) => void;
  removeItem: (key: string) => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);
const STORAGE_KEY = 'nectar_cart_v1';

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? (JSON.parse(saved) as CartItem[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  }, [items]);

  const addItem = (incoming: Omit<CartItem, 'qty'>) => {
    setItems((prev) => {
      const idx = prev.findIndex((x) => x.key === incoming.key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { ...incoming, qty: 1 }];
    });
  };

  const updateQty = (key: string, delta: number) => {
    setItems((prev) =>
      prev
        .map((x) => (x.key === key ? { ...x, qty: x.qty + delta } : x))
        .filter((x) => x.qty > 0),
    );
  };

  const updateNotes = (key: string, notes: string) => {
    const trimmed = notes.slice(0, 200);
    setItems((prev) =>
      prev.map((x) =>
        x.key === key ? { ...x, notes: trimmed.trim() ? trimmed : undefined } : x,
      ),
    );
  };

  const removeItem = (key: string) => {
    setItems((prev) => prev.filter((x) => x.key !== key));
  };

  const clearCart = () => setItems([]);

  const count = items.reduce((s, i) => s + i.qty, 0);
  const subtotal = items.reduce((s, i) => s + i.unitPrice * i.qty, 0);

  return (
    <CartContext.Provider
      value={{ items, count, subtotal, addItem, updateQty, updateNotes, removeItem, clearCart }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside CartProvider');
  return ctx;
}
