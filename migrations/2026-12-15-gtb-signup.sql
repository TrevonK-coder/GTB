-- GTB Collective: let a member an admin added (admin.html) create their account.
-- The shared Glad To Build sign-up checks invites in public.ts_check_invite (owned by TrendSync's schema.sql).
-- Before this, only TrendSync and ReviewJet invites could sign up, so new GTB members got
-- "This email has not been invited". Run once in Supabase -> SQL Editor. Safe to run again.
-- Kept in step with trendsync/schema.sql.
create or replace function public.ts_check_invite() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- TrendSync invites, plus ReviewJet client invites (public.rj_invites) and GTB members (public.members), same Supabase project.
  if exists (select 1 from public.invites where email = lower(new.email)) then
    return new;
  end if;
  if to_regclass('public.rj_invites') is not null then
    if exists (select 1 from public.rj_invites where email = lower(new.email)) then
      return new;
    end if;
  end if;
  -- GTB Collective members an admin added in GTB admin (public.members, same Supabase project).
  if to_regclass('public.members') is not null then
    if exists (select 1 from public.members where lower(email) = lower(new.email)) then
      return new;
    end if;
  end if;
  raise exception 'This email has not been invited';
end $$;


revoke all on function public.ts_check_invite() from public, anon, authenticated;
