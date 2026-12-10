-- Sharing old history with one member, text only.
--
-- A member who joins late has a history_from cutoff. An admin can hand that member a
-- reviewed block of older *text* messages. Nothing is lifted wholesale: every shared
-- message becomes a row here, the member's own cutoff stays exactly where it was, and
-- the select policy below lets them read only those rows.
--
-- The grant is tied to the member row it was made for: `member_history_from` is the
-- cutoff that was in force when the admin reviewed the set. Leaving the group deletes
-- the member row (access stops at once), and rejoining creates a new cutoff, so an old
-- grant can never come back to life.
create table if not exists public.shared_history (
  conversation_id     uuid not null references public.conversations (id) on delete cascade,
  message_id          uuid not null references public.messages (id) on delete cascade,
  user_id             uuid not null references public.profiles (id) on delete cascade,
  granted_by          uuid not null references public.profiles (id),
  granted_at          timestamptz not null default now(),
  member_history_from timestamptz not null,
  set_digest          text not null,
  primary key (message_id, user_id)
);
create index if not exists shared_history_user_idx on public.shared_history (user_id, conversation_id);

alter table public.shared_history enable row level security;

-- The member sees their own grants; an admin of that group sees the grants made there.
-- No insert/update/delete policy: only the API's owner connection writes grants.
drop policy if exists shared_history_select on public.shared_history;
create policy shared_history_select on public.shared_history
  for select to authenticated using (
    user_id = auth.uid()
    or exists (select 1 from public.members m
                where m.conversation_id = shared_history.conversation_id
                  and m.user_id = auth.uid() and m.role = 'admin')
  );

-- Same rule as 010, plus the exact shared rows. The extra branch matches one message at a
-- time against the grant, so it cannot widen access to anything the admin did not review.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages
  for select to authenticated using (
    public.is_member(conversation_id)
    and (
      not exists (select 1 from public.members mm
                   where mm.conversation_id = messages.conversation_id and mm.user_id = auth.uid()
                     and mm.history_from is not null and messages.created_at < mm.history_from)
      or exists (select 1 from public.shared_history s
                  join public.members mm2 on mm2.conversation_id = s.conversation_id and mm2.user_id = s.user_id
                 where s.message_id = messages.id
                   and s.user_id = auth.uid()
                   and mm2.history_from = s.member_history_from
                   and mm2.deleted_at is null)
    )
  );
