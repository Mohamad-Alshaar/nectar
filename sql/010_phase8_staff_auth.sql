-- =====================================================================
-- Nectar Backend — Phase 8: Real Staff Authentication (Supabase Auth)
-- Target: Supabase (PostgreSQL 15+)
--
-- What this migration secures:
--   1. Every staff/admin/POS/driver/debts/report RPC verifies the real
--      signed Supabase JWT (`auth.uid()`) mapped to `devices_roles.auth_user_id`.
--      Client-supplied `p_device_id` is NEVER trusted for authorization!
--   2. Revokes EXECUTE from `anon` on ALL staff/admin/POS/driver/debts/
--      daily_report/CMS/notification RPCs (only `authenticated` & `service_role`).
--   3. Provides `get_my_staff_profile()` for the login screen & role guard.
--   4. Provides `link_staff_auth_user(device_id, email)` (SQL Editor / service_role
--      only) so linking the 3 real Auth accounts takes 3 simple SQL lines.
--   5. Keeps public customer RPCs working normally.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Enforce REAL auth.uid() inside public._get_device()
--    Ignores client-supplied p_device_id completely when called by a client!
-- ---------------------------------------------------------------------
create or replace function public._get_device(p_device_id text)
returns public.devices_roles
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_dev public.devices_roles%rowtype;
begin
  -- Allow server-side service_role scripts (no JWT user) to target by device_id
  if current_setting('request.jwt.claim.role', true) = 'service_role' then
    select * into v_dev from public.devices_roles where device_id = btrim(coalesce(p_device_id, ''));
    if not found then
      raise exception 'device_not_authorized' using errcode = '42501';
    end if;
    return v_dev;
  end if;

  if v_uid is null then
    raise exception 'staff_auth_required' using errcode = '42501';
  end if;

  select * into v_dev
  from public.devices_roles
  where auth_user_id = v_uid;

  if not found then
    raise exception 'device_not_authorized' using errcode = '42501';
  end if;

  return v_dev;
end;
$$;

revoke execute on function public._get_device(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. RPC: get_my_staff_profile()
--    Returns the signed-in staff account's device_id, label, role & permissions.
-- ---------------------------------------------------------------------
create or replace function public.get_my_staff_profile()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_dev public.devices_roles%rowtype;
begin
  if v_uid is null then
    raise exception 'staff_auth_required' using errcode = '42501';
  end if;

  select * into v_dev
  from public.devices_roles
  where auth_user_id = v_uid;

  if not found then
    raise exception 'device_not_authorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'deviceId', v_dev.device_id,
    'label', v_dev.label,
    'role', v_dev.role,
    'permissions', v_dev.permissions
  );
end;
$$;

revoke execute on function public.get_my_staff_profile() from public, anon;
grant execute on function public.get_my_staff_profile() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Helper for SQL Editor / service_role: link an Auth user email to a device
-- ---------------------------------------------------------------------
create or replace function public.link_staff_auth_user(
  p_device_id text,
  p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_dev public.devices_roles%rowtype;
begin
  select id into v_uid
  from auth.users
  where lower(email) = lower(btrim(coalesce(p_email, '')))
  limit 1;

  if v_uid is null then
    raise exception 'auth_user_not_found_for_email: %', p_email using errcode = 'P0002';
  end if;

  -- Clear any previous link to this auth_user_id to avoid unique constraint conflict
  update public.devices_roles set auth_user_id = null where auth_user_id = v_uid;

  update public.devices_roles
  set auth_user_id = v_uid
  where device_id = btrim(p_device_id)
  returning * into v_dev;

  if not found then
    raise exception 'device_not_found: %', p_device_id using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'linked', true,
    'deviceId', v_dev.device_id,
    'role', v_dev.role,
    'email', lower(btrim(p_email))
  );
end;
$$;

revoke execute on function public.link_staff_auth_user(text, text) from public, anon, authenticated;
grant execute on function public.link_staff_auth_user(text, text) to service_role;

-- ---------------------------------------------------------------------
-- 4. Update friendly labels for the 3 staff devices
-- ---------------------------------------------------------------------
update public.devices_roles set label = 'المعلم الرئيسي' where device_id = 'owner-main';
update public.devices_roles set label = 'المساعد (الكاشير)' where device_id = 'pos-assistant-1';
update public.devices_roles set label = 'الدلفري (شب التوصيل)' where device_id = 'driver-ali-1';

-- ---------------------------------------------------------------------
-- 5. Revoke EXECUTE from `anon` on ALL staff/admin/POS/driver/CMS RPCs
--    Only `authenticated` (checked via auth.uid()) and `service_role` allowed!
-- ---------------------------------------------------------------------
revoke execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) from public, anon;
grant execute on function public.create_pos_order(text, jsonb, text, text, text, numeric, numeric, numeric, text, text, text, text) to authenticated, service_role;

revoke execute on function public.update_order_status(text, bigint, text, text, numeric) from public, anon;
grant execute on function public.update_order_status(text, bigint, text, text, numeric) to authenticated, service_role;

revoke execute on function public.get_orders_for_staff(text, text, integer) from public, anon;
grant execute on function public.get_orders_for_staff(text, text, integer) to authenticated, service_role;

revoke execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) from public, anon;
grant execute on function public.get_thermal_invoice_80mm(text, bigint, boolean) to authenticated, service_role;

revoke execute on function public.record_debt_payment(text, bigint, numeric, text) from public, anon;
grant execute on function public.record_debt_payment(text, bigint, numeric, text) to authenticated, service_role;

revoke execute on function public.update_debt_customer_name(text, bigint, text, text) from public, anon;
grant execute on function public.update_debt_customer_name(text, bigint, text, text) to authenticated, service_role;

revoke execute on function public.get_debts(text, boolean) from public, anon;
grant execute on function public.get_debts(text, boolean) to authenticated, service_role;

revoke execute on function public.get_daily_report(text, date) from public, anon;
grant execute on function public.get_daily_report(text, date) to authenticated, service_role;

revoke execute on function public.get_daily_reports_range(text, date, date) from public, anon;
grant execute on function public.get_daily_reports_range(text, date, date) to authenticated, service_role;

revoke execute on function public.set_customer_blocked(text, bigint, boolean) from public, anon;
grant execute on function public.set_customer_blocked(text, bigint, boolean) to authenticated, service_role;

revoke execute on function public.toggle_menu_item_stock_staff(text, bigint, boolean) from public, anon;
grant execute on function public.toggle_menu_item_stock_staff(text, bigint, boolean) to authenticated, service_role;

revoke execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer) from public, anon;
grant execute on function public.update_shop_settings(text, time, time, text, boolean, numeric, text, numeric, integer) to authenticated, service_role;

revoke execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) from public, anon;
grant execute on function public.set_staff_device_permissions(text, text, text, text, jsonb) to authenticated, service_role;

revoke execute on function public.get_pending_notifications(text, integer) from public, anon;
grant execute on function public.get_pending_notifications(text, integer) to authenticated, service_role;

revoke execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) from public, anon;
grant execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) to authenticated, service_role;

revoke execute on function public.delete_menu_item(text, bigint) from public, anon;
grant execute on function public.delete_menu_item(text, bigint) to authenticated, service_role;

revoke execute on function public.upsert_extra(text, text, numeric, bigint, boolean) from public, anon;
grant execute on function public.upsert_extra(text, text, numeric, bigint, boolean) to authenticated, service_role;

revoke execute on function public.delete_extra(text, bigint) from public, anon;
grant execute on function public.delete_extra(text, bigint) to authenticated, service_role;

revoke execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) from public, anon;
grant execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) to authenticated, service_role;

revoke execute on function public.delete_offer_package(text, bigint) from public, anon;
grant execute on function public.delete_offer_package(text, bigint) to authenticated, service_role;

revoke execute on function public.upsert_contact(text, text, text, bigint, integer) from public, anon;
grant execute on function public.upsert_contact(text, text, text, bigint, integer) to authenticated, service_role;

revoke execute on function public.delete_contact(text, bigint) from public, anon;
grant execute on function public.delete_contact(text, bigint) to authenticated, service_role;

revoke execute on function public.get_owner_admin_bundle(text) from public, anon;
grant execute on function public.get_owner_admin_bundle(text) to authenticated, service_role;

notify pgrst, 'reload schema';

-- =====================================================================
-- AFTER creating your 3 users in Supabase Dashboard -> Authentication -> Users,
-- run these 3 lines (replace owner@gmail.com with the owner's real Gmail):
--
--   select public.link_staff_auth_user('owner-main',      'owner@gmail.com');
--   select public.link_staff_auth_user('pos-assistant-1', 'cashier@nectar.local');
--   select public.link_staff_auth_user('driver-ali-1',    'delivery@nectar.local');
-- =====================================================================
