-- Scan parchis (owner, 22 Dec 2026: "came back should also change"): when Save fills the truck's Came back from the parchis (or finds cases
-- sold with no parchi), one line about it is kept on the scan and shown in the Telegram summary.
alter table public.scan_batch add column if not exists trip_note text check (trip_note is null or length(trip_note) <= 300);
create or replace function public.scan_note(p_id uuid, p_note text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  update public.scan_batch set trip_note = left(nullif(trim(p_note), ''), 300) where id = p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
end $$;
revoke all on function public.scan_note(uuid, text) from public, anon;
grant execute on function public.scan_note(uuid, text) to authenticated, service_role;
