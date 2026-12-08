-- Read markers, delivery state, replies, deleting messages, clearing a chat.
-- Safe to run more than once.

alter table public.members add column if not exists last_delivered_at timestamptz;
alter table public.members add column if not exists read_shared_at    timestamptz;
alter table public.members add column if not exists cleared_at        timestamptz;

alter table public.messages add column if not exists reply_to_id uuid references public.messages(id) on delete set null;
alter table public.messages add column if not exists deleted_at  timestamptz;

alter table public.profiles add column if not exists read_receipts     boolean not null default true;
alter table public.profiles add column if not exists last_seen_visible boolean not null default true;

-- Messages a person hid for themselves. The API writes here as the owner, and no
-- client role gets a policy, so the table stays closed to browsers.
create table if not exists public.message_hides (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, message_id)
);
alter table public.message_hides enable row level security;

-- Read-only to the person who hid the message; the API writes the rows as the owner.
drop policy if exists message_hides_select on public.message_hides;
create policy message_hides_select on public.message_hides
  for select to authenticated using (user_id = auth.uid());

create index if not exists messages_reply_idx on public.messages(reply_to_id);
create index if not exists members_delivered_idx on public.members(conversation_id, user_id);

-- A deleted message keeps its row but loses its words, so the old
-- "must have text or a picture" rule has to allow tombstones.
alter table public.messages drop constraint if exists message_not_empty;
alter table public.messages add constraint message_not_empty
  check (deleted_at is not null or trim(body) <> '' or image_path is not null);
