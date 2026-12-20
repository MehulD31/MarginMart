-- Bank statements (owner, 19 Dec 2026): upload the statement of each bank account (Fortifit = old, KD Foods = current) every ~5 days;
-- the credits are matched to the shop that paid by cheque and that shop's khata goes down. Nothing touches a khata until the owner
-- confirms a line (bank_apply). Cheques never entered in the app get a cleared cheque row, so Money / Khata / Cheques all agree.

create table if not exists public.bank_statement (
  id uuid primary key default gen_random_uuid(),
  account text not null check (account in ('fortifit', 'kdfoods')),
  file_name text not null check (length(file_name) between 1 and 200),
  file_hash text not null,
  date_from date, date_to date,
  lines int not null default 0,        -- credit lines in the file
  new_lines int not null default 0,    -- of those, not seen in an earlier upload
  uploaded_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (account, file_hash)
);

create table if not exists public.bank_line (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.bank_statement(id),
  account text not null check (account in ('fortifit', 'kdfoods')),
  txn_date date not null,
  narration text not null default '',
  ref text not null default '',
  cheque_no text check (cheque_no is null or cheque_no ~ '^\d{6}$'),
  credit_paise bigint not null check (credit_paise > 0 and credit_paise <= 1000000000),
  line_key text not null unique,        -- same line in an overlapping upload is stored once
  status text not null default 'new' check (status in ('new', 'applied', 'ignored')),
  shop_id uuid references public.shop(id),
  cheque_id uuid references public.cheque(id),
  ledger_entry_id uuid references public.ledger_entry(id),
  made_cheque boolean not null default false,   -- true: apply created the cheque row; false: it cleared one already entered in the app
  applied_at timestamptz, applied_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists bank_line_status_idx on public.bank_line (status, txn_date desc);

alter table public.bank_statement enable row level security;
alter table public.bank_line enable row level security;
drop policy if exists bank_statement_admin_read on public.bank_statement;
create policy bank_statement_admin_read on public.bank_statement for select using ((select public.auth_role()) = 'admin');
drop policy if exists bank_line_admin_read on public.bank_line;
create policy bank_line_admin_read on public.bank_line for select using ((select public.auth_role()) = 'admin');
drop trigger if exists bank_line_audit on public.bank_line;
create trigger bank_line_audit after insert or update or delete on public.bank_line for each row execute function public.audit_row();

-- Store the credit lines of one file. p_lines: [{date, narration, ref, cheque_no, credit_paise, key}]. Same file twice = no-op.
create or replace function public.bank_import(p_account text, p_file_name text, p_file_hash text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_id uuid; v_new int; v_n int;
begin
  if (select public.auth_role()) <> 'admin' then raise exception 'FORBIDDEN'; end if;
  if p_account not in ('fortifit', 'kdfoods') or coalesce(p_file_hash, '') = '' or jsonb_typeof(p_lines) <> 'array' then raise exception 'INVALID_INPUT'; end if;
  v_n := jsonb_array_length(p_lines);
  if v_n > 5000 then raise exception 'INVALID_INPUT'; end if;
  if exists (select 1 from public.bank_statement where account = p_account and file_hash = p_file_hash) then
    return jsonb_build_object('repeat', true, 'lines', v_n, 'new_lines', 0);
  end if;
  insert into public.bank_statement (account, file_name, file_hash, lines)
  values (p_account, left(p_file_name, 200), p_file_hash, v_n) returning id into v_id;
  insert into public.bank_line (statement_id, account, txn_date, narration, ref, cheque_no, credit_paise, line_key)
  select v_id, p_account, (e ->> 'date')::date, left(coalesce(e ->> 'narration', ''), 300), left(coalesce(e ->> 'ref', ''), 100),
         nullif(e ->> 'cheque_no', ''), (e ->> 'credit_paise')::bigint, p_account || '|' || (e ->> 'key')
    from jsonb_array_elements(p_lines) e
  on conflict (line_key) do nothing;
  get diagnostics v_new = row_count;
  update public.bank_statement s set new_lines = v_new,
    date_from = (select min(txn_date) from public.bank_line where statement_id = v_id),
    date_to = (select max(txn_date) from public.bank_line where statement_id = v_id)
   where s.id = v_id;
  return jsonb_build_object('repeat', false, 'statement_id', v_id, 'lines', v_n, 'new_lines', v_new);
end $$;

-- Strike one credit off a shop's khata. Safe to call twice (second call returns repeat).
create or replace function public.bank_apply(p_line uuid, p_shop uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare l public.bank_line; c public.cheque; v_acc uuid; v_entry uuid; v_chq uuid; v_at timestamptz; v_bal record; v_made boolean := false;
begin
  if (select public.auth_role()) <> 'admin' then raise exception 'FORBIDDEN'; end if;
  select * into l from public.bank_line where id = p_line for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if l.status = 'applied' then return jsonb_build_object('id', l.id, 'repeat', true); end if;
  if not exists (select 1 from public.shop where id = p_shop) then raise exception 'NOT_FOUND'; end if;
  select id into v_acc from public.money_account where kind = 'company' and active order by name limit 1;
  if v_acc is null then raise exception 'INVALID_INPUT'; end if;
  v_at := (l.txn_date::timestamp + time '12:00') at time zone 'Asia/Kolkata';

  -- a cheque the app already knows (same number, amount, shop and still open): just clear it
  if l.cheque_no is not null then
    select * into c from public.cheque
     where cheque_no = l.cheque_no and amount_paise = l.credit_paise and shop_id = p_shop and status in ('in_hand', 'deposited')
     order by created_at limit 1 for update;
  end if;
  if c.id is not null then
    update public.cheque set status = 'cleared', account_id = v_acc, deposited_at = coalesce(deposited_at, v_at), cleared_at = v_at, closed_at = now() where id = c.id;
    perform public._set_payment_account('payment', c.ledger_entry_id, v_acc, auth.uid());
    v_chq := c.id; v_entry := c.ledger_entry_id;
  else
    insert into public.ledger_entry (shop_id, type, amount_paise, payment_mode, note, created_by)
    values (p_shop, 'payment', -l.credit_paise, 'cheque'::text::public.pay_mode,
            left('Bank statement ' || to_char(l.txn_date, 'DD Mon YYYY') || ' · ' || l.narration, 200), auth.uid())
    returning id into v_entry;
    insert into public.cheque (action_id, shop_id, amount_paise, cheque_no, bank, cheque_date, note, ledger_entry_id, status, account_id,
                               deposited_at, cleared_at, closed_at)
    values (gen_random_uuid(), p_shop, l.credit_paise, coalesce(l.cheque_no, '000000'),
            case when l.cheque_no is null then 'Statement ' || left(l.id::text, 8) else 'Bank statement' end,
            l.txn_date, left('Bank statement: ' || l.narration, 200), v_entry, 'cleared', v_acc, v_at, v_at, now())
    returning id into v_chq;
    perform public._set_payment_account('payment', v_entry, v_acc, auth.uid());
    v_made := true;
  end if;
  update public.bank_line set status = 'applied', shop_id = p_shop, cheque_id = v_chq, ledger_entry_id = v_entry, made_cheque = v_made,
         applied_at = now(), applied_by = auth.uid() where id = l.id;
  select * into v_bal from public.shop_balance(p_shop);
  return jsonb_build_object('id', l.id, 'repeat', false, 'balance_paise', v_bal.balance);
end $$;

-- Take a mistaken match back: the khata goes up again and the line is open again.
create or replace function public.bank_undo(p_line uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare l public.bank_line; v_rev uuid;
begin
  if (select public.auth_role()) <> 'admin' then raise exception 'FORBIDDEN'; end if;
  select * into l from public.bank_line where id = p_line for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if l.status <> 'applied' then return jsonb_build_object('id', l.id, 'repeat', true); end if;
  if l.made_cheque then
    insert into public.ledger_entry (shop_id, type, amount_paise, reverses_id, note, created_by)
    values (l.shop_id, 'reversal', l.credit_paise, l.ledger_entry_id, 'Bank statement match undone', auth.uid()) returning id into v_rev;
    update public.cheque set status = 'returned', reason = 'Bank statement match undone', reversal_entry_id = v_rev, closed_at = now() where id = l.cheque_id;
  else
    update public.cheque set status = 'deposited', cleared_at = null, closed_at = null where id = l.cheque_id;
  end if;
  update public.bank_line set status = 'new', shop_id = null, cheque_id = null, ledger_entry_id = null, made_cheque = false, applied_at = null, applied_by = null where id = l.id;
  return jsonb_build_object('id', l.id, 'repeat', false);
end $$;

-- "Not a customer cheque" (a refund, a transfer between own accounts...): hide it, or bring it back.
create or replace function public.bank_ignore(p_line uuid, p_ignore boolean)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if (select public.auth_role()) <> 'admin' then raise exception 'FORBIDDEN'; end if;
  update public.bank_line set status = case when p_ignore then 'ignored' else 'new' end where id = p_line and status <> 'applied';
end $$;

revoke all on function public.bank_import(text, text, text, jsonb), public.bank_apply(uuid, uuid), public.bank_undo(uuid), public.bank_ignore(uuid, boolean) from public, anon;
grant execute on function public.bank_import(text, text, text, jsonb), public.bank_apply(uuid, uuid), public.bank_undo(uuid), public.bank_ignore(uuid, boolean) to authenticated, service_role;
