-- Stamp + signature on the GST bill (owner, 14 Dec 2026: "KD FOODS / signature / PROPRIETOR"). The image is kept in its own
-- table with RLS on and no policies, so no login can read it directly (settings is readable by every login, shops too);
-- only gst_seller() returns it, and only to staff. The image itself is not in this file: the repo is public. It was loaded
-- once with an UPDATE from the owner's PNG (background made transparent, 359x240).
create table if not exists public.gst_signature (
  id boolean primary key default true check (id),
  data_url text not null check (data_url like 'data:image/png;base64,%' and length(data_url) < 400000),
  updated_at timestamptz not null default now()
);
alter table public.gst_signature enable row level security;
revoke all on public.gst_signature from public, anon, authenticated;

create or replace function public.gst_seller() returns jsonb
language sql stable security definer set search_path to '' as $$
  select case when public.is_staff() then jsonb_build_object('name', 'KD Foods', 'gstin', s.business_gstin, 'address', s.gst_address,
    'contact', s.gst_contact, 'phone', s.business_phone, 'email', s.gst_email, 'state_code', s.state_code, 'state_name', s.state_name,
    'bank', s.gst_bank, 'terms', s.gst_terms, 'signature', (select g.data_url from public.gst_signature g where g.id)) end
  from public.settings s limit 1
$$;
revoke all on function public.gst_seller() from public, anon;
grant execute on function public.gst_seller() to authenticated, service_role;
