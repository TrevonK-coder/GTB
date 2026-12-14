-- GTB Intranet: real Treasury and Shares & Equity.
-- Run once in Supabase -> SQL Editor (shared project), AFTER 2026-12-14-intranet-live.sql.
-- Safe to run again. Creates only gtb_* tables; touches no TrendSync or ReviewJet table.
--
-- Who can do what (enforced here, not in the browser):
--   * Only signed-in GTB members can read anything. Members see the whole ledger (like a chama book).
--   * Members record their OWN payments (contribution or fundraiser) as 'pending'. Only admins confirm,
--     reject or edit entries, and record money going out. A member can delete their own entry while pending.
--   * Admins create fundraisers, set the payment details and monthly amount, and manage the cap table.
--   * Any member proposes an investment and votes once per proposal (changeable while it is open).
--     Only admins change a proposal's status.
--   * Requests (expense / leave / resource): a member files their own and sees only their own;
--     admins see all and approve or decline.
--   * No card or M-Pesa data is stored except the M-Pesa confirmation code the member types in.

begin;

-- ── settings (monthly amount, payment details, authorised shares, registration steps) ──
create table if not exists public.gtb_settings (
  key         text primary key check (key in ('treasury', 'company')),
  value       jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
insert into public.gtb_settings (key, value) values
  ('treasury', '{"monthly_kes": 3000, "due_day": 5, "pay_text": ""}'::jsonb),
  ('company',  '{"authorized_shares": 1000000, "steps": [{"label":"Founders agreement","status":"pending"},{"label":"Name search","status":"pending"},{"label":"CR12 & certificate","status":"pending"},{"label":"KRA PIN & bank","status":"pending"}]}'::jsonb)
on conflict (key) do nothing;

-- ── fundraisers ──────────────────────────────────────────
create table if not exists public.gtb_fundraisers (
  id           bigint generated always as identity primary key,
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  description  text not null default '' check (char_length(description) <= 1000),
  target_kes   numeric(12,2) not null check (target_kes > 0),
  deadline     date,
  status       text not null default 'open' check (status in ('open', 'closed')),
  created_by   text references public.members(id) on delete set null,
  created_at   timestamptz not null default now()
);

-- ── investments + votes ──────────────────────────────────
create table if not exists public.gtb_investments (
  id               bigint generated always as identity primary key,
  title            text not null check (char_length(btrim(title)) between 1 and 120),
  vehicle          text not null default 'Other' check (char_length(vehicle) <= 60),
  description      text not null default '' check (char_length(description) <= 1500),
  amount_kes       numeric(12,2) not null check (amount_kes > 0),
  expected_return  text not null default '' check (char_length(expected_return) <= 60),
  horizon          text not null default '' check (char_length(horizon) <= 60),
  status           text not null default 'proposed'
                   check (status in ('proposed', 'approved', 'active', 'completed', 'rejected')),
  proposed_by      text references public.members(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table if not exists public.gtb_investment_votes (
  investment_id  bigint not null references public.gtb_investments(id) on delete cascade,
  member_id      text not null references public.members(id) on delete cascade,
  vote           text not null check (vote in ('yes', 'no')),
  created_at     timestamptz not null default now(),
  primary key (investment_id, member_id)
);

-- ── ledger: every shilling in or out ─────────────────────
create table if not exists public.gtb_ledger (
  id             bigint generated always as identity primary key,
  kind           text not null check (kind in ('contribution', 'fundraiser', 'investment', 'return', 'expense', 'other')),
  direction      text not null default 'in' check (direction in ('in', 'out')),
  amount_kes     numeric(12,2) not null check (amount_kes > 0 and amount_kes <= 100000000),
  member_id      text references public.members(id) on delete set null,
  fundraiser_id  bigint references public.gtb_fundraisers(id) on delete set null,
  investment_id  bigint references public.gtb_investments(id) on delete set null,
  period         date check (period is null or extract(day from period) = 1),  -- contribution month (1st of month)
  reference      text check (reference is null or char_length(reference) <= 40),  -- M-Pesa code
  note           text not null default '' check (char_length(note) <= 500),
  status         text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected')),
  created_by     text references public.members(id) on delete set null,
  confirmed_by   text references public.members(id) on delete set null,
  created_at     timestamptz not null default now(),
  confirmed_at   timestamptz
);
create index if not exists gtb_ledger_created_idx   on public.gtb_ledger (created_at desc);
create index if not exists gtb_ledger_member_idx    on public.gtb_ledger (member_id, period);
create index if not exists gtb_ledger_status_idx    on public.gtb_ledger (status) where status = 'pending';
create index if not exists gtb_ledger_fundraiser_idx on public.gtb_ledger (fundraiser_id) where fundraiser_id is not null;
-- the same M-Pesa code cannot be recorded twice (rejected entries do not count)
create unique index if not exists gtb_ledger_reference_key on public.gtb_ledger (upper(btrim(reference)))
  where reference is not null and btrim(reference) <> '' and status <> 'rejected';

-- ── cap table ────────────────────────────────────────────
create table if not exists public.gtb_shareholdings (
  member_id    text primary key references public.members(id) on delete cascade,
  holder_type  text not null default 'Member' check (holder_type in ('Founder', 'Member', 'Investor')),
  shares       bigint not null default 0 check (shares >= 0),
  voting       text not null default 'Standard' check (voting in ('Full', 'Standard', 'None')),
  vesting      text not null default '' check (char_length(vesting) <= 80),
  updated_at   timestamptz not null default now()
);

-- ── stamps: confirmed_by / updated_at are set by the database, not the browser ──
create or replace function public.gtb_ledger_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'pending' then
      new.confirmed_by := null; new.confirmed_at := null;
    else
      new.confirmed_by := public.gtb_member_id(); new.confirmed_at := now();
    end if;
  elsif tg_op = 'INSERT' then
    if new.status = 'pending' then
      new.confirmed_by := null; new.confirmed_at := null;
    else
      new.confirmed_by := public.gtb_member_id(); new.confirmed_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists gtb_ledger_stamp on public.gtb_ledger;
create trigger gtb_ledger_stamp before insert or update on public.gtb_ledger
  for each row execute function public.gtb_ledger_stamp();

create or replace function public.gtb_touch_updated() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists gtb_touch_investment on public.gtb_investments;
create trigger gtb_touch_investment before update on public.gtb_investments
  for each row execute function public.gtb_touch_updated();
drop trigger if exists gtb_touch_holding on public.gtb_shareholdings;
create trigger gtb_touch_holding before update on public.gtb_shareholdings
  for each row execute function public.gtb_touch_updated();
drop trigger if exists gtb_touch_settings on public.gtb_settings;
create trigger gtb_touch_settings before update on public.gtb_settings
  for each row execute function public.gtb_touch_updated();
revoke execute on function public.gtb_ledger_stamp(), public.gtb_touch_updated() from public, anon, authenticated;

-- ── policies ─────────────────────────────────────────────
alter table public.gtb_settings         enable row level security;
alter table public.gtb_fundraisers      enable row level security;
alter table public.gtb_investments      enable row level security;
alter table public.gtb_investment_votes enable row level security;
alter table public.gtb_ledger           enable row level security;
alter table public.gtb_shareholdings    enable row level security;

revoke all on public.gtb_settings, public.gtb_fundraisers, public.gtb_investments,
              public.gtb_investment_votes, public.gtb_ledger, public.gtb_shareholdings from anon;
grant select, insert, update, delete on public.gtb_settings, public.gtb_fundraisers, public.gtb_investments,
              public.gtb_investment_votes, public.gtb_ledger, public.gtb_shareholdings to authenticated;

-- settings
drop policy if exists gtb_settings_read  on public.gtb_settings;
drop policy if exists gtb_settings_admin on public.gtb_settings;
create policy gtb_settings_read on public.gtb_settings for select to authenticated using (public.gtb_is_member());
create policy gtb_settings_admin on public.gtb_settings for all to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

-- fundraisers
drop policy if exists gtb_fund_read  on public.gtb_fundraisers;
drop policy if exists gtb_fund_admin on public.gtb_fundraisers;
create policy gtb_fund_read on public.gtb_fundraisers for select to authenticated using (public.gtb_is_member());
create policy gtb_fund_admin on public.gtb_fundraisers for all to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

-- investments
drop policy if exists gtb_inv_read   on public.gtb_investments;
drop policy if exists gtb_inv_insert on public.gtb_investments;
drop policy if exists gtb_inv_admin  on public.gtb_investments;
drop policy if exists gtb_inv_delete on public.gtb_investments;
create policy gtb_inv_read on public.gtb_investments for select to authenticated using (public.gtb_is_member());
create policy gtb_inv_insert on public.gtb_investments for insert to authenticated
  with check (public.gtb_is_admin()
              or (public.gtb_is_member() and proposed_by = public.gtb_member_id() and status = 'proposed'));
create policy gtb_inv_admin on public.gtb_investments for update to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());
create policy gtb_inv_delete on public.gtb_investments for delete to authenticated
  using (public.gtb_is_admin() or (proposed_by = public.gtb_member_id() and status = 'proposed'));

-- votes: one per member per proposal, only while it is still proposed
drop policy if exists gtb_vote_read   on public.gtb_investment_votes;
drop policy if exists gtb_vote_insert on public.gtb_investment_votes;
drop policy if exists gtb_vote_update on public.gtb_investment_votes;
drop policy if exists gtb_vote_delete on public.gtb_investment_votes;
create policy gtb_vote_read on public.gtb_investment_votes for select to authenticated using (public.gtb_is_member());
create policy gtb_vote_insert on public.gtb_investment_votes for insert to authenticated
  with check (member_id = public.gtb_member_id()
              and exists (select 1 from public.gtb_investments i where i.id = investment_id and i.status = 'proposed'));
create policy gtb_vote_update on public.gtb_investment_votes for update to authenticated
  using (member_id = public.gtb_member_id())
  with check (member_id = public.gtb_member_id()
              and exists (select 1 from public.gtb_investments i where i.id = investment_id and i.status = 'proposed'));
create policy gtb_vote_delete on public.gtb_investment_votes for delete to authenticated
  using (member_id = public.gtb_member_id());

-- ledger
drop policy if exists gtb_ledger_read          on public.gtb_ledger;
drop policy if exists gtb_ledger_member_insert on public.gtb_ledger;
drop policy if exists gtb_ledger_admin_insert  on public.gtb_ledger;
drop policy if exists gtb_ledger_admin_update  on public.gtb_ledger;
drop policy if exists gtb_ledger_delete        on public.gtb_ledger;
create policy gtb_ledger_read on public.gtb_ledger for select to authenticated using (public.gtb_is_member());
create policy gtb_ledger_member_insert on public.gtb_ledger for insert to authenticated
  with check (public.gtb_is_member()
              and member_id = public.gtb_member_id() and created_by = public.gtb_member_id()
              and status = 'pending' and direction = 'in'
              and kind in ('contribution', 'fundraiser') and investment_id is null);
create policy gtb_ledger_admin_insert on public.gtb_ledger for insert to authenticated
  with check (public.gtb_is_admin() and created_by = public.gtb_member_id());
create policy gtb_ledger_admin_update on public.gtb_ledger for update to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());
create policy gtb_ledger_delete on public.gtb_ledger for delete to authenticated
  using (public.gtb_is_admin() or (created_by = public.gtb_member_id() and status = 'pending'));

-- cap table
drop policy if exists gtb_hold_read  on public.gtb_shareholdings;
drop policy if exists gtb_hold_admin on public.gtb_shareholdings;
create policy gtb_hold_read on public.gtb_shareholdings for select to authenticated using (public.gtb_is_member());
create policy gtb_hold_admin on public.gtb_shareholdings for all to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

-- ── member requests (expense reimbursement, leave, resources) ──
create table if not exists public.gtb_requests (
  id             bigint generated always as identity primary key,
  member_id      text not null references public.members(id) on delete cascade,
  type           text not null check (type in ('expense', 'leave', 'resource')),
  details        text not null check (char_length(btrim(details)) between 1 and 2000),
  amount_kes     numeric(12,2) check (amount_kes is null or amount_kes > 0),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decision_note  text not null default '' check (char_length(decision_note) <= 500),
  decided_by     text references public.members(id) on delete set null,
  created_at     timestamptz not null default now(),
  decided_at     timestamptz
);
create index if not exists gtb_requests_member_idx on public.gtb_requests (member_id, created_at desc);
create index if not exists gtb_requests_pending_idx on public.gtb_requests (created_at desc) where status = 'pending';

create or replace function public.gtb_request_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status is distinct from old.status then
    new.decided_by := case when new.status = 'pending' then null else public.gtb_member_id() end;
    new.decided_at := case when new.status = 'pending' then null else now() end;
  end if;
  return new;
end $$;
drop trigger if exists gtb_request_stamp on public.gtb_requests;
create trigger gtb_request_stamp before update on public.gtb_requests
  for each row execute function public.gtb_request_stamp();
revoke execute on function public.gtb_request_stamp() from public, anon, authenticated;

alter table public.gtb_requests enable row level security;
revoke all on public.gtb_requests from anon;
grant select, insert, update, delete on public.gtb_requests to authenticated;
drop policy if exists gtb_req_read   on public.gtb_requests;
drop policy if exists gtb_req_insert on public.gtb_requests;
drop policy if exists gtb_req_admin  on public.gtb_requests;
drop policy if exists gtb_req_delete on public.gtb_requests;
create policy gtb_req_read on public.gtb_requests for select to authenticated
  using (member_id = public.gtb_member_id() or public.gtb_is_admin());
create policy gtb_req_insert on public.gtb_requests for insert to authenticated
  with check (member_id = public.gtb_member_id() and status = 'pending' and decided_by is null);
create policy gtb_req_admin on public.gtb_requests for update to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());
create policy gtb_req_delete on public.gtb_requests for delete to authenticated
  using (public.gtb_is_admin() or (member_id = public.gtb_member_id() and status = 'pending'));

-- ── realtime: the ledger and votes update on everyone's screen ──
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gtb_ledger') then
      alter publication supabase_realtime add table public.gtb_ledger;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gtb_investment_votes') then
      alter publication supabase_realtime add table public.gtb_investment_votes;
    end if;
  end if;
end $$;

commit;

-- Check: expect seven more gtb_* tables, each with rls_on = true.
select c.relname as table_name, c.relrowsecurity as rls_on
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'gtb\_%' order by 1;
