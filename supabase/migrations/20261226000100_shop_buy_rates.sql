-- Route Call Sheet: the rate each shop pays per product (owner, 26 Dec 2026: "I want to know the rate at which they buy a product, so that next
-- time calling I don't quote a lower rate"). One JSON value { shop_id: [ {v, n, u, r, q, at, lo, hi, c} ... ] } for the shops on the sheet:
--   v variant, n label, u pieces per case, r LAST rate paid (paise per case), q qty of that last buy (cases), at its day, lo / hi lowest / highest
--   rate paid in the window, c how many buys. Newest product first, at most 12 per shop. Bills (counter + truck) and delivered invoices count;
--   a bill-level discount is not part of a line rate. A single JSON value, so the database's 1000-rows-per-request limit can never cut it.
create or replace function public.shop_buy_rates(p_days integer default 180)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_days is null or p_days < 1 or p_days > 730 then raise exception 'INVALID_INPUT'; end if;
  return coalesce((
    with l as (
      select c.shop_id, cl.variant_id, cl.price_paise::bigint rate, cl.qty::numeric qty, c.created_at at
        from public.cash_sale_line cl join public.cash_sale c on c.id = cl.cash_sale_id
       where c.voided_at is null and c.shop_id in (select shop_id from public.route_sheet_shop where shop_id is not null)
         and c.created_at >= now() - make_interval(days => p_days) and cl.price_paise > 0 and cl.qty > 0
      union all
      select i.shop_id, dl.variant_id, dl.unit_price_paise::bigint, dl.qty_delivered::numeric, i.created_at
        from public.delivery_line dl join public.invoice i on i.id = dl.invoice_id
       where coalesce(i.status, '') <> 'void' and i.shop_id in (select shop_id from public.route_sheet_shop where shop_id is not null)
         and i.created_at >= now() - make_interval(days => p_days) and dl.unit_price_paise > 0 and dl.qty_delivered > 0
    ), ranked as (
      select l.*, row_number() over (partition by shop_id, variant_id order by at desc) rn from l
    ), agg as (
      select shop_id, variant_id, min(rate) lo, max(rate) hi, count(*) c from l group by 1, 2
    ), per as (
      select r.shop_id, r.at,
             jsonb_build_object('v', r.variant_id, 'n', public._item_label(r.variant_id), 'u', pk.units_per_case, 'r', r.rate, 'q', r.qty,
                                'at', (r.at at time zone 'Asia/Kolkata')::date, 'lo', a.lo, 'hi', a.hi, 'c', a.c) j,
             row_number() over (partition by r.shop_id order by r.at desc, a.c desc) k
        from ranked r join agg a on a.shop_id = r.shop_id and a.variant_id = r.variant_id
        join public.variant v on v.id = r.variant_id join public.pack pk on pk.id = v.pack_id
       where r.rn = 1
    )
    select jsonb_object_agg(shop_id, arr) from (select shop_id, jsonb_agg(j order by at desc) arr from per where k <= 12 group by shop_id) x
  ), '{}'::jsonb);
end $$;
revoke all on function public.shop_buy_rates(integer) from public, anon;
grant execute on function public.shop_buy_rates(integer) to authenticated, service_role;
