-- NOT APPLIED YET. Runs only after Trev says yes (go-live step).
-- GTB intranet: private records for GTB oversight (members.is_admin), used by intranet-group.js:
--   kind 'investor' : one row per person in investor onboarding (subject = their name)
--   kind 'followup' : a note to follow up with someone on the Shift register (subject = TrendSync team id)
-- Only GTB oversight can read or write these rows. Platform admins (any app) do not get a read policy here.
-- Touches no TrendSync table, function or policy.
create table if not exists public.gtb_owner_records (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('investor', 'followup')),
  subject     text not null check (length(subject) between 1 and 200),
  data        jsonb not null default '{}'::jsonb check (pg_column_size(data) < 16384),
  created_by  uuid not null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.gtb_owner_records is 'GTB intranet: investor onboarding and shift follow-up notes. GTB oversight (members.is_admin) only.';
create index if not exists gtb_owner_records_kind on public.gtb_owner_records (kind, updated_at desc);

alter table public.gtb_owner_records enable row level security;
revoke all on public.gtb_owner_records from anon, authenticated;
grant select, insert, update, delete on public.gtb_owner_records to authenticated;

drop policy if exists gtb_owner_records_oversight on public.gtb_owner_records;
create policy gtb_owner_records_oversight on public.gtb_owner_records
  for all to authenticated
  using ((select public.gtb_is_admin()))
  with check ((select public.gtb_is_admin()));

-- updated_at is set by the database
drop trigger if exists gtb_touch_owner_records on public.gtb_owner_records;
create trigger gtb_touch_owner_records before update on public.gtb_owner_records
  for each row execute function public.gtb_touch_updated();

-- Undo: drop table public.gtb_owner_records;
