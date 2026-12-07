-- Fleet day report fix (owner, 7 Dec 2026): a truck can have more than one loading trip on a day (Vehicle 1 had a 100-case trip
-- and a 55-case trip on 7 Dec). fleet_day showed only the first one. Now 'plan' adds up every loading trip of that truck on that
-- day (cases, bills, sales, bill list) and 'plans' lists each one. 'route_ids' lets the page list the route's shops it missed.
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
      'plans', coalesce((select jsonb_agg(x order by x->>'at') from (
          select jsonb_build_object('id', p.id, 'route', r.name, 'route_id', p.route_id, 'status', p.status, 'at', p.created_at,
            'loaded', coalesce((select sum(loaded) from public._trip_left(p.id)), 0),
            'sold', coalesce((select sum(delivered + billed) from public._trip_left(p.id)), 0),
            'bills', (select count(*) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null)
                   + (select count(*) from public.invoice i where i.route_day_plan_id = p.id),
            'sales_paise', coalesce((select sum(c.total_paise) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null), 0)
                         + coalesce((select sum(i.total_paise) from public.invoice i where i.route_day_plan_id = p.id and coalesce(i.status, '') <> 'void'), 0)) x
            from public.route_day_plan p join public.route r on r.id = p.route_id
           where p.vehicle_id = f.vehicle_id and p.date = v_day and p.status <> 'planning') y), '[]'::jsonb),
      'plan', (select case when count(*) = 0 then null else jsonb_build_object(
          'id', min(p.id::text), 'route', string_agg(distinct r.name, ' + '), 'route_ids', jsonb_agg(distinct p.route_id),
          'status', min(p.status::text), 'driver', max(d.name), 'trips', count(*),
          'loaded', coalesce(sum((select sum(loaded) from public._trip_left(p.id))), 0),
          'sold', coalesce(sum((select sum(delivered + billed) from public._trip_left(p.id))), 0),
          'returned', coalesce(sum((select sum(returned) from public._trip_left(p.id))), 0),
          'bills', sum((select count(*) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null)
                     + (select count(*) from public.invoice i where i.route_day_plan_id = p.id)),
          'sales_paise', coalesce(sum(coalesce((select sum(c.total_paise) from public.cash_sale c where c.route_day_plan_id = p.id and c.voided_at is null), 0)
                       + coalesce((select sum(i.total_paise) from public.invoice i where i.route_day_plan_id = p.id and coalesce(i.status, '') <> 'void'), 0)), 0),
          'bill_list', coalesce((select jsonb_agg(jsonb_build_object('shop', sh.name, 'total_paise', c.total_paise, 'located', sh.lat is not null, 'at', c.created_at) order by c.created_at)
              from public.cash_sale c join public.shop sh on sh.id = c.shop_id join public.route_day_plan p2 on p2.id = c.route_day_plan_id
             where p2.vehicle_id = f.vehicle_id and p2.date = v_day and p2.status <> 'planning' and c.voided_at is null), '[]'::jsonb),
          'bill_shops', coalesce((select jsonb_agg(distinct c.shop_id) from public.cash_sale c join public.route_day_plan p2 on p2.id = c.route_day_plan_id
             where p2.vehicle_id = f.vehicle_id and p2.date = v_day and p2.status <> 'planning' and c.voided_at is null), '[]'::jsonb)) end
        from public.route_day_plan p join public.route r on r.id = p.route_id left join public.profiles d on d.user_id = p.driver_id
        where f.vehicle_id is not null and p.vehicle_id = f.vehicle_id and p.date = v_day and p.status <> 'planning'),
      'week', coalesce((select jsonb_agg(jsonb_build_object('day', w.d, 'km', w.km, 'trips', w.n) order by w.d) from (
          select gs::date d, coalesce(sum(t.km), 0) km, count(t.trip_id) n
            from generate_series(v_day - 6, v_day, interval '1 day') gs
            left join public.fleet_trip t on t.imei = f.imei and t.day = gs::date group by gs) w), '[]'::jsonb))
      order by coalesce(v.name, f.reg_no)) from public.fleet_vehicle f left join public.vehicle v on v.id = f.vehicle_id), '[]'::jsonb));
end $$;
revoke all on function public.fleet_day(date) from public, anon;
grant execute on function public.fleet_day(date) to authenticated, service_role;
