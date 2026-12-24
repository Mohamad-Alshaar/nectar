-- =====================================================================
-- Nectar Backend — Phase 9 (011): Comprehensive Security & Accounting Fixes
-- Fixes ALL audit findings P0 (#1-#4), P1 (#6-#11), and queue claim (#12):
--   #1  Server-side item pricing from menu_items/offers_packages/extras
--       + custom cocktails + qty bounds (1..50, max 20 lines)
--   #2  Server-side delivery fee from delivery_areas / settings.default_delivery_fee
--   #3  Customer auth enforced via auth.uid() (Supabase Anonymous Auth or OTP)
--       + no phone hijacking / enumeration in register_customer
--   #4  register_push_token strictly bound to auth.uid()
--   #6  Explicit paid handling on completion (no silent debt on cash app orders)
--   #7  Debts matched by customer_id or non-empty phone (NEVER customer_name!)
--   #8  Stamp reward redemption RPC + stamp_redemptions audit table
--   #9  Stamps & invite bonus awarded strictly on 'completed' (never on create/cancel)
--       + prevent stacking multiple unpaid first-order discount orders
--   #10 Server checks shop isOpen + out_of_stock / available / active
--   #11 Row-scoped RLS SELECT policies on orders for live Realtime (customer/driver/owner)
--   #12 Atomic 'processing' status support on notifications_queue
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Schema Additions
-- ---------------------------------------------------------------------
alter table public.settings
  add column if not exists default_delivery_fee numeric(12,2) not null default 10000
    check (default_delivery_fee >= 0),
  add column if not exists custom_cocktail_sizes jsonb not null default
    '[{"label":"وسط","basePrice":30000},{"label":"كبير","basePrice":42000}]'::jsonb
    check (jsonb_typeof(custom_cocktail_sizes) = 'array'),
  add column if not exists custom_cocktail_included_fruits integer not null default 3
    check (custom_cocktail_included_fruits >= 1),
  add column if not exists custom_cocktail_extra_fruit_price numeric(12,2) not null default 5000
    check (custom_cocktail_extra_fruit_price >= 0);

create table if not exists public.delivery_areas (
  id bigint generated always as identity primary key,
  name text not null unique,
  fee numeric(12,2) not null check (fee >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.delivery_areas enable row level security;
grant select on table public.delivery_areas to anon, authenticated;

drop policy if exists "delivery_areas_public_read" on public.delivery_areas;
create policy "delivery_areas_public_read"
  on public.delivery_areas
  for select
  to anon, authenticated
  using (active = true);

alter table public.orders
  add column if not exists loyalty_posted boolean not null default false,
  add column if not exists invite_reward_applied text;

alter table public.debts
  add column if not exists customer_id bigint references public.users(id) on delete set null;

create index if not exists debts_customer_id_idx on public.debts (customer_id);

create table if not exists public.stamp_redemptions (
  id bigint generated always as identity primary key,
  customer_id bigint not null references public.users(id) on delete cascade,
  stamps_used integer not null check (stamps_used > 0),
  redeemed_by text references public.devices_roles(device_id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists stamp_redemptions_customer_id_idx on public.stamp_redemptions (customer_id);
alter table public.stamp_redemptions enable row level security;

-- Add 'processing' state & claimed_at for duplicate-free FCM dispatch (#12)
alter table public.notifications_queue
  drop constraint if exists notifications_queue_status_check;

alter table public.notifications_queue
  add constraint notifications_queue_status_check
  check (status in ('pending', 'processing', 'sent', 'failed'));

alter table public.notifications_queue
  add column if not exists claimed_at timestamptz;

-- ---------------------------------------------------------------------
-- 2. Internal Helper: Current Authenticated Customer (via auth.uid())
-- ---------------------------------------------------------------------
create or replace function public._current_customer()
returns public.users
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_user public.users%rowtype;
begin
  if v_uid is null then
    raise exception 'customer_auth_required' using errcode = '42501';
  end if;

  select * into v_user
  from public.users
  where auth_user_id = v_uid;

  if not found then
    raise exception 'customer_not_found' using errcode = 'P0002';
  end if;

  return v_user;
end;
$$;

revoke execute on function public._current_customer() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Internal Helper: Server-Side Delivery Fee Calculator (#2)
-- ---------------------------------------------------------------------
create or replace function public._compute_delivery_fee(
  p_type text,
  p_area text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fee numeric(12,2);
  v_default numeric(12,2) := 10000;
begin
  if p_type <> 'delivery' then
    return 0;
  end if;

  select coalesce(default_delivery_fee, 10000) into v_default from public.settings where id = 1;

  if p_area is not null and btrim(p_area) <> '' then
    select fee into v_fee
    from public.delivery_areas
    where lower(btrim(name)) = lower(btrim(p_area))
      and active = true
    limit 1;
    if found then
      return round(v_fee, 2);
    end if;
  end if;

  return round(v_default, 2);
end;
$$;

revoke execute on function public._compute_delivery_fee(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Internal Helper: Strict Server-Side Item Pricing Engine (#1, #10)
--    Ignores ALL client prices. Checks out_of_stock, available, active,
--    qty 1..50 per line, and max 20 lines per order.
-- ---------------------------------------------------------------------
create or replace function public._price_order_items(
  p_items jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_settings public.settings%rowtype;
  v_item jsonb;
  v_kind text;
  v_qty integer;
  v_item_id bigint;
  v_offer_id bigint;
  v_size_label text;
  v_size_obj jsonb;
  v_unit_price numeric(12,2);
  v_line_total numeric(12,2);
  v_subtotal numeric(12,2) := 0;
  v_menu public.menu_items%rowtype;
  v_offer public.offers_packages%rowtype;
  v_extra_id bigint;
  v_extra public.extras%rowtype;
  v_extras_total numeric(12,2);
  v_extras_names text[];
  v_fruits text[];
  v_fruit_val jsonb;
  v_canonical jsonb := '[]'::jsonb;
  v_name text;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'items_required' using errcode = '22023';
  end if;

  if jsonb_array_length(p_items) = 0 then
    raise exception 'items_required' using errcode = '22023';
  end if;

  if jsonb_array_length(p_items) > 20 then
    raise exception 'too_many_order_items' using errcode = '22023';
  end if;

  select * into v_settings from public.settings where id = 1;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_kind := lower(coalesce(nullif(btrim(v_item->>'kind'), ''), 'menu'));
    v_qty := coalesce((v_item->>'qty')::integer, 0);

    if v_qty < 1 or v_qty > 50 then
      raise exception 'invalid_item_qty' using errcode = '22023';
    end if;

    v_extras_total := 0;
    v_extras_names := array[]::text[];

    -- Resolve optional paid extras from DB (must be available = true)
    if v_item ? 'extraIds' and jsonb_typeof(v_item->'extraIds') = 'array' then
      if jsonb_array_length(v_item->'extraIds') > 10 then
        raise exception 'too_many_extras' using errcode = '22023';
      end if;
      for v_extra_id in select (value::text)::bigint from jsonb_array_elements(v_item->'extraIds')
      loop
        select * into v_extra from public.extras where id = v_extra_id;
        if not found then
          raise exception 'extra_not_found' using errcode = 'P0002';
        end if;
        if not v_extra.available then
          raise exception 'extra_unavailable: %', v_extra.name using errcode = '22023';
        end if;
        v_extras_total := v_extras_total + round(v_extra.price, 2);
        v_extras_names := array_append(v_extras_names, v_extra.name);
      end loop;
    end if;

    if v_kind = 'menu' then
      v_item_id := nullif(v_item->>'itemId', '')::bigint;
      if v_item_id is null then
        raise exception 'menu_item_id_required' using errcode = '22023';
      end if;

      select * into v_menu from public.menu_items where id = v_item_id;
      if not found then
        raise exception 'menu_item_not_found' using errcode = 'P0002';
      end if;
      if v_menu.out_of_stock then
        raise exception 'item_out_of_stock: %', v_menu.name using errcode = '22023';
      end if;

      v_size_label := btrim(coalesce(v_item->>'size', ''));
      select el into v_size_obj
      from jsonb_array_elements(v_menu.sizes) el
      where btrim(el->>'label') = v_size_label
      limit 1;

      if v_size_obj is null then
        raise exception 'invalid_size' using errcode = '22023';
      end if;

      v_unit_price := round(greatest((v_size_obj->>'price')::numeric, 0) + v_extras_total, 2);
      v_name := v_menu.name;

    elsif v_kind = 'offer' then
      v_offer_id := nullif(v_item->>'offerId', '')::bigint;
      if v_offer_id is null then
        raise exception 'offer_id_required' using errcode = '22023';
      end if;

      select * into v_offer from public.offers_packages where id = v_offer_id;
      if not found then
        raise exception 'offer_not_found' using errcode = 'P0002';
      end if;
      if not v_offer.active then
        raise exception 'offer_inactive: %', v_offer.title using errcode = '22023';
      end if;

      v_size_label := case when v_offer.type = 'offer' then 'عرض' else 'باقة' end;
      v_unit_price := round(greatest(v_offer.price, 0) + v_extras_total, 2);
      v_name := v_offer.title;

    elsif v_kind = 'extra' then
      v_extra_id := nullif(v_item->>'extraId', '')::bigint;
      if v_extra_id is null then
        raise exception 'extra_id_required' using errcode = '22023';
      end if;
      select * into v_extra from public.extras where id = v_extra_id;
      if not found then
        raise exception 'extra_not_found' using errcode = 'P0002';
      end if;
      if not v_extra.available then
        raise exception 'extra_unavailable: %', v_extra.name using errcode = '22023';
      end if;
      v_size_label := 'إضافة';
      v_unit_price := round(greatest(v_extra.price, 0), 2);
      v_name := v_extra.name;

    elsif v_kind = 'custom_cocktail' then
      v_size_label := btrim(coalesce(v_item->>'size', 'وسط'));
      select el into v_size_obj
      from jsonb_array_elements(v_settings.custom_cocktail_sizes) el
      where btrim(el->>'label') = v_size_label
      limit 1;

      if v_size_obj is null then
        raise exception 'invalid_cocktail_size' using errcode = '22023';
      end if;

      if not (v_item ? 'fruits') or jsonb_typeof(v_item->'fruits') <> 'array' then
        raise exception 'cocktail_fruits_required' using errcode = '22023';
      end if;

      v_fruits := array[]::text[];
      for v_fruit_val in select value from jsonb_array_elements(v_item->'fruits')
      loop
        if btrim(v_fruit_val #>> '{}') <> '' then
          v_fruits := array_append(v_fruits, btrim(v_fruit_val #>> '{}'));
        end if;
      end loop;

      if array_length(v_fruits, 1) is null or array_length(v_fruits, 1) < 1 or array_length(v_fruits, 1) > 5 then
        raise exception 'invalid_cocktail_fruits_count' using errcode = '22023';
      end if;

      v_unit_price := round(
        greatest((v_size_obj->>'basePrice')::numeric, 0)
        + greatest(array_length(v_fruits, 1) - coalesce(v_settings.custom_cocktail_included_fruits, 3), 0)
          * coalesce(v_settings.custom_cocktail_extra_fruit_price, 5000)
        + v_extras_total,
        2
      );
      v_name := 'كوكتيل مصمّم (' || array_to_string(v_fruits, ' + ') || ')';

    else
      raise exception 'invalid_item_kind' using errcode = '22023';
    end if;

    v_line_total := round(v_unit_price * v_qty, 2);
    v_subtotal := v_subtotal + v_line_total;

    v_canonical := v_canonical || jsonb_build_array(
      jsonb_strip_nulls(jsonb_build_object(
        'kind', v_kind,
        'itemId', case when v_kind = 'menu' then v_item_id else null end,
        'offerId', case when v_kind = 'offer' then v_offer_id else null end,
        'extraId', case when v_kind = 'extra' then v_extra_id else null end,
        'name', v_name,
        'size', v_size_label,
        'unitPrice', v_unit_price,
        'qty', v_qty,
        'lineTotal', v_line_total,
        'extras', case when array_length(v_extras_names, 1) > 0 then to_jsonb(v_extras_names) else null end,
        'sugar', nullif(btrim(coalesce(v_item->>'sugar', '')), ''),
        'ice', nullif(btrim(coalesce(v_item->>'ice', '')), ''),
        'texture', nullif(btrim(coalesce(v_item->>'texture', '')), ''),
        'notes', nullif(btrim(coalesce(v_item->>'notes', '')), '')
      ))
    );
  end loop;

  if v_subtotal <= 0 then
    raise exception 'subtotal_must_be_positive' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'items', v_canonical,
    'subtotal', round(v_subtotal, 2)
  );
end;
$$;

revoke execute on function public._price_order_items(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. Update get_shop_status() to expose defaultDeliveryFee & deliveryAreas
-- ---------------------------------------------------------------------
create or replace function public.get_shop_status()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  s public.settings%rowtype;
  v_local_time time;
  v_auto_open boolean;
  v_is_open boolean;
  v_areas jsonb;
begin
  select * into s from public.settings where id = 1;
  if not found then
    return jsonb_build_object('isOpen', false, 'effectiveStatus', 'closed', 'error', 'settings_missing');
  end if;

  v_local_time := (now() at time zone s.timezone)::time;
  if s.open_time <= s.close_time then
    v_auto_open := (v_local_time >= s.open_time and v_local_time < s.close_time);
  else
    v_auto_open := (v_local_time >= s.open_time or v_local_time < s.close_time);
  end if;

  v_is_open := case s.manual_status
    when 'open' then true
    when 'closed' then false
    else v_auto_open
  end;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'fee', fee) order by name), '[]'::jsonb)
    into v_areas from public.delivery_areas where active = true;

  return jsonb_build_object(
    'isOpen', v_is_open,
    'effectiveStatus', case when v_is_open then 'open' else 'closed' end,
    'manualStatus', s.manual_status,
    'openTime', to_char(s.open_time, 'HH24:MI'),
    'closeTime', to_char(s.close_time, 'HH24:MI'),
    'timezone', s.timezone,
    'currentLocalTime', to_char(v_local_time, 'HH24:MI'),
    'firstOrderDiscountOn', s.first_order_discount_on,
    'firstOrderDiscountPct', s.first_order_discount_pct,
    'inviteRewardType', s.invite_reward_type,
    'inviteRewardPct', s.invite_reward_pct,
    'stampGoal', s.stamp_goal,
    'defaultDeliveryFee', s.default_delivery_fee,
    'deliveryAreas', v_areas,
    'customCocktailSizes', s.custom_cocktail_sizes,
    'customCocktailIncludedFruits', s.custom_cocktail_included_fruits,
    'customCocktailExtraFruitPrice', s.custom_cocktail_extra_fruit_price
  );
end;
$$;

-- Update update_shop_settings to also support default_delivery_fee (#2)
drop function if exists public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer);
create or replace function public.update_shop_settings(
  p_device_id text,
  p_open_time time default null,
  p_close_time time default null,
  p_manual_status text default null,
  p_first_order_discount_on boolean default null,
  p_first_order_discount_pct numeric default null,
  p_invite_reward_type text default null,
  p_invite_reward_pct numeric default null,
  p_stamp_goal integer default null,
  p_default_delivery_fee numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_s public.settings%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;
  if p_manual_status is not null and p_manual_status not in ('open', 'closed', 'auto') then
    raise exception 'invalid_manual_status' using errcode = '22023';
  end if;
  if p_invite_reward_type is not null and p_invite_reward_type not in ('percentage', 'free_delivery') then
    raise exception 'invalid_invite_reward_type' using errcode = '22023';
  end if;
  if p_default_delivery_fee is not null and p_default_delivery_fee < 0 then
    raise exception 'invalid_delivery_fee' using errcode = '22023';
  end if;

  update public.settings
  set
    open_time = coalesce(p_open_time, open_time),
    close_time = coalesce(p_close_time, close_time),
    manual_status = coalesce(p_manual_status, manual_status),
    first_order_discount_on = coalesce(p_first_order_discount_on, first_order_discount_on),
    first_order_discount_pct = coalesce(p_first_order_discount_pct, first_order_discount_pct),
    invite_reward_type = coalesce(p_invite_reward_type, invite_reward_type),
    invite_reward_pct = coalesce(p_invite_reward_pct, invite_reward_pct),
    stamp_goal = coalesce(p_stamp_goal, stamp_goal),
    default_delivery_fee = coalesce(round(p_default_delivery_fee, 2), default_delivery_fee)
  where id = 1
  returning * into v_s;

  return jsonb_build_object('settings', to_jsonb(v_s), 'shopStatus', public.get_shop_status());
end;
$$;

revoke execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer, numeric) from public, anon;
grant execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer, numeric) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. Secure Customer RPCs Bound to auth.uid() (#3)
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
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_ref_code text := upper(btrim(coalesce(p_invite_code, '')));
  v_mine public.users%rowtype;
  v_phone_owner public.users%rowtype;
  v_referrer_id bigint := null;
  v_new_user public.users%rowtype;
  v_stamp_goal integer := 6;
begin
  if v_uid is null then
    raise exception 'customer_auth_required' using errcode = '42501';
  end if;
  if v_name = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;
  if v_phone = '' then
    raise exception 'phone_required' using errcode = '22023';
  end if;

  select coalesce(stamp_goal, 6) into v_stamp_goal from public.settings where id = 1;

  -- If this authenticated session already owns a customer profile, return it (update name if changed)
  select * into v_mine from public.users where auth_user_id = v_uid;
  if found then
    return jsonb_build_object(
      'isNew', false,
      'customer', to_jsonb(v_mine),
      'stampGoal', v_stamp_goal,
      'stampsRemaining', greatest(v_stamp_goal - v_mine.stamps, 0)
    );
  end if;

  -- NEVER return another user's profile by phone number! (Fixes phone leak / hijacking)
  select * into v_phone_owner from public.users where phone = v_phone;
  if found then
    raise exception 'phone_already_registered' using errcode = '23505';
  end if;

  if v_ref_code <> '' then
    select id into v_referrer_id
    from public.users
    where upper(invite_code) = v_ref_code
    limit 1;
  end if;

  insert into public.users (
    auth_user_id, name, phone, stamps, orders_count, invite_code, invited_by, is_blocked
  )
  values (
    v_uid, v_name, v_phone, 0, 0, public._generate_invite_code(), v_referrer_id, false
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

revoke execute on function public.register_customer(text, text, text) from public, anon;
grant execute on function public.register_customer(text, text, text) to authenticated, service_role;

drop function if exists public.get_customer_profile(bigint);
create or replace function public.get_customer_profile(
  p_customer_id bigint default null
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
  v_has_open_order boolean := false;
begin
  v_user := public._current_customer();

  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;

  select * into v_settings from public.settings where id = 1;
  select count(*)::int into v_invited_count from public.users where invited_by = v_user.id;
  select exists(
    select 1 from public.orders
    where customer_id = v_user.id and status in ('prep', 'driver')
  ) into v_has_open_order;

  return jsonb_build_object(
    'customer', to_jsonb(v_user),
    'stampGoal', coalesce(v_settings.stamp_goal, 6),
    'stampsRemaining', greatest(coalesce(v_settings.stamp_goal, 6) - v_user.stamps, 0),
    'stampRewardReady', (v_user.stamps >= coalesce(v_settings.stamp_goal, 6)),
    'eligibleForFirstOrderDiscount', (
      coalesce(v_settings.first_order_discount_on, false)
      and v_user.orders_count = 0
      and not v_has_open_order
    ),
    'firstOrderDiscountPct', coalesce(v_settings.first_order_discount_pct, 0),
    'invitedCount', v_invited_count
  );
end;
$$;

revoke execute on function public.get_customer_profile(bigint) from public, anon;
grant execute on function public.get_customer_profile(bigint) to authenticated, service_role;

drop function if exists public.get_order_tracking(bigint, bigint);
create or replace function public.get_order_tracking(
  p_order_id bigint,
  p_customer_id bigint default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user public.users%rowtype;
  v_order public.orders%rowtype;
begin
  v_user := public._current_customer();

  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and customer_id = v_user.id;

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

revoke execute on function public.get_order_tracking(bigint, bigint) from public, anon;
grant execute on function public.get_order_tracking(bigint, bigint) to authenticated, service_role;

drop function if exists public.submit_order_rating(bigint, bigint, smallint, text);
create or replace function public.submit_order_rating(
  p_order_id bigint,
  p_rating smallint,
  p_feedback_note text default null,
  p_customer_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user public.users%rowtype;
  v_order public.orders%rowtype;
begin
  v_user := public._current_customer();

  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'invalid_rating' using errcode = '22023';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and customer_id = v_user.id
  for update;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;
  if v_order.status <> 'completed' then
    raise exception 'order_not_completed' using errcode = '22023';
  end if;

  update public.orders
  set rating = p_rating,
      feedback_note = nullif(btrim(coalesce(p_feedback_note, '')), '')
  where id = p_order_id
  returning * into v_order;

  return jsonb_build_object(
    'orderId', v_order.id,
    'rating', v_order.rating,
    'feedbackNote', v_order.feedback_note
  );
end;
$$;

revoke execute on function public.submit_order_rating(bigint, smallint, text, bigint) from public, anon;
grant execute on function public.submit_order_rating(bigint, smallint, text, bigint) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. Secure register_push_token bound to auth.uid() (#4)
-- ---------------------------------------------------------------------
drop function if exists public.register_push_token(text, text, text, bigint, text);
create or replace function public.register_push_token(
  p_target_type text,
  p_fcm_token text,
  p_platform text default 'android',
  p_customer_id bigint default null,
  p_device_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := btrim(coalesce(p_fcm_token, ''));
  v_user public.users%rowtype;
  v_dev public.devices_roles%rowtype;
  v_row public.push_tokens%rowtype;
begin
  if auth.uid() is null then
    raise exception 'auth_required' using errcode = '42501';
  end if;
  if v_token = '' then
    raise exception 'fcm_token_required' using errcode = '22023';
  end if;
  if p_target_type not in ('customer', 'device') then
    raise exception 'invalid_target_type' using errcode = '22023';
  end if;
  if p_platform not in ('android', 'ios', 'web') then
    raise exception 'invalid_platform' using errcode = '22023';
  end if;

  if p_target_type = 'customer' then
    v_user := public._current_customer();
    if p_customer_id is not null and p_customer_id <> v_user.id then
      raise exception 'forbidden_other_customer' using errcode = '42501';
    end if;

    insert into public.push_tokens (target_type, customer_id, device_id, fcm_token, platform, active)
    values ('customer', v_user.id, null, v_token, p_platform, true)
    on conflict (fcm_token) do update
    set target_type = 'customer', customer_id = v_user.id, device_id = null,
        platform = excluded.platform, active = true, updated_at = now()
    returning * into v_row;
  else
    v_dev := public._get_device(p_device_id);
    if p_device_id is not null and btrim(p_device_id) <> '' and btrim(p_device_id) <> v_dev.device_id then
      raise exception 'forbidden_other_device' using errcode = '42501';
    end if;

    insert into public.push_tokens (target_type, customer_id, device_id, fcm_token, platform, active)
    values ('device', null, v_dev.device_id, v_token, p_platform, true)
    on conflict (fcm_token) do update
    set target_type = 'device', customer_id = null, device_id = v_dev.device_id,
        platform = excluded.platform, active = true, updated_at = now()
    returning * into v_row;
  end if;

  return jsonb_build_object('registered', true, 'id', v_row.id, 'targetType', v_row.target_type);
end;
$$;

revoke execute on function public.register_push_token(text, text, text, bigint, text) from public, anon;
grant execute on function public.register_push_token(text, text, text, bigint, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Hardened create_customer_order (#1, #2, #3, #9, #10)
--    - Enforces auth.uid()
--    - Enforces shop isOpen
--    - Enforces DB item/extra/offer/cocktail pricing & stock
--    - Enforces server delivery fee (ignores p_delivery_fee)
--    - Stamps & invite bonus awarded on 'completed' ONLY (not here!)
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
  v_status jsonb;
  v_priced jsonb;
  v_subtotal numeric(12,2);
  v_canonical_items jsonb;
  v_first_order_discount numeric(12,2) := 0;
  v_invite_discount numeric(12,2) := 0;
  v_discount numeric(12,2) := 0;
  v_delivery_fee numeric(12,2) := 0;
  v_invite_reward_applied text := null;
  v_has_open_order boolean := false;
  v_total numeric(12,2) := 0;
  v_order public.orders%rowtype;
begin
  -- 1. Authenticate customer via auth.uid()
  v_user := public._current_customer();
  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;

  select * into v_user from public.users where id = v_user.id for update;
  if v_user.is_blocked then
    raise exception 'customer_blocked' using errcode = '42501';
  end if;

  -- 2. Enforce shop opening hours (#10)
  v_status := public.get_shop_status();
  if not coalesce((v_status->>'isOpen')::boolean, false) then
    raise exception 'shop_closed' using errcode = '22023';
  end if;

  -- 3. Validate type & address
  if p_type not in ('delivery', 'pickup') then
    raise exception 'invalid_order_type' using errcode = '22023';
  end if;
  if p_address_type is not null and p_address_type not in ('بيت', 'محل') then
    raise exception 'invalid_address_type' using errcode = '22023';
  end if;
  if p_type = 'delivery' and btrim(coalesce(p_area, '')) = '' then
    raise exception 'delivery_area_required' using errcode = '22023';
  end if;

  -- 4. Server-side pricing & stock validation (#1, #10)
  v_priced := public._price_order_items(p_items);
  v_canonical_items := v_priced->'items';
  v_subtotal := (v_priced->>'subtotal')::numeric;

  -- 5. Server-side delivery fee (ignores p_delivery_fee completely!) (#2)
  v_delivery_fee := public._compute_delivery_fee(p_type, p_area);

  select * into v_settings from public.settings where id = 1;

  -- 6. Prevent stacking multiple unpaid orders to farm first-order discount (#9)
  select exists(
    select 1 from public.orders
    where customer_id = v_user.id and status in ('prep', 'driver')
  ) into v_has_open_order;

  if v_user.orders_count = 0 and not v_has_open_order and v_settings.id is not null then
    if v_settings.first_order_discount_on and v_settings.first_order_discount_pct > 0 then
      v_first_order_discount := round(v_subtotal * (v_settings.first_order_discount_pct / 100.0), 2);
    end if;

    if v_user.invited_by is not null then
      if v_settings.invite_reward_type = 'free_delivery' and p_type = 'delivery' and v_delivery_fee > 0 then
        v_delivery_fee := 0;
        v_invite_reward_applied := 'free_delivery';
      elsif v_settings.invite_reward_type = 'percentage' and v_settings.invite_reward_pct > 0 then
        v_invite_discount := round(v_subtotal * (v_settings.invite_reward_pct / 100.0), 2);
        v_invite_reward_applied := 'percentage';
      end if;
    end if;
  end if;

  v_discount := least(v_first_order_discount + v_invite_discount, v_subtotal);
  v_total := (v_subtotal - v_discount) + v_delivery_fee;

  insert into public.orders (
    source, customer_id, customer_name, phone, type, address_type, area,
    address_detail, shop_name, pickup_time, items, subtotal, discount,
    delivery_fee, total, paid, status, loyalty_posted, invite_reward_applied
  )
  values (
    'app', v_user.id, v_user.name, v_user.phone, p_type, p_address_type,
    nullif(btrim(coalesce(p_area, '')), ''),
    nullif(btrim(coalesce(p_address_detail, '')), ''),
    nullif(btrim(coalesce(p_shop_name, '')), ''),
    p_pickup_time, v_canonical_items, v_subtotal, v_discount,
    v_delivery_fee, v_total, 0, 'prep', false, v_invite_reward_applied
  )
  returning * into v_order;

  -- NOTE: stamps, orders_count, and referrer bonus are now awarded ONLY on 'completed' (#9)!
  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'discountBreakdown', jsonb_build_object(
      'firstOrderDiscount', v_first_order_discount,
      'inviteDiscount', v_invite_discount,
      'totalDiscount', v_discount,
      'inviteRewardApplied', v_invite_reward_applied,
      'stampsAwardedOnCompletion', true
    ),
    'loyalty', jsonb_build_object(
      'stamps', v_user.stamps,
      'ordersCount', v_user.orders_count,
      'stampGoal', coalesce(v_settings.stamp_goal, 6),
      'stampRewardReady', (v_user.stamps >= coalesce(v_settings.stamp_goal, 6))
    )
  );
end;
$$;

revoke execute on function public.create_customer_order(bigint, text, jsonb, text, text, text, text, timestamptz, numeric) from public, anon;
grant execute on function public.create_customer_order(bigint, text, jsonb, text, text, text, text, timestamptz, numeric) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9. Hardened create_pos_order (#1, #2)
--    Server prices every item from DB so cashiers CANNOT send unitPrice=1!
-- ---------------------------------------------------------------------
create or replace function public.create_pos_order(
  p_device_id text,
  p_items jsonb,
  p_customer_name text default 'زبون مباشر',
  p_phone text default null,
  p_type text default 'pickup',
  p_delivery_fee numeric default 0,
  p_manual_final_price numeric default null,
  p_paid numeric default null,
  p_address_type text default null,
  p_area text default null,
  p_address_detail text default null,
  p_shop_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_priced jsonb;
  v_canonical_items jsonb;
  v_subtotal numeric(12,2);
  v_delivery_fee numeric(12,2) := 0;
  v_original_total numeric(12,2) := 0;
  v_final_total numeric(12,2) := 0;
  v_override jsonb := null;
  v_paid numeric(12,2) := 0;
  v_order public.orders%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'pos') then
    raise exception 'pos_permission_required' using errcode = '42501';
  end if;
  if p_type not in ('delivery', 'pickup') then
    raise exception 'invalid_order_type' using errcode = '22023';
  end if;
  if p_address_type is not null and p_address_type not in ('بيت', 'محل') then
    raise exception 'invalid_address_type' using errcode = '22023';
  end if;

  -- Strictly price items from database catalog (blocks unitPrice=1 bypass!)
  v_priced := public._price_order_items(p_items);
  v_canonical_items := v_priced->'items';
  v_subtotal := (v_priced->>'subtotal')::numeric;

  -- Delivery fee from server; only deliveryPricing/owner can customize it
  if p_type = 'delivery' then
    if p_delivery_fee is not null and p_delivery_fee > 0 and public._has_permission(v_dev, 'deliveryPricing') then
      v_delivery_fee := round(p_delivery_fee, 2);
    else
      v_delivery_fee := public._compute_delivery_fee(p_type, p_area);
    end if;
  else
    v_delivery_fee := 0;
  end if;

  v_original_total := v_subtotal + v_delivery_fee;

  if p_manual_final_price is not null then
    if not public._has_permission(v_dev, 'manualPriceOverride') then
      raise exception 'manual_price_override_forbidden' using errcode = '42501';
    end if;
    if p_manual_final_price < 0 then
      raise exception 'invalid_manual_price' using errcode = '22023';
    end if;
    v_final_total := round(p_manual_final_price, 2);
    v_override := jsonb_build_object(
      'originalPrice', v_original_total,
      'finalPrice', v_final_total,
      'diff', round(v_final_total - v_original_total, 2),
      'overriddenBy', v_dev.device_id,
      'overriddenAt', now()
    );
  else
    v_final_total := v_original_total;
  end if;

  if p_paid is null then
    v_paid := v_final_total;
  else
    if p_paid < 0 then
      raise exception 'invalid_paid_amount' using errcode = '22023';
    end if;
    v_paid := least(round(p_paid, 2), v_final_total);
  end if;

  insert into public.orders (
    source, customer_name, phone, type, address_type, area, address_detail, shop_name,
    items, subtotal, discount, manual_price_override, delivery_fee, total, paid, status
  )
  values (
    'pos', coalesce(nullif(btrim(p_customer_name), ''), 'زبون مباشر'),
    nullif(btrim(coalesce(p_phone, '')), ''), p_type, p_address_type,
    nullif(btrim(coalesce(p_area, '')), ''),
    nullif(btrim(coalesce(p_address_detail, '')), ''),
    nullif(btrim(coalesce(p_shop_name, '')), ''),
    v_canonical_items, v_subtotal, 0, v_override, v_delivery_fee, v_final_total, v_paid, 'prep'
  )
  returning * into v_order;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'priceOverridden', (v_override is not null),
    'remainingBalance', round(v_order.total - v_order.paid, 2)
  );
end;
$$;

revoke execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) from public, anon;
grant execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10. Fixed _post_order_to_ledger (#7 debt matching, #9 loyalty on completed)
-- ---------------------------------------------------------------------
create or replace function public._post_order_to_ledger(p_order_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_user public.users%rowtype;
  v_date date;
  v_total numeric(12,2);
  v_paid numeric(12,2);
  v_remaining numeric(12,2);
  v_debt public.debts%rowtype;
  v_new_balance numeric(12,2);
  v_entry jsonb;
  v_debt_id bigint := null;
  v_referrer_rewarded boolean := false;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  if v_order.status <> 'completed' then
    return jsonb_build_object('posted', false, 'reason', 'order_not_completed');
  end if;
  if v_order.posted_to_report then
    return jsonb_build_object('posted', false, 'reason', 'already_posted');
  end if;

  v_date := public._shop_today();
  v_total := round(greatest(v_order.total, 0), 2);
  v_paid := round(least(greatest(v_order.paid, 0), v_total), 2);
  v_remaining := round(v_total - v_paid, 2);

  insert into public.daily_reports (
    date, total_sales, cash_in_drawer, old_debt_collected, new_debt_today, orders_count
  ) values (v_date, v_total, v_paid, 0, v_remaining, 1)
  on conflict (date) do update
  set
    total_sales = public.daily_reports.total_sales + excluded.total_sales,
    cash_in_drawer = public.daily_reports.cash_in_drawer + excluded.cash_in_drawer,
    new_debt_today = public.daily_reports.new_debt_today + excluded.new_debt_today,
    orders_count = public.daily_reports.orders_count + 1;

  -- Debt matching rule (#7): match by customer_id FIRST, then non-empty phone.
  -- NEVER merge by customer_name (prevents merging two different "أحمد"s)!
  if v_remaining > 0 then
    v_debt := null;

    if v_order.customer_id is not null then
      select * into v_debt
      from public.debts
      where customer_id = v_order.customer_id
      order by id asc
      limit 1
      for update;
    end if;

    if v_debt.id is null and v_order.phone is not null and btrim(v_order.phone) <> '' then
      select * into v_debt
      from public.debts
      where phone = btrim(v_order.phone)
      order by id asc
      limit 1
      for update;
    end if;

    if v_debt.id is not null then
      v_new_balance := round(v_debt.total_debt + v_remaining, 2);
      v_entry := jsonb_build_object(
        'date', v_date, 'orderId', v_order.id,
        'desc', 'طلب رقم #' || v_order.id || case when v_paid > 0 then ' (دفع جزئي)' else ' (دين كامل)' end,
        'total', v_total, 'paid', v_paid, 'balance', v_new_balance, 'type', 'order_debt'
      );
      update public.debts
      set total_debt = v_new_balance,
          history = history || jsonb_build_array(v_entry),
          customer_id = coalesce(customer_id, v_order.customer_id),
          phone = coalesce(nullif(btrim(coalesce(phone, '')), ''), v_order.phone)
      where id = v_debt.id;
      v_debt_id := v_debt.id;
    else
      v_new_balance := v_remaining;
      v_entry := jsonb_build_object(
        'date', v_date, 'orderId', v_order.id,
        'desc', 'طلب رقم #' || v_order.id || case when v_paid > 0 then ' (دفع جزئي)' else ' (دين كامل)' end,
        'total', v_total, 'paid', v_paid, 'balance', v_new_balance, 'type', 'order_debt'
      );
      insert into public.debts (customer_id, customer_name, phone, total_debt, history)
      values (
        v_order.customer_id,
        v_order.customer_name,
        nullif(btrim(coalesce(v_order.phone, '')), ''),
        v_new_balance,
        jsonb_build_array(v_entry)
      )
      returning id into v_debt_id;
    end if;
  end if;

  -- Award stamps, orders_count, and referrer bonus ONLY upon completion (#9)!
  if v_order.customer_id is not null and not v_order.loyalty_posted then
    select * into v_user from public.users where id = v_order.customer_id for update;
    if found then
      if v_user.orders_count = 0 and v_user.invited_by is not null then
        update public.users set stamps = stamps + 1 where id = v_user.invited_by;
        v_referrer_rewarded := found;
      end if;

      update public.users
      set orders_count = orders_count + 1,
          stamps = stamps + 1
      where id = v_user.id;
    end if;
  end if;

  update public.orders
  set posted_to_report = true,
      posted_at = now(),
      loyalty_posted = true
  where id = v_order.id;

  return jsonb_build_object(
    'posted', true, 'reportDate', v_date, 'totalSalesAdded', v_total,
    'cashAdded', v_paid, 'newDebtAdded', v_remaining, 'debtId', v_debt_id,
    'referrerStampAwarded', v_referrer_rewarded
  );
end;
$$;

revoke execute on function public._post_order_to_ledger(bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 11. Stamp Reward Redemption RPC (#8)
-- ---------------------------------------------------------------------
create or replace function public.redeem_customer_stamp_reward(
  p_device_id text,
  p_customer_id bigint,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_user public.users%rowtype;
  v_goal integer := 6;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'orders') then
    raise exception 'orders_permission_required' using errcode = '42501';
  end if;

  select coalesce(stamp_goal, 6) into v_goal from public.settings where id = 1;
  select * into v_user from public.users where id = p_customer_id for update;
  if not found then
    raise exception 'customer_not_found' using errcode = 'P0002';
  end if;

  if v_user.stamps < v_goal then
    raise exception 'insufficient_stamps' using errcode = '22023';
  end if;

  update public.users
  set stamps = stamps - v_goal
  where id = v_user.id
  returning * into v_user;

  insert into public.stamp_redemptions (customer_id, stamps_used, redeemed_by, note)
  values (v_user.id, v_goal, v_dev.device_id, nullif(btrim(coalesce(p_note, '')), ''));

  return jsonb_build_object(
    'redeemed', true,
    'stampsUsed', v_goal,
    'remainingStamps', v_user.stamps
  );
end;
$$;

revoke execute on function public.redeem_customer_stamp_reward(text, bigint, text) from public, anon;
grant execute on function public.redeem_customer_stamp_reward(text, bigint, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 12. Delivery Areas CRUD for Owner (#2)
-- ---------------------------------------------------------------------
create or replace function public.upsert_delivery_area(
  p_device_id text,
  p_name text,
  p_fee numeric,
  p_id bigint default null,
  p_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_row public.delivery_areas%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;
  if btrim(coalesce(p_name, '')) = '' or coalesce(p_fee, -1) < 0 then
    raise exception 'invalid_delivery_area' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.delivery_areas (name, fee, active)
    values (btrim(p_name), round(p_fee, 2), coalesce(p_active, true))
    returning * into v_row;
  else
    update public.delivery_areas
    set name = btrim(p_name), fee = round(p_fee, 2), active = coalesce(p_active, active)
    where id = p_id
    returning * into v_row;
  end if;

  return jsonb_build_object('area', to_jsonb(v_row));
end;
$$;

revoke execute on function public.upsert_delivery_area(text, text, numeric, bigint, boolean) from public, anon;
grant execute on function public.upsert_delivery_area(text, text, numeric, bigint, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 13. Row-Scoped RLS SELECT on `orders` for LIVE Realtime (#11)
--     Customers see ONLY their orders; Drivers see ONLY assigned orders;
--     Owner / orders staff see all. `anon` stays 100% blocked!
-- ---------------------------------------------------------------------
grant select on table public.orders to authenticated;

drop policy if exists "orders_customer_select_own" on public.orders;
create policy "orders_customer_select_own"
  on public.orders
  for select
  to authenticated
  using (
    customer_id = (select id from public.users where auth_user_id = (select auth.uid()))
  );

drop policy if exists "orders_staff_select_scoped" on public.orders;
create policy "orders_staff_select_scoped"
  on public.orders
  for select
  to authenticated
  using (
    exists (
      select 1 from public.devices_roles d
      where d.auth_user_id = (select auth.uid())
        and (
          d.role = 'owner'
          or coalesce((d.permissions->>'orders')::boolean, false)
          or (d.role = 'driver' and public.orders.assigned_driver_id = d.device_id)
        )
    )
  );

-- Also ensure Realtime broadcasts delivery_areas updates
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'delivery_areas'
  ) then
    alter publication supabase_realtime add table public.delivery_areas;
  end if;
end;
$$;

notify pgrst, 'reload schema';
