-- "Shops not buying" page + field visits (owner, 29 Dec 2026): a salesman (Happy, manager login) walks the city to the shops that have
-- never ordered or stopped ordering; admin and manager see the same lists plus who visited what and what it turned into.
--   shop.added_by          who added a shop (new shops from Take order show "added by")
--   shop_visit             one row per visit result (order / later / not interested / other dealer / closed / owner not there / other)
--   shop_visit_add()       idempotent by action id; fills the shop's GPS point when it has none
--   shops_not_buying()     one JSON array for every active shop (last buy, usual month, last 30 days, top items, last visit), so the
--                          1000-rows-per-request limit can never cut the list
--   field_stats(from, to)  visits, shops added and orders per person, and how many visited shops bought after the visit

alter table public.shop add column if not exists added_by uuid default auth.uid();

create table if not exists public.shop_visit (
  id uuid primary key default gen_random_uuid(),
  action_id uuid unique,
  shop_id uuid not null references public.shop(id) on delete cascade,
  by_user uuid not null default auth.uid(),
  at timestamptz not null default now(),
  result text not null check (result in ('order', 'later', 'not_interested', 'other_dealer', 'closed', 'no_owner', 'other')),
  note text check (note is null or char_length(note) <= 300),
  lat double precision,
  lng double precision
);
create index if not exists shop_visit_shop_at on public.shop_visit (shop_id, at desc);
create index if not exists shop_visit_at on public.shop_visit (at);
alter table public.shop_visit enable row level security;
drop policy if exists shop_visit_staff_read on public.shop_visit;
create policy shop_visit_staff_read on public.shop_visit for select to authenticated using (public.is_staff());
revoke insert, update, delete on public.shop_visit from anon, authenticated;
grant select on public.shop_visit to authenticated;

create or replace function public.shop_visit_add(p_action_id uuid, p_shop_id uuid, p_result text, p_note text default null,
  p_lat double precision default null, p_lng double precision default null)
returns uuid language plpgsql security definer set search_path to '' as $$
declare v_id uuid;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_action_id is null or p_shop_id is null then raise exception 'INVALID_INPUT'; end if;
  select id into v_id from public.shop_visit where action_id = p_action_id;
  if v_id is not null then return v_id; end if;
  insert into public.shop_visit (action_id, shop_id, by_user, result, note, lat, lng)
  values (p_action_id, p_shop_id, auth.uid(), p_result, nullif(btrim(coalesce(p_note, '')), ''), p_lat, p_lng)
  returning id into v_id;
  if p_lat is not null and p_lng is not null then
    update public.shop set lat = p_lat, lng = p_lng where id = p_shop_id and lat is null;
  end if;
  return v_id;
end $$;
revoke all on function public.shop_visit_add(uuid, uuid, text, text, double precision, double precision) from public, anon;
grant execute on function public.shop_visit_add(uuid, uuid, text, text, double precision, double precision) to authenticated, service_role;

create or replace function public.shops_not_buying()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_staff() and coalesce(auth.role(), '') <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  return coalesce((
    with buys as (
      select shop_id, created_at at, total_paise::bigint v from public.cash_sale where voided_at is null and shop_id is not null
      union all
      select shop_id, created_at, total_paise::bigint from public.invoice where coalesce(status::text, '') <> 'void' and shop_id is not null
    ), ords as (
      select shop_id, max(created_at) at from public.orders where status::text <> 'cancelled' group by 1
    ), b as (
      select shop_id, min(at) first_at, max(at) last_at, count(*) n,
             sum(v) filter (where at >= now() - interval '30 days') v30,
             sum(v) filter (where at >= now() - interval '120 days' and at < now() - interval '30 days') v_prev90
        from buys group by 1
    ), items as (
      select shop_id, jsonb_agg(n order by q desc) top from (
        select c.shop_id, public._item_label(cl.variant_id) n, sum(cl.qty) q,
               row_number() over (partition by c.shop_id order by sum(cl.qty) desc) k
          from public.cash_sale_line cl join public.cash_sale c on c.id = cl.cash_sale_id
         where c.voided_at is null and c.shop_id is not null and c.created_at >= now() - interval '180 days'
         group by 1, 2) t where k <= 3 group by 1
    ), lv as (
      select distinct on (sv.shop_id) sv.shop_id, sv.at, sv.result, sv.note, p.name by_name
        from public.shop_visit sv left join public.profiles p on p.user_id = sv.by_user order by sv.shop_id, sv.at desc
    ), vc as (select shop_id, count(*) c from public.shop_visit group by 1)
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'owner', s.owner_name, 'phone', s.phone, 'area', s.locality, 'route', r.name,
      'lat', s.lat, 'lng', s.lng, 'created', (s.created_at at time zone 'Asia/Kolkata')::date, 'added_by', ap.name,
      'first', (b.first_at at time zone 'Asia/Kolkata')::date,
      'last', (greatest(b.last_at, o.at) at time zone 'Asia/Kolkata')::date,
      'n', coalesce(b.n, 0), 'v30', coalesce(b.v30, 0), 'usual', coalesce(round(b.v_prev90 / 3.0), 0)::bigint,
      'top', coalesce(i.top, '[]'::jsonb),
      'visit', case when lv.shop_id is null then null else jsonb_build_object('at', lv.at, 'result', lv.result, 'note', lv.note, 'by', lv.by_name) end,
      'visits', coalesce(vc.c, 0)
    ) order by s.name)
      from public.shop s
      left join public.route r on r.id = s.route_id
      left join public.profiles ap on ap.user_id = s.added_by
      left join b on b.shop_id = s.id
      left join ords o on o.shop_id = s.id
      left join items i on i.shop_id = s.id
      left join lv on lv.shop_id = s.id
      left join vc on vc.shop_id = s.id
     where s.active
  ), '[]'::jsonb);
end $$;
revoke all on function public.shops_not_buying() from public, anon;
grant execute on function public.shops_not_buying() to authenticated, service_role;

-- p_from / p_to are IST days.
create or replace function public.field_stats(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_a timestamptz; v_b timestamptz;
begin
  if not public.is_staff() and coalesce(auth.role(), '') <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_INPUT'; end if;
  v_a := (p_from::timestamp at time zone 'Asia/Kolkata'); v_b := ((p_to + 1)::timestamp at time zone 'Asia/Kolkata');
  return (
    with v as (select * from public.shop_visit where at >= v_a and at < v_b),
    conv as (  -- a visited shop that bought (bill, invoice or order) after the visit, by the end of the window
      select v.shop_id, min(v.at) at from v group by 1
    ), bought as (
      select c.shop_id, coalesce((select sum(cs.total_paise) from public.cash_sale cs where cs.shop_id = c.shop_id and cs.voided_at is null and cs.created_at >= c.at and cs.created_at < v_b), 0)
             + coalesce((select sum(iv.total_paise) from public.invoice iv where iv.shop_id = c.shop_id and iv.created_at >= c.at and iv.created_at < v_b), 0) val,
             exists (select 1 from public.orders o where o.shop_id = c.shop_id and o.status::text <> 'cancelled' and o.created_at >= c.at and o.created_at < v_b) ord
        from conv c
    ), ppl as (
      select by_user u, count(*) visits, count(distinct shop_id) shops, 0::bigint added, 0::bigint orders, 0::bigint order_paise from v group by 1
      union all
      select added_by, 0, 0, count(*), 0, 0 from public.shop where added_by is not null and created_at >= v_a and created_at < v_b group by 1
      union all
      select o.placed_by, 0, 0, 0, count(distinct o.id),
             coalesce(sum(ol.qty_ordered * ol.unit_price_paise), 0)::bigint
        from public.orders o left join public.order_line ol on ol.order_id = o.id
       where o.status::text <> 'cancelled' and o.created_at >= v_a and o.created_at < v_b and o.placed_by is not null group by 1
    ), per as (
      select p.name, sum(visits) visits, sum(shops) shops, sum(added) added, sum(orders) orders, sum(order_paise) order_paise
        from ppl join public.profiles p on p.user_id = ppl.u where p.role in ('admin', 'manager') group by p.name
    )
    select jsonb_build_object(
      'visits', (select count(*) from v),
      'shops_visited', (select count(distinct shop_id) from v),
      'results', coalesce((select jsonb_object_agg(result, c) from (select result, count(*) c from v group by 1) r), '{}'::jsonb),
      'converted', (select count(*) from bought where val > 0 or ord),
      'converted_paise', coalesce((select sum(val) from bought), 0),
      'new_shops', (select count(*) from public.shop where created_at >= v_a and created_at < v_b),
      'people', coalesce((select jsonb_agg(to_jsonb(per) order by visits desc, orders desc) from per where visits + added + orders > 0), '[]'::jsonb))
  );
end $$;
revoke all on function public.field_stats(date, date) from public, anon;
grant execute on function public.field_stats(date, date) to authenticated, service_role;
