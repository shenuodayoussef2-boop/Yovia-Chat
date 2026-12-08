-- Who saw a status. One row per viewer per status, never on every poll.

create table if not exists public.status_views (
  status_id uuid not null references public.statuses(id) on delete cascade,
  viewer_id uuid not null references public.profiles(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (status_id, viewer_id)
);

alter table public.status_views enable row level security;

-- The owner of a status may read its viewers; the API writes the rows as the owner.
drop policy if exists status_views_select_owner on public.status_views;
create policy status_views_select_owner on public.status_views
  for select to authenticated
  using (exists (select 1 from public.statuses s where s.id = status_id and s.user_id = auth.uid()));

create index if not exists status_views_status_idx on public.status_views(status_id, viewed_at desc);
