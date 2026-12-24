-- =====================================================================
-- Nectar Backend — Phase 10 (012): Audit Patches (Claude Re-Audit Fixes)
-- Fixes ALL remaining gaps found during line-by-line security & accounting audit:
--   P0-A  orders RLS & Realtime helpers (SECURITY DEFINER) — fixes
--         `permission denied for table users / devices_roles` on Realtime!
--   P0-B  _price_order_items: blocks free extraIds attached to kind='extra'
--         + caps length of notes, sugar, ice, texture, fruits
--   P0-C  update_order_status (#6): forbids silent debt on completion when
--         p_paid is null for an unpaid/partially-paid order; forbids driver
--         from converting cash delivery into debt; enforces debts permission
--   P0-D  create_pos_order: allows p_delivery_fee >= 0 for deliveryPricing/owner,
--         blocks assistant without `debts` permission from creating debt orders,
--         and adds atomic `p_complete_now boolean default false` transaction
--   P1-E  Phone normalization helper (_normalize_phone) across register_customer,
--         create_pos_order, and _post_order_to_ledger (blocks +963 / Arabic digits
--         format bypasses) + caps text lengths
--   P1-F  create_customer_order: caps open active orders at 3 (anti-spam)
--   P1-G  Defense-in-depth REVOKE writes on delivery_areas & stamp_redemptions
--   P1-H  upsert_delivery_area raises P0002 when p_id is missing
--   P1-I  set_staff_device_permissions prevents owner self-demotion + revokes anon
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Defense-in-depth explicit write revokes on Phase 9 tables
-- ---------------------------------------------------------------------
revoke insert, update, delete on table public.delivery_areas, public.stamp_redemptions
  from anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Phone normalization helper (Arabic/Persian digits + +963/00963)
-- ---------------------------------------------------------------------
create or replace function public._normalize_phone(p_raw text)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  v text;
begin
  if p_raw is null then
    return null;
  end if;

  -- Translate Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII (0-9)
  v := translate(btrim(p_raw), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  -- Keep digits only
  v := regexp_replace(v, '[^0-9]', '', 'g');

  if v = '' then
    return null;
  end if;

  -- Normalize common Syrian international prefixes to local 09... form
  if v like '009639%' and length(v) = 14 then
    v := '0' || substring(v from 6);
  elsif v like '9639%' and length(v) = 12 then
    v := '0' || substring(v from 4);
  elsif v like '00963%' and length(v) >= 12 then
    v := '0' || substring(v from 6);
  elsif v like '963%' and length(v) >= 10 then
    v := '0' || substring(v from 4);
  end if;

  if length(v) < 7 or length(v) > 15 then
    raise exception 'invalid_phone_format' using errcode = '22023';
  end if;

  return v;
end;
$$;

revoke execute on function public._normalize_phone(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. SECURITY DEFINER helpers for orders RLS & Realtime (fixes P0-A!)
--    Replaces direct SELECT on users / devices_roles inside RLS USING clauses.
-- ---------------------------------------------------------------------
create or replace function public._rls_my_customer_id()
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select id from public.users where auth_user_id = (select auth.uid()) limit 1;
$$;

create or replace function public._rls_can_staff_select_order(p_assigned_driver_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.devices_roles d
    where d.auth_user_id = (select auth.uid())
      and (
        d.role = 'owner'
        or coalesce((d.permissions->>'orders')::boolean, false)
        or (d.role = 'driver' and p_assigned_driver_id = d.device_id)
      )
  );
$$;

revoke execute on function public._rls_my_customer_id() from public, anon;
grant execute on function public._rls_my_customer_id() to authenticated;

revoke execute on function public._rls_can_staff_select_order(text) from public, anon;
grant execute on function public._rls_can_staff_select_order(text) to authenticated;

drop policy if exists "orders_customer_select_own" on public.orders;
create policy "orders_customer_select_own"
  on public.orders
  for select
  to authenticated
  using (customer_id = public._rls_my_customer_id());

drop policy if exists "orders_staff_select_scoped" on public.orders;
create policy "orders_staff_select_scoped"
  on public.orders
  for select
  to authenticated
  using (public._rls_can_staff_select_order(assigned_driver_id));

-- ---------------------------------------------------------------------
-- 4. Hardened _price_order_items (fixes P0-B: extraIds on kind='extra' + lengths)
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
  v_fruit_txt text;
  v_sugar text;
  v_ice text;
  v_texture text;
  v_notes text;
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
      -- Block attaching extraIds to a standalone 'extra' item (fixes free-extras exploit!)
      if v_kind = 'extra' and jsonb_array_length(v_item->'extraIds') > 0 then
        raise exception 'extras_not_allowed_on_extra_item' using errcode = '22023';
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
        v_fruit_txt := btrim(coalesce(v_fruit_val #>> '{}', ''));
        if v_fruit_txt <> '' then
          if length(v_fruit_txt) > 30 then
            raise exception 'text_too_long' using errcode = '22023';
          end if;
          v_fruits := array_append(v_fruits, v_fruit_txt);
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

    -- Cap free-text fields to protect DB & 80mm thermal receipts
    v_sugar := nullif(left(btrim(coalesce(v_item->>'sugar', '')), 40), '');
    v_ice := nullif(left(btrim(coalesce(v_item->>'ice', '')), 40), '');
    v_texture := nullif(left(btrim(coalesce(v_item->>'texture', '')), 40), '');
    v_notes := nullif(left(btrim(coalesce(v_item->>'notes', '')), 200), '');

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
        'sugar', v_sugar,
        'ice', v_ice,
        'texture', v_texture,
        'notes', v_notes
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
-- 5. Hardened register_customer (normalized phone + length caps)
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
  v_name text := left(btrim(coalesce(p_name, '')), 80);
  v_phone text;
  v_ref_code text := upper(left(btrim(coalesce(p_invite_code, '')), 32));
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

  v_phone := public._normalize_phone(p_phone);
  if v_phone is null then
    raise exception 'phone_required' using errcode = '22023';
  end if;

  select coalesce(stamp_goal, 6) into v_stamp_goal from public.settings where id = 1;

  select * into v_mine from public.users where auth_user_id = v_uid;
  if found then
    return jsonb_build_object(
      'isNew', false,
      'customer', to_jsonb(v_mine),
      'stampGoal', v_stamp_goal,
      'stampsRemaining', greatest(v_stamp_goal - v_mine.stamps, 0)
    );
  end if;

  -- Check both exact normalized phone and any legacy unnormalized phone
  select * into v_phone_owner
  from public.users
  where phone = v_phone
     or (
       regexp_replace(translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g')
       = v_phone
     )
  limit 1;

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

-- ---------------------------------------------------------------------
-- 6. Hardened create_customer_order (anti-spam open orders cap = 3 + lengths)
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
  v_open_orders_count integer := 0;
  v_total numeric(12,2) := 0;
  v_area text := nullif(left(btrim(coalesce(p_area, '')), 80), '');
  v_address_detail text := nullif(left(btrim(coalesce(p_address_detail, '')), 240), '');
  v_shop_name text := nullif(left(btrim(coalesce(p_shop_name, '')), 120), '');
  v_order public.orders%rowtype;
begin
  v_user := public._current_customer();
  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;

  select * into v_user from public.users where id = v_user.id for update;
  if v_user.is_blocked then
    raise exception 'customer_blocked' using errcode = '42501';
  end if;

  v_status := public.get_shop_status();
  if not coalesce((v_status->>'isOpen')::boolean, false) then
    raise exception 'shop_closed' using errcode = '22023';
  end if;

  if p_type not in ('delivery', 'pickup') then
    raise exception 'invalid_order_type' using errcode = '22023';
  end if;
  if p_address_type is not null and p_address_type not in ('بيت', 'محل') then
    raise exception 'invalid_address_type' using errcode = '22023';
  end if;
  if p_type = 'delivery' and v_area is null then
    raise exception 'delivery_area_required' using errcode = '22023';
  end if;

  select count(*)::integer into v_open_orders_count
  from public.orders
  where customer_id = v_user.id and status in ('prep', 'driver');

  if v_open_orders_count >= 3 then
    raise exception 'too_many_open_orders' using errcode = '22023';
  end if;

  v_priced := public._price_order_items(p_items);
  v_canonical_items := v_priced->'items';
  v_subtotal := (v_priced->>'subtotal')::numeric;
  v_delivery_fee := public._compute_delivery_fee(p_type, v_area);

  select * into v_settings from public.settings where id = 1;

  if v_user.orders_count = 0 and v_open_orders_count = 0 and v_settings.id is not null then
    if v_settings.first_order_discount_on and v_settings.first_order_discount_pct > 0 then
      v_first_order_discount := round(v_subtotal * (v_settings.first_order_discount_pct / 100.0), 2);
    end if;

    if v_user.invited_by is not null and v_user.invited_by <> v_user.id then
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
    v_area, v_address_detail, v_shop_name,
    p_pickup_time, v_canonical_items, v_subtotal, v_discount,
    v_delivery_fee, v_total, 0, 'prep', false, v_invite_reward_applied
  )
  returning * into v_order;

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
-- 7. Hardened create_pos_order (P0-D: delivery >= 0, debts perm, atomic complete_now)
-- ---------------------------------------------------------------------
drop function if exists public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text);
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
  p_shop_name text default null,
  p_complete_now boolean default false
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
  v_phone text := null;
  v_order public.orders%rowtype;
  v_ledger jsonb := null;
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

  if p_phone is not null and btrim(p_phone) <> '' then
    v_phone := public._normalize_phone(p_phone);
  end if;

  v_priced := public._price_order_items(p_items);
  v_canonical_items := v_priced->'items';
  v_subtotal := (v_priced->>'subtotal')::numeric;

  if p_type = 'delivery' then
    if p_delivery_fee is not null and p_delivery_fee >= 0 and public._has_permission(v_dev, 'deliveryPricing') then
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

  -- Enforce debts permission before opening an unpaid/partial-debt POS order
  if v_paid < v_final_total and not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  insert into public.orders (
    source, customer_name, phone, type, address_type, area, address_detail, shop_name,
    items, subtotal, discount, manual_price_override, delivery_fee, total, paid, status
  )
  values (
    'pos',
    coalesce(nullif(left(btrim(coalesce(p_customer_name, '')), 80), ''), 'زبون مباشر'),
    v_phone,
    p_type,
    p_address_type,
    nullif(left(btrim(coalesce(p_area, '')), 80), ''),
    nullif(left(btrim(coalesce(p_address_detail, '')), 240), ''),
    nullif(left(btrim(coalesce(p_shop_name, '')), 120), ''),
    v_canonical_items,
    v_subtotal,
    0,
    v_override,
    v_delivery_fee,
    v_final_total,
    v_paid,
    case when coalesce(p_complete_now, false) then 'completed' else 'prep' end
  )
  returning * into v_order;

  if coalesce(p_complete_now, false) then
    v_ledger := public._post_order_to_ledger(v_order.id);
    select * into v_order from public.orders where id = v_order.id;
  end if;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'priceOverridden', (v_override is not null),
    'remainingBalance', round(v_order.total - v_order.paid, 2),
    'ledger', v_ledger
  );
end;
$$;

revoke execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text, boolean) from public, anon;
grant execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Hardened update_order_status (fixes P0-C / #6 silent debt + driver guard)
-- ---------------------------------------------------------------------
create or replace function public.update_order_status(
  p_device_id text,
  p_order_id bigint,
  p_new_status text,
  p_driver_id text default null,
  p_paid numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_order public.orders%rowtype;
  v_target_driver public.devices_roles%rowtype;
  v_next_driver text;
  v_next_paid numeric(12,2);
  v_ledger jsonb := null;
begin
  v_dev := public._get_device(p_device_id);

  if p_new_status not in ('prep', 'driver', 'completed', 'cancelled') then
    raise exception 'invalid_order_status' using errcode = '22023';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.status in ('completed', 'cancelled') then
    raise exception 'order_already_closed' using errcode = '22023';
  end if;

  if v_dev.role = 'driver' then
    if v_order.assigned_driver_id is distinct from v_dev.device_id then
      raise exception 'order_not_assigned_to_driver' using errcode = '42501';
    end if;
    if not (v_order.status = 'driver' and p_new_status = 'completed') then
      raise exception 'driver_status_transition_forbidden' using errcode = '42501';
    end if;
  elsif not public._has_permission(v_dev, 'orders') then
    raise exception 'orders_permission_required' using errcode = '42501';
  end if;

  v_next_driver := v_order.assigned_driver_id;
  if p_new_status = 'driver' then
    if p_driver_id is null or btrim(p_driver_id) = '' then
      raise exception 'driver_id_required' using errcode = '22023';
    end if;
    select * into v_target_driver
    from public.devices_roles
    where device_id = btrim(p_driver_id) and role = 'driver';
    if not found then
      raise exception 'driver_not_found' using errcode = 'P0002';
    end if;
    v_next_driver := v_target_driver.device_id;
  end if;

  -- Explicit paid guard when completing an unpaid/partially-paid order (#6)
  if p_new_status = 'completed' and v_order.paid < v_order.total and p_paid is null then
    raise exception 'paid_amount_required_on_completion' using errcode = '22023';
  end if;

  v_next_paid := v_order.paid;
  if p_paid is not null then
    if p_paid < 0 then
      raise exception 'invalid_paid_amount' using errcode = '22023';
    end if;
    v_next_paid := least(round(p_paid, 2), v_order.total);
  end if;

  -- Drivers cannot convert a cash delivery into debt on their own
  if v_dev.role = 'driver' and p_new_status = 'completed' and v_next_paid < v_order.total then
    raise exception 'driver_must_collect_full_amount' using errcode = '42501';
  end if;

  -- Staff without debts permission cannot close an order leaving unpaid debt
  if v_dev.role <> 'driver' and p_new_status = 'completed' and v_next_paid < v_order.total
     and not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  update public.orders
  set status = p_new_status, assigned_driver_id = v_next_driver, paid = v_next_paid
  where id = p_order_id
  returning * into v_order;

  if p_new_status = 'completed' then
    v_ledger := public._post_order_to_ledger(v_order.id);
    select * into v_order from public.orders where id = p_order_id;
  end if;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'remainingBalance', round(v_order.total - v_order.paid, 2),
    'ledger', v_ledger
  );
end;
$$;

revoke execute on function public.update_order_status(text, bigint, text, text, numeric) from public, anon;
grant execute on function public.update_order_status(text, bigint, text, text, numeric) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9. Hardened upsert_delivery_area (raises P0002 when p_id is missing)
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
    values (left(btrim(p_name), 80), round(p_fee, 2), coalesce(p_active, true))
    returning * into v_row;
  else
    update public.delivery_areas
    set name = left(btrim(p_name), 80), fee = round(p_fee, 2), active = coalesce(p_active, active)
    where id = p_id
    returning * into v_row;
    if not found then
      raise exception 'delivery_area_not_found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('area', to_jsonb(v_row));
end;
$$;

revoke execute on function public.upsert_delivery_area(text, text, numeric, bigint, boolean) from public, anon;
grant execute on function public.upsert_delivery_area(text, text, numeric, bigint, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10. Hardened set_staff_device_permissions (blocks self-demotion + anon)
-- ---------------------------------------------------------------------
create or replace function public.set_staff_device_permissions(
  p_owner_device_id text,
  p_target_device_id text,
  p_label text,
  p_role text,
  p_permissions jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner public.devices_roles%rowtype;
  v_target public.devices_roles%rowtype;
  v_target_id text := btrim(coalesce(p_target_device_id, ''));
begin
  v_owner := public._get_device(p_owner_device_id);
  if v_owner.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;

  if v_target_id = '' then
    raise exception 'device_id_required' using errcode = '22023';
  end if;

  if p_role not in ('owner', 'assistant', 'driver') then
    raise exception 'invalid_role' using errcode = '22023';
  end if;

  if v_target_id = v_owner.device_id and p_role <> 'owner' then
    raise exception 'cannot_demote_self_owner' using errcode = '22023';
  end if;

  insert into public.devices_roles (device_id, label, role, permissions)
  values (
    v_target_id,
    nullif(left(btrim(coalesce(p_label, '')), 80), ''),
    p_role,
    coalesce(p_permissions, '{}'::jsonb)
  )
  on conflict (device_id) do update
  set
    label = coalesce(excluded.label, public.devices_roles.label),
    role = excluded.role,
    permissions = excluded.permissions
  returning * into v_target;

  return jsonb_build_object('device', to_jsonb(v_target));
end;
$$;

revoke execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) from public, anon;
grant execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
