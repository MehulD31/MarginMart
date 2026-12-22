-- Scan parchis (owner, 22 Dec 2026): "How paid" has the same choices as a bill: cash, online, cheque, cash + online, part paid (rest baki), baki.
-- The scan keeps cheque money apart; 'mixed' = cash + online on one bill; 'part' is stored as 'credit' with the cash part.
-- A bill entered from a parchi is linked to the scan by its bill id (status 'match'), so the saved scan shows which bill it became.
alter table public.scan_slip drop constraint if exists scan_slip_pay_mode_check;
alter table public.scan_slip add constraint scan_slip_pay_mode_check check (pay_mode is null or pay_mode in ('cash', 'online', 'credit', 'cheque', 'mixed'));
alter table public.scan_slip add column if not exists cheque_paise bigint not null default 0;
alter table public.scan_batch add column if not exists cheque_paise bigint not null default 0;
do $do$ declare d text; begin
  d := pg_get_functiondef('public.scan_save(date,text,text,integer,jsonb,jsonb,text)'::regprocedure);
  d := replace(d, $q$not in ('cash', 'online', 'credit')$q$, $q$not in ('cash', 'online', 'credit', 'cheque', 'mixed')$q$);
  d := replace(d, $q$or coalesce(e ->> 'credit_paise', '0') !~ '^\d{1,12}$')$q$, $q$or coalesce(e ->> 'credit_paise', '0') !~ '^\d{1,12}$' or coalesce(e ->> 'cheque_paise', '0') !~ '^\d{1,12}$')$q$);
  d := replace(d, $q$pay_mode, cash_paise, online_paise, credit_paise)$q$, $q$pay_mode, cash_paise, online_paise, credit_paise, cheque_paise)$q$);
  d := replace(d, $q$coalesce((e ->> 'credit_paise')::bigint, 0)
    from$q$, $q$coalesce((e ->> 'credit_paise')::bigint, 0), coalesce((e ->> 'cheque_paise')::bigint, 0)
    from$q$);
  d := replace(d, $q$    matched = (select count(*)$q$, $q$    cheque_paise = (select coalesce(sum(cheque_paise), 0) from public.scan_slip where batch_id = v_id),
    matched = (select count(*)$q$);
  if d not like '%cheque_paise = (select%' or d not like '%''cheque_paise'')::bigint, 0)%' or d not like '%''cheque'', ''mixed''%' then raise exception 'scan_save patch failed'; end if;
  execute d;
end $do$;
