-- Scan parchis, "Save scan = enter the day" (owner, 22 Dec 2026): each parchi records what Save did with it.
-- matched = its bill was already in the app; corrected = it was in the app with another amount, the scan took the app bill's numbers;
-- made = its bill was made from the scan (on Save, or with "Enter as parchi"). The Telegram summary counts them.
alter table public.scan_slip add column if not exists outcome text check (outcome is null or outcome in ('matched', 'corrected', 'made'));
do $do$ declare d text; begin
  d := pg_get_functiondef('public.scan_save(date,text,text,integer,jsonb,jsonb,text)'::regprocedure);
  d := replace(d, $q$credit_paise, cheque_paise)$q$, $q$credit_paise, cheque_paise, outcome)$q$);
  d := replace(d, $q$coalesce((e ->> 'cheque_paise')::bigint, 0)
    from$q$, $q$coalesce((e ->> 'cheque_paise')::bigint, 0),
         case when e ->> 'outcome' in ('matched', 'corrected', 'made') then e ->> 'outcome' end
    from$q$);
  if d not like '%cheque_paise, outcome)%' or d not like '%then e ->> ''outcome'' end%' then raise exception 'scan_save patch failed'; end if;
  execute d;
end $do$;
