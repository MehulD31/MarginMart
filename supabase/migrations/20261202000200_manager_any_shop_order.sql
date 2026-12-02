-- Take an order for ANY shop (owner, 2 Dec 2026): the manager too, not only shops whose truck already goes that day.
-- "Take an order" now opens the same screen for admin and manager, and that screen may add a delivery day for the shop's
-- route. So add_delivery_day is allowed for staff (admin + manager). Body unchanged from 20261029160000_trip_per_vehicle.sql.
create or replace function public.add_delivery_day(p_route_id uuid, p_date date, p_vehicle_id uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_date is null or p_date < (now() at time zone 'Asia/Kolkata')::date or p_date > (now() at time zone 'Asia/Kolkata')::date + 14 then raise exception 'INVALID_INPUT'; end if;
  if not exists (select 1 from public.route where id = p_route_id and active) then raise exception 'NOT_FOUND'; end if;
  if p_vehicle_id is null then
    select id into v_id from public.route_day_plan where route_id = p_route_id and date = p_date
     order by (status = 'planning') desc, (vehicle_id is null) desc, created_at limit 1;
    if v_id is null then
      insert into public.route_day_plan (route_id, date) values (p_route_id, p_date) returning id into v_id;
    end if;
    return v_id;
  end if;
  if not exists (select 1 from public.vehicle where id = p_vehicle_id and active) then raise exception 'VEHICLE_REQUIRED'; end if;
  select id into v_id from public.route_day_plan where route_id = p_route_id and date = p_date and vehicle_id = p_vehicle_id;
  if v_id is not null then return v_id; end if;
  update public.route_day_plan set vehicle_id = p_vehicle_id
   where id = (select id from public.route_day_plan where route_id = p_route_id and date = p_date and vehicle_id is null and status = 'planning' limit 1)
  returning id into v_id;
  if v_id is null then
    insert into public.route_day_plan (route_id, date, vehicle_id) values (p_route_id, p_date, p_vehicle_id) returning id into v_id;
  end if;
  return v_id;
end $$;
