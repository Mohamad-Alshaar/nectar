-- =====================================================================
-- Nectar Backend — Phase 6: Security Hardening, Admin Controls & Push (FCM)
-- Target: Supabase (PostgreSQL 15+)
-- Includes:
--   1. Fix search_path on _has_permission (Advisor clean)
--   2. Owner-protected Admin RPCs (block user, shop settings, stock switch,
--      staff device & permissions management)
--   3. FCM Push Infrastructure: push_tokens + notifications_queue tables
--      (RLS enabled, locked from direct anon access)
--   4. Automatic order notification trigger (new order / driver / completed / cancelled)
--   5. Defense-in-depth REVOKE checks on sensitive tables
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Harden helper function search_path
-- ---------------------------------------------------------------------
create or replace function public._has_permission(p_dev public.devices_roles, p_perm text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_dev.role = 'owner' or coalesce((p_dev.permissions ->> p_perm)::boolean, false);
$$;

revoke execute on function public._has_permission(public.devices_roles, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Admin RPC: set_customer_blocked(p_device_id, p_customer_id, p_is_blocked)
-- Owner only. Blocked users cannot create orders (enforced in create_customer_order).
-- ---------------------------------------------------------------------
create or replace function public.set_customer_blocked(
  p_device_id text,
  p_customer_id bigint,
  p_is_blocked boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_user public.users%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;

  update public.users
  set is_blocked = p_is_blocked
  where id = p_customer_id
  returning * into v_user;

  if not found then
    raise exception 'customer_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'customerId', v_user.id,
    'name', v_user.name,
    'isBlocked', v_user.is_blocked
  );
end;
$$;

revoke execute on function public.set_customer_blocked(text, bigint, boolean) from public;
grant execute on function public.set_customer_blocked(text, bigint, boolean) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Staff RPC: toggle_menu_item_stock_staff(p_device_id, p_item_id, p_out_of_stock)
-- Requires 'owner' or 'menu' permission.
-- ---------------------------------------------------------------------
create or replace function public.toggle_menu_item_stock_staff(
  p_device_id text,
  p_item_id bigint,
  p_out_of_stock boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_item public.menu_items%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;

  update public.menu_items
  set out_of_stock = p_out_of_stock
  where id = p_item_id
  returning * into v_item;

  if not found then
    raise exception 'menu_item_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object('item', to_jsonb(v_item));
end;
$$;

revoke execute on function public.toggle_menu_item_stock_staff(text, bigint, boolean) from public;
grant execute on function public.toggle_menu_item_stock_staff(text, bigint, boolean) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Owner RPC: update_shop_settings(...)
-- Partial update of singleton settings row (id = 1).
-- ---------------------------------------------------------------------
create or replace function public.update_shop_settings(
  p_device_id text,
  p_open_time time default null,
  p_close_time time default null,
  p_manual_status text default null,
  p_first_order_discount_on boolean default null,
  p_first_order_discount_pct numeric default null,
  p_invite_reward_type text default null,
  p_invite_reward_pct numeric default null,
  p_stamp_goal integer default null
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

  update public.settings
  set
    open_time = coalesce(p_open_time, open_time),
    close_time = coalesce(p_close_time, close_time),
    manual_status = coalesce(p_manual_status, manual_status),
    first_order_discount_on = coalesce(p_first_order_discount_on, first_order_discount_on),
    first_order_discount_pct = coalesce(p_first_order_discount_pct, first_order_discount_pct),
    invite_reward_type = coalesce(p_invite_reward_type, invite_reward_type),
    invite_reward_pct = coalesce(p_invite_reward_pct, invite_reward_pct),
    stamp_goal = coalesce(p_stamp_goal, stamp_goal)
  where id = 1
  returning * into v_s;

  return jsonb_build_object(
    'settings', to_jsonb(v_s),
    'shopStatus', public.get_shop_status()
  );
end;
$$;

revoke execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer) from public;
grant execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Owner RPC: set_staff_device_permissions(...)
-- Create or update assistant / driver device role & permissions.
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
begin
  v_owner := public._get_device(p_owner_device_id);
  if v_owner.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;

  if p_role not in ('owner', 'assistant', 'driver') then
    raise exception 'invalid_role' using errcode = '22023';
  end if;

  insert into public.devices_roles (device_id, label, role, permissions)
  values (
    btrim(p_target_device_id),
    nullif(btrim(coalesce(p_label, '')), ''),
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

revoke execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) from public;
grant execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. FCM Push Notifications Tables (RLS enabled, locked from anon)
-- ---------------------------------------------------------------------
create table if not exists public.push_tokens (
  id bigint generated always as identity primary key,
  target_type text not null check (target_type in ('customer', 'device')),
  customer_id bigint references public.users(id) on delete cascade,
  device_id text references public.devices_roles(device_id) on delete cascade,
  fcm_token text not null unique,
  platform text not null default 'android' check (platform in ('android', 'ios', 'web')),
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  check (
    (target_type = 'customer' and customer_id is not null and device_id is null) or
    (target_type = 'device' and device_id is not null and customer_id is null)
  )
);

create index if not exists push_tokens_customer_id_idx on public.push_tokens (customer_id) where active = true;
create index if not exists push_tokens_device_id_idx on public.push_tokens (device_id) where active = true;

drop trigger if exists trg_push_tokens_updated_at on public.push_tokens;
create trigger trg_push_tokens_updated_at
  before update on public.push_tokens
  for each row execute function public.set_updated_at();

alter table public.push_tokens enable row level security;

create table if not exists public.notifications_queue (
  id bigint generated always as identity primary key,
  target_type text not null check (target_type in ('customer', 'device', 'role')),
  customer_id bigint references public.users(id) on delete set null,
  device_id text references public.devices_roles(device_id) on delete set null,
  target_role text check (target_role is null or target_role in ('owner', 'assistant', 'driver')),
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists notifications_queue_status_idx on public.notifications_queue (status, created_at asc);
create index if not exists notifications_queue_customer_id_idx on public.notifications_queue (customer_id);
create index if not exists notifications_queue_device_id_idx on public.notifications_queue (device_id);

alter table public.notifications_queue enable row level security;

-- ---------------------------------------------------------------------
-- 7. RPC: register_push_token(...)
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
  v_row public.push_tokens%rowtype;
begin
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
    if p_customer_id is null then
      raise exception 'customer_id_required' using errcode = '22023';
    end if;
    if not exists (select 1 from public.users where id = p_customer_id) then
      raise exception 'customer_not_found' using errcode = 'P0002';
    end if;
  else
    perform public._get_device(p_device_id);
  end if;

  insert into public.push_tokens (
    target_type, customer_id, device_id, fcm_token, platform, active
  )
  values (
    p_target_type,
    case when p_target_type = 'customer' then p_customer_id else null end,
    case when p_target_type = 'device' then btrim(p_device_id) else null end,
    v_token,
    p_platform,
    true
  )
  on conflict (fcm_token) do update
  set
    target_type = excluded.target_type,
    customer_id = excluded.customer_id,
    device_id = excluded.device_id,
    platform = excluded.platform,
    active = true,
    updated_at = now()
  returning * into v_row;

  return jsonb_build_object('registered', true, 'id', v_row.id, 'targetType', v_row.target_type);
end;
$$;

revoke execute on function public.register_push_token(text, text, text, bigint, text) from public;
grant execute on function public.register_push_token(text, text, text, bigint, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 8. Automatic Order Notification Trigger
-- Enqueues FCM push messages on new order / driver assignment / completion / cancel
-- ---------------------------------------------------------------------
create or replace function public._enqueue_order_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- Notify owner of every new order
    insert into public.notifications_queue (target_type, target_role, title, body, data)
    values (
      'role',
      'owner',
      'طلب جديد #' || new.id,
      new.customer_name || ' — الإجمالي: ' || new.total || ' (' || new.source || ')',
      jsonb_build_object('event', 'order_created', 'orderId', new.id, 'source', new.source)
    );
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- Moved to driver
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

    -- Completed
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

    -- Cancelled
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

drop trigger if exists trg_orders_enqueue_notification on public.orders;
create trigger trg_orders_enqueue_notification
  after insert or update of status, assigned_driver_id on public.orders
  for each row execute function public._enqueue_order_notification();

-- ---------------------------------------------------------------------
-- 9. Owner RPC: get_pending_notifications(p_device_id, p_limit)
-- ---------------------------------------------------------------------
create or replace function public.get_pending_notifications(
  p_device_id text,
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
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc), '[]'::jsonb)
  into v_rows
  from (
    select * from public.notifications_queue
    where status = 'pending'
    order by created_at desc
    limit v_limit
  ) n;

  return jsonb_build_object('count', jsonb_array_length(v_rows), 'notifications', v_rows);
end;
$$;

revoke execute on function public.get_pending_notifications(text, integer) from public;
grant execute on function public.get_pending_notifications(text, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 10. Defense-in-depth: Ensure ZERO direct write grants to anon/authenticated
-- ---------------------------------------------------------------------
revoke insert, update, delete on all tables in schema public from anon, authenticated;

notify pgrst, 'reload schema';
