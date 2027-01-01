-- ============================================================================
-- Migration: 004_canonical_key_and_waterfall_support.sql
-- Purpose:
--   1. Add stored `canonical_key` column on `public.songs` with an automatic
--      BEFORE INSERT/UPDATE trigger so every write computes the exact same
--      canonical identity (`norm_artist::norm_title::version`).
--   2. Backfill existing rows and index `canonical_key` for O(log n) dedupe
--      lookups during YouTube API cache-miss batch saves.
--   3. Add server-only `public.get_youtube_quota_today()` RPC so the server
--      hydrates daily UTC quota totals accurately across restarts.
-- Security:
--   - `anon` and `authenticated` remain strictly SELECT-only on public catalog
--     tables (`songs`, `playlists`, `playlist_items`).
--   - All writes and quota RPCs stay strictly locked to `service_role`
--     (`SUPABASE_SECRET_KEY`).
-- Safe to re-run (idempotent).
-- ============================================================================

-- 1. Add canonical_key column on public.songs
alter table public.songs
  add column if not exists canonical_key text;

-- 2. Trigger function to keep canonical_key automatically synchronized
create or replace function public.set_song_canonical_key()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.version := coalesce(nullif(lower(btrim(new.version)), ''), 'normal');
  new.canonical_key := public.normalize_song_identity(new.title, new.artist_name, new.version);
  return new;
end;
$$;

drop trigger if exists trg_songs_set_canonical_key on public.songs;
create trigger trg_songs_set_canonical_key
  before insert or update of title, artist_name, version
  on public.songs
  for each row
  execute function public.set_song_canonical_key();

-- 3. Backfill existing rows
update public.songs
set canonical_key = public.normalize_song_identity(title, artist_name, version)
where canonical_key is distinct from public.normalize_song_identity(title, artist_name, version);

-- 4. Fast lookup index for batch deduplication before insert
create index if not exists idx_songs_canonical_key
  on public.songs (canonical_key)
  where canonical_key is not null;

-- 5. Server-only quota read RPC for daily UTC YouTube API metering
create or replace function public.get_youtube_quota_today()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    jsonb_object_agg(bucket, units),
    '{}'::jsonb
  )
  from public.youtube_quota_logs
  where day_utc = timezone('utc', now())::date;
$$;

revoke execute on function public.get_youtube_quota_today() from public, anon, authenticated;

-- 6. Ensure RLS remains strictly SELECT-only for browser clients
alter table public.songs enable row level security;
revoke insert, update, delete on table public.songs from anon, authenticated;
grant select on table public.songs to anon, authenticated;
