-- =====================================================================
-- Nectar Backend — Phase 2: Read APIs, Shop Status & Out-of-Stock Switch
-- Target: Supabase (PostgreSQL 15+)
-- Security:
--   - All functions use SECURITY INVOKER (never bypass RLS)
--   - Explicit search_path = public on every function
--   - Public catalog tables allow SELECT only; private tables stay locked
--   - Out-of-stock toggle is restricted from anon/public until Phase 6 RBAC
-- =====================================================================

-- Add timezone column to settings for accurate open/close calculation
alter table public.settings
  add column if not exists timezone text not null default 'Asia/Damascus';

-- ---------------------------------------------------------------------
-- 1. Public Read Grants & RLS Policies (Catalog tables ONLY)
-- ---------------------------------------------------------------------
grant select on table public.settings to anon, authenticated;
grant select on table public.contacts to anon, authenticated;
grant select on table public.extras to anon, authenticated;
grant select on table public.offers_packages to anon, authenticated;

drop policy if exists "settings_public_read" on public.settings;
create policy "settings_public_read"
  on public.settings
  for select
  to anon, authenticated
  using (true);

drop policy if exists "contacts_public_read" on public.contacts;
create policy "contacts_public_read"
  on public.contacts
  for select
  to anon, authenticated
  using (true);

drop policy if exists "extras_public_read" on public.extras;
create policy "extras_public_read"
  on public.extras
  for select
  to anon, authenticated
  using (true);

drop policy if exists "offers_packages_public_active_read" on public.offers_packages;
create policy "offers_packages_public_active_read"
  on public.offers_packages
  for select
  to anon, authenticated
  using (active = true);

-- ---------------------------------------------------------------------
-- 2. RPC: get_shop_status()
-- Computes live open/closed status respecting manual_status & overnight hours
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
begin
  select * into s from public.settings where id = 1;

  if not found then
    return jsonb_build_object(
      'isOpen', false,
      'effectiveStatus', 'closed',
      'error', 'settings_missing'
    );
  end if;

  v_local_time := (now() at time zone s.timezone)::time;

  if s.open_time <= s.close_time then
    v_auto_open := (v_local_time >= s.open_time and v_local_time < s.close_time);
  else
    -- Handles overnight schedule (e.g., 10:00 -> 02:00)
    v_auto_open := (v_local_time >= s.open_time or v_local_time < s.close_time);
  end if;

  v_is_open := case s.manual_status
    when 'open' then true
    when 'closed' then false
    else v_auto_open
  end;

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
    'stampGoal', s.stamp_goal
  );
end;
$$;

grant execute on function public.get_shop_status() to anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. RPC: get_menu(p_category, p_mood, p_only_available)
-- Supports filtering by category, mood tag ("مزاجي اليوم؟"), and stock status
-- ---------------------------------------------------------------------
create or replace function public.get_menu(
  p_category text default null,
  p_mood text default null,
  p_only_available boolean default false
)
returns setof public.menu_items
language sql
stable
security invoker
set search_path = public
as $$
  select m.*
  from public.menu_items m
  where (p_category is null or btrim(p_category) = '' or m.category = p_category)
    and (p_mood is null or btrim(p_mood) = '' or p_mood = any(m.mood_tags))
    and (not p_only_available or m.out_of_stock = false)
  order by m.category asc, m.id asc;
$$;

grant execute on function public.get_menu(text, text, boolean) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. RPC: get_extras(p_only_available)
-- ---------------------------------------------------------------------
create or replace function public.get_extras(
  p_only_available boolean default true
)
returns setof public.extras
language sql
stable
security invoker
set search_path = public
as $$
  select e.*
  from public.extras e
  where (not p_only_available or e.available = true)
  order by e.id asc;
$$;

grant execute on function public.get_extras(boolean) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. RPC: get_offers_and_packages(p_type)
-- ---------------------------------------------------------------------
create or replace function public.get_offers_and_packages(
  p_type text default null
)
returns setof public.offers_packages
language sql
stable
security invoker
set search_path = public
as $$
  select o.*
  from public.offers_packages o
  where o.active = true
    and (p_type is null or btrim(p_type) = '' or o.type = p_type)
  order by o.id desc;
$$;

grant execute on function public.get_offers_and_packages(text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. RPC: get_contacts()
-- ---------------------------------------------------------------------
create or replace function public.get_contacts()
returns setof public.contacts
language sql
stable
security invoker
set search_path = public
as $$
  select c.*
  from public.contacts c
  order by c.order_index asc, c.id asc;
$$;

grant execute on function public.get_contacts() to anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. RPC: get_home_catalog()
-- Single round-trip bundle for customer app initial load
-- ---------------------------------------------------------------------
create or replace function public.get_home_catalog()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'shopStatus', public.get_shop_status(),
    'contacts', coalesce((select jsonb_agg(to_jsonb(c)) from public.get_contacts() c), '[]'::jsonb),
    'menu', coalesce((select jsonb_agg(to_jsonb(m)) from public.get_menu(null, null, false) m), '[]'::jsonb),
    'extras', coalesce((select jsonb_agg(to_jsonb(e)) from public.get_extras(true) e), '[]'::jsonb),
    'offers', coalesce((select jsonb_agg(to_jsonb(o)) from public.get_offers_and_packages(null) o), '[]'::jsonb)
  );
$$;

grant execute on function public.get_home_catalog() to anon, authenticated;

-- ---------------------------------------------------------------------
-- 8. Staff RPC: set_menu_item_stock(p_item_id, p_out_of_stock)
-- Restricted from public/anon until Phase 6 wires staff RBAC policies.
-- Callable from SQL Editor / server (service_role) now.
-- ---------------------------------------------------------------------
create or replace function public.set_menu_item_stock(
  p_item_id bigint,
  p_out_of_stock boolean
)
returns public.menu_items
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row public.menu_items;
begin
  update public.menu_items
  set out_of_stock = p_out_of_stock
  where id = p_item_id
  returning * into v_row;

  if not found then
    raise exception 'menu_item_not_found: %', p_item_id using errcode = 'P0002';
  end if;

  return v_row;
end;
$$;

revoke execute on function public.set_menu_item_stock(bigint, boolean) from public, anon, authenticated;
grant execute on function public.set_menu_item_stock(bigint, boolean) to service_role;
