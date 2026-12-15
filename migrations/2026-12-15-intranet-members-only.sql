-- NOT APPLIED YET. Its own step: runs only after Trev says yes.
-- GTB intranet is for GTB members only, with Trev as founding member and oversight.
-- Until now a platform admin from another app (super_admin or viewer_admin, set for TrendSync and the
-- other sites) could also read every intranet table through the "platform_view_all" policies.
-- This removes those policies from the intranet's own tables only, so reading needs a row in
-- public.members (gtb_is_member) or GTB oversight (gtb_is_admin), as the existing policies already say.
--
-- Not touched: platform_admins itself, platform_is_viewer()/platform_is_super(), and every TrendSync,
-- factory, KYC, ReviewJet and Vidacut table keep their platform_view_all policies exactly as they are.
-- Trev's members row (architect, is_admin = true) is unchanged, so his access stays the same.
do $$
declare t text;
begin
  foreach t in array array[
    'members', 'pending_changes', 'role_applications',
    'gtb_announcements', 'gtb_messages', 'gtb_tasks', 'gtb_signatures', 'gtb_requests',
    'gtb_settings', 'gtb_fundraisers', 'gtb_investments', 'gtb_investment_votes',
    'gtb_ledger', 'gtb_shareholdings'
  ] loop
    execute format('drop policy if exists platform_view_all on public.%I', t);
  end loop;
end $$;

-- Undo (puts the platform admins' read access back on the same tables):
-- do $$ declare t text; begin
--   foreach t in array array['members','pending_changes','role_applications','gtb_announcements','gtb_messages',
--     'gtb_tasks','gtb_signatures','gtb_requests','gtb_settings','gtb_fundraisers','gtb_investments',
--     'gtb_investment_votes','gtb_ledger','gtb_shareholdings'] loop
--     execute format('create policy platform_view_all on public.%I for select to authenticated using ((select public.platform_is_viewer()))', t);
--   end loop; end $$;
