-- GTB Collective: real sign-in and locked-down tables.
-- Run once in Supabase -> SQL Editor (the project GTB shares with TrendSync), after the member reset.
-- Safe to run again. Touches only GTB's tables: members, pending_changes, role_applications.
--
-- After this:
--   * Members are linked to Supabase Auth accounts by email; an admin adds the email, the member signs in.
--   * Members read the roster and edit only their own profile fields.
--   * Only GTB admins change role, admin rights, email or the linked account, add or remove members,
--     and approve or reject change requests and role applications.
--   * Nothing is readable or writable without signing in.

begin;

-- role_applications is used by the Roles Marketplace but was never created on some projects.
create table if not exists public.role_applications (
  id          uuid default gen_random_uuid() primary key,
  member_id   text,                       -- applicant email
  role_id     text,
  role_title  text,
  reason      text,
  hours       integer,
  status      text default 'pending',     -- pending | approved | rejected
  created_at  timestamptz default now()
);

-- ── members: who is in GTB ───────────────────────────────
alter table public.members add column if not exists email    text;
alter table public.members add column if not exists role     text;
alter table public.members add column if not exists is_admin boolean not null default false;
create unique index if not exists members_email_key   on public.members (lower(email));
create unique index if not exists members_user_id_key on public.members (user_id);

-- Fill email for rows already linked to an account (e.g. The Architect).
update public.members m set email = lower(u.email)
  from auth.users u where u.id = m.user_id and m.email is null;

-- ── helpers ──────────────────────────────────────────────
create or replace function public.gtb_is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where user_id = auth.uid());
$$;

create or replace function public.gtb_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where user_id = auth.uid() and is_admin);
$$;

create or replace function public.gtb_member_id() returns text
language sql stable security definer set search_path = public as $$
  select id from public.members where user_id = auth.uid();
$$;

-- Links the signed-in account to the member row an admin created for its email (first sign-in only).
create or replace function public.gtb_claim_member() returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then return; end if;
  perform set_config('gtb.claiming', 'on', true);  -- lets the guard trigger allow this one link
  update public.members
     set user_id = auth.uid(), updated_at = now()
   where user_id is null
     and lower(email) = lower(auth.jwt() ->> 'email');
end $$;

revoke all on function public.gtb_claim_member() from public, anon;
revoke execute on function public.gtb_is_member(), public.gtb_is_admin(), public.gtb_member_id() from public, anon;
grant execute on function public.gtb_is_member(), public.gtb_is_admin(), public.gtb_member_id() to authenticated;
grant execute on function public.gtb_claim_member() to authenticated;

-- Members may edit their own profile, but only an admin may change id, role, admin rights, email or the link.
create or replace function public.gtb_guard_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.gtb_is_admin() or auth.uid() is null then return new; end if;  -- admins, and SQL Editor / service role
  if current_setting('gtb.claiming', true) = 'on' and old.user_id is null and new.user_id = auth.uid()
     and new.id = old.id and new.role is not distinct from old.role and new.is_admin = old.is_admin
     and new.email is not distinct from old.email then
    return new;  -- first sign-in claiming the row an admin created for this email
  end if;
  if new.id is distinct from old.id or new.role is distinct from old.role
     or new.is_admin is distinct from old.is_admin or new.email is distinct from old.email
     or new.user_id is distinct from old.user_id then
    raise exception 'Only a GTB admin can change role, admin rights, email or account link';
  end if;
  return new;
end $$;
drop trigger if exists gtb_guard_member on public.members;
create trigger gtb_guard_member before update on public.members
  for each row execute function public.gtb_guard_member();
revoke execute on function public.gtb_guard_member() from public, anon, authenticated;

-- ── policies ─────────────────────────────────────────────
alter table public.members           enable row level security;
alter table public.pending_changes   enable row level security;
alter table public.role_applications enable row level security;

drop policy if exists "Members read own"       on public.members;
drop policy if exists "Members update own"     on public.members;
drop policy if exists "Public read members"    on public.members;
drop policy if exists "Allow inserts"          on public.members;
drop policy if exists gtb_members_read         on public.members;
drop policy if exists gtb_members_update       on public.members;
drop policy if exists gtb_members_admin_insert on public.members;
drop policy if exists gtb_members_admin_delete on public.members;

create policy gtb_members_read on public.members for select to authenticated
  using (public.gtb_is_member() or user_id = auth.uid());
create policy gtb_members_update on public.members for update to authenticated
  using (user_id = auth.uid() or public.gtb_is_admin())
  with check (user_id = auth.uid() or public.gtb_is_admin());
create policy gtb_members_admin_insert on public.members for insert to authenticated
  with check (public.gtb_is_admin());
create policy gtb_members_admin_delete on public.members for delete to authenticated
  using (public.gtb_is_admin());

drop policy if exists "Auth users can insert"  on public.pending_changes;
drop policy if exists "Public read changes"    on public.pending_changes;
drop policy if exists "Auth users can update"  on public.pending_changes;
drop policy if exists gtb_changes_insert       on public.pending_changes;
drop policy if exists gtb_changes_read         on public.pending_changes;
drop policy if exists gtb_changes_admin_update on public.pending_changes;

create policy gtb_changes_insert on public.pending_changes for insert to authenticated
  with check (member_id = public.gtb_member_id() and coalesce(status, 'pending') = 'pending');
create policy gtb_changes_read on public.pending_changes for select to authenticated
  using (member_id = public.gtb_member_id() or public.gtb_is_admin());
create policy gtb_changes_admin_update on public.pending_changes for update to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

drop policy if exists "Auth users can apply"           on public.role_applications;
drop policy if exists "Auth users read applications"   on public.role_applications;
drop policy if exists "Auth users update applications" on public.role_applications;
drop policy if exists gtb_apps_insert       on public.role_applications;
drop policy if exists gtb_apps_read         on public.role_applications;
drop policy if exists gtb_apps_admin_update on public.role_applications;

-- role_applications.member_id holds the applicant's email.
create policy gtb_apps_insert on public.role_applications for insert to authenticated
  with check (public.gtb_is_member() and lower(member_id) = lower(auth.jwt() ->> 'email')
              and coalesce(status, 'pending') = 'pending');
create policy gtb_apps_read on public.role_applications for select to authenticated
  using (lower(member_id) = lower(auth.jwt() ->> 'email') or public.gtb_is_admin());
create policy gtb_apps_admin_update on public.role_applications for update to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

create index if not exists pending_changes_member_status_idx on public.pending_changes (member_id, status);
create index if not exists role_applications_member_idx      on public.role_applications (lower(member_id));

commit;

-- Check: expect your row with is_admin = true and your email filled in.
select id, display_name, role, is_admin, email, user_id is not null as linked from public.members;
