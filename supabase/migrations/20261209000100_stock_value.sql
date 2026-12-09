-- Stock value for the Sales report (owner, 9 Dec 2026): "how much worth of items we have ordered till now, how much is sold
-- and how much is left in the godown". All time, in rupees at buying price, per item and in total:
--   bought    = purchase bills received (purchase_line qty x cost)
--   adjusted  = stock count corrections (stock_move kind 'adjust' not tied to a purchase), at today's average cost
--   sold      = counter + truck bills (cash_sale_line, not voided) + route invoices (delivery_line), at the buy price of the bill line
--               (route invoices at today's average cost); also at selling price, less bill discounts
--   on_trucks = loading trips not closed yet: loaded - sold - returned (_trip_left), at average cost
--   left      = godown stock now (stock.on_hand x avg_cost)
--   gap       = bought + adjusted - sold - on_trucks - left. Not explained by any bill or return: breakage, a missing parchi,
--               or a purchase changed without a stock entry. In rupees it also carries buy-price changes between purchases.
create or replace function public.stock_value() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare v jsonb;
begin
  if not (public.is_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  with
  bought as (select variant_id, sum(qty) q, sum(qty * cost_paise) rs from public.purchase_line group by 1),
  -- an adjust tied to a purchase is a purchase bill being corrected: purchase_line already holds the corrected qty
  adj as (select variant_id, sum(qty) q from public.stock_move where kind = 'adjust' and purchase_id is null group by 1),
  sold as (
    select variant_id, sum(q) q, sum(cost) cost, sum(sell) sell from (
      select l.variant_id, l.qty q, l.qty * coalesce(l.buy_paise, 0) cost, l.qty * l.price_paise sell
        from public.cash_sale_line l join public.cash_sale c on c.id = l.cash_sale_id where c.voided_at is null
      union all
      select d.variant_id, d.qty_delivered, d.qty_delivered * coalesce(s.avg_cost_paise, 0), d.qty_delivered * d.unit_price_paise
        from public.delivery_line d join public.invoice i on i.id = d.invoice_id left join public.stock s on s.variant_id = d.variant_id
       where coalesce(i.status, '') <> 'void' and d.qty_delivered > 0) z group by 1),
  open_trips as (select p.id, p.date, veh.name vehicle, r.name route from public.route_day_plan p
                   left join public.vehicle veh on veh.id = p.vehicle_id left join public.route r on r.id = p.route_id
                  where p.status in ('loaded', 'out')),
  trucks as (select t.variant_id, sum(t.left_qty) q from open_trips o cross join lateral public._trip_left(o.id) t group by 1),
  ids as (select variant_id from bought union select variant_id from sold union select variant_id from trucks
          union select variant_id from public.stock where on_hand <> 0 union select variant_id from adj),
  x as (
    select i.variant_id,
           case when va.flavour_en = p.name_en then p.name_en else va.flavour_en || ' ' || p.name_en end item, coalesce(br.name, '') brand,
           coalesce(s.avg_cost_paise, 0) avg_cost,
           coalesce(b.q, 0) bought_cases, coalesce(b.rs, 0) bought_paise,
           coalesce(a.q, 0) adjusted_cases, coalesce(a.q, 0) * coalesce(s.avg_cost_paise, 0) adjusted_paise,
           coalesce(so.q, 0) sold_cases, coalesce(so.cost, 0) sold_cost_paise, coalesce(so.sell, 0) sold_sell_paise,
           coalesce(t.q, 0) truck_cases, coalesce(t.q, 0) * coalesce(s.avg_cost_paise, 0) truck_paise,
           coalesce(s.on_hand, 0) left_cases, coalesce(s.on_hand, 0) * coalesce(s.avg_cost_paise, 0) left_paise
      from ids i join public.variant va on va.id = i.variant_id join public.pack p on p.id = va.pack_id left join public.brand br on br.id = p.brand_id
      left join bought b on b.variant_id = i.variant_id left join adj a on a.variant_id = i.variant_id left join sold so on so.variant_id = i.variant_id
      left join trucks t on t.variant_id = i.variant_id left join public.stock s on s.variant_id = i.variant_id),
  y as (select x.*, bought_cases + adjusted_cases - sold_cases - truck_cases - left_cases gap_cases,
               bought_paise + adjusted_paise - sold_cost_paise - truck_paise - left_paise gap_paise from x)
  select jsonb_build_object(
    'first_purchase', (select min(purchase_date) from public.purchase),
    'last_purchase', (select max(purchase_date) from public.purchase),
    'purchases', (select count(*) from public.purchase),
    'discount_paise', (select coalesce(sum(discount_paise), 0) from public.cash_sale where voided_at is null),
    'totals', (select jsonb_build_object(
        'bought_cases', round(sum(bought_cases), 2), 'bought_paise', round(sum(bought_paise)),
        'adjusted_cases', round(sum(adjusted_cases), 2), 'adjusted_paise', round(sum(adjusted_paise)),
        'sold_cases', round(sum(sold_cases), 2), 'sold_cost_paise', round(sum(sold_cost_paise)), 'sold_sell_paise', round(sum(sold_sell_paise)),
        'truck_cases', round(sum(truck_cases), 2), 'truck_paise', round(sum(truck_paise)),
        'left_cases', round(sum(left_cases), 2), 'left_paise', round(sum(left_paise)),
        'gap_cases', round(sum(gap_cases), 2), 'gap_paise', round(sum(gap_paise))) from y),
    'open_trips', coalesce((select jsonb_agg(jsonb_build_object('date', o.date, 'vehicle', o.vehicle, 'route', o.route,
        'cases', (select round(coalesce(sum(t.left_qty), 0), 2) from public._trip_left(o.id) t),
        'paise', (select round(coalesce(sum(t.left_qty * coalesce(s.avg_cost_paise, 0)), 0)) from public._trip_left(o.id) t left join public.stock s on s.variant_id = t.variant_id))
        order by o.date, o.vehicle) from open_trips o), '[]'::jsonb),
    'by_item', coalesce((select jsonb_agg(jsonb_build_object('item', item, 'brand', brand,
        'bought_cases', round(bought_cases, 2), 'bought_paise', round(bought_paise), 'sold_cases', round(sold_cases, 2), 'sold_cost_paise', round(sold_cost_paise),
        'sold_sell_paise', round(sold_sell_paise), 'truck_cases', round(truck_cases, 2), 'left_cases', round(left_cases, 2), 'left_paise', round(left_paise),
        'adjusted_cases', round(adjusted_cases, 2), 'gap_cases', round(gap_cases, 2), 'gap_paise', round(gap_paise)) order by bought_paise desc, item) from y), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.stock_value() from public, anon;
grant execute on function public.stock_value() to authenticated, service_role;
