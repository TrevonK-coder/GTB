-- GTB Intranet: real team chat, announcements, tasks and document signatures.
-- Run once in Supabase -> SQL Editor (shared project), AFTER 2026-12-14-auth-and-rls.sql.
-- Safe to run again. Creates only gtb_* tables; touches no TrendSync or ReviewJet table.
--
-- Who can do what (enforced here, not in the browser):
--   * Only signed-in GTB members (public.gtb_is_member()) can read or write anything.
--   * Chat: members post as themselves; they delete their own messages, admins delete any.
--   * Announcements: everyone reads; only admins post, edit or delete.
--   * Tasks: everyone reads the team board; members add tasks for themselves, admins assign anyone;
--     the assignee, the creator or an admin updates; the creator or an admin deletes.
--   * Signatures: a member signs only as themselves, once per document, and cannot edit a signature.
--     Members see their own; admins see everyone's.

begin;

-- ── chat ─────────────────────────────────────────────────
create table if not exists public.gtb_messages (
  id          bigint generated always as identity primary key,
  channel     text not null default 'general'
              check (channel in ('general', 'creative-sync', 'profit-discussions', 'wins')),
  member_id   text not null references public.members(id) on delete cascade,
  body        text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists gtb_messages_channel_created_idx on public.gtb_messages (channel, created_at desc);

-- ── announcements ────────────────────────────────────────
create table if not exists public.gtb_announcements (
  id          bigint generated always as identity primary key,
  title       text not null check (char_length(btrim(title)) between 1 and 140),
  body        text not null default '' check (char_length(body) <= 4000),
  pinned      boolean not null default false,
  created_by  text references public.members(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists gtb_announcements_created_idx on public.gtb_announcements (pinned desc, created_at desc);

-- ── tasks ────────────────────────────────────────────────
create table if not exists public.gtb_tasks (
  id          bigint generated always as identity primary key,
  title       text not null check (char_length(btrim(title)) between 1 and 200),
  notes       text not null default '' check (char_length(notes) <= 2000),
  assignee    text not null references public.members(id) on delete cascade,
  created_by  text references public.members(id) on delete set null,
  due_date    date,
  status      text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists gtb_tasks_assignee_status_idx on public.gtb_tasks (assignee, status);
create index if not exists gtb_tasks_due_idx on public.gtb_tasks (due_date) where status <> 'done';

create or replace function public.gtb_touch_task() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  -- non-admins may not reassign a task or change who created it
  if not public.gtb_is_admin() and auth.uid() is not null
     and (new.assignee is distinct from old.assignee or new.created_by is distinct from old.created_by) then
    raise exception 'Only a GTB admin can reassign a task';
  end if;
  return new;
end $$;
drop trigger if exists gtb_touch_task on public.gtb_tasks;
create trigger gtb_touch_task before update on public.gtb_tasks
  for each row execute function public.gtb_touch_task();
revoke execute on function public.gtb_touch_task() from public, anon, authenticated;

-- ── document signatures ──────────────────────────────────
create table if not exists public.gtb_signatures (
  id           bigint generated always as identity primary key,
  doc_id       text not null check (char_length(doc_id) between 1 and 80),
  doc_version  text not null default '1',
  member_id    text not null references public.members(id) on delete cascade,
  signed_name  text not null check (char_length(btrim(signed_name)) between 2 and 120),
  method       text not null check (method in ('typed', 'drawn')),
  signature    text check (signature is null or char_length(signature) <= 200000),  -- drawn: PNG data URL
  user_id      uuid not null default auth.uid(),
  signed_at    timestamptz not null default now(),
  unique (doc_id, doc_version, member_id)
);
create index if not exists gtb_signatures_member_idx on public.gtb_signatures (member_id);

-- ── policies ─────────────────────────────────────────────
alter table public.gtb_messages      enable row level security;
alter table public.gtb_announcements enable row level security;
alter table public.gtb_tasks         enable row level security;
alter table public.gtb_signatures    enable row level security;

revoke all on public.gtb_messages, public.gtb_announcements, public.gtb_tasks, public.gtb_signatures from anon;
grant select, insert, update, delete on public.gtb_messages, public.gtb_announcements, public.gtb_tasks to authenticated;
grant select, insert on public.gtb_signatures to authenticated;
grant delete on public.gtb_signatures to authenticated;  -- admins only, by policy

drop policy if exists gtb_msg_read   on public.gtb_messages;
drop policy if exists gtb_msg_insert on public.gtb_messages;
drop policy if exists gtb_msg_delete on public.gtb_messages;
create policy gtb_msg_read on public.gtb_messages for select to authenticated
  using (public.gtb_is_member());
create policy gtb_msg_insert on public.gtb_messages for insert to authenticated
  with check (member_id = public.gtb_member_id());
create policy gtb_msg_delete on public.gtb_messages for delete to authenticated
  using (member_id = public.gtb_member_id() or public.gtb_is_admin());

drop policy if exists gtb_ann_read  on public.gtb_announcements;
drop policy if exists gtb_ann_admin on public.gtb_announcements;
create policy gtb_ann_read on public.gtb_announcements for select to authenticated
  using (public.gtb_is_member());
create policy gtb_ann_admin on public.gtb_announcements for all to authenticated
  using (public.gtb_is_admin()) with check (public.gtb_is_admin());

drop policy if exists gtb_task_read   on public.gtb_tasks;
drop policy if exists gtb_task_insert on public.gtb_tasks;
drop policy if exists gtb_task_update on public.gtb_tasks;
drop policy if exists gtb_task_delete on public.gtb_tasks;
create policy gtb_task_read on public.gtb_tasks for select to authenticated
  using (public.gtb_is_member());
create policy gtb_task_insert on public.gtb_tasks for insert to authenticated
  with check (public.gtb_is_member() and created_by = public.gtb_member_id()
              and (assignee = public.gtb_member_id() or public.gtb_is_admin()));
create policy gtb_task_update on public.gtb_tasks for update to authenticated
  using (assignee = public.gtb_member_id() or created_by = public.gtb_member_id() or public.gtb_is_admin())
  with check (public.gtb_is_member());
create policy gtb_task_delete on public.gtb_tasks for delete to authenticated
  using (created_by = public.gtb_member_id() or public.gtb_is_admin());

drop policy if exists gtb_sig_read   on public.gtb_signatures;
drop policy if exists gtb_sig_insert on public.gtb_signatures;
drop policy if exists gtb_sig_delete on public.gtb_signatures;
create policy gtb_sig_read on public.gtb_signatures for select to authenticated
  using (member_id = public.gtb_member_id() or public.gtb_is_admin());
create policy gtb_sig_insert on public.gtb_signatures for insert to authenticated
  with check (member_id = public.gtb_member_id() and user_id = auth.uid());
create policy gtb_sig_delete on public.gtb_signatures for delete to authenticated
  using (public.gtb_is_admin());

-- ── realtime: new chat messages, announcements and task changes appear without a refresh ──
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gtb_messages') then
      alter publication supabase_realtime add table public.gtb_messages;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gtb_announcements') then
      alter publication supabase_realtime add table public.gtb_announcements;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gtb_tasks') then
      alter publication supabase_realtime add table public.gtb_tasks;
    end if;
  end if;
end $$;

commit;

-- Check: expect four gtb_* tables, each with rls_on = true.
select c.relname as table_name, c.relrowsecurity as rls_on
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'gtb\_%' order by 1;
