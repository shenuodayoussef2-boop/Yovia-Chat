-- Group settings: admin-only posting, and per-member history start.
alter table public.conversations add column if not exists only_admins_post boolean not null default false;
-- null = the member sees the whole history (everyone who is already in a group keeps that).
alter table public.members add column if not exists history_from timestamptz;

create or replace function public.enforce_admins_only_post()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.event is null
     and exists (select 1 from conversations c where c.id = new.conversation_id and c.only_admins_post)
     and not exists (select 1 from members m where m.conversation_id = new.conversation_id
                       and m.user_id = new.sender_id and m.role = 'admin')
  then
    raise exception 'admins_only_post' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists messages_admins_only_post on public.messages;
create trigger messages_admins_only_post before insert on public.messages
  for each row execute function public.enforce_admins_only_post();

-- Defence in depth: even a direct database session as a member cannot read before its history start.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages
  for select to authenticated using (
    public.is_member(conversation_id)
    and not exists (select 1 from public.members mm
                     where mm.conversation_id = messages.conversation_id and mm.user_id = auth.uid()
                       and mm.history_from is not null and messages.created_at < mm.history_from)
  );
