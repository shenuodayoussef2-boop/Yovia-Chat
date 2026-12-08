-- Yovia Chat: Supabase schema
-- Run once in a NEW Supabase project: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again (create ... if not exists / create or replace / drop policy if exists).
-- It does not touch any other project, and it only creates objects in the public schema
-- plus one storage bucket (chat-images).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. profiles: one row per user, plus Yovia as a special contact
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id            uuid primary key,                       -- = auth.users.id for real users
  phone         text unique,                            -- e.g. +201234567890 (null for Yovia)
  display_name  text not null default '',
  avatar_path   text,                                   -- path in the chat-images bucket
  is_assistant  boolean not null default false,         -- true only for the Yovia contact
  last_seen_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- Yovia, the assistant contact. Fixed id so the app can refer to it.
insert into public.profiles (id, display_name, is_assistant)
values ('00000000-0000-4000-8000-000000000001', 'يوفيا', true)
on conflict (id) do update set display_name = excluded.display_name, is_assistant = true;

-- Every new auth user gets a profile automatically.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, phone, display_name)
  values (new.id, new.phone, coalesce(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 2. conversations: a direct chat or a group (groups are kind = 'group')
-- ---------------------------------------------------------------------------
create table if not exists public.conversations (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('direct', 'group')),
  title       text,                                     -- group name (null for direct)
  photo_path  text,                                     -- group photo, path in chat-images
  direct_key  text unique,                              -- 'smallerid:largerid' so a pair has one direct chat
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint group_has_title check (kind <> 'group' or coalesce(trim(title), '') <> ''),
  constraint direct_has_key  check (kind <> 'direct' or direct_key is not null)
);

-- ---------------------------------------------------------------------------
-- 3. members: who is in which conversation (direct chats have two rows)
-- ---------------------------------------------------------------------------
create table if not exists public.members (
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  user_id          uuid not null references public.profiles (id) on delete cascade,
  role             text not null default 'member' check (role in ('admin', 'member')),
  joined_at        timestamptz not null default now(),
  last_read_at     timestamptz not null default now(),
  muted            boolean not null default false,
  primary key (conversation_id, user_id)
);
create index if not exists members_user_idx on public.members (user_id);

-- Convenience view: just the groups.
create or replace view public.groups with (security_invoker = true) as
  select id, title, photo_path, created_by, created_at, updated_at
  from public.conversations
  where kind = 'group';

-- ---------------------------------------------------------------------------
-- 4. messages: text, an image, or both. The sender is shown in group threads.
-- ---------------------------------------------------------------------------
create table if not exists public.messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  sender_id        uuid not null references public.profiles (id) on delete cascade,
  body             text not null default '',
  image_path       text,                                -- path in the chat-images bucket
  created_at       timestamptz not null default now(),
  constraint message_not_empty check (trim(body) <> '' or image_path is not null)
);
create index if not exists messages_conv_time_idx on public.messages (conversation_id, created_at desc);

-- A new message bumps the conversation to the top of the list.
create or replace function public.touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.conversations set updated_at = new.created_at where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists messages_touch_conversation on public.messages;
create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- ---------------------------------------------------------------------------
-- 5. statuses: 24-hour text statuses
-- ---------------------------------------------------------------------------
create table if not exists public.statuses (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 140),
  bg          text not null default 'gold' check (bg in ('gold', 'slate', 'ink')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default (now() + interval '24 hours')
);
create index if not exists statuses_user_idx on public.statuses (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 6. calls: the call log. outcome 'unavailable' is what the prototype records
--    today because there is no voice line yet.
-- ---------------------------------------------------------------------------
create table if not exists public.calls (
  id               uuid primary key default gen_random_uuid(),
  caller_id        uuid not null references public.profiles (id) on delete cascade,
  callee_id        uuid references public.profiles (id) on delete set null,
  conversation_id  uuid references public.conversations (id) on delete set null,
  outcome          text not null default 'unavailable'
                   check (outcome in ('unavailable', 'missed', 'answered', 'declined')),
  started_at       timestamptz not null default now(),
  duration_seconds integer not null default 0
);
create index if not exists calls_caller_idx on public.calls (caller_id, started_at desc);
create index if not exists calls_callee_idx on public.calls (callee_id, started_at desc);

-- ---------------------------------------------------------------------------
-- 7. helper functions used by the policies (security definer avoids
--    recursive policy checks on the members table)
-- ---------------------------------------------------------------------------
create or replace function public.is_member(conv uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members m
    where m.conversation_id = conv and m.user_id = auth.uid()
  );
$$;

create or replace function public.is_admin(conv uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members m
    where m.conversation_id = conv and m.user_id = auth.uid() and m.role = 'admin'
  );
$$;

create or replace function public.shares_conversation(other uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.members a
    join public.members b on b.conversation_id = a.conversation_id
    where a.user_id = auth.uid() and b.user_id = other
  );
$$;

-- ---------------------------------------------------------------------------
-- 8. functions the app calls to create chats (they check who is asking)
-- ---------------------------------------------------------------------------

-- Open (or find) the direct chat with another user, including Yovia.
create or replace function public.start_direct(other uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  k text;
  cid uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  if other is null or other = me then raise exception 'pick someone else'; end if;
  if not exists (select 1 from public.profiles where id = other) then
    raise exception 'user not found';
  end if;

  k := case when me < other then me::text || ':' || other::text else other::text || ':' || me::text end;

  select id into cid from public.conversations where direct_key = k;
  if cid is not null then return cid; end if;

  insert into public.conversations (kind, direct_key, created_by)
  values ('direct', k, me) returning id into cid;

  insert into public.members (conversation_id, user_id, role)
  values (cid, me, 'member'), (cid, other, 'member');

  return cid;
end;
$$;

-- Create a group: the caller becomes admin, the listed users become members.
create or replace function public.create_group(group_title text, member_ids uuid[], group_photo_path text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  cid uuid;
  uid uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  if coalesce(trim(group_title), '') = '' then raise exception 'group needs a name'; end if;
  if coalesce(array_length(member_ids, 1), 0) = 0 then raise exception 'group needs at least one member'; end if;

  insert into public.conversations (kind, title, photo_path, created_by)
  values ('group', trim(group_title), group_photo_path, me) returning id into cid;

  insert into public.members (conversation_id, user_id, role) values (cid, me, 'admin');

  foreach uid in array member_ids loop
    if uid <> me and exists (select 1 from public.profiles where id = uid) then
      insert into public.members (conversation_id, user_id, role)
      values (cid, uid, 'member')
      on conflict do nothing;
    end if;
  end loop;

  return cid;
end;
$$;

-- Mark a conversation as read up to now.
create or replace function public.mark_read(conv uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.members set last_read_at = now()
  where conversation_id = conv and user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 9. row level security
--    Rule of thumb: you only see conversations you are a member of, you only
--    write messages as yourself into those conversations, and nobody can
--    pretend to be Yovia.
-- ---------------------------------------------------------------------------
alter table public.profiles      enable row level security;
alter table public.conversations enable row level security;
alter table public.members       enable row level security;
alter table public.messages      enable row level security;
alter table public.statuses      enable row level security;
alter table public.calls         enable row level security;

-- profiles: any signed-in user can look people up (needed to pick group members
-- and to show sender names); you can only edit your own row, and never the
-- assistant flag.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated using (true);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid() and not is_assistant)
  with check (id = auth.uid() and not is_assistant);

-- conversations: members see them; admins edit title and photo.
-- Creating goes through start_direct / create_group, so there is no insert policy.
drop policy if exists conversations_select on public.conversations;
create policy conversations_select on public.conversations
  for select to authenticated using (public.is_member(id));

drop policy if exists conversations_update_admin on public.conversations;
create policy conversations_update_admin on public.conversations
  for update to authenticated
  using (kind = 'group' and public.is_admin(id))
  with check (kind = 'group' and public.is_admin(id));

-- members: you see everyone in your conversations. Admins can add people to a
-- group, anyone can leave, admins can remove others. You can update your own
-- row (last_read_at, muted) but not your role.
drop policy if exists members_select on public.members;
create policy members_select on public.members
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists members_insert_admin on public.members;
create policy members_insert_admin on public.members
  for insert to authenticated
  with check (
    public.is_admin(conversation_id)
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.kind = 'group')
  );

drop policy if exists members_update_own on public.members;
create policy members_update_own on public.members
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and role = (select m.role from public.members m
                                               where m.conversation_id = members.conversation_id
                                                 and m.user_id = auth.uid()));

drop policy if exists members_delete on public.members;
create policy members_delete on public.members
  for delete to authenticated
  using (user_id = auth.uid() or public.is_admin(conversation_id));

-- messages: members read; you send only as yourself into your own conversations;
-- you can delete your own messages. Yovia's replies are written by a server
-- (service role key), which bypasses these policies.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages
  for insert to authenticated
  with check (sender_id = auth.uid() and public.is_member(conversation_id));

drop policy if exists messages_delete_own on public.messages;
create policy messages_delete_own on public.messages
  for delete to authenticated using (sender_id = auth.uid());

-- statuses: you see your own and those of people you share a conversation with,
-- while they have not expired. You write and delete only your own.
drop policy if exists statuses_select on public.statuses;
create policy statuses_select on public.statuses
  for select to authenticated
  using (user_id = auth.uid() or (expires_at > now() and public.shares_conversation(user_id)));

drop policy if exists statuses_insert_own on public.statuses;
create policy statuses_insert_own on public.statuses
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists statuses_delete_own on public.statuses;
create policy statuses_delete_own on public.statuses
  for delete to authenticated using (user_id = auth.uid());

-- calls: you see calls you made or received; you log only your own outgoing calls.
drop policy if exists calls_select on public.calls;
create policy calls_select on public.calls
  for select to authenticated using (caller_id = auth.uid() or callee_id = auth.uid());

drop policy if exists calls_insert_own on public.calls;
create policy calls_insert_own on public.calls
  for insert to authenticated with check (caller_id = auth.uid());

drop policy if exists calls_delete_own on public.calls;
create policy calls_delete_own on public.calls
  for delete to authenticated using (caller_id = auth.uid());

-- Only signed-in users may call the helper functions.
revoke all on function public.start_direct(uuid) from public, anon;
revoke all on function public.create_group(text, uuid[], text) from public, anon;
revoke all on function public.mark_read(uuid) from public, anon;
grant execute on function public.start_direct(uuid) to authenticated;
grant execute on function public.create_group(text, uuid[], text) to authenticated;
grant execute on function public.mark_read(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. image storage: one private bucket. Files live under <conversation id>/...
--     for messages and groups, and under <user id>/... for profile photos.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('chat-images', 'chat-images', false)
on conflict (id) do nothing;

drop policy if exists chat_images_read on storage.objects;
create policy chat_images_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'chat-images' and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_member(case when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
                               then ((storage.foldername(name))[1])::uuid end)
      or public.shares_conversation(case when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
                                         then ((storage.foldername(name))[1])::uuid end)
    )
  );

drop policy if exists chat_images_write on storage.objects;
create policy chat_images_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'chat-images' and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_member(case when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
                               then ((storage.foldername(name))[1])::uuid end)
    )
  );

drop policy if exists chat_images_delete on storage.objects;
create policy chat_images_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'chat-images' and owner = auth.uid());

-- ---------------------------------------------------------------------------
-- 11. realtime: let the app subscribe to new messages and chat changes
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.messages;      exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.conversations; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.members;       exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.statuses;      exception when duplicate_object then null; end;
  end if;
end
$$;
