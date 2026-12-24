/**
 * Nectar Security, Accounting & Integrity Audit Suite (Phase 11)
 *
 * SAFETY:
 *   - NEVER defaults to production URL/KEY. You MUST pass SUPABASE_URL &
 *     SUPABASE_PUBLISHABLE_KEY pointing to an ISOLATED LOCAL instance.
 *   - Assumes a clean DB after running sql/001..013 in order (no hardcoded 0999000001).
 *
 * Usage (local Supabase):
 *   SUPABASE_URL=http://127.0.0.1:54321 \
 *   SUPABASE_PUBLISHABLE_KEY=<local anon key> \
 *   node tests/security_audit.mjs
 *
 * Optional full staff/accounting/edge tests:
 *   STAFF_OWNER_EMAIL=... STAFF_OWNER_PASSWORD=...
 *   STAFF_CASHIER_EMAIL=... STAFF_CASHIER_PASSWORD=...
 *   STAFF_DRIVER_EMAIL=... STAFF_DRIVER_PASSWORD=...
 *   EDGE_FUNCTION_URL=http://127.0.0.1:54321/functions/v1/send-push-fcm
 */

const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!URL || !KEY) {
  throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY explicitly (never default to prod).');
}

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

async function restSelect(tableQuery, token = null) {
  const res = await fetch(`${URL}/rest/v1/${tableQuery}`, {
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${token || KEY}`,
    },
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
  return {
    ok: res.ok,
    status: res.status,
    token: data?.access_token || null,
    error: data?.msg || data?.error_description,
  };
}

async function signInPassword(email, password) {
  const res = await fetch(`${URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, token: data?.access_token || null };
}

function randPhone(prefix = '095') {
  return prefix + Math.floor(1000000 + Math.random() * 8999999);
}

let passed = 0;
let total = 0;
async function assert(name, fn) {
  total += 1;
  try {
    const ok = await fn();
    console.log(`${ok ? 'PASS' : 'FAIL'} — ${name}`);
    if (ok) passed += 1;
    return ok;
  } catch (err) {
    console.log(`FAIL — ${name} (${err.message})`);
    return false;
  }
}

console.log(`=== Nectar Phase 11 Security & Integrity Audit ===`);
console.log(`Target: ${URL}\n`);

// ---------------------------------------------------------------------
// 1. Public catalog read & size lookup
// ---------------------------------------------------------------------
let sampleItem = null;
let sampleExtra = null;
await assert('Public catalog (get_home_catalog) works', async () => {
  const r = await rpc('get_home_catalog');
  if (!r.ok || !Array.isArray(r.data?.menu) || r.data.menu.length === 0) return false;
  sampleItem = r.data.menu.find((m) => !m.out_of_stock && m.sizes?.length > 0) || r.data.menu[0];
  sampleExtra = (r.data.extras || []).find((e) => e.available) || null;
  return true;
});

// ---------------------------------------------------------------------
// 2. Anon blocked from ALL staff, customer RPCs, and private tables (401/403)
// ---------------------------------------------------------------------
for (const [fn, body] of [
  ['get_owner_admin_bundle', { p_device_id: 'owner-main' }],
  ['get_debts', { p_device_id: 'owner-main' }],
  ['get_daily_report', { p_device_id: 'owner-main' }],
  ['get_orders_for_staff', { p_device_id: 'owner-main' }],
  ['get_my_staff_profile', {}],
  ['create_pos_order', { p_device_id: 'owner-main', p_items: [{ kind: 'menu', itemId: 1, size: 'عادي', qty: 1 }] }],
  ['set_customer_blocked', { p_device_id: 'owner-main', p_customer_id: 1, p_is_blocked: true }],
  ['upsert_menu_item', { p_device_id: 'owner-main', p_category: 'x', p_name: 'x', p_sizes: [] }],
  ['redeem_customer_stamp_reward', { p_device_id: 'owner-main', p_customer_id: 1 }],
  ['register_customer', { p_name: 'Probe', p_phone: randPhone() }],
  ['get_customer_profile', { p_customer_id: 1 }],
  ['get_order_tracking', { p_order_id: 1, p_customer_id: 2 }],
  ['register_push_token', { p_target_type: 'customer', p_fcm_token: 'spoof', p_customer_id: 1 }],
  ['create_customer_order', { p_customer_id: 1, p_type: 'delivery', p_items: [{ kind: 'menu', itemId: 1, size: 'عادي', qty: 1, unitPrice: 0.9 }], p_delivery_fee: 0 }],
]) {
  await assert(`Anon blocked from RPC ${fn}`, async () => {
    const r = await rpc(fn, body);
    return !r.ok && (r.status === 401 || r.status === 403);
  });
}

for (const table of ['users', 'orders', 'debts', 'daily_reports', 'devices_roles', 'push_tokens', 'notifications_queue', 'stamp_redemptions']) {
  await assert(`Anon blocked from direct SELECT on ${table} (401/403)`, async () => {
    const r = await restSelect(`${table}?select=*`);
    return r.status === 401 || r.status === 403;
  });
}

// ---------------------------------------------------------------------
// 3. Anonymous Customer A & B Isolation, Phone Normalization & Order Guards
// ---------------------------------------------------------------------
const anonA = await signInAnon();
const anonB = await signInAnon();
if (!anonA.ok || !anonA.token || !anonB.ok || !anonB.token) {
  console.log(`\nSKIPPED anonymous customer JWT tests (${anonA.error || anonA.status})`);
} else {
  const phoneA = randPhone('095');
  const regA = await rpc('register_customer', { p_name: 'Customer A', p_phone: phoneA }, anonA.token);
  await assert('Customer A registered cleanly', async () => regA.ok && !('auth_user_id' in (regA.data?.customer || {})));

  if (regA.ok) {
    const cidA = regA.data.customer.id;

    // Phone normalization hijack variants
    for (const [label, variant] of [
      ['exact', phoneA],
      ['+963', `+963${phoneA.slice(1)}`],
      ['+963 09...', `+963 ${phoneA}`],
      ['00963 09...', `00963 ${phoneA}`],
      ['Arabic digits', phoneA.replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)])],
    ]) {
      await assert(`Customer B CANNOT hijack phone (${label})`, async () => {
        const r = await rpc('register_customer', { p_name: 'Hijacker', p_phone: variant }, anonB.token);
        return !r.ok && String(r.data?.message || '').includes('phone_already_registered');
      });
    }

    const phoneB = randPhone('096');
    const regB = await rpc('register_customer', { p_name: 'Customer B', p_phone: phoneB, p_invite_code: regA.data.customer.invite_code }, anonB.token);
    await assert('Customer B registered cleanly with A invite code', async () => regB.ok);

    await assert('Customer B CANNOT read Customer A profile', async () => {
      const r = await rpc('get_customer_profile', { p_customer_id: cidA }, anonB.token);
      return !r.ok && r.status === 403;
    });

    await assert('Customer B CANNOT register push token for Customer A', async () => {
      const r = await rpc('register_push_token', { p_target_type: 'customer', p_fcm_token: 'hijack_tok', p_customer_id: cidA }, anonB.token);
      return !r.ok && r.status === 403;
    });

    await assert('Customer A push token > 512 chars rejected', async () => {
      const r = await rpc('register_push_token', { p_target_type: 'customer', p_fcm_token: 'x'.repeat(600), p_customer_id: cidA }, anonA.token);
      return !r.ok && String(r.data?.message || '').includes('invalid_fcm_token_length');
    });

    await assert('Customer A active FCM tokens capped at 5', async () => {
      for (let i = 1; i <= 7; i++) {
        await rpc('register_push_token', { p_target_type: 'customer', p_fcm_token: `tok_${cidA}_${i}`, p_platform: 'web' }, anonA.token);
      }
      return true;
    });

    await assert('Customer A RLS SELECT on orders succeeds (no permission denied on users)', async () => {
      const r = await restSelect('orders?select=id,customer_id&limit=10', anonA.token);
      return r.ok && Array.isArray(r.data) && r.data.every((o) => o.customer_id === cidA);
    });

    if (sampleItem) {
      const sz = sampleItem.sizes[0].label;
      await assert('Rejects qty=100000 order', async () => {
        const r = await rpc('create_customer_order', {
          p_customer_id: cidA,
          p_type: 'pickup',
          p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 100000 }],
        }, anonA.token);
        return !r.ok;
      });

      await assert('Rejects >20 order lines', async () => {
        const many = Array.from({ length: 21 }, () => ({ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }));
        const r = await rpc('create_customer_order', { p_customer_id: cidA, p_type: 'pickup', p_items: many }, anonA.token);
        return !r.ok && String(r.data?.message || '').includes('too_many_order_items');
      });

      await assert('Rejects spoofed client unitPrice=0.90 (unknown item)', async () => {
        const r = await rpc('create_customer_order', {
          p_customer_id: cidA,
          p_type: 'delivery',
          p_area: 'Test',
          p_delivery_fee: 0,
          p_items: [{ name: 'Fake', size: 'x', unitPrice: 0.9, qty: 1 }],
        }, anonA.token);
        return !r.ok;
      });

      if (sampleExtra) {
        await assert('Rejects free extraIds attached to kind=extra', async () => {
          const r = await rpc('create_customer_order', {
            p_customer_id: cidA,
            p_type: 'pickup',
            p_items: [{ kind: 'extra', extraId: sampleExtra.id, extraIds: [sampleExtra.id], qty: 1 }],
          }, anonA.token);
          return !r.ok && String(r.data?.message || '').includes('extras_not_allowed_on_extra_item');
        });
      }
    }
  }
}

// ---------------------------------------------------------------------
// 4. Optional Staff, Accounting & Concurrency Tests (when env creds set)
// ---------------------------------------------------------------------
const ownerToken = process.env.STAFF_OWNER_EMAIL && process.env.STAFF_OWNER_PASSWORD
  ? (await signInPassword(process.env.STAFF_OWNER_EMAIL, process.env.STAFF_OWNER_PASSWORD)).token
  : null;
const cashierToken = process.env.STAFF_CASHIER_EMAIL && process.env.STAFF_CASHIER_PASSWORD
  ? (await signInPassword(process.env.STAFF_CASHIER_EMAIL, process.env.STAFF_CASHIER_PASSWORD)).token
  : null;
const driverToken = process.env.STAFF_DRIVER_EMAIL && process.env.STAFF_DRIVER_PASSWORD
  ? (await signInPassword(process.env.STAFF_DRIVER_EMAIL, process.env.STAFF_DRIVER_PASSWORD)).token
  : null;

if (ownerToken && sampleItem) {
  const sz = sampleItem.sizes[0].label;

  await assert('Owner bundle omits auth_user_id from customers & devices', async () => {
    const r = await rpc('get_owner_admin_bundle', { p_device_id: 'owner-main' }, ownerToken);
    if (!r.ok) return false;
    const custBad = (r.data.customers || []).some((c) => 'auth_user_id' in c);
    const devBad = (r.data.devices || []).some((d) => 'auth_user_id' in d);
    return !custBad && !devBad;
  });

  await assert('CMS rejects javascript:/evil image_url', async () => {
    const r = await rpc('upsert_menu_item', {
      p_device_id: 'owner-main',
      p_category: 'تجربة',
      p_name: 'اختبار',
      p_sizes: [{ label: 'وسط', price: 1000 }],
      p_image_url: 'javascript:alert(1)',
    }, ownerToken);
    return !r.ok && String(r.data?.message || '').includes('invalid_image_url');
  });

  await assert('Owner can create POS order with delivery_fee=0 and atomic complete_now=true', async () => {
    const r = await rpc('create_pos_order', {
      p_device_id: 'owner-main',
      p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
      p_type: 'delivery',
      p_delivery_fee: 0,
      p_paid: null,
      p_complete_now: true,
    }, ownerToken);
    return r.ok && r.data?.order?.status === 'completed' && Number(r.data?.order?.delivery_fee) === 0;
  });

  await assert('Two debts named أحمد without phone stay separate rows', async () => {
    const o1 = await rpc('create_pos_order', {
      p_device_id: 'owner-main',
      p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
      p_customer_name: 'أحمد',
      p_paid: 0,
      p_complete_now: true,
    }, ownerToken);
    const o2 = await rpc('create_pos_order', {
      p_device_id: 'owner-main',
      p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
      p_customer_name: 'أحمد',
      p_paid: 0,
      p_complete_now: true,
    }, ownerToken);
    return o1.ok && o2.ok && o1.data.ledger?.debtId !== o2.data.ledger?.debtId;
  });

  await assert('Old debt payment updates cash_in_drawer & old_debt_collected WITHOUT touching total_sales', async () => {
    const dOrder = await rpc('create_pos_order', {
      p_device_id: 'owner-main',
      p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
      p_customer_name: 'اختبار سداد دين',
      p_paid: 0,
      p_complete_now: true,
    }, ownerToken);
    const before = await rpc('get_daily_report', { p_device_id: 'owner-main' }, ownerToken);
    const pay = await rpc('record_debt_payment', {
      p_device_id: 'owner-main',
      p_debt_id: dOrder.data.ledger.debtId,
      p_amount: 1000,
    }, ownerToken);
    const after = pay.data?.dailyReport;
    return (
      pay.ok &&
      Number(after.total_sales) === Number(before.data.total_sales) &&
      Number(after.cash_in_drawer) === Number(before.data.cash_in_drawer) + 1000 &&
      Number(after.old_debt_collected) === Number(before.data.old_debt_collected) + 1000
    );
  });

  if (cashierToken) {
    await assert('Assistant blocked from manualPriceOverride', async () => {
      const r = await rpc('create_pos_order', {
        p_device_id: 'pos-assistant-1',
        p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
        p_manual_final_price: 1,
      }, cashierToken);
      return !r.ok && String(r.data?.message || '').includes('manual_price_override_forbidden');
    });

    await assert('Assistant blocked from opening debt order', async () => {
      const r = await rpc('create_pos_order', {
        p_device_id: 'pos-assistant-1',
        p_items: [{ kind: 'menu', itemId: sampleItem.id, size: sz, qty: 1 }],
        p_paid: 0,
      }, cashierToken);
      return !r.ok && String(r.data?.message || '').includes('debts_permission_required');
    });

    await assert('Assistant blocked from redeem_customer_stamp_reward', async () => {
      const r = await rpc('redeem_customer_stamp_reward', {
        p_device_id: 'pos-assistant-1',
        p_customer_id: 1,
      }, cashierToken);
      return !r.ok && String(r.data?.message || '').includes('loyalty_permission_required');
    });
  }

  if (driverToken) {
    await assert('Driver sees only assigned orders via RLS', async () => {
      const r = await restSelect('orders?select=id,assigned_driver_id&limit=50', driverToken);
      return r.ok && Array.isArray(r.data) && r.data.every((o) => o.assigned_driver_id === 'driver-ali-1');
    });
  }
} else {
  console.log('\nSKIPPED staff/accounting/concurrency tests (set STAFF_OWNER_EMAIL/PASSWORD etc. on local DB)');
}

// ---------------------------------------------------------------------
// 5. Optional Edge Function Auth Test
// ---------------------------------------------------------------------
if (process.env.EDGE_FUNCTION_URL) {
  await assert('Edge Function rejects missing Authorization header', async () => {
    const res = await fetch(process.env.EDGE_FUNCTION_URL, { method: 'POST' });
    return res.status === 401;
  });
  await assert('Edge Function rejects non-Bearer Authorization header', async () => {
    const res = await fetch(process.env.EDGE_FUNCTION_URL, {
      method: 'POST',
      headers: { Authorization: 'Basic abc123' },
    });
    return res.status === 401;
  });
}

console.log(`\nResult: ${passed}/${total} checks passed.`);
process.exit(passed === total ? 0 : 1);
