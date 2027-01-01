-- ============================================================================
-- Migration: 001_relational_playlists.sql
-- Purpose: Complete relational playlist system on top of canonical `songs(video_id)`
-- Notes:
--   - Auth, user favorites, history, chats, and live rooms remain on Firebase.
--   - Public browser clients (`anon`, `authenticated`) are strictly SELECT-only.
--   - All writes, YouTube imports, and quota updates run server-side using
--     SUPABASE_SECRET_KEY (never exposed to browser bundles).
--   - Safe to re-run (idempotent).
-- ============================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- 1. Canonical `songs` catalog (keyed by YouTube 11-char video_id)
create table if not exists public.songs (
  video_id text primary key,
  title text not null,
  artist_name text not null,
  mood text,
  search_tags text,
  tags text[] not null default '{}'::text[],
  is_remix boolean not null default false,
  version text not null default 'normal',
  duration_sec integer,
  description text,
  status text not null default 'active' check (length(btrim(status)) > 0),
  fetched_at timestamptz not null default now()
);

alter table public.songs add column if not exists search_tags text;
alter table public.songs add column if not exists tags text[] not null default '{}'::text[];
alter table public.songs add column if not exists is_remix boolean not null default false;
alter table public.songs add column if not exists version text not null default 'normal';
alter table public.songs add column if not exists duration_sec integer;
alter table public.songs add column if not exists description text;

-- Deduplicate any pre-existing duplicate video_id rows (keep newest record)
delete from public.songs a
using public.songs b
where a.video_id = b.video_id
  and (
    a.fetched_at < b.fetched_at
    or (a.fetched_at = b.fetched_at and a.ctid < b.ctid)
  );

do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute att on att.attrelid = c.conrelid and att.attnum = any(c.conkey)
    where c.conrelid = 'public.songs'::regclass
      and c.contype in ('p', 'u')
      and att.attname = 'video_id'
      and array_length(c.conkey, 1) = 1
  ) then
    alter table public.songs add constraint songs_video_id_unique unique (video_id);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.songs'::regclass
      and conname = 'songs_version_check'
  ) then
    alter table public.songs
      add constraint songs_version_check
      check (version in ('normal', 'slowed', 'super_slowed', 'fast', 'remix', 'lofi', 'live', 'acoustic', 'instrumental', 'other'));
  end if;
end $$;

-- 2. Relational `playlists` (preserve legacy text-PK table as backup if present)
do $$
declare
  v_id_type text;
begin
  select data_type into v_id_type
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'playlists'
    and column_name = 'id';

  if v_id_type is not null and v_id_type <> 'uuid' then
    -- Drop old FK from songs.playlist_id before renaming legacy table
    if exists (
      select 1
      from information_schema.table_constraints tc
      where tc.table_schema = 'public'
        and tc.table_name = 'songs'
        and tc.constraint_type = 'FOREIGN KEY'
        and tc.constraint_name = 'songs_playlist_id_fkey'
    ) then
      alter table public.songs drop constraint songs_playlist_id_fkey;
    end if;

    if not exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'playlists_legacy_backup'
    ) then
      alter table public.playlists rename to playlists_legacy_backup;
    end if;
  end if;
end $$;

create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  source_title text,
  youtube_playlist_id text,
  source_type text not null default 'manual' check (source_type in ('youtube', 'manual', 'ai')),
  sync_mode text not null default 'append_only' check (sync_mode in ('mirror', 'append_only')),
  tags text[] not null default '{}'::text[],
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);

-- Unique constraint allows unlimited NULLs (manual/AI playlists) and matches PostgREST on_conflict
drop index if exists public.idx_playlists_youtube_id_unique;
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    join pg_attribute att on att.attrelid = c.conrelid and att.attnum = any(c.conkey)
    where c.conrelid = 'public.playlists'::regclass
      and c.contype in ('p', 'u')
      and att.attname = 'youtube_playlist_id'
      and array_length(c.conkey, 1) = 1
  ) then
    alter table public.playlists
      add constraint playlists_youtube_playlist_id_unique unique (youtube_playlist_id);
  end if;
end $$;

create index if not exists idx_playlists_name_lower on public.playlists (lower(name));
create index if not exists idx_playlists_tags_gin on public.playlists using gin (tags);
create index if not exists idx_playlists_source_type on public.playlists (source_type);

-- 3. Junction table `playlist_items` (many-to-many without duplicating songs)
create table if not exists public.playlist_items (
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  song_video_id text not null references public.songs(video_id) on delete cascade,
  position integer not null check (position >= 1),
  added_at timestamptz not null default now(),
  primary key (playlist_id, song_video_id)
);

create index if not exists idx_playlist_items_order on public.playlist_items (playlist_id, position);
create index if not exists idx_playlist_items_song on public.playlist_items (song_video_id);

-- 4. Song search & tag indexes
create index if not exists idx_songs_title_lower on public.songs (lower(title));
create index if not exists idx_songs_artist_lower on public.songs (lower(artist_name));
create index if not exists idx_songs_mood_lower on public.songs (lower(mood));
create index if not exists idx_songs_status on public.songs (status);
create index if not exists idx_songs_is_remix on public.songs (is_remix);
create index if not exists idx_songs_version on public.songs (version);
create index if not exists idx_songs_tags_gin on public.songs using gin (tags);
create index if not exists idx_songs_title_trgm on public.songs using gin (lower(title) gin_trgm_ops);
create index if not exists idx_songs_artist_trgm on public.songs using gin (lower(artist_name) gin_trgm_ops);
create index if not exists idx_songs_search_tags_trgm on public.songs using gin (lower(search_tags) gin_trgm_ops);

-- 5. Daily YouTube quota tracking (server-only)
create table if not exists public.youtube_quota_logs (
  day_utc date not null default (timezone('utc', now())::date),
  bucket text not null check (bucket in ('search.list', 'playlistItems.list', 'videos.list', 'playlists.list', 'total')),
  units integer not null default 0 check (units >= 0),
  updated_at timestamptz not null default now(),
  primary key (day_utc, bucket)
);

create or replace function public.increment_youtube_quota(p_bucket text, p_units integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := timezone('utc', now())::date;
  v_safe_units integer := greatest(0, coalesce(p_units, 0));
begin
  if p_bucket not in ('search.list', 'playlistItems.list', 'videos.list', 'playlists.list') then
    raise exception 'Invalid YouTube quota bucket: %', p_bucket;
  end if;

  insert into public.youtube_quota_logs (day_utc, bucket, units, updated_at)
  values (v_today, p_bucket, v_safe_units, now())
  on conflict (day_utc, bucket)
  do update set
    units = public.youtube_quota_logs.units + excluded.units,
    updated_at = now();

  insert into public.youtube_quota_logs (day_utc, bucket, units, updated_at)
  values (v_today, 'total', v_safe_units, now())
  on conflict (day_utc, bucket)
  do update set
    units = public.youtube_quota_logs.units + excluded.units,
    updated_at = now();
end;
$$;

-- Restrict RPC strictly to server/service_role (revoke from public clients)
revoke execute on function public.increment_youtube_quota(text, integer) from public, anon, authenticated;

-- 6. Row Level Security (RLS) & Write Guards
alter table public.songs enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_items enable row level security;
alter table public.youtube_quota_logs enable row level security;

revoke all on table public.songs from anon, authenticated;
revoke all on table public.playlists from anon, authenticated;
revoke all on table public.playlist_items from anon, authenticated;
revoke all on table public.youtube_quota_logs from anon, authenticated;

grant select on table public.songs to anon, authenticated;
grant select on table public.playlists to anon, authenticated;
grant select on table public.playlist_items to anon, authenticated;

drop policy if exists "Public read active songs" on public.songs;
create policy "Public read active songs"
  on public.songs
  for select
  to anon, authenticated
  using (status = 'active');

drop policy if exists "Public read playlists" on public.playlists;
create policy "Public read playlists"
  on public.playlists
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Public read playlist items" on public.playlist_items;
create policy "Public read playlist items"
  on public.playlist_items
  for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.songs s
      where s.video_id = playlist_items.song_video_id
        and s.status = 'active'
    )
  );
