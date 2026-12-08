-- 7. Device sessions and one-time device-link codes (WhatsApp Web style linking).
--
-- A session row is one signed-in device. Every token minted from now on carries
-- its session id, so a revoked device is refused on its next request.
-- Older tokens (no session id) keep working until they expire.

create table if not exists public.sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  user_agent   text not null default '',
  ip           text not null default '',
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at   timestamptz
);
create index if not exists sessions_user_idx on public.sessions (user_id, last_seen_at desc);

alter table public.sessions enable row level security;

drop policy if exists sessions_select_own on public.sessions;
create policy sessions_select_own on public.sessions
  for select to authenticated using (user_id = auth.uid());

-- One-time codes a new browser shows so a signed-in phone can approve it.
create table if not exists public.link_codes (
  code        text primary key,
  user_id     uuid references public.profiles (id) on delete cascade,
  session_id  uuid references public.sessions (id) on delete cascade,
  user_agent  text not null default '',
  ip          text not null default '',
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default (now() + interval '2 minutes'),
  approved_at timestamptz,
  used_at     timestamptz
);

alter table public.link_codes enable row level security;
revoke all on public.link_codes from anon, authenticated;
