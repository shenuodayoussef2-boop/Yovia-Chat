-- One reaction per person per status, exactly like WhatsApp.
create table if not exists status_reactions (
  status_id  uuid not null references statuses(id) on delete cascade,
  user_id    uuid not null references profiles(id) on delete cascade,
  emoji      text not null,
  created_at timestamptz not null default now(),
  primary key (status_id, user_id)
);

alter table status_reactions enable row level security;
-- No policies: only the API's service role writes or reads this table,
-- and it decides who may see a reaction (the status owner, and the reactor).
