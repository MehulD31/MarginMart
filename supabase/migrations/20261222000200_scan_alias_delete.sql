-- Scanned parchis (owner, 22 Dec 2026):
-- 1. scan_alias: what the manager linked once is remembered. A shop name as written on the parchi (Hindi or English) -> the shop in the app;
--    an item as written ("A.F", "टेट्रा पेक") -> the product in the price list. The next scan links them by itself.
-- 2. scan_delete: delete a saved scan (its slips go with it). Bills that were entered from it stay: they are real bills.
create table if not exists public.scan_alias (
  kind text not null check (kind in ('shop', 'item')),
  key text not null check (length(key) between 1 and 120),
  ref_id uuid not null,                                   -- shop.id or variant.id
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (kind, key)
);
alter table public.scan_alias enable row level security;
drop policy if exists scan_alias_staff_read on public.scan_alias;
create policy scan_alias_staff_read on public.scan_alias for select using ((select public.is_staff()));

create or replace function public.scan_alias_set(p_kind text, p_key text, p_ref uuid)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_kind not in ('shop', 'item') or coalesce(trim(p_key), '') = '' or length(p_key) > 120 or p_ref is null then raise exception 'INVALID_INPUT'; end if;
  if p_kind = 'shop' and not exists (select 1 from public.shop where id = p_ref) then raise exception 'NOT_FOUND'; end if;
  if p_kind = 'item' and not exists (select 1 from public.variant where id = p_ref) then raise exception 'NOT_FOUND'; end if;
  insert into public.scan_alias (kind, key, ref_id) values (p_kind, trim(p_key), p_ref)
  on conflict (kind, key) do update set ref_id = excluded.ref_id, updated_by = auth.uid(), updated_at = now();
end $$;

create or replace function public.scan_delete(p_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare b public.scan_batch;
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  select * into b from public.scan_batch where id = p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  delete from public.scan_batch where id = p_id;          -- scan_slip rows go with it (on delete cascade)
  insert into public.audit_log (actor, table_name, row_id, action, before)
  values (auth.uid(), 'scan_batch', p_id, 'scan_delete', jsonb_build_object('day', b.day, 'file_name', b.file_name, 'slips', b.slips, 'total_paise', b.total_paise));
  return jsonb_build_object('id', p_id, 'file_hash', b.file_hash, 'day', b.day, 'pages', b.pages);
end $$;

revoke all on function public.scan_alias_set(text, text, uuid), public.scan_delete(uuid) from public, anon;
grant execute on function public.scan_alias_set(text, text, uuid), public.scan_delete(uuid) to authenticated, service_role;

drop policy if exists scans_staff_delete on storage.objects;
create policy scans_staff_delete on storage.objects for delete to authenticated using (bucket_id = 'scans' and (select public.is_staff()));
