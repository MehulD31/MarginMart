-- GST bills (tax invoices) from parchis (owner, 14 Dec 2026). KD Foods (GSTIN 22CLYPD2589N1ZC), regular dealer.
-- Option B: a GST bill is made from a saved parchi when the shop asks (website button), and by itself for shops that have
-- a GSTIN on file (events job, 30 minutes after the parchi so a quick fix still goes in). Prices already include GST, so
-- the bill shows the same total split into taxable value + CGST + SGST (IGST outside Chhattisgarh). The split is worked
-- out by the vendored gst2.0 engine (src/shared/gst); the database keeps the numbering and a snapshot of the parchi.
--   number    KD/26-27/0001: one series per financial year (April-March of the parchi date), never reused (Rule 46: <= 16 chars)
--   lock      a parchi with a GST bill cannot change its items, total, discount or shop, and cannot be cancelled or deleted:
--             cancel the GST bill first (the number stays used, marked cancelled), then fix the parchi and make a new bill
--   seller    printed from the gst_* settings (address, contact, bank, terms) as in the owner's sample format

alter table public.settings add column if not exists gst_address text;
alter table public.settings add column if not exists gst_contact text;
alter table public.settings add column if not exists gst_email text;
alter table public.settings add column if not exists gst_bank jsonb;
alter table public.settings add column if not exists gst_terms text;
update public.settings set
  business_gstin = coalesce(business_gstin, '22CLYPD2589N1ZC'),
  gst_address = coalesce(gst_address, 'Plot No. 10/C-1, Heavy Industrial Area, Hathkhoj, Bhilai, Near RK Sales, Durg, Chhattisgarh - 490023'),
  gst_contact = coalesce(gst_contact, 'Shobhit Deshlahra'),
  gst_email = coalesce(gst_email, 'shobhitdeshlahra@gmail.com'),
  gst_bank = coalesce(gst_bank, '{"bank":"ICICI BANK (Current Account)","branch":"Padmanabhpur, Durg","name":"KD FOODS","account":"437205500216","ifsc":"ICIC0004372"}'::jsonb),
  gst_terms = coalesce(gst_terms, 'SUBJECT TO DURG JURISDICTION');

create table if not exists public.gst_invoice_counter (fy text primary key, last_no int not null default 0);
alter table public.gst_invoice_counter enable row level security;

create table if not exists public.gst_invoice (
  id uuid primary key default gen_random_uuid(),
  number text not null unique check (length(number) <= 16),
  fy text not null,
  cash_sale_id uuid references public.cash_sale(id) on delete set null,
  parchi_no text not null,
  shop_id uuid references public.shop(id),
  issued_on date not null,
  kind text not null check (kind in ('B2B', 'B2C')),
  buyer jsonb not null,                 -- {name, address, gstin, phone, state_code}
  place_of_supply text not null default '22',
  vehicle_no text,
  lines jsonb not null,                 -- [{item, hsn, rate, qty, price_paise (per case, GST included), units}]
  discount_paise bigint not null default 0,
  total_paise bigint not null,          -- the parchi total, GST included
  status text not null default 'issued' check (status in ('issued', 'cancelled')),
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 200),
  cancelled_at timestamptz,
  auto boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists gst_invoice_one_per_parchi on public.gst_invoice (cash_sale_id) where status = 'issued';
create index if not exists gst_invoice_day_idx on public.gst_invoice (issued_on);
alter table public.gst_invoice enable row level security;
drop policy if exists gst_invoice_staff_read on public.gst_invoice;
create policy gst_invoice_staff_read on public.gst_invoice for select using ((select public.is_staff()));
drop trigger if exists gst_invoice_audit on public.gst_invoice;
create trigger gst_invoice_audit after insert or update or delete on public.gst_invoice for each row execute function public.audit_row();

-- financial year of a day: April-March, as '26-27'
create or replace function public._gst_fy(d date) returns text language sql immutable set search_path to '' as $$
  select case when extract(month from d) >= 4
    then to_char(d, 'YY') || '-' || to_char(d + interval '1 year', 'YY')
    else to_char(d - interval '1 year', 'YY') || '-' || to_char(d, 'YY') end
$$;

-- A parchi with an issued GST bill keeps its items, total, discount and shop.
create or replace function public._gst_lock() returns trigger
language plpgsql security definer set search_path to '' as $$
declare v_sale uuid; v_no text;
begin
  if tg_table_name = 'cash_sale_line' then
    v_sale := case when tg_op = 'DELETE' then old.cash_sale_id else new.cash_sale_id end;
    if tg_op = 'UPDATE' and old.qty = new.qty and old.price_paise = new.price_paise and old.variant_id = new.variant_id then return new; end if;
  else
    v_sale := old.id;
    if tg_op = 'UPDATE' and old.total_paise = new.total_paise and old.discount_paise is not distinct from new.discount_paise
       and old.shop_id = new.shop_id and old.voided_at is not distinct from new.voided_at then return new; end if;
  end if;
  select number into v_no from public.gst_invoice where cash_sale_id = v_sale and status = 'issued';
  if v_no is not null then raise exception 'GST_BILL_LOCKED' using detail = v_no; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public._gst_lock() from public, anon, authenticated;
drop trigger if exists gst_lock_line on public.cash_sale_line;
create trigger gst_lock_line before insert or update or delete on public.cash_sale_line for each row execute function public._gst_lock();
drop trigger if exists gst_lock_sale on public.cash_sale;
create trigger gst_lock_sale before update or delete on public.cash_sale for each row execute function public._gst_lock();

-- Make the GST bill of a parchi. Returns the bill (status 'issued'), or status 'missing' with the items that have no HSN or
-- GST rate in the Catalogue (nothing is numbered then). Safe to call again: an issued bill is returned as it is.
-- p_gstin: the buyer's GSTIN; saved on the shop when it has none (or a different one). Empty = unregistered buyer (B2C).
create or replace function public.gst_invoice_make(p_cash_sale uuid, p_gstin text default null, p_name text default null,
  p_address text default null, p_auto boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare s record; sh record; v_inv public.gst_invoice; v_missing jsonb; v_gstin text; v_fy text; v_n int; v_day date; v_lines jsonb; v_veh text;
begin
  if not (public.is_staff() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtext('gst_invoice_make'));
  select * into v_inv from public.gst_invoice where cash_sale_id = p_cash_sale and status = 'issued';
  if found then return to_jsonb(v_inv) || jsonb_build_object('repeat', true); end if;
  select * into s from public.cash_sale where id = p_cash_sale;
  if not found then raise exception 'NOT_FOUND'; end if;
  if s.voided_at is not null then raise exception 'GST_PARCHI_VOID'; end if;
  select * into sh from public.shop where id = s.shop_id;
  select coalesce(jsonb_agg(distinct case when v.flavour_en = p.name_en then p.name_en else v.flavour_en || ' ' || p.name_en end), '[]'::jsonb) into v_missing
    from public.cash_sale_line l join public.variant v on v.id = l.variant_id join public.pack p on p.id = v.pack_id
   where l.cash_sale_id = s.id and (coalesce(nullif(trim(coalesce(l.hsn, p.hsn)), ''), '') = '' or coalesce(l.gst_rate_bp, p.gst_rate_bp, 0) <= 0);
  if jsonb_array_length(v_missing) > 0 then return jsonb_build_object('status', 'missing', 'items', v_missing, 'parchi_no', s.number); end if;
  if not exists (select 1 from public.cash_sale_line where cash_sale_id = s.id) then raise exception 'GST_PARCHI_EMPTY'; end if;

  v_gstin := nullif(upper(regexp_replace(coalesce(p_gstin, sh.gstin, ''), '\s', '', 'g')), '');
  if v_gstin is not null and v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then raise exception 'GSTIN_BAD'; end if;
  if v_gstin is not null and v_gstin is distinct from sh.gstin then update public.shop set gstin = v_gstin, updated_at = now() where id = sh.id; end if;

  v_day := (s.created_at at time zone 'Asia/Kolkata')::date;
  v_fy := public._gst_fy(v_day);
  insert into public.gst_invoice_counter (fy, last_no) values (v_fy, 1)
    on conflict (fy) do update set last_no = public.gst_invoice_counter.last_no + 1 returning last_no into v_n;
  select coalesce(jsonb_agg(jsonb_build_object(
      'item', case when v.flavour_en = p.name_en then p.name_en else v.flavour_en || ' ' || p.name_en end,
      'hsn', coalesce(nullif(trim(l.hsn), ''), p.hsn), 'rate', coalesce(l.gst_rate_bp, p.gst_rate_bp) / 100.0,
      'qty', l.qty, 'price_paise', l.price_paise, 'units', p.units_per_case) order by l.id), '[]'::jsonb) into v_lines
    from public.cash_sale_line l join public.variant v on v.id = l.variant_id join public.pack p on p.id = v.pack_id where l.cash_sale_id = s.id;
  select veh.reg_no into v_veh from public.route_day_plan r join public.vehicle veh on veh.id = r.vehicle_id where r.id = s.route_day_plan_id;
  insert into public.gst_invoice (number, fy, cash_sale_id, parchi_no, shop_id, issued_on, kind, buyer, place_of_supply, vehicle_no, lines, discount_paise, total_paise, auto)
  values ('KD/' || v_fy || '/' || lpad(v_n::text, 4, '0'), v_fy, s.id, s.number, sh.id, v_day, case when v_gstin is null then 'B2C' else 'B2B' end,
          jsonb_build_object('name', coalesce(nullif(trim(p_name), ''), sh.name),
                             'address', coalesce(nullif(trim(p_address), ''), nullif(concat_ws(', ', nullif(trim(sh.address), ''), nullif(trim(sh.locality), '')), '')),
                             'gstin', v_gstin, 'phone', sh.phone, 'state_code', coalesce(left(v_gstin, 2), '22')),
          coalesce(left(v_gstin, 2), '22'), v_veh, v_lines, coalesce(s.discount_paise, 0), s.total_paise, p_auto)
  returning * into v_inv;
  return to_jsonb(v_inv) || jsonb_build_object('status', 'issued', 'repeat', false);
end $$;
revoke all on function public.gst_invoice_make(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.gst_invoice_make(uuid, text, text, text, boolean) to authenticated, service_role;

-- Cancel a GST bill (wrong parchi, wrong buyer). The number stays used and shows as cancelled.
create or replace function public.gst_invoice_cancel(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path to '' as $$
declare v public.gst_invoice;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'INVALID_INPUT'; end if;
  update public.gst_invoice set status = 'cancelled', cancel_reason = left(trim(p_reason), 200), cancelled_at = now()
   where id = p_id and status = 'issued' returning * into v;
  if not found then raise exception 'NOT_FOUND'; end if;
  return to_jsonb(v);
end $$;
revoke all on function public.gst_invoice_cancel(uuid, text) from public, anon;
grant execute on function public.gst_invoice_cancel(uuid, text) to authenticated, service_role;

-- GST bills in a date range (newest first), and the seller block for printing.
create or replace function public.gst_invoices(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(to_jsonb(g) order by g.issued_on desc, g.number desc) from public.gst_invoice g
    where g.issued_on between p_from and p_to), '[]'::jsonb);
end $$;
revoke all on function public.gst_invoices(date, date) from public, anon;
grant execute on function public.gst_invoices(date, date) to authenticated, service_role;

create or replace function public.gst_seller() returns jsonb
language sql stable security definer set search_path to '' as $$
  select case when public.is_staff() then jsonb_build_object('name', 'KD Foods', 'gstin', s.business_gstin, 'address', s.gst_address,
    'contact', s.gst_contact, 'phone', s.business_phone, 'email', s.gst_email, 'state_code', s.state_code, 'state_name', s.state_name,
    'bank', s.gst_bank, 'terms', s.gst_terms) end
  from public.settings s limit 1
$$;
revoke all on function public.gst_seller() from public, anon;
grant execute on function public.gst_seller() to authenticated, service_role;

-- Events job (every 2 minutes, Oracle server): GST bills by themselves for shops with a GSTIN, for parchis 30 minutes to
-- 3 days old that never had one. A parchi whose bill was cancelled is left alone. Returns what it made and what it could not.
create or replace function public.gst_invoice_auto() returns jsonb
language plpgsql security definer set search_path to '' as $$
declare r record; v jsonb; v_made jsonb := '[]'::jsonb; v_missing jsonb := '[]'::jsonb;
begin
  if not (coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres' or public.is_admin()) then raise exception 'FORBIDDEN'; end if;
  for r in select c.id from public.cash_sale c join public.shop sh on sh.id = c.shop_id
            where coalesce(sh.gstin, '') <> '' and c.voided_at is null
              and c.created_at between now() - interval '3 days' and now() - interval '30 minutes'
              and not exists (select 1 from public.gst_invoice g where g.cash_sale_id = c.id)
            order by c.created_at limit 50 loop
    v := public.gst_invoice_make(r.id, null, null, null, true);
    if v ->> 'status' = 'missing' then v_missing := v_missing || jsonb_build_array(v); else v_made := v_made || jsonb_build_array(v); end if;
  end loop;
  return jsonb_build_object('made', v_made, 'missing', v_missing);
end $$;
revoke all on function public.gst_invoice_auto() from public, anon;
grant execute on function public.gst_invoice_auto() to authenticated, service_role;
