-- Sticker packs. Every person can keep their own packs; packs are private to their owner.
create table if not exists sticker_packs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references profiles(id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists stickers (
  id         uuid primary key default gen_random_uuid(),
  pack_id    uuid not null references sticker_packs(id) on delete cascade,
  owner_id   uuid not null references profiles(id) on delete cascade,
  path       text not null,
  mime       text not null,
  animated   boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists stickers_pack_idx on stickers (pack_id);
alter table sticker_packs enable row level security;
alter table stickers enable row level security;
-- No policies: the API's service role is the only reader and writer, and it
-- checks that the caller owns the pack.
