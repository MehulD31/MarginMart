-- Scanned parchis (owner, 21 Dec 2026): the manager uploads the day's bill-book PDF; AI reads it; the manager checks and fixes; this stores the
-- result and what it was compared with. It only RECORDS and compares. It never creates a bill and never touches stock, khata or money.
create table if not exists public.scan_batch (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  file_name text not null check (length(file_name) between 1 and 200),
  file_hash text not null unique,                          -- the same file can be saved only once
  pages int not null check (pages between 1 and 80),
  slips int not null default 0,
  total_paise bigint not null default 0,
  matched int not null default 0,                          -- slip and app bill agree (shop and amount)
  differ int not null default 0,                           -- the shop has a bill that day, for another amount
  missing int not null default 0,                          -- slip has no bill in the app
  extra int not null default 0,                            -- app bills that no slip points at
  edited int not null default 0,                           -- slips the manager corrected
  extra_bills jsonb not null default '[]'::jsonb,
  notified_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists scan_batch_day_idx on public.scan_batch (day desc);

create table if not exists public.scan_slip (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.scan_batch(id) on delete cascade,
  page_no int not null,
  bill_no text,
  slip_date date,
  shop_text text not null default '',
  shop_roman text,
  shop_id uuid references public.shop(id),
  total_paise bigint,
  paid_paise bigint,
  balance_paise bigint,
  lines jsonb not null default '[]'::jsonb,
  status text not null check (status in ('match', 'amount', 'missing', 'unread')),
  bill_id uuid,
  bill_number text,
  bill_total_paise bigint,
  edited boolean not null default false,
  reviewed boolean not null default false,
  flags jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists scan_slip_batch_idx on public.scan_slip (batch_id, page_no);

alter table public.scan_batch enable row level security;
alter table public.scan_slip enable row level security;
drop policy if exists scan_batch_staff_read on public.scan_batch;
create policy scan_batch_staff_read on public.scan_batch for select using ((select public.is_staff()));
drop policy if exists scan_slip_staff_read on public.scan_slip;
create policy scan_slip_staff_read on public.scan_slip for select using ((select public.is_staff()));

-- Save one reviewed scan. p_slips: [{page, bill_no, date, shop, shop_roman, shop_id, total_paise, paid_paise, balance_paise, lines, status, bill_id,
-- bill_number, bill_total_paise, edited, reviewed, flags}]; p_extra: [{id, number, shop, total_paise}] (app bills with no slip). Same file twice = no-op.
create or replace function public.scan_save(p_day date, p_file_name text, p_file_hash text, p_pages int, p_slips jsonb, p_extra jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_id uuid; v_n int;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_day is null or p_day > (now() at time zone 'Asia/Kolkata')::date + 1 or p_day < (now() at time zone 'Asia/Kolkata')::date - 120 then raise exception 'INVALID_INPUT'; end if;
  if coalesce(p_file_hash, '') = '' or p_pages is null or p_pages < 1 or jsonb_typeof(p_slips) <> 'array' or jsonb_typeof(coalesce(p_extra, '[]'::jsonb)) <> 'array' then raise exception 'INVALID_INPUT'; end if;
  v_n := jsonb_array_length(p_slips);
  if v_n > 300 then raise exception 'INVALID_INPUT'; end if;
  select id into v_id from public.scan_batch where file_hash = p_file_hash;
  if v_id is not null then return jsonb_build_object('id', v_id, 'repeat', true); end if;
  if exists (select 1 from jsonb_array_elements(p_slips) e where coalesce(e ->> 'status', '') not in ('match', 'amount', 'missing', 'unread')
             or (e ->> 'total_paise') !~ '^-?\d{1,12}$' and e ->> 'total_paise' is not null) then raise exception 'INVALID_INPUT'; end if;

  insert into public.scan_batch (day, file_name, file_hash, pages, extra_bills)
  values (p_day, left(p_file_name, 200), p_file_hash, p_pages, coalesce(p_extra, '[]'::jsonb)) returning id into v_id;
  insert into public.scan_slip (batch_id, page_no, bill_no, slip_date, shop_text, shop_roman, shop_id, total_paise, paid_paise, balance_paise, lines,
                                status, bill_id, bill_number, bill_total_paise, edited, reviewed, flags)
  select v_id, coalesce((e ->> 'page')::int, 1), left(e ->> 'bill_no', 20), nullif(e ->> 'date', '')::date, left(coalesce(e ->> 'shop', ''), 120), left(e ->> 'shop_roman', 120),
         (select s.id from public.shop s where s.id = nullif(e ->> 'shop_id', '')::uuid),
         (e ->> 'total_paise')::bigint, (e ->> 'paid_paise')::bigint, (e ->> 'balance_paise')::bigint, coalesce(e -> 'lines', '[]'::jsonb),
         e ->> 'status', nullif(e ->> 'bill_id', '')::uuid, left(e ->> 'bill_number', 30), (e ->> 'bill_total_paise')::bigint,
         coalesce((e ->> 'edited')::boolean, false), coalesce((e ->> 'reviewed')::boolean, false), coalesce(e -> 'flags', '[]'::jsonb)
    from jsonb_array_elements(p_slips) e;
  update public.scan_batch b set
    slips = (select count(*) from public.scan_slip where batch_id = v_id),
    total_paise = (select coalesce(sum(total_paise), 0) from public.scan_slip where batch_id = v_id),
    matched = (select count(*) from public.scan_slip where batch_id = v_id and status = 'match'),
    differ = (select count(*) from public.scan_slip where batch_id = v_id and status = 'amount'),
    missing = (select count(*) from public.scan_slip where batch_id = v_id and status = 'missing'),
    edited = (select count(*) from public.scan_slip where batch_id = v_id and edited),
    extra = jsonb_array_length(coalesce(p_extra, '[]'::jsonb))
   where b.id = v_id;
  return jsonb_build_object('id', v_id, 'repeat', false, 'slips', v_n);
end $$;
revoke all on function public.scan_save(date, text, text, int, jsonb, jsonb) from public, anon;
grant execute on function public.scan_save(date, text, text, int, jsonb, jsonb) to authenticated, service_role;

-- The page photos (private; staff only)
insert into storage.buckets (id, name, public) values ('scans', 'scans', false) on conflict (id) do nothing;
drop policy if exists scans_staff_insert on storage.objects;
create policy scans_staff_insert on storage.objects for insert to authenticated with check (bucket_id = 'scans' and (select public.is_staff()));
drop policy if exists scans_staff_read on storage.objects;
create policy scans_staff_read on storage.objects for select to authenticated using (bucket_id = 'scans' and (select public.is_staff()));
