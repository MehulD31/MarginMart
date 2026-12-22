-- Scanned parchis (owner, 22 Dec 2026): how much of the day was cash, credit (baki) and online, saved with each scan and told in the Telegram summary.
alter table public.scan_slip add column if not exists pay_mode text check (pay_mode is null or pay_mode in ('cash', 'online', 'credit'));
alter table public.scan_slip add column if not exists cash_paise bigint not null default 0;
alter table public.scan_slip add column if not exists online_paise bigint not null default 0;
alter table public.scan_slip add column if not exists credit_paise bigint not null default 0;
alter table public.scan_batch add column if not exists cash_paise bigint not null default 0;
alter table public.scan_batch add column if not exists online_paise bigint not null default 0;
alter table public.scan_batch add column if not exists credit_paise bigint not null default 0;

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
             or (e ->> 'total_paise') !~ '^-?\d{1,12}$' and e ->> 'total_paise' is not null
             or coalesce(e ->> 'pay_mode', 'cash') not in ('cash', 'online', 'credit')
             or coalesce(e ->> 'cash_paise', '0') !~ '^\d{1,12}$' or coalesce(e ->> 'online_paise', '0') !~ '^\d{1,12}$' or coalesce(e ->> 'credit_paise', '0') !~ '^\d{1,12}$') then raise exception 'INVALID_INPUT'; end if;

  insert into public.scan_batch (day, file_name, file_hash, pages, extra_bills)
  values (p_day, left(p_file_name, 200), p_file_hash, p_pages, coalesce(p_extra, '[]'::jsonb)) returning id into v_id;
  insert into public.scan_slip (batch_id, page_no, bill_no, slip_date, shop_text, shop_roman, shop_id, total_paise, paid_paise, balance_paise, lines,
                                status, bill_id, bill_number, bill_total_paise, edited, reviewed, flags, pay_mode, cash_paise, online_paise, credit_paise)
  select v_id, coalesce((e ->> 'page')::int, 1), left(e ->> 'bill_no', 20), nullif(e ->> 'date', '')::date, left(coalesce(e ->> 'shop', ''), 120), left(e ->> 'shop_roman', 120),
         (select s.id from public.shop s where s.id = nullif(e ->> 'shop_id', '')::uuid),
         (e ->> 'total_paise')::bigint, (e ->> 'paid_paise')::bigint, (e ->> 'balance_paise')::bigint, coalesce(e -> 'lines', '[]'::jsonb),
         e ->> 'status', nullif(e ->> 'bill_id', '')::uuid, left(e ->> 'bill_number', 30), (e ->> 'bill_total_paise')::bigint,
         coalesce((e ->> 'edited')::boolean, false), coalesce((e ->> 'reviewed')::boolean, false), coalesce(e -> 'flags', '[]'::jsonb),
         coalesce(e ->> 'pay_mode', 'cash'), coalesce((e ->> 'cash_paise')::bigint, 0), coalesce((e ->> 'online_paise')::bigint, 0), coalesce((e ->> 'credit_paise')::bigint, 0)
    from jsonb_array_elements(p_slips) e;
  update public.scan_batch b set
    slips = (select count(*) from public.scan_slip where batch_id = v_id),
    total_paise = (select coalesce(sum(total_paise), 0) from public.scan_slip where batch_id = v_id),
    cash_paise = (select coalesce(sum(cash_paise), 0) from public.scan_slip where batch_id = v_id),
    online_paise = (select coalesce(sum(online_paise), 0) from public.scan_slip where batch_id = v_id),
    credit_paise = (select coalesce(sum(credit_paise), 0) from public.scan_slip where batch_id = v_id),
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
