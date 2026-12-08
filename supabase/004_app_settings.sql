-- Yovia Chat: server-side settings the API keeps for itself (run after 003).
-- Right now it holds the VAPID key pair used for Web Push, so nobody has to
-- copy a private key into a dashboard by hand. RLS is on with no policies:
-- only the API's owner connection can read or write this table.

create table if not exists public.app_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
