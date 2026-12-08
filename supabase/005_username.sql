-- Yovia Chat: unique username per account.
-- Run once in the Supabase SQL editor (safe to run again).

alter table public.profiles
  add column if not exists username text;

-- Case-insensitive uniqueness: "Youssef" and "youssef" are the same handle.
create unique index if not exists profiles_username_key
  on public.profiles (lower(username));

-- Format: 3-20 letters, digits or underscore. Null allowed for legacy rows and Yovia.
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles
  add constraint profiles_username_format
  check (username is null or username ~ '^[A-Za-z0-9_]{3,20}$');

-- The assistant contact gets a handle so it can be found like anyone else.
update public.profiles set username = 'yovia'
 where is_assistant = true and username is null;
