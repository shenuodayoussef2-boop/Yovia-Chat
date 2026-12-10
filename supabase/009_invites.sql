-- Group invite links and in-chat join/leave notices.
alter table public.conversations add column if not exists invite_code text;
create unique index if not exists conversations_invite_code_idx
  on public.conversations (invite_code) where invite_code is not null;

alter table public.messages add column if not exists event text
  check (event in ('member_joined', 'member_left'));
alter table public.messages add column if not exists event_via text
  check (event_via in ('invite_link'));

alter table public.messages drop constraint if exists message_not_empty;
alter table public.messages add constraint message_not_empty
  check (deleted_at is not null or event is not null or trim(body) <> '' or image_path is not null);
