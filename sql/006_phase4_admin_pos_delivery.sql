-- =====================================================================
-- Nectar Backend — Phase 4: Admin, POS, Delivery Lifecycle & 80mm Invoice
-- Target: Supabase (PostgreSQL 15+)
-- Business Rules enforced server-side:
--   1. Manual price override in POS allowed ONLY if device has
--      manualPriceOverride permission (or role = 'owner')
--   2. Audit object {originalPrice, finalPrice, diff, overriddenBy, overriddenAt}
--      is saved on the order whenever price is manually overridden
--   3. Strict order status lifecycle (prep -> driver -> completed / cancelled)
--   4. Drivers can ONLY view and complete orders assigned to them
--   5. Ready-to-print 80mm thermal receipt data + preformatted text
--
-- Security Note:
--   Raw staff/order tables remain locked from anon. Phase 6 will bind
--   p_device_id to verified Supabase Auth (auth.uid()) identities.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Seed sample staff devices for testing (idempotent)
-- ---------------------------------------------------------------------
insert into public.devices_roles (device_id, label, role, permissions)
values
  (
    'owner-main',
    'جهاز المعلم الرئيسي',
    'owner',
    '{
      "pos": true,
      "manualPriceOverride": true,
      "orders": true,
      "deliveryPricing": true,
      "debts": true,
      "menu": true,
      "dailyReport": true
    }'::jsonb
  ),
  (
    'pos-assistant-1',
    'كاشير مساعد (بدون تعديل سعر)',
    'assistant',
    '{
      "pos": true,
      "manualPriceOverride": false,
      "orders": true,
      "deliveryPricing": false,
      "debts": false,
      "menu": false,
      "dailyReport": false
    }'::jsonb
  ),
  (
    'driver-ali-1',
    'شب توصيل - علي',
    'driver',
    '{
      "pos": false,
      "manualPriceOverride": false,
      "orders": false,
      "deliveryPricing": false,
      "debts": false,
      "menu": false,
      "dailyReport": false
    }'::jsonb
  )
on conflict (device_id) do nothing;

-- ---------------------------------------------------------------------
-- 2. Internal helper: verify device role & permission
-- ---------------------------------------------------------------------
create or replace function public._get_device(p_device_id text)
returns public.devices_roles
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
begin
  select * into v_dev from public.devices_roles where device_id = btrim(coalesce(p_device_id, ''));
  if not found then
    raise exception 'device_not_authorized' using errcode = '42501';
  end if;
  return v_dev;
end;
$$;

revoke execute on function public._get_device(text) from public, anon, authenticated;

create or replace function public._has_permission(p_dev public.devices_roles, p_perm text)
returns boolean
language sql
immutable
as $$
  select p_dev.role = 'owner' or coalesce((p_dev.permissions ->> p_perm)::boolean, false);
$$;

revoke execute on function public._has_permission(public.devices_roles, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. RPC: create_pos_order(...)
-- Creates an in-store POS order with permission-checked manualPriceOverride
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
  v_item jsonb;
  v_unit_price numeric(12,2);
  v_qty integer;
  v_subtotal numeric(12,2) := 0;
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

  if p_type = 'delivery' then
    v_delivery_fee := greatest(coalesce(p_delivery_fee, 0), 0);
  else
    v_delivery_fee := 0;
  end if;

  v_original_total := v_subtotal + v_delivery_fee;

  -- Manual price override rule: requires explicit permission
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
    source,
    customer_name,
    phone,
    type,
    address_type,
    area,
    address_detail,
    shop_name,
    items,
    subtotal,
    discount,
    manual_price_override,
    delivery_fee,
    total,
    paid,
    status
  )
  values (
    'pos',
    coalesce(nullif(btrim(p_customer_name), ''), 'زبون مباشر'),
    nullif(btrim(coalesce(p_phone, '')), ''),
    p_type,
    p_address_type,
    p_area,
    p_address_detail,
    p_shop_name,
    p_items,
    v_subtotal,
    0,
    v_override,
    v_delivery_fee,
    v_final_total,
    v_paid,
    'prep'
  )
  returning * into v_order;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'priceOverridden', (v_override is not null),
    'remainingBalance', round(v_order.total - v_order.paid, 2)
  );
end;
$$;

revoke execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) from public;
grant execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. RPC: update_order_status(...)
-- Enforces lifecycle (prep -> driver -> completed / cancelled) & role access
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
begin
  v_dev := public._get_device(p_device_id);

  if p_new_status not in ('prep', 'driver', 'completed', 'cancelled') then
    raise exception 'invalid_order_status' using errcode = '22023';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  -- Terminal states cannot transition again
  if v_order.status in ('completed', 'cancelled') then
    raise exception 'order_already_closed' using errcode = '22023';
  end if;

  -- Driver role restrictions: only own assigned orders, only driver -> completed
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

  -- Validate driver assignment when moving to 'driver'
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

  -- Optional collected payment update
  v_next_paid := v_order.paid;
  if p_paid is not null then
    if p_paid < 0 then
      raise exception 'invalid_paid_amount' using errcode = '22023';
    end if;
    v_next_paid := least(round(p_paid, 2), v_order.total);
  end if;

  update public.orders
  set
    status = p_new_status,
    assigned_driver_id = v_next_driver,
    paid = v_next_paid
  where id = p_order_id
  returning * into v_order;

  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'remainingBalance', round(v_order.total - v_order.paid, 2)
  );
end;
$$;

revoke execute on function public.update_order_status(text, bigint, text, text, numeric) from public;
grant execute on function public.update_order_status(text, bigint, text, text, numeric) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. RPC: get_orders_for_staff(p_device_id, p_status, p_limit)
-- Drivers see ONLY their own assigned orders; owner/orders staff see all.
-- ---------------------------------------------------------------------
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
  else
    raise exception 'orders_permission_required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'deviceId', v_dev.device_id,
    'role', v_dev.role,
    'count', jsonb_array_length(v_rows),
    'orders', v_rows
  );
end;
$$;

revoke execute on function public.get_orders_for_staff(text, text, integer) from public;
grant execute on function public.get_orders_for_staff(text, text, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. RPC: get_thermal_invoice_80mm(p_device_id, p_order_id, p_mark_sent)
-- Returns structured 80mm thermal invoice JSON + preformatted text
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

  -- Authorization: owner/orders/pos staff OR assigned driver of this order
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

revoke execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) from public;
grant execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. RPC: submit_order_rating(p_order_id, p_customer_id, p_rating, p_note)
-- ---------------------------------------------------------------------
create or replace function public.submit_order_rating(
  p_order_id bigint,
  p_customer_id bigint,
  p_rating smallint,
  p_feedback_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'invalid_rating' using errcode = '22023';
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id and customer_id = p_customer_id
  for update;

  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.status <> 'completed' then
    raise exception 'order_not_completed' using errcode = '22023';
  end if;

  update public.orders
  set rating = p_rating, feedback_note = nullif(btrim(coalesce(p_feedback_note, '')), '')
  where id = p_order_id
  returning * into v_order;

  return jsonb_build_object(
    'orderId', v_order.id,
    'rating', v_order.rating,
    'feedbackNote', v_order.feedback_note
  );
end;
$$;

revoke execute on function public.submit_order_rating(bigint, bigint, smallint, text) from public;
grant execute on function public.submit_order_rating(bigint, bigint, smallint, text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
