-- =====================================================================
-- Nectar Backend — Phase 1: Core Database Schema (10 tables)
-- Target: Supabase (PostgreSQL 15+)
-- Best practices:
--   - bigint generated always as identity PKs (except natural keys)
--   - numeric(12,2) for all money amounts (no float rounding bugs)
--   - timestamptz for all timestamps
--   - Explicit CHECK constraints for enums & non-negative values
--   - Indexed foreign keys and hot query paths
--   - RLS enabled on EVERY table in public schema
-- =====================================================================

-- Helper trigger function for updated_at
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 1. settings (singleton shop configuration)
create table if not exists public.settings (
  id smallint primary key default 1 check (id = 1),
  open_time time not null default '09:00',
  close_time time not null default '23:30',
  manual_status text not null default 'auto'
    check (manual_status in ('open', 'closed', 'auto')),
  first_order_discount_on boolean not null default false,
  first_order_discount_pct numeric(5,2) not null default 0
    check (first_order_discount_pct >= 0 and first_order_discount_pct <= 100),
  invite_reward_type text not null default 'percentage'
    check (invite_reward_type in ('percentage', 'free_delivery')),
  invite_reward_pct numeric(5,2) not null default 0
    check (invite_reward_pct >= 0 and invite_reward_pct <= 100),
  stamp_goal integer not null default 6
    check (stamp_goal > 0),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_settings_updated_at on public.settings;
create trigger trg_settings_updated_at
  before update on public.settings
  for each row execute function public.set_updated_at();

-- Ensure default singleton row exists
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- 2. contacts (direct contact phone numbers)
create table if not exists public.contacts (
  id bigint generated always as identity primary key,
  label text not null,
  phone text not null,
  order_index integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists contacts_order_index_idx
  on public.contacts (order_index);

-- 3. users (customers)
create table if not exists public.users (
  id bigint generated always as identity primary key,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  name text not null,
  phone text not null unique,
  stamps integer not null default 0 check (stamps >= 0),
  orders_count integer not null default 0 check (orders_count >= 0),
  invite_code text not null unique,
  invited_by bigint references public.users(id) on delete set null,
  is_blocked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists users_invited_by_idx
  on public.users (invited_by);

-- 4. devices_roles (staff devices & permissions)
create table if not exists public.devices_roles (
  device_id text primary key,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  label text,
  role text not null check (role in ('owner', 'assistant', 'driver')),
  permissions jsonb not null default '{
    "pos": false,
    "manualPriceOverride": false,
    "orders": false,
    "deliveryPricing": false,
    "debts": false,
    "menu": false,
    "dailyReport": false
  }'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists devices_roles_role_idx
  on public.devices_roles (role);

drop trigger if exists trg_devices_roles_updated_at on public.devices_roles;
create trigger trg_devices_roles_updated_at
  before update on public.devices_roles
  for each row execute function public.set_updated_at();

-- 5. menu_items (menu catalog)
create table if not exists public.menu_items (
  id bigint generated always as identity primary key,
  category text not null,
  name text not null,
  ingredients text,
  image_url text,
  sizes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(sizes) = 'array'),
  calories integer check (calories is null or calories >= 0),
  protein numeric(6,2) check (protein is null or protein >= 0),
  out_of_stock boolean not null default false,
  mood_tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists menu_items_category_idx
  on public.menu_items (category, out_of_stock);

create index if not exists menu_items_mood_tags_gin_idx
  on public.menu_items using gin (mood_tags);

drop trigger if exists trg_menu_items_updated_at on public.menu_items;
create trigger trg_menu_items_updated_at
  before update on public.menu_items
  for each row execute function public.set_updated_at();

-- 6. extras (paid add-ons)
create table if not exists public.extras (
  id bigint generated always as identity primary key,
  name text not null unique,
  price numeric(12,2) not null default 0 check (price >= 0),
  available boolean not null default true,
  created_at timestamptz not null default now()
);

-- 7. offers_packages (offers & bundles)
create table if not exists public.offers_packages (
  id bigint generated always as identity primary key,
  type text not null check (type in ('offer', 'package')),
  title text not null,
  description text,
  image_url text,
  old_price numeric(12,2) check (old_price is null or old_price >= 0),
  price numeric(12,2) not null check (price >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists offers_packages_active_type_idx
  on public.offers_packages (active, type);

drop trigger if exists trg_offers_packages_updated_at on public.offers_packages;
create trigger trg_offers_packages_updated_at
  before update on public.offers_packages
  for each row execute function public.set_updated_at();

-- 8. orders (customer app & POS orders)
create table if not exists public.orders (
  id bigint generated always as identity primary key,
  source text not null check (source in ('app', 'pos')),
  customer_id bigint references public.users(id) on delete set null,
  customer_name text not null,
  phone text,
  type text not null check (type in ('delivery', 'pickup')),
  address_type text check (address_type is null or address_type in ('بيت', 'محل')),
  area text,
  address_detail text,
  shop_name text,
  pickup_time timestamptz,
  items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(items) = 'array'),
  subtotal numeric(12,2) not null default 0 check (subtotal >= 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  manual_price_override jsonb,
  delivery_fee numeric(12,2) not null default 0 check (delivery_fee >= 0),
  total numeric(12,2) not null default 0 check (total >= 0),
  paid numeric(12,2) not null default 0 check (paid >= 0),
  status text not null default 'prep'
    check (status in ('prep', 'driver', 'completed', 'cancelled')),
  assigned_driver_id text references public.devices_roles(device_id) on delete set null,
  invoice_sent boolean not null default false,
  rating smallint check (rating is null or (rating >= 1 and rating <= 5)),
  feedback_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists orders_customer_id_idx
  on public.orders (customer_id);

create index if not exists orders_assigned_driver_id_idx
  on public.orders (assigned_driver_id);

create index if not exists orders_status_created_at_idx
  on public.orders (status, created_at desc);

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

-- 9. debts (electronic customer debt ledger)
create table if not exists public.debts (
  id bigint generated always as identity primary key,
  customer_name text not null,
  phone text,
  total_debt numeric(12,2) not null default 0 check (total_debt >= 0),
  history jsonb not null default '[]'::jsonb
    check (jsonb_typeof(history) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists debts_phone_idx
  on public.debts (phone);

drop trigger if exists trg_debts_updated_at on public.debts;
create trigger trg_debts_updated_at
  before update on public.debts
  for each row execute function public.set_updated_at();

-- 10. daily_reports (daily closing & cash summary)
create table if not exists public.daily_reports (
  date date primary key,
  total_sales numeric(12,2) not null default 0 check (total_sales >= 0),
  cash_in_drawer numeric(12,2) not null default 0 check (cash_in_drawer >= 0),
  old_debt_collected numeric(12,2) not null default 0 check (old_debt_collected >= 0),
  new_debt_today numeric(12,2) not null default 0 check (new_debt_today >= 0),
  orders_count integer not null default 0 check (orders_count >= 0),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_daily_reports_updated_at on public.daily_reports;
create trigger trg_daily_reports_updated_at
  before update on public.daily_reports
  for each row execute function public.set_updated_at();

-- =====================================================================
-- Row Level Security (Enabled on ALL tables from Day 1)
-- Phase 1 exposes ONLY read-only menu_items to verify REST connection.
-- Full read APIs (Phase 2) & full RBAC/RLS rules (Phase 6) come next.
-- =====================================================================
alter table public.settings enable row level security;
alter table public.contacts enable row level security;
alter table public.users enable row level security;
alter table public.devices_roles enable row level security;
alter table public.menu_items enable row level security;
alter table public.extras enable row level security;
alter table public.offers_packages enable row level security;
alter table public.orders enable row level security;
alter table public.debts enable row level security;
alter table public.daily_reports enable row level security;

grant usage on schema public to anon, authenticated;
grant select on table public.menu_items to anon, authenticated;

drop policy if exists "menu_items_public_read" on public.menu_items;
create policy "menu_items_public_read"
  on public.menu_items
  for select
  to anon, authenticated
  using (true);
