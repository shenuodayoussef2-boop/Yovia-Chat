-- Muting a chat is per person, not per conversation.
alter table members add column if not exists muted_until timestamptz;
