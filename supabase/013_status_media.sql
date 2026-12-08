-- A status can be text, a photo, or a short video.
alter table statuses add column if not exists image_path text;
alter table statuses add column if not exists video_path text;
alter table statuses add column if not exists media_mime text;
alter table statuses add column if not exists duration_ms integer;

alter table statuses drop constraint if exists statuses_body_check;
alter table statuses add constraint statuses_body_check check (
  char_length(body) <= 140
  and (char_length(body) >= 1 or image_path is not null or video_path is not null)
);
