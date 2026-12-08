-- Yovia Chat: WebRTC signalling between two accounts.
-- The browser holds the media; this table only carries offers, answers, ICE
-- candidates and hang-up notices. Safe to run again.

create table if not exists public.call_signals (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  call_id          text not null,
  from_user        uuid not null references public.profiles (id) on delete cascade,
  kind             text not null check (kind in ('ring', 'offer', 'answer', 'ice', 'decline', 'hangup')),
  payload          jsonb,
  created_at       timestamptz not null default now()
);

create index if not exists call_signals_conv_idx on public.call_signals (conversation_id, created_at);
create index if not exists call_signals_time_idx on public.call_signals (created_at);

alter table public.call_signals enable row level security;

drop policy if exists call_signals_rw on public.call_signals;
create policy call_signals_rw on public.call_signals
  for all to authenticated
  using (public.is_member(conversation_id))
  with check (public.is_member(conversation_id));
