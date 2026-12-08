-- A message can be a sticker: an image shown small, without a bubble background.
alter table messages add column if not exists sticker boolean not null default false;
