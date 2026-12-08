-- Settings the server needs but the page never sees (the Giphy key lives here),
-- plus a small cache so the free Giphy quota is not burned by every open.
create table if not exists app_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table app_settings enable row level security;

create table if not exists gif_cache (
  kind text not null,
  query text not null default '',
  payload text not null,
  fetched_at timestamptz not null default now(),
  primary key (kind, query)
);
alter table gif_cache enable row level security;
