-- Scan parchis (owner, 22 Dec 2026): the vehicle of a scan is one of the app's real vehicles (Vehicle 1, Vehicle 2, Sanjay d ...), not a fixed 1/2/3 list.
alter table public.scan_batch drop constraint if exists scan_batch_vehicle_check;
do $do$ declare d text; begin
  d := pg_get_functiondef('public.scan_save(date,text,text,integer,jsonb,jsonb,text)'::regprocedure);
  d := replace(d, $q$p_vehicle not in ('Vehicle 1', 'Vehicle 2', 'Vehicle 3')$q$, $q$not exists (select 1 from public.vehicle v where v.name = p_vehicle)$q$);
  if d not like '%from public.vehicle v where v.name = p_vehicle%' then raise exception 'replace failed'; end if;
  execute d;
end $do$;
