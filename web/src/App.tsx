import { useEffect, useState } from 'react';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import { CartProvider } from './context/CartContext';
import { CustomerProvider } from './context/CustomerContext';
import { CustomerApp } from './pages/CustomerApp';
import { AdminDashboard } from './pages/AdminDashboard';
import { PosCashier } from './pages/PosCashier';
import { DriverApp } from './pages/DriverApp';
import { supabase, translateError } from './lib/supabase';

/**
 * Global PASSWORD_RECOVERY handler mounted above HashRouter so clicking
 * a Supabase password reset email link (which lands on `/` with `#access_token=...&type=recovery`)
 * always presents the new-password modal without losing the recovery session.
 */
function GlobalPasswordRecovery() {
  const [open, setOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (window.location.hash.includes('type=recovery')) {
      setOpen(true);
    }
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setOpen(true);
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, []);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 6) {
      setError('كلمة السر الجديدة يجب أن تكون 6 أحرف أو أكثر.');
      return;
    }
    setBusy(true);
    try {
      const { error: updErr } = await supabase.auth.updateUser({ password: newPassword });
      if (updErr) throw updErr;
      setDone(true);
      setNewPassword('');
      window.setTimeout(() => {
        setOpen(false);
        setDone(false);
        window.location.hash = '#/admin';
      }, 1200);
    } catch (err) {
      setError(translateError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] bg-[#173a1f]/70 backdrop-blur-xs flex items-center justify-center p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-md bg-white border-2 border-[#e2e8d9] rounded-[2rem] p-6 sm:p-7 space-y-4 pop-shadow"
      >
        <div className="w-14 h-14 mx-auto rounded-2xl bg-[#6ec425] text-[#112613] flex items-center justify-center">
          <KeyRound className="w-7 h-7" />
        </div>
        <h1 className="text-2xl font-black text-center text-[#173a1f]">تعيين كلمة سر جديدة</h1>
        {done ? (
          <div className="rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] text-sm font-bold p-3 text-center">
            تم تغيير كلمة السر بنجاح! جاري تحويلك إلى لوحة المعلم…
          </div>
        ) : (
          <>
            <input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="اكتب كلمة السر الجديدة (6 أحرف على الأقل)"
              className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-4 py-3 text-base font-bold outline-none focus:border-[#6ec425]"
            />
            {error && (
              <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-sm font-bold p-3">
                {error}
              </div>
            )}
            <button
              disabled={busy}
              className="w-full pop-btn-green py-3.5 rounded-2xl font-display font-black text-base cursor-pointer disabled:opacity-60"
            >
              {busy ? 'جاري الحفظ…' : 'حفظ كلمة السر الجديدة'}
            </button>
          </>
        )}
      </form>
    </div>
  );
}

export default function App() {
  return (
    <CustomerProvider>
      <CartProvider>
        <GlobalPasswordRecovery />
        <HashRouter>
          <Routes>
            <Route path="/" element={<CustomerApp />} />
            <Route path="/pos" element={<PosCashier />} />
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/driver" element={<DriverApp />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </HashRouter>
      </CartProvider>
    </CustomerProvider>
  );
}
