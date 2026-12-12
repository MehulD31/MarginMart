-- Purchases follow the Pepsi portal (owner, 12 Dec 2026: "our website should have what Pepsi portal has invoiced").
-- A purchase that carries a portal invoice number is made line for line equal to that bill (items, cases, cost with GST).
-- Stock moves with the change, so a re-run does nothing. Hand-typed bills are linked to their portal bill by number.
--
-- 1. Pepsi gives one product several portal codes over time (Sting 250ml: 4092 "NF" and 5550303 "WE"; Pepsi 2.25L: 5550185
--    and 5550222 "MDC"). oms_map holds one code per item (price sync), so bills also read oms_sku_alias: extra codes per item.
-- 2. Sting 200ml glass (RGB) is added to the catalogue (on the 10 Dec bill, 5 cases). Same pack as the other 200ml RGB drinks
--    (24 bottles, GST 40%, same rate), so it sells at that pack's price.
-- 3. oms_match_purchase(id): make one purchase equal its portal bill(s). oms_reconcile(): every linked purchase (sync runs it).
-- 4. oms_book_invoice: a bill already typed in by hand is linked and corrected to the bill, not booked again.
-- 5. record_purchase (hand entry): refuses a bill that is already in Purchases (PURCHASE_DUPLICATE).
-- 6. The hand-typed November bills get their portal numbers next to the RV number (same date, same cases, same total).

create table if not exists public.oms_sku_alias (
  sku_code text primary key,
  variant_id uuid not null references public.variant(id) on delete cascade,
  note text,
  created_at timestamptz not null default now()
);
alter table public.oms_sku_alias enable row level security;
drop policy if exists oms_sku_alias_admin_read on public.oms_sku_alias;
create policy oms_sku_alias_admin_read on public.oms_sku_alias for select using ((select public.is_admin()));
drop policy if exists oms_sku_alias_admin_write on public.oms_sku_alias;
create policy oms_sku_alias_admin_write on public.oms_sku_alias for all using ((select public.is_admin())) with check ((select public.is_admin()));
drop trigger if exists oms_sku_alias_audit on public.oms_sku_alias;
create trigger oms_sku_alias_audit after insert or update or delete on public.oms_sku_alias for each row execute function public.audit_row();

-- portal code -> our item, for reading bills (oms_map first, then the extra codes)
create or replace view public.oms_sku_variant with (security_invoker = on) as
  select m.sku_code, m.variant_id from public.oms_map m
  union all
  select a.sku_code, a.variant_id from public.oms_sku_alias a where not exists (select 1 from public.oms_map m where m.sku_code = a.sku_code);
revoke all on public.oms_sku_variant from public, anon;
grant select on public.oms_sku_variant to authenticated, service_role;

-- 2. Sting 200ml glass
insert into public.variant (pack_id, flavour_en, flavour_hi, sort, active)
select p.id, 'Sting', 'स्टिंग', 4, true from public.pack p
 where p.name_en = '200ml RGB CSD' and not exists (select 1 from public.variant v where v.pack_id = p.id and v.flavour_en = 'Sting');

-- 1. the extra codes seen on bills so far
insert into public.oms_sku_alias (sku_code, variant_id, note)
select x.sku, v.id, x.note
  from (values ('5550303', 'Sting PET 250ml (Red)', 'Sting PET 250ml (Red)', 'STING 250ML PET 30 RS20 WE'),
               ('5550222', '2.25L All Flavours', 'Pepsi', 'PEPSI COLA MDC 2.25 L PET 9 Rs90'),
               ('5550017', '2.25L All Flavours', 'Mirinda', 'M ORANGE MID CAL 2.25L PET 9 RS90'),
               ('4068', '300ml Can', 'Pepsi Black', 'PEPSI BLACK 300ml CAN 24 Rs40'),
               ('4167', '200ml RGB CSD', 'Sting', 'STING 200ml RGP 24 Rs12')) x(sku, pack, flavour, note)
  join public.pack p on p.name_en = x.pack
  join public.variant v on v.pack_id = p.id and v.flavour_en = x.flavour
on conflict (sku_code) do nothing;

-- 6. portal numbers next to the hand-typed November numbers
-- (invoice_no is at most 40 characters, so this one has no spaces)
update public.purchase set invoice_no = invoice_no || '/5348045348+5348045351' where invoice_no = 'RV0001603319+3316';
update public.purchase set invoice_no = invoice_no || ' / 0611558567' where invoice_no = 'RV0004428605';
update public.purchase set invoice_no = invoice_no || ' / 5348045517' where invoice_no = 'RV0001603485';
update public.purchase set invoice_no = invoice_no || ' / 5348045590' where invoice_no = 'RV0001603558';

-- 3. one purchase = its portal bill(s)
create or replace function public.oms_match_purchase(p_purchase_id uuid) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v_no text; v_inv text[]; v_missing jsonb; v_changes jsonb := '[]'::jsonb; v_before jsonb; v_why text; r record;
begin
  if not (public.is_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  select invoice_no into v_no from public.purchase where id = p_purchase_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select array_agg(distinct l.invoice_no order by l.invoice_no) into v_inv from public.oms_invoice_line l
   where length(l.invoice_no) >= 6 and position(l.invoice_no in coalesce(v_no, '')) > 0;
  if v_inv is null then return jsonb_build_object('status', 'no_bill', 'purchase_id', p_purchase_id); end if;
  -- a bill line with no catalogue item: change nothing (the hand entry may hold it under our name), say which
  select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty)), '[]'::jsonb) into v_missing
    from public.oms_invoice_line l where l.invoice_no = any(v_inv) and l.qty > 0
     and not exists (select 1 from public.oms_sku_variant m where m.sku_code = l.sku_code);
  if jsonb_array_length(v_missing) > 0 then
    return jsonb_build_object('status', 'missing', 'purchase_id', p_purchase_id, 'invoice_no', v_no, 'missing', v_missing);
  end if;
  select coalesce(jsonb_agg(to_jsonb(pl)), '[]'::jsonb) into v_before from public.purchase_line pl where pl.purchase_id = p_purchase_id;
  v_why := 'Matched to Pepsi bill ' || array_to_string(v_inv, '+');
  for r in
    with bill as (
      select m.variant_id, sum(l.qty)::int qty,
             round(sum(coalesce(l.incl_gst_paise, round(l.value_paise * (1 + (k.gst_rate_bp + k.cess_rate_bp) / 10000.0))))::numeric / sum(l.qty))::bigint cost
        from public.oms_invoice_line l join public.oms_sku_variant m on m.sku_code = l.sku_code
        join public.variant v on v.id = m.variant_id join public.pack k on k.id = v.pack_id
       where l.invoice_no = any(v_inv) and l.qty > 0 group by m.variant_id),
    ours as (select variant_id, sum(qty)::int qty, round(sum(qty * cost_paise)::numeric / nullif(sum(qty), 0))::bigint cost
               from public.purchase_line where purchase_id = p_purchase_id group by 1)
    select coalesce(b.variant_id, o.variant_id) variant_id, coalesce(o.qty, 0) our_q, o.cost our_cost, coalesce(b.qty, 0) bill_q, b.cost bill_cost,
           (select case when va.flavour_en = k.name_en then k.name_en else va.flavour_en || ' ' || k.name_en end
              from public.variant va join public.pack k on k.id = va.pack_id where va.id = coalesce(b.variant_id, o.variant_id)) item
      from bill b full join ours o on o.variant_id = b.variant_id
     where coalesce(o.qty, 0) <> coalesce(b.qty, 0) or abs(coalesce(o.cost, 0) - coalesce(b.cost, 0)) > 100   -- more than Rs 1 a case
  loop
    if r.our_q <> 0 then
      -- cases out first, then the line: the delete trigger takes the line out of the average cost (20261112000700)
      insert into public.stock_move (variant_id, qty, kind, purchase_id, reason) values (r.variant_id, -r.our_q, 'purchase', p_purchase_id, v_why);
      delete from public.purchase_line where purchase_id = p_purchase_id and variant_id = r.variant_id;
    end if;
    if r.bill_q > 0 then
      insert into public.purchase_line (purchase_id, variant_id, qty, cost_paise) values (p_purchase_id, r.variant_id, r.bill_q, greatest(r.bill_cost, 1));
      insert into public.stock (variant_id) values (r.variant_id) on conflict do nothing;
      update public.stock s set avg_cost_paise = round((greatest(s.on_hand, 0) * s.avg_cost_paise + r.bill_q * greatest(r.bill_cost, 1))::numeric / (greatest(s.on_hand, 0) + r.bill_q))
       where s.variant_id = r.variant_id;
      insert into public.stock_move (variant_id, qty, kind, purchase_id, reason) values (r.variant_id, r.bill_q, 'purchase', p_purchase_id, v_why);
    end if;
    v_changes := v_changes || jsonb_build_array(jsonb_build_object('item', r.item, 'from', r.our_q, 'to', r.bill_q, 'cost_from', r.our_cost, 'cost_to', r.bill_cost));
  end loop;
  if jsonb_array_length(v_changes) = 0 then return jsonb_build_object('status', 'same', 'purchase_id', p_purchase_id); end if;
  update public.purchase set total_paise = (select sum(qty * cost_paise) from public.purchase_line where purchase_id = p_purchase_id) where id = p_purchase_id;
  insert into public.audit_log (actor, table_name, row_id, action, before, after)
  values (auth.uid(), 'purchase', p_purchase_id::text, 'oms_match', jsonb_build_object('lines', v_before), jsonb_build_object('bills', to_jsonb(v_inv), 'changes', v_changes));
  return jsonb_build_object('status', 'fixed', 'purchase_id', p_purchase_id, 'invoice_no', v_no, 'changes', v_changes,
    'total_paise', (select total_paise from public.purchase where id = p_purchase_id));
end $$;
revoke all on function public.oms_match_purchase(uuid) from public, anon;
grant execute on function public.oms_match_purchase(uuid) to authenticated, service_role;

-- every purchase that carries a portal number; returns only the ones it changed (so the sync can tell Telegram once)
create or replace function public.oms_reconcile() returns jsonb
language plpgsql security definer set search_path to '' as $$
declare r record; v jsonb; v_out jsonb := '[]'::jsonb;
begin
  if not (public.is_admin() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtext('oms_book_invoice'));
  for r in select p.id from public.purchase p
            where exists (select 1 from public.oms_invoice_line l where length(l.invoice_no) >= 6 and position(l.invoice_no in coalesce(p.invoice_no, '')) > 0)
            order by p.purchase_date, p.created_at loop
    v := public.oms_match_purchase(r.id);
    if v ->> 'status' = 'fixed' then v_out := v_out || jsonb_build_array(v); end if;
  end loop;
  return v_out;
end $$;
revoke all on function public.oms_reconcile() from public, anon;
grant execute on function public.oms_reconcile() to authenticated, service_role;

-- 4. booking a portal bill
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

  -- the same delivery already typed in by hand under another number? (10 Dec: RV0001603707 vs portal 5348045739)
  with bill as (select m.variant_id, sum(l.qty) qty from public.oms_invoice_line l join public.oms_sku_variant m on m.sku_code = l.sku_code
                 where l.invoice_no = p_invoice_no and l.qty > 0 group by 1),
  cand as (select p.id, p.invoice_no,
                  (select coalesce(sum(b.qty), 0) from bill b join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = p.id group by 1) pl
                      on pl.variant_id = b.variant_id and pl.q = b.qty) same
             from public.purchase p
            where v_on is not null and p.purchase_date between v_on - 1 and v_on + 4)
  select c.id, c.invoice_no, c.same into v_twin from cand c
   where c.same > 0 and c.same >= 0.8 * (select sum(qty) from bill) order by c.same desc limit 1;
  if v_twin.id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('description', d.description, 'bill', d.bill, 'ours', d.ours) order by d.description), '[]'::jsonb) into v_diff from (
      select coalesce(max(l.description), max(case when va.flavour_en = k.name_en then k.name_en else va.flavour_en || ' ' || k.name_en end)) description,
             coalesce(sum(l.qty), 0) bill, coalesce(max(pl.q), 0) ours
        from (select m.variant_id, l.description, l.qty from public.oms_invoice_line l left join public.oms_sku_variant m on m.sku_code = l.sku_code
               where l.invoice_no = p_invoice_no and l.qty > 0) l
        full join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = v_twin.id group by 1) pl on pl.variant_id = l.variant_id
        left join public.variant va on va.id = coalesce(l.variant_id, pl.variant_id) left join public.pack k on k.id = va.pack_id
       group by coalesce(l.variant_id, pl.variant_id), l.description) d where d.bill <> d.ours;
    -- keep the typed number and add the portal one (invoice_no holds at most 40 characters; the portal number always fits)
    update public.purchase set invoice_no = case
        when length(coalesce(nullif(trim(invoice_no), ''), '?') || ' / ' || p_invoice_no) <= 40 then coalesce(nullif(trim(invoice_no), ''), '?') || ' / ' || p_invoice_no
        else left(coalesce(nullif(trim(invoice_no), ''), '?'), greatest(0, 39 - length(p_invoice_no))) || '/' || p_invoice_no end
     where id = v_twin.id;
    insert into public.audit_log (actor, table_name, row_id, action, before, after)
    values (auth.uid(), 'purchase', v_twin.id::text, 'oms_same_bill', jsonb_build_object('invoice_no', v_twin.invoice_no),
            jsonb_build_object('portal_invoice', p_invoice_no, 'diff', v_diff));
    return jsonb_build_object('status', 'same_as', 'invoice_no', p_invoice_no, 'purchase_id', v_twin.id, 'typed_as', v_twin.invoice_no, 'on', v_on,
      'diff', v_diff, 'fix', public.oms_match_purchase(v_twin.id));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty)), '[]'::jsonb) into v_missing
    from public.oms_invoice_line l where l.invoice_no = p_invoice_no and l.qty > 0
     and not exists (select 1 from public.oms_sku_variant m where m.sku_code = l.sku_code);
  if not exists (select 1 from public.oms_invoice_line l join public.oms_sku_variant m on m.sku_code = l.sku_code where l.invoice_no = p_invoice_no and l.qty > 0) then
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
      join public.oms_sku_variant m on m.sku_code = l.sku_code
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

-- 5. hand entry: refuse a bill that is already in (same supplier, dated 4 days before to 1 day after, at least 3 lines
--    and 80% of the cases equal item for item). One- and two-line purchases are never blocked.
create or replace function public.record_purchase(p_supplier_id uuid, p_invoice_no text, p_date date, p_lines jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; r record; v_day date := coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date);
begin
  if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from public.supplier where id = p_supplier_id) then raise exception 'NOT_FOUND'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or exists (
    select 1 from jsonb_array_elements(p_lines) e left join public.variant v on v.id = (e ->> 'variant_id')::uuid
    where v.id is null or (e ->> 'qty') !~ '^\d{1,5}$' or (e ->> 'qty')::int < 1
       or (e ->> 'cost_paise') !~ '^\d{1,10}$' or (e ->> 'cost_paise')::bigint < 1)
    or (select count(distinct e ->> 'variant_id') from jsonb_array_elements(p_lines) e) <> jsonb_array_length(p_lines)
  then raise exception 'INVALID_INPUT'; end if;
  if exists (
    select 1 from public.purchase p
     where p.supplier_id = p_supplier_id and p.purchase_date between v_day - 4 and v_day + 1
       and (select count(*) from jsonb_array_elements(p_lines) e
              join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = p.id group by 1) pl
                on pl.variant_id = (e ->> 'variant_id')::uuid and pl.q = (e ->> 'qty')::int) >= 3
       and (select coalesce(sum((e ->> 'qty')::int), 0) from jsonb_array_elements(p_lines) e
              join (select variant_id, sum(qty) q from public.purchase_line where purchase_id = p.id group by 1) pl
                on pl.variant_id = (e ->> 'variant_id')::uuid and pl.q = (e ->> 'qty')::int)
           >= 0.8 * (select sum((e ->> 'qty')::int) from jsonb_array_elements(p_lines) e))
  then raise exception 'PURCHASE_DUPLICATE'; end if;
  insert into public.purchase (supplier_id, invoice_no, purchase_date, note)
  values (p_supplier_id, nullif(trim(left(p_invoice_no, 40)), ''), v_day, nullif(trim(left(p_note, 300)), ''))
  returning id into v_id;
  for r in select (e ->> 'variant_id')::uuid variant_id, (e ->> 'qty')::int qty, (e ->> 'cost_paise')::bigint cost
             from jsonb_array_elements(p_lines) e loop
    insert into public.purchase_line (purchase_id, variant_id, qty, cost_paise) values (v_id, r.variant_id, r.qty, r.cost);
    insert into public.stock (variant_id) values (r.variant_id) on conflict do nothing;
    -- Weighted average over stock actually on hand (negative stock counts as zero).
    update public.stock s set avg_cost_paise = round((greatest(s.on_hand, 0) * s.avg_cost_paise + r.qty * r.cost)::numeric / (greatest(s.on_hand, 0) + r.qty))
     where s.variant_id = r.variant_id;
    insert into public.stock_move (variant_id, qty, kind, purchase_id) values (r.variant_id, r.qty, 'purchase', v_id);
  end loop;
  update public.purchase set total_paise = (select sum(qty * cost_paise) from public.purchase_line where purchase_id = v_id) where id = v_id;
  return v_id;
end $$;
revoke execute on function public.record_purchase(uuid, text, date, jsonb, text) from public, anon;
grant execute on function public.record_purchase(uuid, text, date, jsonb, text) to authenticated;
