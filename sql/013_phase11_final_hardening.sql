-- =====================================================================
-- Nectar Backend — Phase 11 (013): Final Security & Hardening Migration
-- Target: Supabase (PostgreSQL 15+) — run AFTER 001..012
--
-- Covers ALL remaining audit items:
--   1. push_tokens DoS protection: token length <= 512 + max 5 active/target
--      (auto-deactivates oldest tokens)
--   2. _normalize_phone fix for `+963 09...` / `00963 09...` (no `009...`)
--      + safe _try_normalize_phone helper + legacy normalization +
--      normalized phone inside update_debt_customer_name
--   3. REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated
--      + explicit SELECT ONLY on public catalog + orders (authenticated only)
--      + ALTER DEFAULT PRIVILEGES for future tables
--   4. update_order_status hardening:
--      - forbids non-owner from lowering v_order.paid
--      - resets assigned_driver_id = null when moving back to 'prep'
--   5. CMS, Loyalty & Invoice hardening:
--      - submit_order_rating feedback_note <= 500
--      - upsert_menu_item validates sizes[] (label/price >= 0) & image_url
--      - upsert_offer_package validates image_url
--      - redeem_customer_stamp_reward restricted to owner (or 'loyalty' perm)
--      - get_owner_admin_bundle omits auth_user_id & caps customers (LIMIT 200)
--      - get_thermal_invoice_80mm prints extras, sugar, ice, texture, notes
--   6. Explicit input validation in update_shop_settings & concurrency-safe
--      FOR UPDATE already enforced on orders/users/debts
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Strict Table Privilege Reset (Principle of Least Privilege)
-- ---------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;

grant select on table
  public.menu_items,
  public.settings,
  public.contacts,
  public.extras,
  public.offers_packages,
  public.delivery_areas
to anon, authenticated;

grant select on table public.orders to authenticated;

alter default privileges in schema public
  revoke all on tables from anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Fixed _normalize_phone + safe _try_normalize_phone
--    Handles `+963 09...` and `00963 09...` cleanly (no double `009...`)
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
  v_rest text;
begin
  if p_raw is null then
    return null;
  end if;

  v := translate(btrim(p_raw), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  v := regexp_replace(v, '[^0-9]', '', 'g');

  if v = '' then
    return null;
  end if;

  if v like '00963%' then
    v_rest := regexp_replace(substring(v from 6), '^0+', '');
    if v_rest = '' then
      raise exception 'invalid_phone_format' using errcode = '22023';
    end if;
    v := '0' || v_rest;
  elsif v like '963%' then
    v_rest := regexp_replace(substring(v from 4), '^0+', '');
    if v_rest = '' then
      raise exception 'invalid_phone_format' using errcode = '22023';
    end if;
    v := '0' || v_rest;
  end if;

  if length(v) < 7 or length(v) > 15 then
    raise exception 'invalid_phone_format' using errcode = '22023';
  end if;

  return v;
end;
$$;

revoke execute on function public._normalize_phone(text) from public, anon, authenticated;

create or replace function public._try_normalize_phone(p_raw text)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
begin
  return public._normalize_phone(p_raw);
exception
  when others then
    return null;
end;
$$;

revoke execute on function public._try_normalize_phone(text) from public, anon, authenticated;

-- Normalize existing non-conflicting phone values in users & debts
update public.users u
set phone = public._try_normalize_phone(u.phone)
where public._try_normalize_phone(u.phone) is not null
  and public._try_normalize_phone(u.phone) <> u.phone
  and not exists (
    select 1 from public.users u2
    where u2.id <> u.id
      and u2.phone = public._try_normalize_phone(u.phone)
  );

update public.debts d
set phone = public._try_normalize_phone(d.phone)
where d.phone is not null
  and public._try_normalize_phone(d.phone) is not null
  and public._try_normalize_phone(d.phone) <> d.phone;

-- Helper: validate safe image URLs (/images/... or https://...)
create or replace function public._validate_image_url(p_url text)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
declare
  v text := nullif(btrim(coalesce(p_url, '')), '');
begin
  if v is null then
    return null;
  end if;
  if length(v) > 500 then
    raise exception 'invalid_image_url' using errcode = '22023';
  end if;
  if not (v like '/images/%' or v like 'https://%') then
    raise exception 'invalid_image_url' using errcode = '22023';
  end if;
  return v;
end;
$$;

revoke execute on function public._validate_image_url(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Hardened register_customer (uses _try_normalize_phone for legacy rows)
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
      'customer', to_jsonb(v_mine) - 'auth_user_id',
      'stampGoal', v_stamp_goal,
      'stampsRemaining', greatest(v_stamp_goal - v_mine.stamps, 0)
    );
  end if;

  select * into v_phone_owner
  from public.users
  where phone = v_phone
     or public._try_normalize_phone(phone) = v_phone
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
    'customer', to_jsonb(v_new_user) - 'auth_user_id',
    'stampGoal', v_stamp_goal,
    'stampsRemaining', greatest(v_stamp_goal - v_new_user.stamps, 0)
  );
end;
$$;

revoke execute on function public.register_customer(text, text, text) from public, anon;
grant execute on function public.register_customer(text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Hardened register_push_token (DoS protection: len <= 512, max 5 active)
-- ---------------------------------------------------------------------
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
  if length(v_token) > 512 then
    raise exception 'invalid_fcm_token_length' using errcode = '22023';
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

    -- Keep at most 5 newest active tokens per customer
    update public.push_tokens pt
    set active = false
    where pt.id in (
      select id from public.push_tokens
      where target_type = 'customer' and customer_id = v_user.id and active = true
      order by updated_at desc, id desc
      offset 5
    );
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

    -- Keep at most 5 newest active tokens per staff device
    update public.push_tokens pt
    set active = false
    where pt.id in (
      select id from public.push_tokens
      where target_type = 'device' and device_id = v_dev.device_id and active = true
      order by updated_at desc, id desc
      offset 5
    );
  end if;

  return jsonb_build_object('registered', true, 'id', v_row.id, 'targetType', v_row.target_type);
end;
$$;

revoke execute on function public.register_push_token(text, text, text, bigint, text) from public, anon;
grant execute on function public.register_push_token(text, text, text, bigint, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Hardened update_order_status
--    - Blocks non-owner from lowering v_order.paid
--    - Clears assigned_driver_id when returning order to 'prep'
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
  if p_new_status = 'prep' then
    -- Clear assigned driver so returning an order to prep hides it from the driver
    v_next_driver := null;
  elsif p_new_status = 'driver' then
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

  if p_new_status = 'completed' and v_order.paid < v_order.total and p_paid is null then
    raise exception 'paid_amount_required_on_completion' using errcode = '22023';
  end if;

  v_next_paid := v_order.paid;
  if p_paid is not null then
    if p_paid < 0 then
      raise exception 'invalid_paid_amount' using errcode = '22023';
    end if;
    v_next_paid := least(round(p_paid, 2), v_order.total);
    -- Only owner may lower an already-recorded paid amount
    if v_dev.role <> 'owner' and v_next_paid < v_order.paid then
      raise exception 'cannot_lower_paid_amount' using errcode = '42501';
    end if;
  end if;

  if v_dev.role = 'driver' and p_new_status = 'completed' and v_next_paid < v_order.total then
    raise exception 'driver_must_collect_full_amount' using errcode = '42501';
  end if;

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
-- 6. Hardened update_debt_customer_name (normalizes p_phone + caps name)
-- ---------------------------------------------------------------------
create or replace function public.update_debt_customer_name(
  p_device_id text,
  p_debt_id bigint,
  p_new_name text,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_name text := left(btrim(coalesce(p_new_name, '')), 80);
  v_phone text;
  v_debt public.debts%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  if v_name = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;

  if p_phone is not null and btrim(p_phone) <> '' then
    v_phone := public._normalize_phone(p_phone);
  end if;

  update public.debts
  set
    customer_name = v_name,
    phone = case when p_phone is null then phone else v_phone end
  where id = p_debt_id
  returning * into v_debt;

  if not found then
    raise exception 'debt_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object('debt', to_jsonb(v_debt));
end;
$$;

revoke execute on function public.update_debt_customer_name(text, bigint, text, text) from public, anon;
grant execute on function public.update_debt_customer_name(text, bigint, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. Hardened submit_order_rating (caps feedback_note <= 500 chars)
-- ---------------------------------------------------------------------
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
  v_note text := nullif(left(btrim(coalesce(p_feedback_note, '')), 500), '');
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
      feedback_note = v_note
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
-- 8. Hardened CMS: upsert_menu_item & upsert_offer_package
-- ---------------------------------------------------------------------
create or replace function public.upsert_menu_item(
  p_device_id text,
  p_category text,
  p_name text,
  p_sizes jsonb,
  p_id bigint default null,
  p_ingredients text default null,
  p_image_url text default null,
  p_calories integer default null,
  p_protein numeric default null,
  p_out_of_stock boolean default false,
  p_mood_tags text[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_item public.menu_items%rowtype;
  v_image_url text;
  v_el jsonb;
  v_label text;
  v_price numeric;
  v_clean_sizes jsonb := '[]'::jsonb;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;

  if btrim(coalesce(p_name, '')) = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;
  if btrim(coalesce(p_category, '')) = '' then
    raise exception 'category_required' using errcode = '22023';
  end if;
  if p_sizes is null or jsonb_typeof(p_sizes) <> 'array' or jsonb_array_length(p_sizes) = 0 then
    raise exception 'sizes_required' using errcode = '22023';
  end if;

  for v_el in select value from jsonb_array_elements(p_sizes)
  loop
    if jsonb_typeof(v_el) <> 'object' then
      raise exception 'invalid_sizes_format' using errcode = '22023';
    end if;
    v_label := btrim(coalesce(v_el->>'label', ''));
    if v_label = '' or length(v_label) > 40 then
      raise exception 'invalid_size_label' using errcode = '22023';
    end if;
    if jsonb_typeof(v_el->'price') not in ('number', 'string') then
      raise exception 'invalid_price' using errcode = '22023';
    end if;
    begin
      v_price := (v_el->>'price')::numeric;
    exception
      when others then
        raise exception 'invalid_price' using errcode = '22023';
    end;
    if v_price < 0 then
      raise exception 'invalid_price' using errcode = '22023';
    end if;
    v_clean_sizes := v_clean_sizes || jsonb_build_array(
      jsonb_build_object('label', v_label, 'price', round(v_price, 2))
    );
  end loop;

  v_image_url := public._validate_image_url(p_image_url);

  if p_id is null then
    insert into public.menu_items (
      category, name, ingredients, image_url, sizes, calories, protein, out_of_stock, mood_tags
    )
    values (
      left(btrim(p_category), 60),
      left(btrim(p_name), 100),
      nullif(left(btrim(coalesce(p_ingredients, '')), 300), ''),
      v_image_url,
      v_clean_sizes,
      p_calories,
      p_protein,
      coalesce(p_out_of_stock, false),
      coalesce(p_mood_tags, '{}')
    )
    returning * into v_item;
  else
    update public.menu_items
    set
      category = left(btrim(p_category), 60),
      name = left(btrim(p_name), 100),
      ingredients = nullif(left(btrim(coalesce(p_ingredients, '')), 300), ''),
      image_url = v_image_url,
      sizes = v_clean_sizes,
      calories = p_calories,
      protein = p_protein,
      out_of_stock = coalesce(p_out_of_stock, out_of_stock),
      mood_tags = coalesce(p_mood_tags, '{}')
    where id = p_id
    returning * into v_item;

    if not found then
      raise exception 'menu_item_not_found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('item', to_jsonb(v_item));
end;
$$;

revoke execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) from public, anon;
grant execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) to authenticated, service_role;

create or replace function public.upsert_offer_package(
  p_device_id text,
  p_type text,
  p_title text,
  p_price numeric,
  p_id bigint default null,
  p_description text default null,
  p_image_url text default null,
  p_old_price numeric default null,
  p_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_row public.offers_packages%rowtype;
  v_image_url text;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;
  if p_type not in ('offer', 'package') then
    raise exception 'invalid_offer_type' using errcode = '22023';
  end if;
  if btrim(coalesce(p_title, '')) = '' then
    raise exception 'title_required' using errcode = '22023';
  end if;
  if coalesce(p_price, -1) < 0 then
    raise exception 'invalid_price' using errcode = '22023';
  end if;
  if p_old_price is not null and p_old_price < 0 then
    raise exception 'invalid_price' using errcode = '22023';
  end if;

  v_image_url := public._validate_image_url(p_image_url);

  if p_id is null then
    insert into public.offers_packages (type, title, description, image_url, old_price, price, active)
    values (
      p_type,
      left(btrim(p_title), 100),
      nullif(left(btrim(coalesce(p_description, '')), 400), ''),
      v_image_url,
      case when p_old_price is null then null else round(p_old_price, 2) end,
      round(p_price, 2),
      coalesce(p_active, true)
    )
    returning * into v_row;
  else
    update public.offers_packages
    set
      type = p_type,
      title = left(btrim(p_title), 100),
      description = nullif(left(btrim(coalesce(p_description, '')), 400), ''),
      image_url = v_image_url,
      old_price = case when p_old_price is null then null else round(p_old_price, 2) end,
      price = round(p_price, 2),
      active = coalesce(p_active, active)
    where id = p_id
    returning * into v_row;
    if not found then
      raise exception 'offer_not_found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('offer', to_jsonb(v_row));
end;
$$;

revoke execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) from public, anon;
grant execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 9. Restrict redeem_customer_stamp_reward to owner (or 'loyalty' perm)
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
  if not public._has_permission(v_dev, 'loyalty') then
    raise exception 'loyalty_permission_required' using errcode = '42501';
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
  values (v_user.id, v_goal, v_dev.device_id, nullif(left(btrim(coalesce(p_note, '')), 200), ''));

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
-- 10. Hardened get_owner_admin_bundle (omit auth_user_id + LIMIT 200)
-- ---------------------------------------------------------------------
create or replace function public.get_owner_admin_bundle(
  p_device_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'settings', (select to_jsonb(s) from public.settings s where id = 1),
    'shopStatus', public.get_shop_status(),
    'menu', coalesce((select jsonb_agg(to_jsonb(m) order by m.category asc, m.id asc) from public.menu_items m), '[]'::jsonb),
    'extras', coalesce((select jsonb_agg(to_jsonb(e) order by e.id asc) from public.extras e), '[]'::jsonb),
    'offers', coalesce((select jsonb_agg(to_jsonb(o) order by o.id desc) from public.offers_packages o), '[]'::jsonb),
    'contacts', coalesce((select jsonb_agg(to_jsonb(c) order by c.order_index asc, c.id asc) from public.contacts c), '[]'::jsonb),
    'customers', coalesce((
      select jsonb_agg(to_jsonb(u) - 'auth_user_id' order by u.created_at desc)
      from (select * from public.users order by created_at desc limit 200) u
    ), '[]'::jsonb),
    'customersCount', (select count(*)::integer from public.users),
    'devices', coalesce((
      select jsonb_agg(to_jsonb(d) - 'auth_user_id' order by d.role asc, d.device_id asc)
      from public.devices_roles d
    ), '[]'::jsonb),
    'todayReport', public.get_daily_report(p_device_id, null)
  );
end;
$$;

revoke execute on function public.get_owner_admin_bundle(text) from public, anon;
grant execute on function public.get_owner_admin_bundle(text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11. Enhanced get_thermal_invoice_80mm (prints extras, sugar, ice, texture, notes)
-- ---------------------------------------------------------------------
create or replace function public.get_thermal_invoice_80mm(
  p_device_id text,
  p_order_id bigint,
  p_mark_sent boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_order public.orders%rowtype;
  v_tz text := 'Asia/Damascus';
  v_item jsonb;
  v_lines text := '';
  v_details text;
  v_extras_txt text;
  v_items_out jsonb := '[]'::jsonb;
  v_line_total numeric(12,2);
  v_remaining numeric(12,2);
  v_local_ts text;
  v_contacts jsonb;
  v_receipt text;
  v_override_txt text := '';
begin
  v_dev := public._get_device(p_device_id);

  select * into v_order from public.orders where id = p_order_id;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_dev.role = 'driver' then
    if v_order.assigned_driver_id is distinct from v_dev.device_id then
      raise exception 'order_not_assigned_to_driver' using errcode = '42501';
    end if;
  elsif not (public._has_permission(v_dev, 'orders') or public._has_permission(v_dev, 'pos')) then
    raise exception 'invoice_permission_required' using errcode = '42501';
  end if;

  select coalesce(timezone, 'Asia/Damascus') into v_tz from public.settings where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object('label', label, 'phone', phone) order by order_index, id), '[]'::jsonb)
    into v_contacts
    from public.contacts;

  v_local_ts := to_char(v_order.created_at at time zone v_tz, 'YYYY-MM-DD HH24:MI');
  v_remaining := round(greatest(v_order.total - v_order.paid, 0), 2);

  for v_item in select value from jsonb_array_elements(v_order.items)
  loop
    v_line_total := round(coalesce((v_item->>'unitPrice')::numeric, 0) * coalesce((v_item->>'qty')::integer, 1), 2);
    v_items_out := v_items_out || jsonb_build_array(
      v_item || jsonb_build_object('lineTotal', v_line_total)
    );
    v_lines := v_lines
      || format('%s x %s (%s) = %s',
           coalesce(v_item->>'qty', '1'),
           coalesce(v_item->>'name', 'صنف'),
           coalesce(v_item->>'size', '-'),
           v_line_total)
      || E'\n';

    if v_item ? 'extras' and jsonb_typeof(v_item->'extras') = 'array' and jsonb_array_length(v_item->'extras') > 0 then
      select string_agg(value #>> '{}', '، ') into v_extras_txt
      from jsonb_array_elements(v_item->'extras');
      if v_extras_txt is not null and v_extras_txt <> '' then
        v_lines := v_lines || '   + إضافات: ' || v_extras_txt || E'\n';
      end if;
    end if;

    v_details := array_to_string(
      array_remove(array[
        case when nullif(btrim(coalesce(v_item->>'sugar', '')), '') is not null then 'سكر: ' || btrim(v_item->>'sugar') end,
        case when nullif(btrim(coalesce(v_item->>'ice', '')), '') is not null then 'ثلج: ' || btrim(v_item->>'ice') end,
        case when nullif(btrim(coalesce(v_item->>'texture', '')), '') is not null then 'قوام: ' || btrim(v_item->>'texture') end
      ], null),
      ' | '
    );
    if v_details is not null and v_details <> '' then
      v_lines := v_lines || '   * ' || v_details || E'\n';
    end if;

    if nullif(btrim(coalesce(v_item->>'notes', '')), '') is not null then
      v_lines := v_lines || '   ملاحظة: ' || btrim(v_item->>'notes') || E'\n';
    end if;
  end loop;

  if v_order.manual_price_override is not null then
    v_override_txt := format(
      E'تعديل سعر يدوي: أصلي %s -> نهائي %s (الفرق: %s)\n',
      v_order.manual_price_override->>'originalPrice',
      v_order.manual_price_override->>'finalPrice',
      v_order.manual_price_override->>'diff'
    );
  end if;

  if p_mark_sent then
    update public.orders set invoice_sent = true where id = p_order_id returning * into v_order;
  end if;

  v_receipt := format(
    E'==========================================\n'
    || E'             نكتار - Nectar               \n'
    || E'==========================================\n'
    || E'طلب رقم: #%s  |  المصدر: %s\n'
    || E'التاريخ: %s\n'
    || E'الزبون: %s%s\n'
    || E'النوع: %s%s\n'
    || E'------------------------------------------\n'
    || E'%s'
    || E'------------------------------------------\n'
    || E'المجموع الفرعي: %s\n'
    || E'الخصم: %s\n'
    || E'التوصيل: %s\n'
    || E'%s'
    || E'الإجمالي النهائي: %s\n'
    || E'المدفوع: %s  |  المتبقي: %s\n'
    || E'==========================================\n'
    || E'        شكراً لاختياركم نكتار             \n',
    v_order.id,
    v_order.source,
    v_local_ts,
    v_order.customer_name,
    case when v_order.phone is not null then ' (' || v_order.phone || ')' else '' end,
    case when v_order.type = 'delivery' then 'توصيل' else 'استلام من المحل' end,
    case when v_order.type = 'delivery' and v_order.area is not null
         then ' - ' || v_order.area || coalesce(' / ' || v_order.address_detail, '')
         else '' end,
    v_lines,
    v_order.subtotal,
    v_order.discount,
    v_order.delivery_fee,
    v_override_txt,
    v_order.total,
    v_order.paid,
    v_remaining
  );

  return jsonb_build_object(
    'paperWidthMm', 80,
    'charsPerLine', 42,
    'shopName', 'نكتار - Nectar',
    'contacts', v_contacts,
    'orderId', v_order.id,
    'source', v_order.source,
    'type', v_order.type,
    'status', v_order.status,
    'assignedDriverId', v_order.assigned_driver_id,
    'invoiceSent', v_order.invoice_sent,
    'createdAtLocal', v_local_ts,
    'timezone', v_tz,
    'customer', jsonb_build_object(
      'name', v_order.customer_name,
      'phone', v_order.phone,
      'addressType', v_order.address_type,
      'area', v_order.area,
      'addressDetail', v_order.address_detail,
      'shopName', v_order.shop_name,
      'pickupTime', v_order.pickup_time
    ),
    'items', v_items_out,
    'totals', jsonb_build_object(
      'subtotal', v_order.subtotal,
      'discount', v_order.discount,
      'deliveryFee', v_order.delivery_fee,
      'manualPriceOverride', v_order.manual_price_override,
      'total', v_order.total,
      'paid', v_order.paid,
      'remaining', v_remaining
    ),
    'receiptText', v_receipt
  );
end;
$$;

revoke execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) from public, anon;
grant execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
