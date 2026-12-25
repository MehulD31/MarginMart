-- GSTIN lookup cache (owner, 25 Dec 2026): the buyer's details fetched through the GST number are kept, so each GSTIN costs one lookup
-- (the lookup service gives a limited number of free ones) and a repeat GST bill for the same shop is instant. Refreshed after 30 days or on demand.
create table if not exists public.gstin_cache (
  gstin text primary key check (gstin ~ '^[0-9A-Z]{15}$'),
  data jsonb not null,                       -- the parsed details (src/shared/gst/gstinLookup.js)
  status text,                               -- 'Active' / 'Cancelled' ... as the GST network says
  fetched_at timestamptz not null default now(),
  fetched_by uuid default auth.uid()
);
alter table public.gstin_cache enable row level security;
drop policy if exists gstin_cache_staff_read on public.gstin_cache;
create policy gstin_cache_staff_read on public.gstin_cache for select using ((select public.is_staff()));

create or replace function public.gstin_cache_put(p_gstin text, p_data jsonb)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_staff() then raise exception 'FORBIDDEN'; end if;
  if p_gstin is null or p_gstin !~ '^[0-9A-Z]{15}$' or jsonb_typeof(p_data) <> 'object' or coalesce(p_data ->> 'gstin', p_gstin) <> p_gstin then raise exception 'INVALID_INPUT'; end if;
  insert into public.gstin_cache (gstin, data, status) values (p_gstin, p_data, left(p_data ->> 'status', 40))
  on conflict (gstin) do update set data = excluded.data, status = excluded.status, fetched_at = now(), fetched_by = auth.uid();
end $$;
revoke all on function public.gstin_cache_put(text, jsonb) from public, anon;
grant execute on function public.gstin_cache_put(text, jsonb) to authenticated, service_role;
