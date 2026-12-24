-- =====================================================================
-- Nectar Backend — Phase 3: Customers, Loyalty/Invites, Orders & Realtime
-- Target: Supabase (PostgreSQL 15+)
-- Business Rules enforced server-side:
--   1. Blocked customers (is_blocked = true) CANNOT create orders
--   2. First-order discount applies to SUBTOTAL only (never delivery_fee)
--   3. Invite reward applies on invited customer's first order + awards
--      +1 bonus stamp to the referrer (invited_by)
--   4. Totals are ALWAYS calculated server-side (never trust client total)
--   5. Realtime enabled on orders, menu_items, and settings
--
-- Security Note:
--   Raw tables (users, orders, debts, daily_reports, devices_roles) stay
--   locked from anon. Phase 6 will add Supabase Auth (auth.uid()) checks
--   and staff RBAC policies on top of these functions.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Helper: Generate unique uppercase invite code (e.g. NC4F9A2B)
-- ---------------------------------------------------------------------
create or replace function public._generate_invite_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_exists boolean;
begin
  loop
    v_code := 'NC' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    select exists(select 1 from public.users where invite_code = v_code) into v_exists;
    exit when not v_exists;
  end loop;
  return v_code;
end;
$$;

revoke execute on function public._generate_invite_code() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. RPC: register_customer(p_name, p_phone, p_invite_code)
-- Idempotent by phone. Generates invite_code and links invited_by if valid.
-- ---------------------------------------------------------------------
create or replace function public.register_customer(
  p_name text,
  p_phone text,
  p_invite_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_ref_code text := upper(btrim(coalesce(p_invite_code, '')));
  v_existing public.users%rowtype;
  v_referrer_id bigint := null;
  v_new_user public.users%rowtype;
  v_stamp_goal integer := 6;
begin
  if v_name = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;

  if v_phone = '' then
    raise exception 'phone_required' using errcode = '22023';
  end if;

  select coalesce(stamp_goal, 6) into v_stamp_goal from public.settings where id = 1;

  -- Return existing customer if phone is already registered
  select * into v_existing from public.users where phone = v_phone;
  if found then
    return jsonb_build_object(
      'isNew', false,
      'customer', to_jsonb(v_existing),
      'stampGoal', v_stamp_goal,
      'stampsRemaining', greatest(v_stamp_goal - v_existing.stamps, 0)
    );
  end if;

  -- Lookup referrer if invite code provided
  if v_ref_code <> '' then
    select id into v_referrer_id
    from public.users
    where upper(invite_code) = v_ref_code
    limit 1;
  end if;

  insert into public.users (
    name,
    phone,
    stamps,
    orders_count,
    invite_code,
    invited_by,
    is_blocked
  )
  values (
    v_name,
    v_phone,
    0,
    0,
    public._generate_invite_code(),
    v_referrer_id,
    false
  )
  returning * into v_new_user;

  return jsonb_build_object(
    'isNew', true,
    'inviteCodeApplied', (v_referrer_id is not null),
    'customer', to_jsonb(v_new_user),
    'stampGoal', v_stamp_goal,
    'stampsRemaining', greatest(v_stamp_goal - v_new_user.stamps, 0)
  );
end;
$$;

revoke execute on function public.register_customer(text, text, text) from public;
grant execute on function public.register_customer(text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. RPC: get_customer_profile(p_customer_id)
-- Returns customer data, loyalty progress, first-order eligibility & invites
-- ---------------------------------------------------------------------
create or replace function public.get_customer_profile(
  p_customer_id bigint
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user public.users%rowtype;
  v_settings public.settings%rowtype;
  v_invited_count integer := 0;
begin
  select * into v_user from public.users where id = p_customer_id;
  if not found then
    raise exception 'customer_not_found' using errcode = 'P0002';
  end if;

  select * into v_settings from public.settings where id = 1;
  select count(*)::int into v_invited_count from public.users where invited_by = p_customer_id;

  return jsonb_build_object(
    'customer', to_jsonb(v_user),
    'stampGoal', coalesce(v_settings.stamp_goal, 6),
    'stampsRemaining', greatest(coalesce(v_settings.stamp_goal, 6) - v_user.stamps, 0),
    'stampRewardReady', (v_user.stamps >= coalesce(v_settings.stamp_goal, 6)),
    'eligibleForFirstOrderDiscount', (coalesce(v_settings.first_order_discount_on, false) and v_user.orders_count = 0),
    'firstOrderDiscountPct', coalesce(v_settings.first_order_discount_pct, 0),
    'invitedCount', v_invited_count
  );
end;
$$;

revoke execute on function public.get_customer_profile(bigint) from public;
grant execute on function public.get_customer_profile(bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. RPC: create_customer_order(...)
-- Server-side calculation of subtotal, first-order discount (subtotal ONLY),
-- invite reward, stamps progression, and blocked-customer enforcement.
-- ---------------------------------------------------------------------
create or replace function public.create_customer_order(
  p_customer_id bigint,
  p_type text,
  p_items jsonb,
  p_address_type text default null,
  p_area text default null,
  p_address_detail text default null,
  p_shop_name text default null,
  p_pickup_time timestamptz default null,
  p_delivery_fee numeric default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user public.users%rowtype;
  v_settings public.settings%rowtype;
  v_item jsonb;
  v_unit_price numeric(12,2);
  v_qty integer;
  v_subtotal numeric(12,2) := 0;
  v_first_order_discount numeric(12,2) := 0;
  v_invite_discount numeric(12,2) := 0;
  v_discount numeric(12,2) := 0;
  v_delivery_fee numeric(12,2) := 0;
  v_invite_reward_applied text := null;
  v_referrer_rewarded boolean := false;
  v_total numeric(12,2) := 0;
  v_order public.orders%rowtype;
  v_updated_user public.users%rowtype;
begin
  -- 1. Verify customer & block check
  select * into v_user from public.users where id = p_customer_id for update;
  if not found then
    raise exception 'customer_not_found' using errcode = 'P0002';
  end if;

  if v_user.is_blocked then
    raise exception 'customer_blocked' using errcode = '42501';
  end if;

  -- 2. Validate order type
  if p_type not in ('delivery', 'pickup') then
    raise exception 'invalid_order_type' using errcode = '22023';
  end if;

  if p_address_type is not null and p_address_type not in ('بيت', 'محل') then
    raise exception 'invalid_address_type' using errcode = '22023';
  end if;

  -- 3. Validate items and compute subtotal strictly on server
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'items_required' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_unit_price := coalesce((v_item->>'unitPrice')::numeric, -1);
    v_qty := coalesce((v_item->>'qty')::integer, 0);

    if v_unit_price < 0 then
      raise exception 'invalid_item_price' using errcode = '22023';
    end if;

    if v_qty <= 0 then
      raise exception 'invalid_item_qty' using errcode = '22023';
    end if;

    v_subtotal := v_subtotal + round(v_unit_price * v_qty, 2);
  end loop;

  if v_subtotal <= 0 then
    raise exception 'subtotal_must_be_positive' using errcode = '22023';
  end if;

  -- 4. Delivery fee (always 0 for pickup)
  if p_type = 'delivery' then
    v_delivery_fee := greatest(coalesce(p_delivery_fee, 0), 0);
  else
    v_delivery_fee := 0;
  end if;

  -- 5. Load shop settings
  select * into v_settings from public.settings where id = 1;

  -- 6. First-order discount: applies to SUBTOTAL ONLY (never delivery_fee)
  if found and v_settings.first_order_discount_on and v_user.orders_count = 0 and v_settings.first_order_discount_pct > 0 then
    v_first_order_discount := round(v_subtotal * (v_settings.first_order_discount_pct / 100.0), 2);
  end if;

  -- 7. Invite reward on invited customer's first order + bonus stamp for referrer
  if v_user.orders_count = 0 and v_user.invited_by is not null and v_settings.id is not null then
    if v_settings.invite_reward_type = 'free_delivery' and p_type = 'delivery' and v_delivery_fee > 0 then
      v_delivery_fee := 0;
      v_invite_reward_applied := 'free_delivery';
    elsif v_settings.invite_reward_type = 'percentage' and v_settings.invite_reward_pct > 0 then
      v_invite_discount := round(v_subtotal * (v_settings.invite_reward_pct / 100.0), 2);
      v_invite_reward_applied := 'percentage';
    end if;

    update public.users
    set stamps = stamps + 1
    where id = v_user.invited_by;
    v_referrer_rewarded := found;
  end if;

  -- Total discount capped at subtotal (cannot discount delivery via percentage)
  v_discount := least(v_first_order_discount + v_invite_discount, v_subtotal);
  v_total := (v_subtotal - v_discount) + v_delivery_fee;

  -- 8. Insert order
  insert into public.orders (
    source,
    customer_id,
    customer_name,
    phone,
    type,
    address_type,
    area,
    address_detail,
    shop_name,
    pickup_time,
    items,
    subtotal,
    discount,
    delivery_fee,
    total,
    paid,
    status
  )
  values (
    'app',
    v_user.id,
    v_user.name,
    v_user.phone,
    p_type,
    p_address_type,
    p_area,
    p_address_detail,
    p_shop_name,
    p_pickup_time,
    p_items,
    v_subtotal,
    v_discount,
    v_delivery_fee,
    v_total,
    0,
    'prep'
  )
  returning * into v_order;

  -- 9. Update customer stats (orders_count + 1, stamps + 1)
  update public.users
  set
    orders_count = orders_count + 1,
    stamps = stamps + 1
  where id = v_user.id
  returning * into v_updated_user;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'discountBreakdown', jsonb_build_object(
      'firstOrderDiscount', v_first_order_discount,
      'inviteDiscount', v_invite_discount,
      'totalDiscount', v_discount,
      'inviteRewardApplied', v_invite_reward_applied,
      'referrerStampAwarded', v_referrer_rewarded
    ),
    'loyalty', jsonb_build_object(
      'stamps', v_updated_user.stamps,
      'ordersCount', v_updated_user.orders_count,
      'stampGoal', coalesce(v_settings.stamp_goal, 6),
      'stampRewardReady', (v_updated_user.stamps >= coalesce(v_settings.stamp_goal, 6))
    )
  );
end;
$$;

revoke execute on function public.create_customer_order(bigint, text, jsonb, text, text, text, text, timestamptz, numeric) from public;
grant execute on function public.create_customer_order(bigint, text, jsonb, text, text, text, text, timestamptz, numeric) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. RPC: get_order_tracking(p_order_id, p_customer_id)
-- Only returns the order if it belongs to p_customer_id.
-- ---------------------------------------------------------------------
create or replace function public.get_order_tracking(
  p_order_id bigint,
  p_customer_id bigint
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order
  from public.orders
  where id = p_order_id and customer_id = p_customer_id;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'status', v_order.status,
    'type', v_order.type,
    'items', v_order.items,
    'subtotal', v_order.subtotal,
    'discount', v_order.discount,
    'deliveryFee', v_order.delivery_fee,
    'total', v_order.total,
    'paid', v_order.paid,
    'rating', v_order.rating,
    'feedbackNote', v_order.feedback_note,
    'createdAt', v_order.created_at,
    'updatedAt', v_order.updated_at
  );
end;
$$;

revoke execute on function public.get_order_tracking(bigint, bigint) from public;
grant execute on function public.get_order_tracking(bigint, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. Enable Supabase Realtime on orders, menu_items, settings
-- ---------------------------------------------------------------------
alter table public.orders replica identity full;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['orders', 'menu_items', 'settings']
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
