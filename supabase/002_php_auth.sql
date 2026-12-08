-- Yovia Chat: the extra pieces the PHP API needs on top of schema.sql.
-- Run it in the same new Supabase project, after schema.sql.

-- 1. Passwords for phone + password sign-in.
--    Kept in their own table with RLS on and no policies, so no browser client
--    can read a hash. Only the API's owner connection (server side) touches it.
create table if not exists public.auth_credentials (
  user_id       uuid primary key references public.profiles (id) on delete cascade,
  password_hash text not null,
  updated_at    timestamptz not null default now()
);

alter table public.auth_credentials enable row level security;
revoke all on public.auth_credentials from anon, authenticated;

-- 2. A notify hook so a realtime bridge (Node, later) can follow new messages
--    without polling. The API itself does not need this.
create or replace function public.notify_chat_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_notify(
    'yovia_chat',
    json_build_object(
      'table', TG_TABLE_NAME,
      'id', NEW.id,
      'conversation_id', NEW.conversation_id,
      'sender_id', NEW.sender_id,
      'created_at', NEW.created_at
    )::text
  );
  return NEW;
end;
$$;

drop trigger if exists messages_notify on public.messages;
create trigger messages_notify
  after insert on public.messages
  for each row execute function public.notify_chat_event();
