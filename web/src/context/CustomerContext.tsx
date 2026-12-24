import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { callRpc } from '../lib/supabase';
import type { CustomerProfileResponse, CustomerUser } from '../lib/types';

interface CustomerContextValue {
  customer: CustomerUser | null;
  profile: CustomerProfileResponse | null;
  lastOrderId: number | null;
  registerOrLogin: (name: string, phone: string, inviteCode?: string) => Promise<{ isNew: boolean }>;
  refreshProfile: () => Promise<void>;
  setLastOrderId: (id: number) => void;
  logout: () => void;
}

const CustomerContext = createContext<CustomerContextValue | null>(null);
const CUST_KEY = 'nectar_customer_v1';
const LAST_ORDER_KEY = 'nectar_last_order_id_v1';

export function CustomerProvider({ children }: { children: ReactNode }) {
  const [customer, setCustomer] = useState<CustomerUser | null>(() => {
    try {
      const saved = localStorage.getItem(CUST_KEY);
      return saved ? (JSON.parse(saved) as CustomerUser) : null;
    } catch {
      return null;
    }
  });
  const [profile, setProfile] = useState<CustomerProfileResponse | null>(null);
  const [lastOrderId, setLastOrderIdState] = useState<number | null>(() => {
    const raw = localStorage.getItem(LAST_ORDER_KEY);
    return raw ? Number(raw) : null;
  });

  const refreshProfile = useCallback(async () => {
    if (!customer?.id) return;
    try {
      const res = await callRpc<CustomerProfileResponse>('get_customer_profile', {
        p_customer_id: customer.id,
      });
      setProfile(res);
      setCustomer(res.customer);
      localStorage.setItem(CUST_KEY, JSON.stringify(res.customer));
    } catch {
      // Keep local customer state cleanly if network glitches
    }
  }, [customer?.id]);

  useEffect(() => {
    if (customer?.id && !profile) {
      void refreshProfile();
    }
  }, [customer?.id, profile, refreshProfile]);

  const registerOrLogin = async (name: string, phone: string, inviteCode?: string) => {
    const res = await callRpc<{ isNew: boolean; customer: CustomerUser }>('register_customer', {
      p_name: name.trim(),
      p_phone: phone.trim(),
      p_invite_code: inviteCode?.trim() || null,
    });
    setCustomer(res.customer);
    localStorage.setItem(CUST_KEY, JSON.stringify(res.customer));
    const prof = await callRpc<CustomerProfileResponse>('get_customer_profile', {
      p_customer_id: res.customer.id,
    });
    setProfile(prof);
    return { isNew: res.isNew };
  };

  const setLastOrderId = (id: number) => {
    setLastOrderIdState(id);
    localStorage.setItem(LAST_ORDER_KEY, String(id));
  };

  const logout = () => {
    setCustomer(null);
    setProfile(null);
    localStorage.removeItem(CUST_KEY);
  };

  return (
    <CustomerContext.Provider
      value={{ customer, profile, lastOrderId, registerOrLogin, refreshProfile, setLastOrderId, logout }}
    >
      {children}
    </CustomerContext.Provider>
  );
}

export function useCustomer(): CustomerContextValue {
  const ctx = useContext(CustomerContext);
  if (!ctx) throw new Error('useCustomer must be used inside CustomerProvider');
  return ctx;
}
