-- Who is typing, for the little line under the chat name.
create table if not exists chat_typing (
  conversation_id uuid not null references conversations(id) on delete cascade,
  user_id uuid not null references profiles(id) on delete cascade,
  at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists chat_typing_recent on chat_typing (conversation_id, at);
