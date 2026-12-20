-- Bank statement lines (owner, 20 Dec 2026):
-- 1. a line can be entered by hand (the first clean-up of cheques), so it has no statement file: statement_id may be empty;
-- 2. when a statement is uploaded later, a cheque credit that is already stored (same account, date, amount and cheque number) is skipped,
--    even if the file's text differs (a PDF wraps names differently each time), so one cheque can never be struck off twice.
alter table public.bank_line alter column statement_id drop not null;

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
   where not exists (select 1 from public.bank_line x
                      where nullif(e ->> 'cheque_no', '') is not null and x.account = p_account and x.cheque_no = nullif(e ->> 'cheque_no', '')
                        and x.credit_paise = (e ->> 'credit_paise')::bigint and x.txn_date = (e ->> 'date')::date)
  on conflict (line_key) do nothing;
  get diagnostics v_new = row_count;
  update public.bank_statement s set new_lines = v_new,
    date_from = (select min(txn_date) from public.bank_line where statement_id = v_id),
    date_to = (select max(txn_date) from public.bank_line where statement_id = v_id)
   where s.id = v_id;
  return jsonb_build_object('repeat', false, 'statement_id', v_id, 'lines', v_n, 'new_lines', v_new);
end $$;
revoke all on function public.bank_import(text, text, text, jsonb) from public, anon;
grant execute on function public.bank_import(text, text, text, jsonb) to authenticated, service_role;
