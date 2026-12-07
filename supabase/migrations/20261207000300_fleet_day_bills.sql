-- Fleet day report (owner review, 7 Dec 2026): list the loading trip's bills by shop, so a bill to a shop with no map location
-- (Vehicle 1's 100 cases went on one bill to a Direct sales customer) is visible instead of every stop reading "no bill".
-- Patches the live fleet_day body (20261207000200_fleet_trips.sql) in place; stops if the anchor text is not found.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.fleet_day(date)'::regprocedure);
  if position('''bill_list''' in d) > 0 then return; end if;
  if position($x$'bill_shops', coalesce($x$ in d) = 0 then raise exception 'fleet_day anchor missing'; end if;
  d := replace(d, $x$'bill_shops', coalesce($x$,
    $x$'bill_list', coalesce((select jsonb_agg(jsonb_build_object('shop', sh.name, 'total_paise', c.total_paise, 'located', sh.lat is not null, 'at', c.created_at) order by c.created_at)
                    from public.cash_sale c join public.shop sh on sh.id = c.shop_id where c.route_day_plan_id = p.id and c.voided_at is null), '[]'::jsonb),
          'bill_shops', coalesce($x$);
  execute d;
end $$;
