-- One portal code -> one item when reading a bill (owner, 12 Dec 2026). oms_map can hold one code for two items (5550221 is
-- mapped to Sting Classic 180ml by hand and to Sting Red Can 180ml by the price sync), so the 13 Nov bill's 5 cases were read
-- twice and the first oms_reconcile() run added 5 Sting Red cans that were never billed. Now the hand-made mapping wins, then
-- the oldest; oms_reconcile() is run again below, which takes those 5 cases back out.
create or replace view public.oms_sku_variant with (security_invoker = on) as
  select distinct on (x.sku_code) x.sku_code, x.variant_id from (
    select m.sku_code, m.variant_id, case when m.source = 'manual' then 0 else 1 end pri, m.updated_at at from public.oms_map m
    union all
    select a.sku_code, a.variant_id, 2, a.created_at from public.oms_sku_alias a) x
  order by x.sku_code, x.pri, x.at, x.variant_id;
revoke all on public.oms_sku_variant from public, anon;
grant select on public.oms_sku_variant to authenticated, service_role;

select public.oms_reconcile();
