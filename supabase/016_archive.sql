-- Archiving hides a chat from the main list for that person only.
alter table members add column if not exists archived_at timestamptz;
