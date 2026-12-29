-- ROYAL Voice Engine: گام ۱ دیتابیس (فقط اضافه می‌کند)
begin;

create table if not exists public.voice_projects (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'agora' check (provider = 'agora'),
  name text not null,
  app_id text not null unique,
  cert_enc text not null,          -- Certificate رمزشده؛ رمزگشایی فقط در royal
  enabled boolean not null default false,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  check (not is_default or enabled)
);
create unique index if not exists voice_projects_one_default
  on public.voice_projects (is_default) where is_default;

alter table public.royal_rooms
  add column if not exists voice_provider text not null default 'livekit'
    check (voice_provider in ('livekit', 'agora')),
  add column if not exists voice_project_id uuid
    references public.voice_projects (id) on delete restrict,
  add column if not exists voice_channel text unique
    check (octet_length(voice_channel) < 64);

alter table public.royal_rooms drop constraint if exists royal_rooms_agora_complete;
alter table public.royal_rooms add constraint royal_rooms_agora_complete
  check (voice_provider = 'livekit'
         or (voice_project_id is not null and voice_channel is not null));

create table if not exists public.voice_usage (   -- آمار تخمینی
  project_id uuid not null references public.voice_projects (id) on delete cascade,
  day date not null,
  room_id text not null,
  identity text not null,
  seconds integer not null default 0 check (seconds >= 0),
  primary key (project_id, day, room_id, identity)
);

create table if not exists public.royal_room_bans (
  room_id text not null,
  tg_id bigint not null,
  created_at timestamptz not null default now(),
  primary key (room_id, tg_id)
);

-- فقط سرور (service_role) دسترسی دارد
alter table public.voice_projects enable row level security;
alter table public.voice_usage enable row level security;
alter table public.royal_room_bans enable row level security;
revoke all on public.voice_projects, public.voice_usage, public.royal_room_bans
  from anon, authenticated;

commit;
