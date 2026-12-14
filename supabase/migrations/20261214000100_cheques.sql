-- Cheques (owner, 14 Dec 2026: "in parchi we also receive cheques: cheque date and other details, and a notification when the
-- cheque date is near"). A cheque is a payment the moment it is received (the shop's khata goes down), money only when it clears.
--   received  -> ledger_entry type 'payment', payment_mode 'cheque' (khata down) + a cheque row (status in_hand)
--   deposited -> which bank account it went into (payment_account), deposited_at
--   cleared   -> counts as money in that account from cleared_at (_money_payments)
--   bounced / returned -> a reversal entry puts the amount back on the khata
-- A parchi paid by cheque is saved with payment_mode 'cheque' and nothing received in cash (received_paise 0), so cash and UPI
-- totals, truck cash handover and money accounts never count a cheque that has not cleared.

alter type public.pay_mode add value if not exists 'cheque';

alter table public.cash_sale drop constraint if exists cash_sale_payment_mode_check;
alter table public.cash_sale add constraint cash_sale_payment_mode_check check (payment_mode = any (array['cash', 'upi', 'cheque']));

create table if not exists public.cheque (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null unique,                         -- the save's action id: a retried save never makes two
  shop_id uuid not null references public.shop(id),
  amount_paise bigint not null check (amount_paise > 0 and amount_paise <= 100000000),
  cheque_no text not null check (cheque_no ~ '^\d{6}$'),
  bank text not null check (length(trim(bank)) between 2 and 60),
  cheque_date date not null,
  party text check (party is null or length(party) <= 80),
  note text check (note is null or length(note) <= 200),
  cash_sale_id uuid references public.cash_sale(id) on delete set null,
  ledger_entry_id uuid not null references public.ledger_entry(id),
  status text not null default 'in_hand' check (status in ('in_hand', 'deposited', 'cleared', 'bounced', 'returned')),
  account_id uuid references public.money_account(id),
  deposited_at timestamptz, cleared_at timestamptz, closed_at timestamptz,
  reason text check (reason is null or length(reason) <= 200),
  reversal_entry_id uuid references public.ledger_entry(id),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists cheque_one_per_number on public.cheque (shop_id, lower(trim(bank)), cheque_no) where status not in ('returned');
create index if not exists cheque_open_idx on public.cheque (cheque_date) where status in ('in_hand', 'deposited');
alter table public.cheque enable row level security;
drop policy if exists cheque_staff_read on public.cheque;
create policy cheque_staff_read on public.cheque for select using ((select public.is_staff()));
drop trigger if exists cheque_audit on public.cheque;
create trigger cheque_audit after insert or update or delete on public.cheque for each row execute function public.audit_row();

-- bills may now be saved as paid by cheque
do $$ declare s text; begin
  select pg_get_functiondef('public.counter_sale_save(uuid,uuid,uuid,text,jsonb,bigint,uuid)'::regprocedure) into s;
  if position('if p_mode not in (''cash'', ''upi'') then' in s) = 0 then raise exception 'counter_sale_save pattern missing'; end if;
  execute replace(s, 'if p_mode not in (''cash'', ''upi'') then', 'if p_mode not in (''cash'', ''upi'', ''cheque'') then');
  -- night report: cheques received today, apart from cash and UPI
  select pg_get_functiondef('public.ops_daily(date)'::regprocedure) into s;
  if position('''upi_paise'', coalesce((select amt from pay where mode = ''upi''), 0)),' in s) = 0 then raise exception 'ops_daily pattern missing'; end if;
  execute replace(s, '''upi_paise'', coalesce((select amt from pay where mode = ''upi''), 0)),',
    '''upi_paise'', coalesce((select amt from pay where mode = ''upi''), 0), ''cheque_paise'', coalesce((select amt from pay where mode = ''cheque''), 0)),');
end $$;

-- Money received: a cheque counts only once cleared, on the day it cleared, in the account it was deposited into.
create or replace function public._money_payments(p_from date, p_to date)
 returns table(kind text, ref_id uuid, at timestamp with time zone, number text, shop text, mode text, amount_paise bigint, account_id uuid, account text, account_kind text, explicit boolean)
 language sql stable security definer set search_path to ''
as $function$
  with src as (
    select 'counter_sale'::text kind, c.id ref_id, c.created_at at, c.number, s.name shop, c.payment_mode mode, c.cash_in_paise amount_paise
      from public.cash_sale c join public.shop s on s.id = c.shop_id
     where c.voided_at is null and c.cash_in_paise > 0
    union all
    select 'payment', l.id, coalesce(ch.cleared_at, l.created_at),
           coalesce('UPI ' || l.upi_ref, 'Cheque ' || ch.cheque_no || ' · ' || ch.bank, 'Khata payment'), s.name, l.payment_mode::text, -l.amount_paise
      from public.ledger_entry l join public.shop s on s.id = l.shop_id
      left join public.cheque ch on ch.ledger_entry_id = l.id
     where l.type = 'payment' and not exists (select 1 from public.ledger_entry r where r.reverses_id = l.id)
       and (l.payment_mode::text <> 'cheque' or ch.status = 'cleared'))
  select src.kind, src.ref_id, src.at, src.number, src.shop, src.mode, src.amount_paise,
         a.id, a.name, a.kind, pa.account_id is not null
    from src
    left join public.payment_account pa on pa.kind = src.kind and pa.ref_id = src.ref_id
    left join public.money_account a on a.id = coalesce(pa.account_id, public._money_default(src.mode))
   where (p_from is null or src.at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
     and (p_to is null or src.at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata'))
   order by src.at desc
$function$;

-- Receive a cheque from a shop (khata payment, or the payment of bill p_cash_sale). Safe to call again with the same action.
create or replace function public.cheque_receive(p_action uuid, p_shop uuid, p_amount bigint, p_no text, p_bank text, p_date date,
  p_party text default null, p_note text default null, p_cash_sale uuid default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_id uuid; v_entry uuid; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_bal record; v_no text := trim(p_no); v_bank text := trim(p_bank);
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select id into v_id from public.cheque where action_id = p_action;
  if v_id is not null then return jsonb_build_object('id', v_id, 'repeat', true); end if;
  if p_action is null or p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'INVALID_INPUT'; end if;
  if v_no !~ '^\d{6}$' then raise exception 'CHEQUE_NO_BAD'; end if;
  if length(coalesce(v_bank, '')) < 2 or length(v_bank) > 60 then raise exception 'CHEQUE_BANK_BAD'; end if;
  -- a cheque is valid for 3 months from its date; more than 6 months ahead is a typo
  if p_date is null or p_date < v_today - 90 or p_date > v_today + 180 then raise exception 'CHEQUE_DATE_BAD'; end if;
  if not exists (select 1 from public.shop where id = p_shop) then raise exception 'NOT_FOUND'; end if;
  if p_cash_sale is not null and not exists (select 1 from public.cash_sale where id = p_cash_sale and shop_id = p_shop) then raise exception 'NOT_FOUND'; end if;
  if exists (select 1 from public.cheque where shop_id = p_shop and lower(trim(bank)) = lower(v_bank) and cheque_no = v_no and status <> 'returned') then
    raise exception 'CHEQUE_DUPLICATE';
  end if;
  insert into public.ledger_entry (shop_id, type, amount_paise, payment_mode, cash_sale_id, note, created_by)
  values (p_shop, 'payment', -p_amount, 'cheque'::text::public.pay_mode, null,
          left('Cheque ' || v_no || ' · ' || v_bank || ' · ' || to_char(p_date, 'DD Mon YYYY')
               || coalesce(' · bill ' || (select number from public.cash_sale where id = p_cash_sale), ''), 200), auth.uid())
  returning id into v_entry;
  insert into public.cheque (action_id, shop_id, amount_paise, cheque_no, bank, cheque_date, party, note, cash_sale_id, ledger_entry_id)
  values (p_action, p_shop, p_amount, v_no, v_bank, p_date, nullif(trim(left(p_party, 80)), ''), nullif(trim(left(p_note, 200)), ''), p_cash_sale, v_entry)
  returning id into v_id;
  select * into v_bal from public.shop_balance(p_shop);
  return jsonb_build_object('id', v_id, 'repeat', false, 'balance_paise', v_bal.balance);
end $$;
revoke all on function public.cheque_receive(uuid, uuid, bigint, text, text, date, text, text, uuid) from public, anon;
grant execute on function public.cheque_receive(uuid, uuid, bigint, text, text, date, text, text, uuid) to authenticated, service_role;

-- A parchi paid (fully or partly) by cheque, in one step: the bill, then the cheque against it. p_amount null = the bill total.
create or replace function public.counter_sale_save_cheque(p_id uuid, p_action uuid, p_shop uuid, p_lines jsonb, p_discount bigint,
  p_plan uuid, p_day date, p_amount bigint, p_cheque jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r jsonb; v_total bigint; v_amt bigint; c jsonb;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_cheque) <> 'object' then raise exception 'INVALID_INPUT'; end if;
  r := public.counter_sale_save_dated(p_id, p_action, p_shop, 'cheque', p_lines, null, p_discount, p_plan, p_day, 0);
  v_total := (select total_paise from public.cash_sale where id = (r ->> 'id')::uuid);
  v_amt := coalesce(p_amount, v_total);
  if v_amt > v_total then raise exception 'PAID_MORE_THAN_BILL'; end if;
  if v_amt <= 0 then raise exception 'INVALID_INPUT'; end if;
  c := public.cheque_receive(p_action, p_shop, v_amt, p_cheque ->> 'no', p_cheque ->> 'bank', (p_cheque ->> 'date')::date,
                             p_cheque ->> 'party', null, (r ->> 'id')::uuid);
  return r || jsonb_build_object('cheque_id', c ->> 'id', 'cheque_paise', v_amt);
end $$;
revoke all on function public.counter_sale_save_cheque(uuid, uuid, uuid, jsonb, bigint, uuid, date, bigint, jsonb) from public, anon;
grant execute on function public.counter_sale_save_cheque(uuid, uuid, uuid, jsonb, bigint, uuid, date, bigint, jsonb) to authenticated, service_role;

-- Move a cheque on: deposited (into an account), cleared, bounced or returned (with a reason; the amount goes back on the khata).
create or replace function public.cheque_set(p_id uuid, p_status text, p_account uuid default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare c public.cheque; v_acc uuid; v_rev uuid;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into c from public.cheque where id = p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if c.status = p_status then return jsonb_build_object('id', c.id, 'status', c.status, 'repeat', true); end if;
  if p_status = 'deposited' then
    if c.status <> 'in_hand' then raise exception 'CHEQUE_STATE'; end if;
    v_acc := coalesce(p_account, c.account_id, public._money_default('upi'));
    perform public._money_check(v_acc);
    update public.cheque set status = 'deposited', account_id = v_acc, deposited_at = now() where id = c.id;
    perform public._set_payment_account('payment', c.ledger_entry_id, v_acc, auth.uid());
  elsif p_status = 'cleared' then
    if c.status not in ('in_hand', 'deposited') then raise exception 'CHEQUE_STATE'; end if;
    v_acc := coalesce(p_account, c.account_id, public._money_default('upi'));
    perform public._money_check(v_acc);
    update public.cheque set status = 'cleared', account_id = v_acc, deposited_at = coalesce(deposited_at, now()), cleared_at = now(), closed_at = now() where id = c.id;
    perform public._set_payment_account('payment', c.ledger_entry_id, v_acc, auth.uid());
  elsif p_status in ('bounced', 'returned') then
    if c.status not in ('in_hand', 'deposited', 'cleared') or (p_status = 'returned' and c.status <> 'in_hand') then raise exception 'CHEQUE_STATE'; end if;
    if coalesce(trim(p_reason), '') = '' then raise exception 'INVALID_INPUT'; end if;
    insert into public.ledger_entry (shop_id, type, amount_paise, reverses_id, note, created_by)
    values (c.shop_id, 'reversal', c.amount_paise, c.ledger_entry_id,
            left(case when p_status = 'bounced' then 'Cheque bounced ' else 'Cheque returned ' end || c.cheque_no || ': ' || trim(p_reason), 200), auth.uid())
    returning id into v_rev;
    update public.cheque set status = p_status, reason = left(trim(p_reason), 200), reversal_entry_id = v_rev, closed_at = now() where id = c.id;
  else
    raise exception 'INVALID_INPUT';
  end if;
  return jsonb_build_object('id', c.id, 'status', p_status, 'repeat', false);
end $$;
revoke all on function public.cheque_set(uuid, text, uuid, text) from public, anon;
grant execute on function public.cheque_set(uuid, text, uuid, text) to authenticated, service_role;

-- The Cheques page: every open cheque, plus closed ones from the last 120 days.
create or replace function public.cheques_list() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'shop_id', c.shop_id, 'shop', s.name, 'locality', s.locality, 'phone', s.phone, 'amount_paise', c.amount_paise,
      'cheque_no', c.cheque_no, 'bank', c.bank, 'cheque_date', c.cheque_date, 'party', c.party, 'status', c.status,
      'bill', cs.number, 'account', a.name, 'received_at', c.created_at, 'deposited_at', c.deposited_at, 'cleared_at', c.cleared_at,
      'closed_at', c.closed_at, 'reason', c.reason, 'days', c.cheque_date - v_today,
      'shop_bounces', (select count(*) from public.cheque b where b.shop_id = c.shop_id and b.status = 'bounced'))
      order by c.cheque_date, c.created_at)
    from public.cheque c join public.shop s on s.id = c.shop_id
    left join public.cash_sale cs on cs.id = c.cash_sale_id left join public.money_account a on a.id = c.account_id
   where c.status in ('in_hand', 'deposited') or c.closed_at > now() - interval '120 days'), '[]'::jsonb);
end $$;
revoke all on function public.cheques_list() from public, anon;
grant execute on function public.cheques_list() to authenticated, service_role;

-- For the morning Telegram report: what needs doing about cheques today.
--   deposit: in hand, date today or past (bank it today); soon: in hand, date in 1-2 days; uncleared: deposited 3+ days ago, not
--   marked cleared or bounced; expiring: in hand, date more than 80 days ago (a cheque is valid 3 months).
create or replace function public.cheques_due() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not (public.is_staff() or coalesce(auth.jwt() ->> 'role', '') = 'service_role' or current_user = 'postgres') then raise exception 'FORBIDDEN'; end if;
  return (with c as (
      select c.*, s.name shop, s.phone, c.cheque_date - v_today days from public.cheque c join public.shop s on s.id = c.shop_id where c.status in ('in_hand', 'deposited')),
    j as (select c.*, jsonb_build_object('shop', c.shop, 'phone', c.phone, 'amount_paise', c.amount_paise, 'cheque_no', c.cheque_no, 'bank', c.bank,
                 'cheque_date', c.cheque_date, 'days', c.days, 'deposited_at', c.deposited_at) o from c)
    select jsonb_build_object(
      'today', v_today,
      'in_hand', jsonb_build_object('count', (select count(*) from c where status = 'in_hand'), 'paise', (select coalesce(sum(amount_paise), 0) from c where status = 'in_hand')),
      'deposit', coalesce((select jsonb_agg(o order by cheque_date) from j where status = 'in_hand' and days <= 0 and days >= -80), '[]'::jsonb),
      'soon', coalesce((select jsonb_agg(o order by cheque_date) from j where status = 'in_hand' and days between 1 and 2), '[]'::jsonb),
      'uncleared', coalesce((select jsonb_agg(o order by deposited_at) from j where status = 'deposited' and deposited_at < now() - interval '3 days'), '[]'::jsonb),
      'expiring', coalesce((select jsonb_agg(o order by cheque_date) from j where status = 'in_hand' and days < -80), '[]'::jsonb)));
end $$;
revoke all on function public.cheques_due() from public, anon;
grant execute on function public.cheques_due() to authenticated, service_role;
