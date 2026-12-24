import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Eye, EyeOff, Lock, LogOut, ArrowRight, KeyRound, MailCheck } from 'lucide-react';
import { callRpc, supabase, translateError } from '../lib/supabase';
import { STATIC_IMAGES } from '../lib/media';

export interface StaffProfile {
  deviceId: string;
  label: string | null;
  role: 'owner' | 'assistant' | 'driver';
  permissions: Record<string, boolean>;
}

interface Props {
  portalTitle: string;
  allowedRoles: Array<'owner' | 'assistant' | 'driver'>;
  children: (ctx: { profile: StaffProfile; signOut: () => Promise<void> }) => ReactNode;
}

/** Converts short usernames (`cashier`, `delivery`) to internal auth emails; real emails pass through. */
function normalizeLoginEmail(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (!v) return '';
  return v.includes('@') ? v : `${v}@nectar.local`;
}

export function StaffAuthGate({ portalTitle, allowedRoles, children }: Props) {
  const [checking, setChecking] = useState(true);
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [recoveryMode, setRecoveryMode] = useState(false);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  // Reset password mode
  const [forgotMode, setForgotMode] = useState(false);
  const [newPassword, setNewPassword] = useState('');

  const loadProfile = useCallback(async () => {
    setError('');
    const { data } = await supabase.auth.getSession();
    if (!data.session || data.session.user?.is_anonymous) {
      setProfile(null);
      setChecking(false);
      return;
    }
    try {
      const p = await callRpc<StaffProfile>('get_my_staff_profile');
      setProfile(p);
    } catch (err) {
      setProfile(null);
      setError(translateError(err));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecoveryMode(true);
        setChecking(false);
        return;
      }
      if (event === 'SIGNED_OUT') {
        setProfile(null);
        setChecking(false);
        return;
      }
      if (event === 'SIGNED_IN') {
        void loadProfile();
      }
    });
    return () => {
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    const email = normalizeLoginEmail(identifier);
    if (!email || !password) {
      setError('يرجى إدخال اسم المستخدم (أو الإيميل) وكلمة السر.');
      return;
    }
    setBusy(true);
    try {
      const { error: authErr } = await supabase.auth.signInWithPassword({ email, password });
      if (authErr) throw authErr;
      await loadProfile();
    } catch (err) {
      setError(translateError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    const clean = identifier.trim().toLowerCase();
    if (!clean.includes('@')) {
      setError('استعادة كلمة السر عبر البريد متاحة لإيميل المعلم الحقيقي (مثال: name@gmail.com). لموظفي الكاشير والدلفري يغيّرها المعلم من لوحة Supabase.');
      return;
    }
    setBusy(true);
    try {
      const redirectTo = window.location.origin + window.location.pathname;
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(clean, { redirectTo });
      if (resetErr) throw resetErr;
      setInfo('أرسلنا رابط إعادة تعيين كلمة السر إلى بريدك الإلكتروني. افتح الرسالة واتبع الرابط.');
    } catch (err) {
      setError(translateError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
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
      setRecoveryMode(false);
      setNewPassword('');
      setInfo('تم تغيير كلمة السر بنجاح! تم تسجيل دخولك.');
      await loadProfile();
    } catch (err) {
      setError(translateError(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setProfile(null);
    setPassword('');
    setError('');
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center p-4">
        <div className="text-lg font-extrabold text-[#5b695c]">جاري التحقق من الجلسة…</div>
      </div>
    );
  }

  // Recovery flow after clicking email reset link
  if (recoveryMode) {
    return (
      <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center p-4">
        <form
          onSubmit={handleUpdatePassword}
          className="w-full max-w-md bg-white border-2 border-[#e2e8d9] rounded-[2rem] p-6 sm:p-7 space-y-4 pop-shadow"
        >
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#6ec425] text-[#112613] flex items-center justify-center">
            <KeyRound className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-black text-center text-[#173a1f]">تعيين كلمة سر جديدة</h1>
          <input
            type="password"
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
        </form>
      </div>
    );
  }

  // Not signed in -> clean, senior-friendly login screen
  if (!profile) {
    return (
      <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border-2 border-[#e2e8d9] rounded-[2rem] p-6 sm:p-8 space-y-5 pop-shadow">
          <div className="text-center space-y-2">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-[#6ec425] shadow-[0_4px_0_#4a8d11] flex items-center justify-center">
              <img src={STATIC_IMAGES.icon} alt="نكتار" className="w-11 h-11" />
            </div>
            <h1 className="text-2xl font-black text-[#173a1f]">{portalTitle}</h1>
            <p className="text-sm font-semibold text-[#5b695c]">
              {forgotMode ? 'أدخل إيميل المعلم لاستعادة كلمة السر' : 'سجّل دخولك للمتابعة (محمي بكلمة سر)'}
            </p>
          </div>

          {!forgotMode ? (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <div>
                <label className="text-sm font-extrabold text-[#173a1f] block mb-1">
                  اسم المستخدم أو الإيميل
                </label>
                <input
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="مثال: إيميل المعلم، أو cashier، أو delivery"
                  className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-4 py-3 text-base font-bold outline-none focus:border-[#6ec425]"
                />
              </div>

              <div>
                <label className="text-sm font-extrabold text-[#173a1f] block mb-1">كلمة السر</label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-4 py-3 pl-12 text-base font-bold outline-none focus:border-[#6ec425]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#5b695c] cursor-pointer"
                    aria-label="إظهار أو إخفاء كلمة السر"
                  >
                    {showPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              {error && (
                <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-sm font-bold p-3">
                  {error}
                </div>
              )}
              {info && (
                <div className="rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] text-sm font-bold p-3">
                  {info}
                </div>
              )}

              <button
                disabled={busy}
                className="w-full pop-btn-green py-3.5 rounded-2xl font-display font-black text-base cursor-pointer disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                {busy ? 'جاري الدخول…' : 'دخول'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setForgotMode(true);
                  setError('');
                  setInfo('');
                }}
                className="w-full text-center text-sm font-extrabold text-[#4f9612] hover:underline cursor-pointer pt-1"
              >
                نسيت كلمة السر؟
              </button>
            </form>
          ) : (
            <form onSubmit={handleForgot} className="space-y-3.5">
              <div>
                <label className="text-sm font-extrabold text-[#173a1f] block mb-1">
                  إيميل المعلم الحقيقي
                </label>
                <input
                  type="email"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="name@gmail.com"
                  className="w-full rounded-xl bg-[#fafbf7] border-2 border-[#e2e8d9] px-4 py-3 text-base font-bold outline-none focus:border-[#6ec425]"
                />
              </div>

              {error && (
                <div className="rounded-xl bg-[#ffe6ed] border-2 border-[#f693b0] text-[#9b1c3f] text-sm font-bold p-3">
                  {error}
                </div>
              )}
              {info && (
                <div className="rounded-xl bg-[#eef7e4] border-2 border-[#6ec425] text-[#173a1f] text-sm font-bold p-3 flex items-start gap-2">
                  <MailCheck className="w-5 h-5 shrink-0 text-[#4f9612] mt-0.5" />
                  <span>{info}</span>
                </div>
              )}

              <button
                disabled={busy}
                className="w-full pop-btn-orange py-3.5 rounded-2xl font-display font-black text-base cursor-pointer disabled:opacity-60"
              >
                {busy ? 'جاري الإرسال…' : 'أرسل رابط تغيير كلمة السر'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setError('');
                  setInfo('');
                }}
                className="w-full text-center text-sm font-bold text-[#5b695c] hover:text-[#173a1f] cursor-pointer"
              >
                العودة لتسجيل الدخول
              </button>
            </form>
          )}

          <div className="text-center pt-2 border-t border-[#e2e8d9]">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-[#5b695c] hover:text-[#173a1f]"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              العودة إلى متجر نكتار
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Signed in, but wrong role for this portal
  if (!allowedRoles.includes(profile.role)) {
    return (
      <div className="min-h-screen bg-[#fafbf7] flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border-2 border-[#f693b0] rounded-[2rem] p-7 text-center space-y-4 pop-shadow">
          <h1 className="text-2xl font-black text-[#9b1c3f]">لا تملك صلاحية لهذه الصفحة</h1>
          <p className="text-sm font-bold text-[#5b695c]">
            أنت مسجّل حالياً بدور: <strong>{profile.label || profile.role}</strong>
          </p>
          <div className="flex flex-col gap-2">
            {profile.role === 'assistant' && (
              <Link to="/pos" className="pop-btn-green py-3 rounded-2xl font-black text-sm">
                اذهب إلى واجهة الكاشير
              </Link>
            )}
            {profile.role === 'driver' && (
              <Link to="/driver" className="pop-btn-green py-3 rounded-2xl font-black text-sm">
                اذهب إلى واجهة الدلفري
              </Link>
            )}
            <button
              onClick={() => void signOut()}
              className="py-3 rounded-2xl bg-[#ffe6ed] text-[#9b1c3f] font-extrabold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              تسجيل خروج
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children({ profile, signOut })}</>;
}
