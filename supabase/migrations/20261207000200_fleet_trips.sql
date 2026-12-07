-- Fleet day report (owner, 7 Dec 2026: "Vehicle 1 did its first trip today, get all the details an admin would like to know").
-- Euler Shepherd already cuts each day into trips (ignition on -> off) with start/end time, address, km, battery and a GPS point a
-- minute, plus idle/halt/overspeed minutes. scripts/fleet/poll.mjs copies them here; fleet_day() joins them with the truck's
-- loading trip (cases, bills, sales) so the page can show km, time driving and stopped, battery used, stops at shops, ₹ per km.

-- live readings Euler gives on every poll that we did not keep yet
alter table public.fleet_vehicle add column if not exists batt_temp numeric;
alter table public.fleet_vehicle add column if not exists motor_temp numeric;
alter table public.fleet_vehicle add column if not exists ttfc_min numeric;        -- minutes to full charge (when charging)
alter table public.fleet_vehicle add column if not exists route_status text;       -- Euler's "En Route" / "Parked" ...
alter table public.fleet_vehicle add column if not exists live_km numeric;         -- km of the trip running now

create table if not exists public.fleet_trip (
  trip_id text primary key,                 -- Euler's trip id
  imei text not null,
  day date not null,                        -- IST date of the start
  start_at timestamptz not null,
  end_at timestamptz,
  ended boolean not null default true,
  start_lat double precision, start_lng double precision, start_addr text,
  end_lat double precision, end_lng double precision, end_addr text,
  km numeric, soc_start numeric, soc_end numeric, odo_start numeric, odo_end numeric,
  idle_min numeric, halt_min numeric, overspeed_min numeric,
  waypoints jsonb,                          -- [[iso time, lat, lng, overspeed?], ...] one a minute
  analytics_at timestamptz,                 -- when idle/halt/overspeed + waypoints were read (once, after the trip ended)
  updated_at timestamptz not null default now()
);
create index if not exists fleet_trip_imei_day on public.fleet_trip (imei, day);
alter table public.fleet_trip enable row level security;
drop policy if exists fleet_trip_staff_read on public.fleet_trip;
create policy fleet_trip_staff_read on public.fleet_trip for select to authenticated using (public.is_staff());
grant select on public.fleet_trip to authenticated;

-- where the godown is, so a stop there reads "Godown" (from the trip ends at Plot 10/C-1, Heavy Industrial Area, Hathkhoj)
alter table public.settings add column if not exists godown_lat double precision;
alter table public.settings add column if not exists godown_lng double precision;
update public.settings set godown_lat = 21.23235, godown_lng = 81.40525 where godown_lat is null;

-- One day for every tracked truck: live reading, Euler trips (with route points), the loading trip on that date, 7-day km.
create or replace function public.fleet_day(p_day date default null) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare v_day date := coalesce(p_day, (now() at time zone 'Asia/Kolkata')::date);
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  return jsonb_build_object('day', v_day,
    'godown', (select jsonb_build_object('lat', godown_lat, 'lng', godown_lng) from public.settings limit 1),
    'vehicles', coalesce((select jsonb_agg(jsonb_build_object(
      'imei', f.imei, 'reg_no', f.reg_no, 'model', f.model, 'vehicle_id', f.vehicle_id, 'vehicle', v.name, 'capacity', v.capacity_cases,
      'lat', f.lat, 'lng', f.lng, 'speed', f.speed, 'soc', f.soc, 'range_km', f.range_km, 'km_today', f.km_today, 'odo', f.odo,
      'state', f.state, 'online', f.online, 'seen_at', f.seen_at, 'updated_at', f.updated_at,
      'batt_temp', f.batt_temp, 'motor_temp', f.motor_temp, 'ttfc_min', f.ttfc_min, 'route_status', f.route_status, 'live_km', f.live_km,
      'route', coalesce((select jsonb_agg(jsonb_build_array(p.lat, p.lng, p.at, p.speed) order by p.at) from public.fleet_point p
                          where p.imei = f.imei and (p.at at time zone 'Asia/Kolkata')::date = v_day), '[]'::jsonb),
      'trips', coalesce((select jsonb_agg(jsonb_build_object(
          'id', t.trip_id, 'start_at', t.start_at, 'end_at', t.end_at, 'ended', t.ended,
          'start', jsonb_build_object('lat', t.start_lat, 'lng', t.start_lng, 'addr', t.start_addr),
          'end', jsonb_build_object('lat', t.end_lat, 'lng', t.end_lng, 'addr', t.end_addr),
          'km', t.km, 'soc_start', t.soc_start, 'soc_end', t.soc_end, 'idle_min', t.idle_min, 'halt_min', t.halt_min,
          'overspeed_min', t.overspeed_min, 'waypoints', coalesce(t.waypoints, '[]'::jsonb)) order by t.start_at)
        from public.fleet_trip t where t.imei = f.imei and t.day = v_day), '[]'::jsonb),
      'plan', (select jsonb_build_object('id', p.id, 'route', r.name, 'status', p.status, 'driver', d.name,
          'loaded', coalesce((select sum(loaded) from public._trip_left(p.id)), 0),
          'sold', coalesce((select sum(delivered + billed) from public._trip_left(p.id)), 0),
          'returned', coalesce((select sum(returned) from public._trip_left(p.id)), 0),
          'bills', (select count(*) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null)
                 + (select count(*) from public.invoice i where i.route_day_plan_id = p.id),
          'sales_paise', coalesce((select sum(c.total_paise) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null), 0)
                       + coalesce((select sum(i.total_paise) from public.invoice i where i.route_day_plan_id = p.id and coalesce(i.status, '') <> 'void'), 0),
          'bill_shops', coalesce((select jsonb_agg(distinct c.shop_id) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null), '[]'::jsonb))
        from public.route_day_plan p join public.route r on r.id = p.route_id left join public.profiles d on d.user_id = p.driver_id
        where p.vehicle_id = f.vehicle_id and p.date = v_day and p.status <> 'planning' order by p.created_at limit 1),
      'week', coalesce((select jsonb_agg(jsonb_build_object('day', w.d, 'km', w.km, 'trips', w.n) order by w.d) from (
          select gs::date d, coalesce(sum(t.km), 0) km, count(t.trip_id) n
            from generate_series(v_day - 6, v_day, interval '1 day') gs
            left join public.fleet_trip t on t.imei = f.imei and t.day = gs::date group by gs) w), '[]'::jsonb))
      order by coalesce(v.name, f.reg_no)) from public.fleet_vehicle f left join public.vehicle v on v.id = f.vehicle_id), '[]'::jsonb));
end $$;
revoke all on function public.fleet_day(date) from public, anon;
grant execute on function public.fleet_day(date) to authenticated, service_role;
