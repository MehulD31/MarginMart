-- Loose pieces when loading a truck (owner, 2 Dec 2026): "while loading I am forced to add full peti".
-- A load line can now be cases with pieces (fractional cases, like parchis and "came back" since 20261116000100_partial_cases.sql):
-- 2 cases + 6 of 24 cans = 2.25. Each quantity must be a whole number of pieces (checked against the pack's units_per_case).
-- Advance orders stay in whole cases, so qty_ordered_total stays int; the loose part always sits in qty_spare.
-- What is kept on the truck overnight (vehicle_carry) stays whole cases; loose pieces that come back go to the godown, as before.
-- Every function below is the LIVE body (read with db-schema.yml on 2 Dec 2026), changed only where it handled whole cases.

alter table public.load_line alter column qty_spare type numeric(12,6);

-- what is left on a truck: "loaded" can have pieces now
drop function if exists public._trip_left(uuid);
create function public._trip_left(p_plan uuid)
returns table (variant_id uuid, loaded numeric, returned numeric, delivered int, billed numeric, left_qty numeric)
language sql stable security definer set search_path to '' as $$
  with ids as (
    select ll.variant_id from public.load_line ll where ll.route_day_plan_id = p_plan
    union select dl.variant_id from public.delivery_line dl join public.orders o on o.id = dl.order_id where o.route_day_plan_id = p_plan
    union select l.variant_id from public.cash_sale_line l join public.cash_sale c on c.id = l.cash_sale_id where c.route_day_plan_id = p_plan and c.voided_at is null),
  t as (
    select i.variant_id,
      coalesce((select ll.qty_ordered_total + ll.qty_spare from public.load_line ll where ll.route_day_plan_id = p_plan and ll.variant_id = i.variant_id), 0)::numeric loaded,
      coalesce((select ll.qty_returned from public.load_line ll where ll.route_day_plan_id = p_plan and ll.variant_id = i.variant_id), 0)::numeric returned,
      coalesce((select sum(dl.qty_delivered) from public.delivery_line dl join public.orders o on o.id = dl.order_id where o.route_day_plan_id = p_plan and dl.variant_id = i.variant_id), 0)::int delivered,
      coalesce((select sum(l.qty) from public.cash_sale_line l join public.cash_sale c on c.id = l.cash_sale_id where c.route_day_plan_id = p_plan and c.voided_at is null and l.variant_id = i.variant_id), 0)::numeric billed
    from ids i)
  select t.variant_id, t.loaded, t.returned, t.delivered, t.billed, (t.loaded - t.returned - t.delivered - t.billed) from t
$$;
revoke all on function public._trip_left(uuid) from public, anon, authenticated;

-- driver end-of-day check (older driver screen): no rounding of a loose-piece load
drop function if exists public.expected_returns(uuid);
create function public.expected_returns(p_plan_id uuid)
returns table (variant_id uuid, loaded numeric, delivered int, expected numeric)
language sql stable security definer set search_path to '' as $$
  select ll.variant_id, (ll.qty_ordered_total + ll.qty_spare)::numeric,
         coalesce(d.qty, 0)::int, (ll.qty_ordered_total + ll.qty_spare - coalesce(d.qty, 0))::numeric
  from public.load_line ll
  left join (select dl.variant_id, sum(dl.qty_delivered) qty from public.delivery_line dl
             join public.orders o on o.id = dl.order_id where o.route_day_plan_id = p_plan_id group by 1) d on d.variant_id = ll.variant_id
  where ll.route_day_plan_id = p_plan_id
    and (public.is_staff() or p_plan_id in (select public.driver_plan_ids()))
$$;
revoke execute on function public.expected_returns(uuid) from public, anon;
grant execute on function public.expected_returns(uuid) to authenticated;

-- load a truck: cases with pieces
create or replace function public.trip_load(p_plan uuid, p_driver uuid, p_lines jsonb, p_carry jsonb default null) returns jsonb
language plpgsql security definer set search_path to '' as $_$
declare v public.route_day_plan; v_bad int; v_total numeric; c record; v_ok int; v_short int := 0; v_in jsonb;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into v from public.route_day_plan where id = p_plan for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if v.vehicle_id is null then raise exception 'VEHICLE_REQUIRED'; end if;
  if p_driver is not null and not exists (select 1 from public.profiles where user_id = p_driver and role = 'driver' and active) then raise exception 'DRIVER_REQUIRED'; end if;
  if jsonb_typeof(p_lines) <> 'array' or exists (
       select 1 from jsonb_array_elements(p_lines) e left join public.variant x on x.id = (e ->> 'variant_id')::uuid
       where x.id is null or (e ->> 'qty') !~ '^\d{1,4}(\.\d{1,6})?$')
     or (select count(*) from jsonb_array_elements(p_lines)) <> (select count(distinct e ->> 'variant_id') from jsonb_array_elements(p_lines) e)
  then raise exception 'INVALID_INPUT'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e join public.variant vv on vv.id = (e ->> 'variant_id')::uuid join public.pack k on k.id = vv.pack_id
             where abs(((e ->> 'qty')::numeric) * k.units_per_case - round(((e ->> 'qty')::numeric) * k.units_per_case)) > 0.01) then raise exception 'INVALID_INPUT'; end if;
  if p_carry is not null and (jsonb_typeof(p_carry) <> 'array' or exists (select 1 from jsonb_array_elements(p_carry) e where (e ->> 'qty') !~ '^\d{1,4}$' or (e ->> 'variant_id') is null))
  then raise exception 'INVALID_INPUT'; end if;
  select coalesce(sum((e ->> 'qty')::numeric), 0) into v_total from jsonb_array_elements(p_lines) e;
  if v_total = 0 then raise exception 'NOTHING_TO_LOAD'; end if;

  if v.status = 'loaded' then
    if exists (select 1 from public.cash_sale where route_day_plan_id = p_plan and voided_at is null)
       or exists (select 1 from public.invoice where route_day_plan_id = p_plan)
       or exists (select 1 from public.load_line where route_day_plan_id = p_plan and qty_returned > 0)
    then raise exception 'TRIP_STARTED'; end if;
    update public.route_day_plan set status = 'planning' where id = p_plan;
    delete from public.load_line where route_day_plan_id = p_plan;
    update public.orders set status = 'placed', updated_at = now() where route_day_plan_id = p_plan and status = 'locked';
  elsif v.status <> 'planning' then raise exception 'TRIP_STARTED';
  end if;

  if exists (select 1 from public.vehicle_carry where vehicle_id = v.vehicle_id and from_plan <> p_plan) then
    if p_carry is null then raise exception 'CARRY_CHECK_REQUIRED'; end if;
    v_in := '[]'::jsonb;
    for c in select * from public.vehicle_carry where vehicle_id = v.vehicle_id and from_plan <> p_plan for update loop
      v_ok := coalesce((select (e ->> 'qty')::int from jsonb_array_elements(p_carry) e where (e ->> 'variant_id')::uuid = c.variant_id), 0);
      if v_ok > c.qty then raise exception 'MORE_THAN_ON_TRUCK'; end if;
      if v_ok < c.qty then
        insert into public.stock_move (variant_id, qty, kind, route_day_plan_id, reason)
        values (c.variant_id, v_ok - c.qty, 'adjust', p_plan, 'Truck leftover short at morning check');
        v_short := v_short + c.qty - v_ok;
      end if;
      v_in := v_in || jsonb_build_object('variant_id', c.variant_id, 'qty', v_ok, 'from_plan', c.from_plan);
    end loop;
    delete from public.vehicle_carry where vehicle_id = v.vehicle_id and from_plan <> p_plan;
    update public.route_day_plan set carry_in = v_in where id = p_plan;
  end if;

  select count(*) into v_bad from jsonb_array_elements(p_lines) e left join public.stock s on s.variant_id = (e ->> 'variant_id')::uuid
   where (e ->> 'qty')::numeric > coalesce(s.on_hand, 0) - public._carry_qty((e ->> 'variant_id')::uuid, v.vehicle_id);
  if v_bad > 0 then raise exception 'NOT_ENOUGH_STOCK'; end if;

  update public.orders set status = 'locked', updated_at = now() where route_day_plan_id = p_plan and status = 'placed';
  insert into public.load_line (route_day_plan_id, variant_id, qty_ordered_total, qty_spare)
  select p_plan, (e ->> 'variant_id')::uuid, least(floor((e ->> 'qty')::numeric)::int, coalesce(o.q, 0)),
         (e ->> 'qty')::numeric - least(floor((e ->> 'qty')::numeric)::int, coalesce(o.q, 0))
    from jsonb_array_elements(p_lines) e
    left join (select ol.variant_id, sum(ol.qty_ordered)::int q from public.orders od join public.order_line ol on ol.order_id = od.id
               where od.route_day_plan_id = p_plan and od.status = 'locked' group by 1) o on o.variant_id = (e ->> 'variant_id')::uuid
   where (e ->> 'qty')::numeric > 0;
  update public.route_day_plan set status = 'loaded', driver_id = p_driver where id = p_plan;
  return jsonb_build_object('plan_id', p_plan, 'cases', v_total, 'carry_short', v_short);
end $_$;

-- change the load after selling started: cases with pieces; "sold" is exact (no rounding up of loose pieces any more)
create or replace function public.trip_load_change(p_plan uuid, p_lines jsonb) returns jsonb
language plpgsql security definer set search_path to '' as $_$
declare
  v public.route_day_plan; r record; w numeric; s numeric; o int;
  v_add numeric := 0; v_rem numeric := 0;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into v from public.route_day_plan where id = p_plan for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if v.status not in ('loaded', 'out') then raise exception 'TRIP_CLOSED'; end if;
  if jsonb_typeof(p_lines) <> 'array' or exists (
       select 1 from jsonb_array_elements(p_lines) e left join public.variant x on x.id = (e ->> 'variant_id')::uuid
       where x.id is null or (e ->> 'qty') !~ '^\d{1,4}(\.\d{1,6})?$')
     or (select count(*) from jsonb_array_elements(p_lines)) <> (select count(distinct e ->> 'variant_id') from jsonb_array_elements(p_lines) e)
  then raise exception 'INVALID_INPUT'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) e join public.variant vv on vv.id = (e ->> 'variant_id')::uuid join public.pack k on k.id = vv.pack_id
             where abs(((e ->> 'qty')::numeric) * k.units_per_case - round(((e ->> 'qty')::numeric) * k.units_per_case)) > 0.01) then raise exception 'INVALID_INPUT'; end if;

  for r in
    select coalesce(t.variant_id, (e ->> 'variant_id')::uuid) vid, coalesce((e ->> 'qty')::numeric, 0) want,
           coalesce(t.loaded, 0) loaded, coalesce(t.billed, 0) billed, coalesce(t.delivered, 0) delivered, coalesce(t.returned, 0) returned
      from public._trip_left(p_plan) t
      full join jsonb_array_elements(p_lines) e on (e ->> 'variant_id')::uuid = t.variant_id
  loop
    w := r.want;
    if w = r.loaded then continue; end if;
    s := r.billed + r.delivered + r.returned;
    if w < s then raise exception 'BELOW_SOLD'; end if;
    if w > r.loaded and (w - r.loaded) > coalesce((select on_hand from public.stock where variant_id = r.vid), 0) - public._carry_qty(r.vid, v.vehicle_id)
    then raise exception 'NOT_ENOUGH_STOCK'; end if;

    select coalesce(sum(ol.qty_ordered), 0)::int into o
      from public.orders od join public.order_line ol on ol.order_id = od.id
     where od.route_day_plan_id = p_plan and od.status in ('locked', 'delivered', 'partially_delivered') and ol.variant_id = r.vid;
    if exists (select 1 from public.load_line where route_day_plan_id = p_plan and variant_id = r.vid) then
      if w = 0 then
        delete from public.load_line where route_day_plan_id = p_plan and variant_id = r.vid;
      else
        update public.load_line set qty_ordered_total = least(floor(w)::int, o), qty_spare = w - least(floor(w)::int, o)
         where route_day_plan_id = p_plan and variant_id = r.vid;
      end if;
    else
      insert into public.load_line (route_day_plan_id, variant_id, qty_ordered_total, qty_spare) values (p_plan, r.vid, least(floor(w)::int, o), w - least(floor(w)::int, o));
    end if;
    insert into public.stock_move (variant_id, qty, kind, route_day_plan_id, reason)
    values (r.vid, -(w - r.loaded), (case when w > r.loaded then 'load_out' else 'load_undo' end)::public.stock_move_kind, p_plan, 'Load changed after loading');
    if w > r.loaded then v_add := v_add + (w - r.loaded); else v_rem := v_rem + (r.loaded - w); end if;
  end loop;

  insert into public.audit_log (actor, table_name, row_id, action, after)
  values (auth.uid(), 'route_day_plan', p_plan, 'trip_load_change', jsonb_build_object('added', v_add, 'removed', v_rem));
  return jsonb_build_object('plan_id', p_plan, 'added', v_add, 'removed', v_rem);
end $_$;

-- undo loading: the case count in the message keeps its pieces
create or replace function public.trip_undo_load(p_plan uuid) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v public.route_day_plan; v_cases numeric;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into v from public.route_day_plan where id = p_plan for update;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  if v.status <> 'loaded' or v.unloaded_at is not null
     or exists (select 1 from public.cash_sale where route_day_plan_id = p_plan and voided_at is null)
     or exists (select 1 from public.invoice where route_day_plan_id = p_plan)
     or exists (select 1 from public.load_line where route_day_plan_id = p_plan and qty_returned > 0)
  then raise exception 'TRIP_STARTED'; end if;
  select coalesce(sum(qty_ordered_total + qty_spare), 0) into v_cases from public.load_line where route_day_plan_id = p_plan;
  update public.route_day_plan set status = 'planning' where id = p_plan;
  delete from public.load_line where route_day_plan_id = p_plan;
  insert into public.vehicle_carry (vehicle_id, variant_id, qty, from_plan)
  select v.vehicle_id, (e ->> 'variant_id')::uuid, (e ->> 'qty')::int, (e ->> 'from_plan')::uuid from jsonb_array_elements(coalesce(v.carry_in, '[]')) e
   where (e ->> 'qty')::int > 0 and v.vehicle_id is not null
  on conflict (vehicle_id, variant_id) do update set qty = excluded.qty, from_plan = excluded.from_plan, updated_at = now();
  update public.route_day_plan set carry_in = null where id = p_plan;
  update public.orders set status = 'placed', updated_at = now() where route_day_plan_id = p_plan and status = 'locked';
  insert into public.audit_log (actor, table_name, row_id, action, after) values (auth.uid(), 'route_day_plan', p_plan::text, 'trip_undo_load', jsonb_build_object('cases', v_cases));
  return jsonb_build_object('cases', v_cases);
end $$;

-- driver takes another truck's order from the spare cases: spare can have pieces now (no rounding)
create or replace function public.driver_pull_order(p_order_id uuid, p_plan_id uuid) returns void
language plpgsql security definer set search_path to '' as $$
declare v_order public.orders; v_from public.route_day_plan; v_to public.route_day_plan; l record; v_spare numeric;
begin
  select * into v_to from public.route_day_plan where id = p_plan_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not (public.is_staff() or p_plan_id in (select public.driver_plan_ids())) then raise exception 'FORBIDDEN'; end if;
  if v_to.status not in ('loaded', 'out') then raise exception 'PLAN_NOT_OUT'; end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_order.route_day_plan_id = p_plan_id then return; end if;
  if v_order.status not in ('placed', 'locked') then raise exception 'ORDER_LOCKED'; end if;
  if exists (select 1 from public.orders where shop_id = v_order.shop_id and route_day_plan_id = p_plan_id and status in ('placed', 'locked')) then raise exception 'ORDER_EXISTS'; end if;
  select * into v_from from public.route_day_plan where id = v_order.route_day_plan_id for update;
  if v_order.status = 'placed' then
    if v_from.status <> 'planning' then raise exception 'ORDER_LOCKED'; end if;
    for l in select variant_id, qty_ordered from public.order_line where order_id = p_order_id loop
      select qty_spare into v_spare from public.load_line where route_day_plan_id = p_plan_id and variant_id = l.variant_id for update;
      if coalesce(v_spare, 0) < l.qty_ordered then raise exception 'NOT_ON_TRUCK'; end if;
      update public.load_line set qty_spare = qty_spare - l.qty_ordered, qty_ordered_total = qty_ordered_total + l.qty_ordered
       where route_day_plan_id = p_plan_id and variant_id = l.variant_id;
    end loop;
  else
    if v_from.vehicle_id is distinct from v_to.vehicle_id or v_from.status not in ('loaded', 'out') then raise exception 'ORDER_LOCKED'; end if;
    for l in select variant_id, qty_ordered from public.order_line where order_id = p_order_id loop
      update public.load_line set qty_ordered_total = greatest(qty_ordered_total - l.qty_ordered, 0)
       where route_day_plan_id = v_from.id and variant_id = l.variant_id;
      insert into public.load_line (route_day_plan_id, variant_id, qty_ordered_total) values (p_plan_id, l.variant_id, l.qty_ordered)
      on conflict (route_day_plan_id, variant_id) do update set qty_ordered_total = public.load_line.qty_ordered_total + excluded.qty_ordered_total;
    end loop;
  end if;
  update public.orders set route_day_plan_id = p_plan_id, status = 'locked', updated_at = now() where id = p_order_id;
end $$;
