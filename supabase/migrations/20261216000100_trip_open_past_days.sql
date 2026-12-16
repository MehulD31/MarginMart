-- Loading could not be added for an older day (13 Dec, opened on 16 Dec): trip_open only allowed yesterday on.
-- Allow the last 30 days so a forgotten load can be entered later. Rest of the function is unchanged. Re-runnable.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.trip_open(uuid, date, boolean)'::regprocedure);
  if position($a$::date - 30 or p_date >$a$ in d) > 0 then return; end if;
  if position($a$::date - 1 or p_date >$a$ in d) = 0 then raise exception 'trip_open body changed, not patching'; end if;
  d := replace(d, $a$::date - 1 or p_date >$a$, $b$::date - 30 or p_date >$b$);
  execute d;
end $$;
