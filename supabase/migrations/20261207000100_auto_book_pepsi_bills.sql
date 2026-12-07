-- Pepsi bills go into Purchases by themselves (owner, 7 Dec 2026): as soon as Pepsi makes the bill, the portal sync books it,
-- the stock goes up, and Telegram says what was added. Same cost rule as the "Import Pepsi Excel" screen: cost per case incl. GST.

-- 1. The supplier is Pepsi's bottler, not Fortifit (owner: "we were Fortifit, now we are K.D. Foods"). Fortifit was our own old
--    dealer company, so the existing supplier row was misnamed: rename it, which also corrects every old purchase. Reversible.
update public.supplier set name = 'Varun Beverages Limited' where name = 'Fortifit Nutrition Private Limited';
insert into public.supplier (name) select 'Varun Beverages Limited'
 where not exists (select 1 from public.supplier where name = 'Varun Beverages Limited');

-- 2. Three items on the 5 Dec bill that the catalogue did not have (owner OK, 7 Dec 2026). Each is a new flavour of a pack we
--    already sell, so the pack's price and GST already apply.
insert into public.variant (pack_id, flavour_en, flavour_hi)
select p.id, 'Mountain Dew', 'माउंटेन ड्यू' from public.pack p where p.name_en = '200ml RGB CSD'
   and not exists (select 1 from public.variant v where v.pack_id = p.id and v.flavour_en = 'Mountain Dew');
insert into public.variant (pack_id, flavour_en, flavour_hi)
select p.id, '7UP', '7अप' from public.pack p where p.name_en = '750ml (MRP 40)'
   and not exists (select 1 from public.variant v where v.pack_id = p.id and v.flavour_en = '7UP');
insert into public.variant (pack_id, flavour_en, flavour_hi)
select p.id, 'Pista', 'पिस्ता' from public.pack p where p.name_en = 'Creambell Milk 180ml'
   and not exists (select 1 from public.variant v where v.pack_id = p.id and v.flavour_en = 'Pista');
insert into public.stock (variant_id)
select v.id from public.variant v join public.pack p on p.id = v.pack_id
 where (p.name_en, v.flavour_en) in (('200ml RGB CSD', 'Mountain Dew'), ('750ml (MRP 40)', '7UP'), ('Creambell Milk 180ml', 'Pista'))
on conflict do nothing;

-- their portal codes, kept as manual links (the daily auto-match never overwrites a manual one)
insert into public.oms_map (variant_id, sku_code, source)
select v.id, l.sku_code, 'manual'
  from (values ('200ml RGB CSD', 'Mountain Dew', 'MOUNTAIN DEW 200ml RGP 24 Rs12'),
               ('750ml (MRP 40)', '7UP', '7 UP FIZZ 750ML PET 24Rs40'),
               ('Creambell Milk 180ml', 'Pista', 'CB MILK PISTA 180ML PET24 RS30')) x(pack, flavour, descr)
  join public.pack p on p.name_en = x.pack
  join public.variant v on v.pack_id = p.id and v.flavour_en = x.flavour
  join lateral (select il.sku_code from public.oms_invoice_line il where il.description = x.descr limit 1) l on true
on conflict (variant_id) do update set sku_code = excluded.sku_code, source = 'manual', updated_at = now();

-- 3. Book one Pepsi bill as a purchase. Called by the portal sync (service role) or an admin. Safe to run again: a bill that is
--    already in Purchases (same invoice number, also inside a combined number like "RV...+..." typed by hand) is never booked twice.
--    Lines whose portal code has no catalogue item are left out and returned, so the Telegram message can name them.
create or replace function public.oms_book_invoice(p_invoice_no text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v_sup uuid; v_id uuid; v_on date; r record; v_cases int := 0; v_missing jsonb;
begin
  if not (public.is_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  if coalesce(length(trim(p_invoice_no)), 0) < 4 then raise exception 'INVALID_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtext('oms_book_invoice:' || p_invoice_no));
  if exists (select 1 from public.purchase where invoice_no = p_invoice_no or position(p_invoice_no in coalesce(invoice_no, '')) > 0) then
    return jsonb_build_object('status', 'exists', 'invoice_no', p_invoice_no);
  end if;
  select min(invoiced_on) into v_on from public.oms_invoice_line where invoice_no = p_invoice_no;
  if not exists (select 1 from public.oms_invoice_line where invoice_no = p_invoice_no) then raise exception 'NOT_FOUND'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty)), '[]') into v_missing
    from public.oms_invoice_line l where l.invoice_no = p_invoice_no and l.qty > 0
     and not exists (select 1 from public.oms_map m where m.sku_code = l.sku_code);
  if not exists (select 1 from public.oms_invoice_line l join public.oms_map m on m.sku_code = l.sku_code where l.invoice_no = p_invoice_no and l.qty > 0) then
    return jsonb_build_object('status', 'nothing_matched', 'invoice_no', p_invoice_no, 'missing', v_missing);
  end if;

  select id into v_sup from public.supplier where name = 'Varun Beverages Limited' limit 1;
  if v_sup is null then insert into public.supplier (name) values ('Varun Beverages Limited') returning id into v_sup; end if;
  insert into public.purchase (supplier_id, invoice_no, purchase_date, note)
  values (v_sup, left(p_invoice_no, 40), coalesce(v_on, (now() at time zone 'Asia/Kolkata')::date), 'Auto from Pepsi portal bill')
  returning id into v_id;

  -- cost per case incl. GST (as on the bill); if the portal gave no GST figure, add the pack's GST + cess to the pre-GST value
  for r in
    select m.variant_id, sum(l.qty)::int qty,
           round(sum(coalesce(l.incl_gst_paise, round(l.value_paise * (1 + (k.gst_rate_bp + k.cess_rate_bp) / 10000.0))))::numeric / sum(l.qty))::bigint cost
      from public.oms_invoice_line l
      join public.oms_map m on m.sku_code = l.sku_code
      join public.variant v on v.id = m.variant_id join public.pack k on k.id = v.pack_id
     where l.invoice_no = p_invoice_no and l.qty > 0
     group by m.variant_id
  loop
    insert into public.purchase_line (purchase_id, variant_id, qty, cost_paise) values (v_id, r.variant_id, r.qty, greatest(r.cost, 1));
    insert into public.stock (variant_id) values (r.variant_id) on conflict do nothing;
    update public.stock s set avg_cost_paise = round((greatest(s.on_hand, 0) * s.avg_cost_paise + r.qty * greatest(r.cost, 1))::numeric / (greatest(s.on_hand, 0) + r.qty))
     where s.variant_id = r.variant_id;
    insert into public.stock_move (variant_id, qty, kind, purchase_id) values (r.variant_id, r.qty, 'purchase', v_id);
    v_cases := v_cases + r.qty;
  end loop;
  update public.purchase set total_paise = (select sum(qty * cost_paise) from public.purchase_line where purchase_id = v_id) where id = v_id;
  insert into public.audit_log (actor, table_name, row_id, action, after)
  values (auth.uid(), 'purchase', v_id::text, 'oms_book_invoice', jsonb_build_object('invoice_no', p_invoice_no, 'cases', v_cases, 'missing', v_missing));
  return jsonb_build_object('status', 'booked', 'invoice_no', p_invoice_no, 'purchase_id', v_id, 'on', v_on, 'cases', v_cases,
    'total_paise', (select total_paise from public.purchase where id = v_id), 'missing', v_missing);
end $$;
revoke all on function public.oms_book_invoice(text) from public, anon;
grant execute on function public.oms_book_invoice(text) to authenticated, service_role;
