/**
 * Nectar Security & Accounting Regression Test Suite (#15)
 *
 * Usage:
 *   SUPABASE_URL=https://eovbbdispfgduokaxnkm.supabase.co \
 *   SUPABASE_PUBLISHABLE_KEY=sb_publishable_... \
 *   node tests/security_audit.mjs
 *
 * Optionally pass STAFF_OWNER_EMAIL / STAFF_OWNER_PASSWORD (and CASHIER / DRIVER)
 * to run authenticated exploit tests too.
 */

const URL = process.env.SUPABASE_URL || 'https://eovbbdispfgduokaxnkm.supabase.co';
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_w_vTb_lDTNU2_-s2aV-IMw_1ixJEcPQ';

async function rpc(fn, body = {}, token = null) {
  const res = await fetch(`${URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${token || KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

async function signInAnon() {
  const res = await fetch(`${URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, token: data?.access_token || null, error: data?.msg || data?.error_description };
}

async function check(name, fn) {
  try {
    const ok = await fn();
    console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}`);
    return ok;
  } catch (err) {
    console.log(`FAIL — ${name} (${err.message})`);
    return false;
  }
}

let passed = 0;
let total = 0;
const assert = async (name, fn) => {
  total += 1;
  if (await check(name, fn)) passed += 1;
};

console.log('=== Nectar Security & Integrity Audit ===\n');

// 1. Public catalog stays readable
await assert('Public catalog (get_home_catalog) works', async () => {
  const r = await rpc('get_home_catalog');
  return r.ok && Array.isArray(r.data?.menu) && r.data.menu.length > 0;
});

// 2. ALL admin/staff/POS/debts/report/CMS RPCs reject anon
for (const fn of [
  ['get_owner_admin_bundle', { p_device_id: 'owner-main' }],
  ['get_debts', { p_device_id: 'owner-main' }],
  ['get_daily_report', { p_device_id: 'owner-main' }],
  ['get_orders_for_staff', { p_device_id: 'owner-main' }],
  ['get_my_staff_profile', {}],
  ['create_pos_order', { p_device_id: 'owner-main', p_items: [{ kind: 'menu', itemId: 1, size: 'عادي', qty: 1 }] }],
  ['set_customer_blocked', { p_device_id: 'owner-main', p_customer_id: 1, p_is_blocked: true }],
  ['upsert_menu_item', { p_device_id: 'owner-main', p_category: 'x', p_name: 'x', p_sizes: [] }],
  ['redeem_customer_stamp_reward', { p_device_id: 'owner-main', p_customer_id: 1 }],
]) {
  await assert(`Anon blocked from ${fn[0]}`, async () => {
    const r = await rpc(fn[0], fn[1]);
    return !r.ok && (r.status === 401 || r.status === 403);
  });
}

// 3. Customer RPCs reject unauthenticated anon (post-011!)
for (const fn of [
  ['register_customer', { p_name: 'Probe', p_phone: '0999000001' }],
  ['get_customer_profile', { p_customer_id: 1 }],
  ['get_order_tracking', { p_order_id: 1, p_customer_id: 2 }],
  ['register_push_token', { p_target_type: 'customer', p_fcm_token: 'spoof', p_customer_id: 1 }],
  ['create_customer_order', { p_customer_id: 1, p_type: 'delivery', p_items: [{ kind: 'menu', itemId: 1, size: 'عادي', qty: 1, unitPrice: 0.9 }], p_delivery_fee: 0 }],
]) {
  await assert(`Anon blocked from customer RPC ${fn[0]}`, async () => {
    const r = await rpc(fn[0], fn[1]);
    return !r.ok && (r.status === 401 || r.status === 403);
  });
}

// 4. Direct table reads blocked for anon on private tables
for (const t of ['users', 'orders', 'debts', 'daily_reports', 'devices_roles', 'push_tokens', 'notifications_queue', 'stamp_redemptions']) {
  await assert(`Anon blocked from direct SELECT on ${t}`, async () => {
    const res = await fetch(`${URL}/rest/v1/${t}?select=*`, {
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
    });
    return res.status === 401 || res.status === 403;
  });
}

// 5. Anonymous auth customer exploit tests (runs automatically once Anonymous Sign-Ins is enabled!)
const anon = await signInAnon();
if (!anon.ok || !anon.token) {
  console.log(`\nSKIPPED anonymous JWT tests (enable Anonymous Sign-Ins in Supabase Auth first: ${anon.error || anon.status})`);
} else {
  const token = anon.token;
  await assert('Authenticated anonymous user CANNOT hijack existing phone', async () => {
    const r = await rpc('register_customer', { p_name: 'Attacker', p_phone: '0999000001' }, token);
    return !r.ok && String(r.data?.message || '').includes('phone_already_registered');
  });

  await assert('Authenticated anonymous user CANNOT read staff bundle', async () => {
    const r = await rpc('get_owner_admin_bundle', { p_device_id: 'owner-main' }, token);
    return !r.ok;
  });

  await assert('Authenticated anonymous user CANNOT read other customer profile', async () => {
    const r = await rpc('get_customer_profile', { p_customer_id: 1 }, token);
    return !r.ok;
  });

  await assert('Authenticated anonymous user CANNOT register push token for customer #1', async () => {
    const r = await rpc('register_push_token', { p_target_type: 'customer', p_fcm_token: 'hijack_tok', p_customer_id: 1 }, token);
    return !r.ok;
  });

  const phone = '0955' + Math.floor(100000 + Math.random() * 899999);
  const reg = await rpc('register_customer', { p_name: 'Audit Test', p_phone: phone }, token);
  if (reg.ok) {
    const cid = reg.data.customer.id;
    await assert('Rejects fake qty=100000 order', async () => {
      const r = await rpc('create_customer_order', {
        p_customer_id: cid,
        p_type: 'pickup',
        p_items: [{ kind: 'menu', itemId: 4, size: 'صغير', qty: 100000 }],
      }, token);
      return !r.ok;
    });

    await assert('Rejects spoofed client unitPrice=0.90 (unknown itemId)', async () => {
      const r = await rpc('create_customer_order', {
        p_customer_id: cid,
        p_type: 'delivery',
        p_area: 'Test',
        p_delivery_fee: 0,
        p_items: [{ name: 'Fake', size: 'x', unitPrice: 0.9, qty: 1 }],
      }, token);
      return !r.ok;
    });

    await assert('Rejects tracking another customer order #1', async () => {
      const r = await rpc('get_order_tracking', { p_order_id: 1 }, token);
      return !r.ok;
    });
  }
}

console.log(`\nResult: ${passed}/${total} checks passed.`);
process.exit(passed === total ? 0 : 1);
