-- GST bills carry the vehicle number (owner, 25 Dec 2026: "need vehicle number in the GST bill").
-- 1. gst_invoice_make takes an optional p_vehicle (typed on the GST bill box); empty = the trip's vehicle registration, as before.
-- 2. gst_invoices (the list, print and WhatsApp) shows the vehicle's CURRENT registration when a bill was made before it was filled in.
-- 3. The vehicle "Cg07Dj1096" gets its registration (the GPS fleet lists it as CG07DJ1096) and the 2 bills made before get their numbers.
update public.vehicle set reg_no = 'CG07DJ1096' where name = 'Cg07Dj1096' and reg_no is null;
update public.gst_invoice g set vehicle_no = v.reg
  from (values ('KD/26-27/0002', 'CG07DJ1091'), ('KD/26-27/0003', 'CG07DJ1096')) v(num, reg)
 where g.number = v.num and g.status = 'issued' and g.vehicle_no is null;

do $do$ declare d text; begin
  d := pg_get_functiondef('public.gst_invoice_make(uuid,text,text,text,boolean)'::regprocedure);
  d := replace(d, 'p_auto boolean DEFAULT false)', 'p_auto boolean DEFAULT false, p_vehicle text DEFAULT NULL::text)');
  d := replace(d, $q$where r.id = s.route_day_plan_id;$q$, $q$where r.id = s.route_day_plan_id;
  if p_vehicle is not null and length(trim(p_vehicle)) > 20 then raise exception 'INVALID_INPUT'; end if;
  v_veh := coalesce(nullif(upper(regexp_replace(trim(coalesce(p_vehicle, '')), '\s+', ' ', 'g')), ''), v_veh);$q$);
  if d not like '%p_vehicle text DEFAULT%' or d not like '%v_veh := coalesce(nullif(upper(%' then raise exception 'gst_invoice_make patch failed'; end if;
  execute d;
end $do$;
drop function if exists public.gst_invoice_make(uuid, text, text, text, boolean);
revoke all on function public.gst_invoice_make(uuid, text, text, text, boolean, text) from public, anon;
grant execute on function public.gst_invoice_make(uuid, text, text, text, boolean, text) to authenticated, service_role;

create or replace function public.gst_invoices(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(to_jsonb(g) || jsonb_build_object('vehicle_no', coalesce(nullif(g.vehicle_no, ''),
      (select nullif(veh.reg_no, '') from public.cash_sale c join public.route_day_plan r on r.id = c.route_day_plan_id join public.vehicle veh on veh.id = r.vehicle_id where c.id = g.cash_sale_id)))
      order by g.issued_on desc, g.number desc) from public.gst_invoice g
    where g.issued_on between p_from and p_to), '[]'::jsonb);
end $$;
