-- Loading board (owner, 25 Dec 2026: "91 is not showing any entry or parchi, in History I can see"):
-- "Start another trip" had made an empty second trip for 23 Dec, and the card showed that empty one, hiding the real closed trip (15 bills).
-- The card now also carries the vehicle's EARLIER trip of the same day (closed or running, with its bills and sales) so it can show a "View" link.
do $do$ declare d text; begin
  d := pg_get_functiondef('public.trip_board(date)'::regprocedure);
  d := replace(d, $q$      'sales_paise', coalesce($q$, $q$      'earlier', (select jsonb_build_object('plan_id', q.id, 'status', q.status,
          'bills', (select count(*) from public.cash_sale c2 where c2.route_day_plan_id = q.id and c2.voided_at is null),
          'sales_paise', coalesce((select sum(c2.total_paise) from public.cash_sale c2 where c2.route_day_plan_id = q.id and c2.voided_at is null), 0))
        from public.route_day_plan q where q.vehicle_id = v.id and q.date = p_date and q.id is distinct from p.id and q.status <> 'planning'
        order by q.created_at desc limit 1),
      'sales_paise', coalesce($q$);
  if d not like '%''earlier'', (select jsonb_build_object%' then raise exception 'trip_board patch failed'; end if;
  execute d;
end $do$;
