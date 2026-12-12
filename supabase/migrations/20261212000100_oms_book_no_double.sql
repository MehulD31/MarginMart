-- Pepsi bill booked twice (owner, 12 Dec 2026). The 10 Dec delivery (order RO10122600758) was typed into Purchases by hand under
-- the Varun tax invoice number RV0001603707, then the auto-booker added it again under the portal number 5348045739: it only
-- checked the invoice number, and the sync's own check needs the case count to match exactly (854 typed vs 859 on the portal).
-- Now, before booking, oms_book_invoice also looks for a purchase dated 1 day before to 4 days after the bill whose lines are the
-- same item with the same cases for at least 80% of the bill's cases. If one is found it books nothing, writes the portal number
-- next to the typed one ("RV0001603707 / 5348045739") so every later run sees it as booked, and returns 'same_as' with the
-- lines that differ, for the Telegram message.
create or replace function public.oms_book_invoice(p_invoice_no text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v_sup uuid; v_id uuid; v_on date; r record; v_cases int := 0; v_missing jsonb; v_twin record; v_diff jsonb;
begin
  if not (public.is_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  if coalesce(length(trim(p_invoice_no)), 0) < 4 then raise exception 'INVALID_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtext('oms_book_invoice'));
  if exists (select 1 from public.purchase where invoice_no = p_invoice_no or position(p_invoice_no in coalesce(invoice_no, '')) > 0) then
    return jsonb_build_object('status', 'exists', 'invoice_no', p_invoice_no);
  end if;
  select min(invoiced_on) into v_on from public.oms_invoice_line where invoice_no = p_invoice_no;
  if not exists (select 1 from public.oms_invoice_line where invoice_no = p_invoice_no) then raise exception 'NOT_FOUND'; end if;

  -- the same delivery already typed in by hand under another number?
  with bill as (select m.variant_id, sum(l.qty) qty from public.oms_invoice_line l join public.oms_map m on m.sku_code = l.sku_code
                 where l.invoice_no = p_invoice_no and l.qty > 0 group by 1),
  cand as (select p.id, p.invoice_no,
                  (select coalesce(sum(b.qty), 0) from bill b join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = p.id group by 1) pl
                      on pl.variant_id = b.variant_id and pl.q = b.qty) same
             from public.purchase p
            where v_on is not null and p.purchase_date between v_on - 1 and v_on + 4)
  select c.id, c.invoice_no, c.same into v_twin from cand c
   where c.same > 0 and c.same >= 0.8 * (select sum(qty) from bill) order by c.same desc limit 1;
  if v_twin.id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('description', d.description, 'bill', d.bill, 'ours', d.ours) order by d.description), '[]') into v_diff from (
      select coalesce(max(l.description), max(case when va.flavour_en = k.name_en then k.name_en else va.flavour_en || ' ' || k.name_en end)) description,
             coalesce(sum(l.qty), 0) bill, coalesce(max(pl.q), 0) ours
        from (select m.variant_id, l.description, l.qty from public.oms_invoice_line l left join public.oms_map m on m.sku_code = l.sku_code
               where l.invoice_no = p_invoice_no and l.qty > 0) l
        full join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = v_twin.id group by 1) pl on pl.variant_id = l.variant_id
        left join public.variant va on va.id = coalesce(l.variant_id, pl.variant_id) left join public.pack k on k.id = va.pack_id
       group by coalesce(l.variant_id, pl.variant_id), l.description) d where d.bill <> d.ours;
    update public.purchase set invoice_no = coalesce(nullif(trim(invoice_no), ''), '?') || ' / ' || p_invoice_no where id = v_twin.id;
    insert into public.audit_log (actor, table_name, row_id, action, before, after)
    values (auth.uid(), 'purchase', v_twin.id::text, 'oms_same_bill', jsonb_build_object('invoice_no', v_twin.invoice_no),
            jsonb_build_object('portal_invoice', p_invoice_no, 'diff', v_diff));
    return jsonb_build_object('status', 'same_as', 'invoice_no', p_invoice_no, 'purchase_id', v_twin.id, 'typed_as', v_twin.invoice_no, 'on', v_on, 'diff', v_diff);
  end if;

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
