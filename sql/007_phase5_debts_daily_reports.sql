-- =====================================================================
-- Nectar Backend — Phase 5: Automatic Debts Ledger & Daily Reports
-- Target: Supabase (PostgreSQL 15+)
-- Accounting Rules enforced atomically inside DB transactions:
--   1. Full cash order -> +totalSales, +cashInDrawer, +ordersCount
--   2. Debt / partial order -> +totalSales (full total), +cashInDrawer (paid only),
--      +newDebtToday (remaining), +ordersCount, create/update debts row
--   3. Old debt payment -> +cashInDrawer, +oldDebtCollected ONLY
--      (NEVER added to totalSales to prevent double counting!)
--   4. Every order can be posted AT MOST ONCE (posted_to_report guard)
-- =====================================================================

-- Add idempotent posting guard columns on orders
alter table public.orders
  add column if not exists posted_to_report boolean not null default false,
  add column if not exists posted_at timestamptz;

-- Helper: today's local date in shop timezone
create or replace function public._shop_today()
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz text := 'Asia/Damascus';
begin
  select coalesce(timezone, 'Asia/Damascus') into v_tz from public.settings where id = 1;
  return (now() at time zone v_tz)::date;
end;
$$;

revoke execute on function public._shop_today() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. Internal atomic ledger poster: _post_order_to_ledger(p_order_id)
-- Called automatically when an order transitions to 'completed'.
-- ---------------------------------------------------------------------
create or replace function public._post_order_to_ledger(p_order_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_date date;
  v_total numeric(12,2);
  v_paid numeric(12,2);
  v_remaining numeric(12,2);
  v_debt public.debts%rowtype;
  v_new_balance numeric(12,2);
  v_entry jsonb;
  v_debt_id bigint := null;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.status <> 'completed' then
    return jsonb_build_object('posted', false, 'reason', 'order_not_completed');
  end if;

  -- Idempotency guard: never post the same order twice
  if v_order.posted_to_report then
    return jsonb_build_object('posted', false, 'reason', 'already_posted');
  end if;

  v_date := public._shop_today();
  v_total := round(greatest(v_order.total, 0), 2);
  v_paid := round(least(greatest(v_order.paid, 0), v_total), 2);
  v_remaining := round(v_total - v_paid, 2);

  -- Upsert daily_reports row for today
  insert into public.daily_reports (
    date, total_sales, cash_in_drawer, old_debt_collected, new_debt_today, orders_count
  )
  values (
    v_date, v_total, v_paid, 0, v_remaining, 1
  )
  on conflict (date) do update
  set
    total_sales = public.daily_reports.total_sales + excluded.total_sales,
    cash_in_drawer = public.daily_reports.cash_in_drawer + excluded.cash_in_drawer,
    new_debt_today = public.daily_reports.new_debt_today + excluded.new_debt_today,
    orders_count = public.daily_reports.orders_count + 1;

  -- Debt or partial payment -> create or update debts ledger row
  if v_remaining > 0 then
    v_debt := null;

    if v_order.phone is not null and btrim(v_order.phone) <> '' then
      select * into v_debt
      from public.debts
      where phone = btrim(v_order.phone)
      order by id asc
      limit 1
      for update;
    end if;

    if v_debt.id is null then
      select * into v_debt
      from public.debts
      where customer_name = v_order.customer_name
      order by id asc
      limit 1
      for update;
    end if;

    if v_debt.id is not null then
      v_new_balance := round(v_debt.total_debt + v_remaining, 2);
      v_entry := jsonb_build_object(
        'date', v_date,
        'orderId', v_order.id,
        'desc', 'طلب رقم #' || v_order.id || case when v_paid > 0 then ' (دفع جزئي)' else ' (دين كامل)' end,
        'total', v_total,
        'paid', v_paid,
        'balance', v_new_balance,
        'type', 'order_debt'
      );

      update public.debts
      set
        total_debt = v_new_balance,
        history = history || jsonb_build_array(v_entry),
        phone = coalesce(nullif(btrim(coalesce(phone, '')), ''), v_order.phone)
      where id = v_debt.id;

      v_debt_id := v_debt.id;
    else
      v_new_balance := v_remaining;
      v_entry := jsonb_build_object(
        'date', v_date,
        'orderId', v_order.id,
        'desc', 'طلب رقم #' || v_order.id || case when v_paid > 0 then ' (دفع جزئي)' else ' (دين كامل)' end,
        'total', v_total,
        'paid', v_paid,
        'balance', v_new_balance,
        'type', 'order_debt'
      );

      insert into public.debts (customer_name, phone, total_debt, history)
      values (
        v_order.customer_name,
        nullif(btrim(coalesce(v_order.phone, '')), ''),
        v_new_balance,
        jsonb_build_array(v_entry)
      )
      returning id into v_debt_id;
    end if;
  end if;

  update public.orders
  set posted_to_report = true, posted_at = now()
  where id = v_order.id;

  return jsonb_build_object(
    'posted', true,
    'reportDate', v_date,
    'totalSalesAdded', v_total,
    'cashAdded', v_paid,
    'newDebtAdded', v_remaining,
    'debtId', v_debt_id
  );
end;
$$;

revoke execute on function public._post_order_to_ledger(bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Upgrade update_order_status to auto-post when status -> 'completed'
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

  v_next_paid := v_order.paid;
  if p_paid is not null then
    if p_paid < 0 then
      raise exception 'invalid_paid_amount' using errcode = '22023';
    end if;
    v_next_paid := least(round(p_paid, 2), v_order.total);
  end if;

  update public.orders
  set status = p_new_status, assigned_driver_id = v_next_driver, paid = v_next_paid
  where id = p_order_id
  returning * into v_order;

  -- Automatic atomic posting to daily_reports & debts on completion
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

revoke execute on function public.update_order_status(text, bigint, text, text, numeric) from public;
grant execute on function public.update_order_status(text, bigint, text, text, numeric) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. RPC: record_debt_payment(p_device_id, p_debt_id, p_amount, p_note)
-- Adds ONLY to cash_in_drawer & old_debt_collected (NOT total_sales!)
-- ---------------------------------------------------------------------
create or replace function public.record_debt_payment(
  p_device_id text,
  p_debt_id bigint,
  p_amount numeric,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_debt public.debts%rowtype;
  v_amount numeric(12,2);
  v_new_balance numeric(12,2);
  v_date date;
  v_entry jsonb;
  v_report public.daily_reports%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  v_amount := round(coalesce(p_amount, 0), 2);
  if v_amount <= 0 then
    raise exception 'payment_amount_must_be_positive' using errcode = '22023';
  end if;

  select * into v_debt from public.debts where id = p_debt_id for update;
  if not found then
    raise exception 'debt_not_found' using errcode = 'P0002';
  end if;

  if v_amount > v_debt.total_debt then
    raise exception 'payment_exceeds_total_debt' using errcode = '22023';
  end if;

  v_date := public._shop_today();
  v_new_balance := round(v_debt.total_debt - v_amount, 2);

  v_entry := jsonb_build_object(
    'date', v_date,
    'orderId', null,
    'desc', coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'سداد دفعة من دين قديم'),
    'total', 0,
    'paid', v_amount,
    'balance', v_new_balance,
    'type', 'debt_payment'
  );

  update public.debts
  set
    total_debt = v_new_balance,
    history = history || jsonb_build_array(v_entry)
  where id = p_debt_id
  returning * into v_debt;

  -- Crucial accounting rule: ONLY cash_in_drawer + old_debt_collected!
  -- DO NOT add to total_sales / orders_count / new_debt_today.
  insert into public.daily_reports (
    date, total_sales, cash_in_drawer, old_debt_collected, new_debt_today, orders_count
  )
  values (
    v_date, 0, v_amount, v_amount, 0, 0
  )
  on conflict (date) do update
  set
    cash_in_drawer = public.daily_reports.cash_in_drawer + excluded.cash_in_drawer,
    old_debt_collected = public.daily_reports.old_debt_collected + excluded.old_debt_collected
  returning * into v_report;

  return jsonb_build_object(
    'debt', to_jsonb(v_debt),
    'paymentRecorded', v_amount,
    'dailyReport', to_jsonb(v_report)
  );
end;
$$;

revoke execute on function public.record_debt_payment(text, bigint, numeric, text) from public;
grant execute on function public.record_debt_payment(text, bigint, numeric, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. RPC: update_debt_customer_name(p_device_id, p_debt_id, p_new_name, p_phone)
-- Lets owner edit customer name/nickname in the debt book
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
  v_name text := btrim(coalesce(p_new_name, ''));
  v_debt public.debts%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  if v_name = '' then
    raise exception 'name_required' using errcode = '22023';
  end if;

  update public.debts
  set
    customer_name = v_name,
    phone = case when p_phone is null then phone else nullif(btrim(p_phone), '') end
  where id = p_debt_id
  returning * into v_debt;

  if not found then
    raise exception 'debt_not_found' using errcode = 'P0002';
  end if;

  return jsonb_build_object('debt', to_jsonb(v_debt));
end;
$$;

revoke execute on function public.update_debt_customer_name(text, bigint, text, text) from public;
grant execute on function public.update_debt_customer_name(text, bigint, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. RPC: get_debts(p_device_id, p_only_open)
-- ---------------------------------------------------------------------
create or replace function public.get_debts(
  p_device_id text,
  p_only_open boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_rows jsonb;
  v_sum numeric(12,2);
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'debts') then
    raise exception 'debts_permission_required' using errcode = '42501';
  end if;

  select
    coalesce(jsonb_agg(to_jsonb(d) order by d.total_debt desc, d.updated_at desc), '[]'::jsonb),
    coalesce(sum(d.total_debt), 0)
  into v_rows, v_sum
  from public.debts d
  where (not p_only_open or d.total_debt > 0);

  return jsonb_build_object(
    'count', jsonb_array_length(v_rows),
    'totalOutstandingDebt', v_sum,
    'debts', v_rows
  );
end;
$$;

revoke execute on function public.get_debts(text, boolean) from public;
grant execute on function public.get_debts(text, boolean) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. RPC: get_daily_report(p_device_id, p_date)
-- Defaults to today in shop timezone (Asia/Damascus)
-- ---------------------------------------------------------------------
create or replace function public.get_daily_report(
  p_device_id text,
  p_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_date date;
  v_report public.daily_reports%rowtype;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'dailyReport') then
    raise exception 'daily_report_permission_required' using errcode = '42501';
  end if;

  v_date := coalesce(p_date, public._shop_today());
  select * into v_report from public.daily_reports where date = v_date;

  if not found then
    return jsonb_build_object(
      'date', v_date,
      'total_sales', 0,
      'cash_in_drawer', 0,
      'old_debt_collected', 0,
      'new_debt_today', 0,
      'orders_count', 0,
      'exists', false
    );
  end if;

  return to_jsonb(v_report) || jsonb_build_object('exists', true);
end;
$$;

revoke execute on function public.get_daily_report(text, date) from public;
grant execute on function public.get_daily_report(text, date) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. RPC: get_daily_reports_range(p_device_id, p_from_date, p_to_date)
-- ---------------------------------------------------------------------
create or replace function public.get_daily_reports_range(
  p_device_id text,
  p_from_date date,
  p_to_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dev public.devices_roles%rowtype;
  v_rows jsonb;
  v_totals jsonb;
begin
  v_dev := public._get_device(p_device_id);
  if not public._has_permission(v_dev, 'dailyReport') then
    raise exception 'daily_report_permission_required' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.date desc), '[]'::jsonb)
  into v_rows
  from public.daily_reports r
  where r.date between p_from_date and p_to_date;

  select jsonb_build_object(
    'totalSales', coalesce(sum(r.total_sales), 0),
    'cashInDrawer', coalesce(sum(r.cash_in_drawer), 0),
    'oldDebtCollected', coalesce(sum(r.old_debt_collected), 0),
    'newDebtToday', coalesce(sum(r.new_debt_today), 0),
    'ordersCount', coalesce(sum(r.orders_count), 0)
  )
  into v_totals
  from public.daily_reports r
  where r.date between p_from_date and p_to_date;

  return jsonb_build_object(
    'fromDate', p_from_date,
    'toDate', p_to_date,
    'daysCount', jsonb_array_length(v_rows),
    'totals', v_totals,
    'reports', v_rows
  );
end;
$$;

revoke execute on function public.get_daily_reports_range(text, date, date) from public;
grant execute on function public.get_daily_reports_range(text, date, date) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
