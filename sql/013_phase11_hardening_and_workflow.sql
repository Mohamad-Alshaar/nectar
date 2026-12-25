-- =====================================================================
-- Nectar Backend — Phase 11 (013): Final Security Hardening & Workflow
-- Covers:
--   1. REVOKE ALL on private tables + explicit SELECT grants for public catalog & orders
--   2. Fix _normalize_phone for +963 09... / 00963 09... + legacy phone matching
--   3. Cap push_tokens length (<=512) and max 5 active tokens per customer/device (anti-DoS)
--   4. Harden update_order_status (no non-owner paid decrease + clear driver on 'prep')
--   5. Cap feedback_note length (<=500) in submit_order_rating
--   6. Validate sizes & image_url in upsert_menu_item
--   7. Restrict redeem_customer_stamp_reward to owner role
--   8. Strip auth_user_id & limit customers in get_owner_admin_bundle
--   9. Include drivers list in get_orders_for_staff (for POS cashier dispatch)
--  10. Notify both owner & assistant on new app orders
--  11. Print extras & customizations/notes on 80mm thermal invoice
-- =====================================================================

-- 1. Strict table-level privileges (fixes anon returning 200 [] instead of 401/403)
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

-- 2. Fixed phone normalization (+963 09... / 00963 09... + safe helper)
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

  v := translate(btrim(p_raw), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  v := regexp_replace(v, '[^0-9]', '', 'g');

  if v = '' then
    return null;
  end if;

  -- Handle international prefix WITH leading local zero first (+963 09... / 00963 09...)
  if v like '009630%' and length(v) >= 13 then
    v := substring(v from 6);
  elsif v like '9630%' and length(v) >= 11 then
    v := substring(v from 4);
  elsif v like '009639%' and length(v) = 14 then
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

create or replace function public._try_normalize_phone(p_raw text)
returns text
language plpgsql
immutable
security definer
set search_path = public
as $$
begin
  return public._normalize_phone(p_raw);
exception when others then
  return btrim(coalesce(p_raw, ''));
end;
$$;

revoke execute on function public._try_normalize_phone(text) from public, anon, authenticated;

-- Update register_customer to match legacy +963 / 00963 phones safely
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

-- Normalize phone in update_debt_customer_name too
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
  else
    v_phone := null;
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

-- 3. Harden register_push_token (token length <= 512 + max 5 active tokens)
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
    raise exception 'text_too_long' using errcode = '22023';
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

    -- Keep at most 5 active tokens per customer
    update public.push_tokens
    set active = false
    where id in (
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

    -- Keep at most 5 active tokens per staff device
    update public.push_tokens
    set active = false
    where id in (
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

-- 4. Harden update_order_status (prevent non-owner paid decrease + clear driver on 'prep')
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
    if round(p_paid, 2) < v_order.paid and v_dev.role <> 'owner' then
      raise exception 'owner_role_required' using errcode = '42501';
    end if;
    v_next_paid := least(round(p_paid, 2), v_order.total);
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

-- 5. Cap feedback_note length in submit_order_rating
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
  v_note text;
begin
  v_user := public._current_customer();

  if p_customer_id is not null and p_customer_id <> v_user.id then
    raise exception 'forbidden_other_customer' using errcode = '42501';
  end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'invalid_rating' using errcode = '22023';
  end if;

  v_note := nullif(btrim(coalesce(p_feedback_note, '')), '');
  if v_note is not null and length(v_note) > 500 then
    raise exception 'text_too_long' using errcode = '22023';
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

-- 6. Validate sizes & image_url in upsert_menu_item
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
  v_sz jsonb;
  v_clean_sizes jsonb := '[]'::jsonb;
  v_sz_price numeric(12,2);
  v_sz_label text;
  v_img text := nullif(btrim(coalesce(p_image_url, '')), '');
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

  for v_sz in select value from jsonb_array_elements(p_sizes)
  loop
    if jsonb_typeof(v_sz) <> 'object' then
      raise exception 'invalid_price' using errcode = '22023';
    end if;
    v_sz_label := left(btrim(coalesce(v_sz->>'label', '')), 40);
    if v_sz_label = '' then
      raise exception 'sizes_required' using errcode = '22023';
    end if;
    begin
      v_sz_price := round((v_sz->>'price')::numeric, 2);
    exception when others then
      raise exception 'invalid_price' using errcode = '22023';
    end;
    if v_sz_price is null or v_sz_price < 0 then
      raise exception 'invalid_price' using errcode = '22023';
    end if;
    v_clean_sizes := v_clean_sizes || jsonb_build_array(jsonb_build_object('label', v_sz_label, 'price', v_sz_price));
  end loop;

  if v_img is not null then
    if length(v_img) > 500 or not (v_img like '/images/%' or v_img like 'https://%') then
      raise exception 'invalid_image_url' using errcode = '22023';
    end if;
  end if;

  if p_id is null then
    insert into public.menu_items (
      category, name, ingredients, image_url, sizes, calories, protein, out_of_stock, mood_tags
    )
    values (
      left(btrim(p_category), 60),
      left(btrim(p_name), 100),
      nullif(left(btrim(coalesce(p_ingredients, '')), 300), ''),
      v_img,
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
      image_url = v_img,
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

-- 7. Restrict redeem_customer_stamp_reward to owner only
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
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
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

-- 8. Strip auth_user_id & cap customers list in get_owner_admin_bundle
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

-- 9. Return drivers list inside get_orders_for_staff (so POS cashier can dispatch!)
create or replace function public.get_orders_for_staff(
  p_device_id text,
  p_status text default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_limit integer := greatest(least(coalesce(p_limit, 50), 200), 1);
  v_rows jsonb;
  v_drivers jsonb := '[]'::jsonb;
begin
  v_dev := public._get_device(p_device_id);

  if v_dev.role = 'driver' then
    select coalesce(jsonb_agg(to_jsonb(o) order by o.created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select id, source, customer_name, phone, type, address_type, area,
             address_detail, shop_name, items, total, paid, status,
             assigned_driver_id, created_at, updated_at
      from public.orders
      where assigned_driver_id = v_dev.device_id
        and (p_status is null or btrim(p_status) = '' or status = p_status)
      order by created_at desc
      limit v_limit
    ) o;
  elsif public._has_permission(v_dev, 'orders') then
    select coalesce(jsonb_agg(to_jsonb(o) order by o.created_at desc), '[]'::jsonb)
    into v_rows
    from (
      select *
      from public.orders
      where (p_status is null or btrim(p_status) = '' or status = p_status)
      order by created_at desc
      limit v_limit
    ) o;

    select coalesce(
      jsonb_agg(jsonb_build_object('device_id', d.device_id, 'label', d.label) order by d.device_id asc),
      '[]'::jsonb
    )
    into v_drivers
    from public.devices_roles d
    where d.role = 'driver';
  else
    raise exception 'orders_permission_required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'deviceId', v_dev.device_id,
    'role', v_dev.role,
    'count', jsonb_array_length(v_rows),
    'orders', v_rows,
    'drivers', v_drivers
  );
end;
$$;

revoke execute on function public.get_orders_for_staff(text, text, integer) from public, anon;
grant execute on function public.get_orders_for_staff(text, text, integer) to authenticated, service_role;

-- 10. Notify BOTH owner & assistant on new app orders
create or replace function public._enqueue_order_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications_queue (target_type, target_role, title, body, data)
    values (
      'role',
      'owner',
      'طلب جديد #' || new.id,
      new.customer_name || ' — الإجمالي: ' || new.total || ' (' || new.source || ')',
      jsonb_build_object('event', 'order_created', 'orderId', new.id, 'source', new.source)
    );

    if new.source = 'app' then
      insert into public.notifications_queue (target_type, target_role, title, body, data)
      values (
        'role',
        'assistant',
        'طلب تطبيق جديد #' || new.id,
        new.customer_name || ' — الإجمالي: ' || new.total,
        jsonb_build_object('event', 'order_created', 'orderId', new.id, 'source', new.source)
      );
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.status = 'driver' and (old.status is distinct from 'driver' or old.assigned_driver_id is distinct from new.assigned_driver_id) then
      if new.assigned_driver_id is not null then
        insert into public.notifications_queue (target_type, device_id, title, body, data)
        values (
          'device',
          new.assigned_driver_id,
          'طلب توصيل جديد #' || new.id,
          'الزبون: ' || new.customer_name || coalesce(' — ' || new.area, '') || ' | المطلوب: ' || (new.total - new.paid),
          jsonb_build_object('event', 'driver_assigned', 'orderId', new.id)
        );
      end if;

      if new.customer_id is not null then
        insert into public.notifications_queue (target_type, customer_id, title, body, data)
        values (
          'customer',
          new.customer_id,
          'طلبك بالطريق إليك',
          'الطلب #' || new.id || ' صار مع شب التوصيل',
          jsonb_build_object('event', 'order_on_the_way', 'orderId', new.id)
        );
      end if;
    end if;

    if new.status = 'completed' and old.status is distinct from 'completed' and new.customer_id is not null then
      insert into public.notifications_queue (target_type, customer_id, title, body, data)
      values (
        'customer',
        new.customer_id,
        'تم تسليم طلبك #' || new.id,
        'صحتين وعافية! شاركنا تقييمك من التطبيق',
        jsonb_build_object('event', 'order_completed', 'orderId', new.id)
      );
    end if;

    if new.status = 'cancelled' and old.status is distinct from 'cancelled' and new.customer_id is not null then
      insert into public.notifications_queue (target_type, customer_id, title, body, data)
      values (
        'customer',
        new.customer_id,
        'تم إلغاء طلبك #' || new.id,
        'تواصل معنا لأي استفسار',
        jsonb_build_object('event', 'order_cancelled', 'orderId', new.id)
      );
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function public._enqueue_order_notification() from public, anon, authenticated;

-- 11. Include extras & customizations/notes on 80mm thermal invoice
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
  v_items_out jsonb := '[]'::jsonb;
  v_line_total numeric(12,2);
  v_remaining numeric(12,2);
  v_local_ts text;
  v_contacts jsonb;
  v_receipt text;
  v_override_txt text := '';
  v_extras_txt text;
  v_opts text[];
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
      select string_agg(val, '، ') into v_extras_txt
      from jsonb_array_elements_text(v_item->'extras') as t(val);
      if v_extras_txt is not null and v_extras_txt <> '' then
        v_lines := v_lines || '   + إضافات: ' || v_extras_txt || E'\n';
      end if;
    end if;

    v_opts := array[]::text[];
    if coalesce(v_item->>'sugar', '') <> '' then v_opts := array_append(v_opts, 'سكر: ' || (v_item->>'sugar')); end if;
    if coalesce(v_item->>'ice', '') <> '' then v_opts := array_append(v_opts, 'ثلج: ' || (v_item->>'ice')); end if;
    if coalesce(v_item->>'texture', '') <> '' then v_opts := array_append(v_opts, 'قوام: ' || (v_item->>'texture')); end if;
    if array_length(v_opts, 1) > 0 then
      v_lines := v_lines || '   (' || array_to_string(v_opts, ' | ') || ')' || E'\n';
    end if;

    if coalesce(v_item->>'notes', '') <> '' then
      v_lines := v_lines || '   ملاحظة: ' || (v_item->>'notes') || E'\n';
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
