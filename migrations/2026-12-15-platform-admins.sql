-- Applied live 2026-12-15 via the Supabase connector (migration platform_admin_roles).
-- ---------- cross-site admin tiers (also in migrations/2026-12-15-platform-admins.sql) ----------
-- One list of platform admins for every Glad To Build app on this shared Supabase project
-- (TrendSync, content factory floor, hub, GTB, ReviewJet, Vidacut).
--   super_admin : full control everywhere; other admins cannot demote or remove them.
--   viewer_admin: "minor admin". Can READ everything except identity documents (KYC) and Twilio secrets.
--                 Writes stay at their normal role in each app (no new write rights).
create table if not exists public.platform_admins (
  email text primary key check (email = lower(email)),
  level text not null check (level in ('super_admin','viewer_admin')),
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;
grant select on public.platform_admins to authenticated;

create or replace function public.platform_level() returns text
language sql stable security definer set search_path = '' as $$
  select p.level from public.platform_admins p
  join auth.users u on lower(u.email) = p.email and u.email_confirmed_at is not null
  where u.id = (select auth.uid())
$$;
create or replace function public.platform_is_super() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.platform_level() = 'super_admin', false)
$$;
create or replace function public.platform_is_viewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.platform_level() in ('super_admin','viewer_admin'), false)
$$;
revoke all on function public.platform_level(), public.platform_is_super(), public.platform_is_viewer() from public, anon;
grant execute on function public.platform_level(), public.platform_is_super(), public.platform_is_viewer() to authenticated;

drop policy if exists platform_admins_read on public.platform_admins;
create policy platform_admins_read on public.platform_admins for select to authenticated
  using (email = lower((select auth.jwt()) ->> 'email') or (select public.platform_is_viewer()));

-- Read-all for platform admins, beside each app's own policies (policies OR together; writes untouched).
-- Tables of other apps are skipped when they don't exist yet.
do $$
declare t text;
begin
  foreach t in array array['team','tasks','trends','audit_logs','media_assets','gig_pool','invites','factory_jobs',
    'factory_ai_requests','members','pending_changes','role_applications','gtb_messages','gtb_announcements','gtb_tasks',
    'gtb_signatures','gtb_settings','gtb_fundraisers','gtb_investments','gtb_investment_votes','gtb_ledger',
    'gtb_shareholdings','gtb_requests','rj_admins','rj_invites','rj_businesses','rj_members','rj_customers',
    'rj_messages','rj_links','rj_clicks','rj_opt_outs','vidacut_projects']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists platform_view_all on public.%I', t);
      execute format('create policy platform_view_all on public.%I for select to authenticated using ((select public.platform_is_viewer()))', t);
    end if;
  end loop;
end $$;

drop policy if exists platform_view_files on storage.objects;
create policy platform_view_files on storage.objects for select to authenticated
  using (bucket_id in ('media-vault','factory-cuts') and (select public.platform_is_viewer()));

-- Nobody but a super admin can change or remove a super admin's TrendSync row (replaces the guard above).
create or replace function public.ts_guard_team() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null then
    if exists (select 1 from public.platform_admins p where p.email = lower(old.email) and p.level = 'super_admin')
       and not public.platform_is_super() then
      if tg_op = 'DELETE' then raise exception 'Only a super admin can remove a super admin'; end if;
      if new.role_level is distinct from old.role_level or new.auth_id is distinct from old.auth_id
         or new.email is distinct from old.email or new.id is distinct from old.id
         or new.factory_access is distinct from old.factory_access then
        raise exception 'Only a super admin can change a super admin';
      end if;
    end if;
    if tg_op = 'UPDATE' and coalesce(public.ts_role(), '') <> 'admin' then
      if new.role_level is distinct from old.role_level or new.auth_id is distinct from old.auth_id
         or new.email is distinct from old.email or new.id is distinct from old.id
         or new.factory_access is distinct from old.factory_access then
        raise exception 'Only an admin can change this';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists ts_guard_team_delete on public.team;
create trigger ts_guard_team_delete before delete on public.team for each row execute function public.ts_guard_team();

-- Super admin manages every ReviewJet business; GTB / ReviewJet super admins are protected too.
do $$
begin
  if to_regclass('public.rj_members') is not null then
    execute $f$
      create or replace function public.rj_is_member(bid uuid) returns boolean
      language sql stable security definer set search_path = '' as $b$
        select exists (select 1 from public.rj_members m where m.business_id = bid and m.user_id = auth.uid())
            or public.platform_is_super();
      $b$;
      create or replace function public.rj_guard_super_admin() returns trigger
      language plpgsql security definer set search_path = '' as $b$
      begin
        if (select auth.uid()) is not null and not public.platform_is_super()
           and exists (select 1 from public.platform_admins p join auth.users u on lower(u.email) = p.email
                       where u.id = old.user_id and p.level = 'super_admin') then
          raise exception 'Only a super admin can remove a super admin';
        end if;
        return old;
      end $b$;
      drop trigger if exists rj_guard_super_admin on public.rj_admins;
      create trigger rj_guard_super_admin before delete on public.rj_admins for each row execute function public.rj_guard_super_admin();
    $f$;
  end if;
  if to_regclass('public.members') is not null then
    execute $f$
      create or replace function public.gtb_guard_super() returns trigger
      language plpgsql security definer set search_path = '' as $b$
      begin
        if (select auth.uid()) is not null
           and exists (select 1 from public.platform_admins p where p.email = lower(old.email) and p.level = 'super_admin')
           and not public.platform_is_super() then
          if tg_op = 'DELETE' then raise exception 'Only a super admin can remove a super admin'; end if;
          if new.role is distinct from old.role or new.is_admin is distinct from old.is_admin
             or new.email is distinct from old.email or new.user_id is distinct from old.user_id or new.id is distinct from old.id then
            raise exception 'Only a super admin can change a super admin';
          end if;
        end if;
        if tg_op = 'DELETE' then return old; end if;
        return new;
      end $b$;
      drop trigger if exists gtb_guard_super on public.members;
      create trigger gtb_guard_super before update or delete on public.members for each row execute function public.gtb_guard_super();
    $f$;
  end if;
end $$;

-- ---------- the people (Trev, 2026-12-15) ----------
insert into public.platform_admins (email, level) values
  ('trevonkip@gmail.com', 'super_admin'),
  ('ngarebill.orients@gmail.com', 'viewer_admin')
on conflict (email) do update set level = excluded.level;

-- Super admin is also admin in each app's own tables.
update public.team set role_level = 'admin', factory_access = true where email = 'trevonkip@gmail.com';
update public.members set is_admin = true where lower(email) = 'trevonkip@gmail.com';
insert into public.rj_admins (user_id) select id from auth.users where lower(email) = 'trevonkip@gmail.com' on conflict do nothing;
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"kyc_reviewer"}'
  where lower(email) = 'trevonkip@gmail.com';

-- Minor admin keeps the TrendSync editor role for writes and gets floor viewer access.
update public.team set factory_access = true where email = 'ngarebill.orients@gmail.com';
