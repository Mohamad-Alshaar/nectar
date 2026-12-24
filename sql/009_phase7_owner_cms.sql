-- =====================================================================
-- Nectar Backend — Phase 7: Owner Simple CMS RPCs (Edit EVERYTHING on site)
-- Target: Supabase (PostgreSQL 15+)
-- Allows the owner (or staff with 'menu' permission for menu items) to
-- add, edit, toggle, and delete menu items, extras, offers/packages,
-- contacts, and read customers directly from /admin.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Menu Items: upsert & delete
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

  if p_id is null then
    insert into public.menu_items (
      category, name, ingredients, image_url, sizes, calories, protein, out_of_stock, mood_tags
    )
    values (
      btrim(p_category),
      btrim(p_name),
      nullif(btrim(coalesce(p_ingredients, '')), ''),
      nullif(btrim(coalesce(p_image_url, '')), ''),
      p_sizes,
      p_calories,
      p_protein,
      coalesce(p_out_of_stock, false),
      coalesce(p_mood_tags, '{}')
    )
    returning * into v_item;
  else
    update public.menu_items
    set
      category = btrim(p_category),
      name = btrim(p_name),
      ingredients = nullif(btrim(coalesce(p_ingredients, '')), ''),
      image_url = nullif(btrim(coalesce(p_image_url, '')), ''),
      sizes = p_sizes,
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

revoke execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) from public;
grant execute on function public.upsert_menu_item(text, text, text, jsonb, bigint, text, text, integer, numeric, boolean, text[]) to anon, authenticated, service_role;

create or replace function public.delete_menu_item(
  p_device_id text,
  p_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;

  delete from public.menu_items where id = p_id;
  if not found then
    raise exception 'menu_item_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object('deleted', true, 'id', p_id);
end;
$$;

revoke execute on function public.delete_menu_item(text, bigint) from public;
grant execute on function public.delete_menu_item(text, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2. Extras: upsert & delete
-- ---------------------------------------------------------------------
create or replace function public.upsert_extra(
  p_device_id text,
  p_name text,
  p_price numeric,
  p_id bigint default null,
  p_available boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_row public.extras%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;
  if btrim(coalesce(p_name, '')) = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;
  if coalesce(p_price, -1) < 0 then
    raise exception 'invalid_price' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.extras (name, price, available)
    values (btrim(p_name), round(p_price, 2), coalesce(p_available, true))
    returning * into v_row;
  else
    update public.extras
    set name = btrim(p_name),
        price = round(p_price, 2),
        available = coalesce(p_available, available)
    where id = p_id
    returning * into v_row;
    if not found then
      raise exception 'extra_not_found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('extra', to_jsonb(v_row));
end;
$$;

revoke execute on function public.upsert_extra(text, text, numeric, bigint, boolean) from public;
grant execute on function public.upsert_extra(text, text, numeric, bigint, boolean) to anon, authenticated, service_role;

create or replace function public.delete_extra(
  p_device_id text,
  p_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;
  delete from public.extras where id = p_id;
  if not found then
    raise exception 'extra_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('deleted', true, 'id', p_id);
end;
$$;

revoke execute on function public.delete_extra(text, bigint) from public;
grant execute on function public.delete_extra(text, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Offers & Packages: upsert & delete
-- ---------------------------------------------------------------------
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

  if p_id is null then
    insert into public.offers_packages (type, title, description, image_url, old_price, price, active)
    values (
      p_type,
      btrim(p_title),
      nullif(btrim(coalesce(p_description, '')), ''),
      nullif(btrim(coalesce(p_image_url, '')), ''),
      case when p_old_price is null then null else round(p_old_price, 2) end,
      round(p_price, 2),
      coalesce(p_active, true)
    )
    returning * into v_row;
  else
    update public.offers_packages
    set
      type = p_type,
      title = btrim(p_title),
      description = nullif(btrim(coalesce(p_description, '')), ''),
      image_url = nullif(btrim(coalesce(p_image_url, '')), ''),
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

revoke execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) from public;
grant execute on function public.upsert_offer_package(text, text, text, numeric, bigint, text, text, numeric, boolean) to anon, authenticated, service_role;

create or replace function public.delete_offer_package(
  p_device_id text,
  p_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'menu') then
    raise exception 'menu_permission_required' using errcode = '42501';
  end if;
  delete from public.offers_packages where id = p_id;
  if not found then
    raise exception 'offer_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('deleted', true, 'id', p_id);
end;
$$;

revoke execute on function public.delete_offer_package(text, bigint) from public;
grant execute on function public.delete_offer_package(text, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. Contacts: upsert & delete (Owner only)
-- ---------------------------------------------------------------------
create or replace function public.upsert_contact(
  p_device_id text,
  p_label text,
  p_phone text,
  p_id bigint default null,
  p_order_index integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_row public.contacts%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if v_dev.role <> 'owner' then
    raise exception 'owner_role_required' using errcode = '42501';
  end if;
  if btrim(coalesce(p_label, '')) = '' or btrim(coalesce(p_phone, '')) = '' then
    raise exception 'label_and_phone_required' using errcode = '22023';
  end if;

  if p_id is null then
    insert into public.contacts (label, phone, order_index)
    values (btrim(p_label), btrim(p_phone), coalesce(p_order_index, 0))
    returning * into v_row;
  else
    update public.contacts
    set label = btrim(p_label),
        phone = btrim(p_phone),
        order_index = coalesce(p_order_index, order_index)
    where id = p_id
    returning * into v_row;
    if not found then
      raise exception 'contact_not_found' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('contact', to_jsonb(v_row));
end;
$$;

revoke execute on function public.upsert_contact(text, text, text, bigint, integer) from public;
grant execute on function public.upsert_contact(text, text, text, bigint, integer) to anon, authenticated, service_role;

create or replace function public.delete_contact(
  p_device_id text,
  p_id bigint
)
returns jsonb
language plpgsql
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
  delete from public.contacts where id = p_id;
  if not found then
    raise exception 'contact_not_found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('deleted', true, 'id', p_id);
end;
$$;

revoke execute on function public.delete_contact(text, bigint) from public;
grant execute on function public.delete_contact(text, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. Owner Bundle RPC: Load EVERYTHING for /admin in ONE fast call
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
    'customers', coalesce((select jsonb_agg(to_jsonb(u) order by u.created_at desc) from public.users u), '[]'::jsonb),
    'devices', coalesce((select jsonb_agg(to_jsonb(d) order by d.role asc, d.device_id asc) from public.devices_roles d), '[]'::jsonb),
    'todayReport', public.get_daily_report(p_device_id, null)
  );
end;
$$;

revoke execute on function public.get_owner_admin_bundle(text) from public;
grant execute on function public.get_owner_admin_bundle(text) to anon, authenticated, service_role;

-- Ensure Realtime fires on extras, offers_packages, and contacts too so live edits appear instantly!
do $$
declare
  v_table text;
begin
  foreach v_table in array array['extras', 'offers_packages', 'contacts']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
