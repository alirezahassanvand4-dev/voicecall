begin;
create policy royal_room_receive on realtime.messages for select to authenticated
  using (extension = 'broadcast' and realtime.topic() = (auth.jwt() ->> 'room_topic'));

create or replace function public.room_send(payload jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare c jsonb := auth.jwt(); kind text := payload ->> 't';
begin
  if c ->> 'room_topic' is null or c ->> 'identity' is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if octet_length(payload::text) > 32000 then raise exception 'too_large'; end if;
  if exists (select 1 from public.royal_room_bans b
             where b.room_id = c ->> 'room_id' and b.tg_id = (c ->> 'tg_id')::bigint) then
    raise exception 'banned' using errcode = '42501';
  end if;
  if kind in ('mute','unmute','admin','unadmin','end','chatoff','life','hclr')
     and coalesce(c ->> 'room_role', '') not in ('owner','admin') then
    raise exception 'admin_only' using errcode = '42501';
  end if;
  perform realtime.send(
    jsonb_build_object('from', c ->> 'identity', 'role', c ->> 'room_role', 'd', payload),
    'msg', c ->> 'room_topic', true);
end $$;
revoke all on function public.room_send(jsonb) from public, anon;
grant execute on function public.room_send(jsonb) to authenticated;
commit;
