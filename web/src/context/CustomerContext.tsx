import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { callRpc, supabase } from '../lib/supabase';
import type { CustomerProfileResponse, CustomerUser } from '../lib/types';

interface CustomerContextValue {
  customer: CustomerUser | null;
  profile: CustomerProfileResponse | null;
  lastOrderId: number | null;
  registerOrLogin: (name: string, phone: string, inviteCode?: string) => Promise<{ isNew: boolean }>;
  refreshProfile: () => Promise<void>;
  setLastOrderId: (id: number) => void;
  logout: () => Promise<void>;
}

const CustomerContext = createContext<CustomerContextValue | null>(null);
const CUST_KEY = 'nectar_customer_v1';
const LAST_ORDER_KEY = 'nectar_last_order_id_v1';

/** Ensures the browser holds a real signed Supabase JWT (via Anonymous Auth if not signed in). */
async function ensureCustomerSession(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    const { error } = await supabase.auth.signInAnonymously();
    if (error) throw error;
  }
}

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
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      setProfile(null);
      setCustomer(null);
      localStorage.removeItem(CUST_KEY);
      return;
    }
    try {
      const res = await callRpc<CustomerProfileResponse>('get_customer_profile', {});
      setProfile(res);
      setCustomer(res.customer);
      localStorage.setItem(CUST_KEY, JSON.stringify(res.customer));
    } catch {
      setProfile(null);
      setCustomer(null);
      localStorage.removeItem(CUST_KEY);
    }
  }, []);

  useEffect(() => {
    void refreshProfile();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setProfile(null);
        setCustomer(null);
        localStorage.removeItem(CUST_KEY);
      } else if (event === 'SIGNED_IN') {
        void refreshProfile();
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, [refreshProfile]);

  const registerOrLogin = async (name: string, phone: string, inviteCode?: string) => {
    await ensureCustomerSession();
    const res = await callRpc<{ isNew: boolean; customer: CustomerUser }>('register_customer', {
      p_name: name.trim(),
      p_phone: phone.trim(),
      p_invite_code: inviteCode?.trim() || null,
    });
    setCustomer(res.customer);
    localStorage.setItem(CUST_KEY, JSON.stringify(res.customer));
    const prof = await callRpc<CustomerProfileResponse>('get_customer_profile', {});
    setProfile(prof);
    return { isNew: res.isNew };
  };

  const setLastOrderId = (id: number) => {
    setLastOrderIdState(id);
    localStorage.setItem(LAST_ORDER_KEY, String(id));
  };

  const logout = async () => {
    const { data } = await supabase.auth.getSession();
    // NEVER call signOut() on anonymous customer sessions, because destroying
    // the anonymous JWT permanently orphans auth_user_id and locks the phone/stamps!
    if (data.session && !data.session.user?.is_anonymous) {
      await supabase.auth.signOut();
      setCustomer(null);
      setProfile(null);
      localStorage.removeItem(CUST_KEY);
    }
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
