-- ============================================================================
-- Migration: 002_canonical_names_dedupe_and_admin_rpc.sql
-- Purpose:
--   1. Separate canonical global `playlists.name` / `source_title` from per-user
--      custom display aliases (`public.user_playlists.custom_name`).
--   2. Add safe, idempotent song + playlist deduplication & tag union-merge RPC
--      (`public.dedupe_and_merge_catalog()`) plus maintenance run log table.
--   3. Add secure admin-only storage & catalog analytics RPC
--      (`public.get_catalog_storage_and_stats()`).
-- Security:
--   - Public browser clients (`anon`, `authenticated`) remain strictly SELECT-only
--     on `songs`, `playlists`, and `playlist_items`.
--   - `user_playlists`, `catalog_maintenance_logs`, `youtube_quota_logs`, and
--     both RPCs are locked to server/service_role only.
-- Safe to re-run (idempotent).
-- ============================================================================

-- 1. Per-user custom playlist display aliases (never mutates shared `playlists.name`)
create table if not exists public.user_playlists (
  user_id text not null check (length(btrim(user_id)) > 0 and length(user_id) <= 128),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  custom_name text not null check (length(btrim(custom_name)) > 0 and length(custom_name) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, playlist_id)
);

create index if not exists idx_user_playlists_playlist
  on public.user_playlists (playlist_id);

-- Backfill: if any YouTube playlist previously stored a custom name inside `playlists.name`,
-- preserve that label in `user_playlists` under 'legacy_migrated' and restore canonical `name`.
insert into public.user_playlists (user_id, playlist_id, custom_name)
select 'legacy_migrated', p.id, left(btrim(p.name), 120)
from public.playlists p
where p.source_type = 'youtube'
  and p.source_title is not null
  and length(btrim(p.source_title)) > 0
  and lower(btrim(p.name)) <> lower(btrim(p.source_title))
on conflict (user_id, playlist_id) do nothing;

update public.playlists
set name = left(btrim(source_title), 200)
where source_type = 'youtube'
  and source_title is not null
  and length(btrim(source_title)) > 0
  and lower(btrim(name)) <> lower(btrim(source_title));

-- Keep non-partial unique constraint on youtube_playlist_id (allows unlimited NULLs)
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

-- Ensure junction PK (playlist_id, song_video_id) exists
do $$
begin
  if not exists (
    select 1
    from pg_constraint c
    where c.conrelid = 'public.playlist_items'::regclass
      and c.contype = 'p'
  ) then
    alter table public.playlist_items
      add constraint playlist_items_pkey primary key (playlist_id, song_video_id);
  end if;
end $$;

-- 2. Maintenance / Deduplication Run History (server-only)
create table if not exists public.catalog_maintenance_logs (
  id bigserial primary key,
  ran_at timestamptz not null default now(),
  merged_songs integer not null default 0,
  unioned_tags integer not null default 0,
  removed_playlists integer not null default 0,
  migrated_items integer not null default 0,
  migrated_aliases integer not null default 0,
  notes text
);

create index if not exists idx_catalog_maintenance_ran_at
  on public.catalog_maintenance_logs (ran_at desc);

-- Ensure `songs` and `playlists` have helpful created/fetched indexes for growth charts
create index if not exists idx_songs_fetched_at on public.songs (fetched_at desc);
create index if not exists idx_playlists_created_at on public.playlists (created_at desc);
create index if not exists idx_playlist_items_added_at on public.playlist_items (added_at desc);

-- 3. Automatic Deduplication & Tag Union-Merge RPC
create or replace function public.dedupe_and_merge_catalog()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_merged_songs integer := 0;
  v_unioned_tags integer := 0;
  v_removed_playlists integer := 0;
  v_migrated_items integer := 0;
  v_migrated_aliases integer := 0;
  v_row record;
  v_dup record;
  v_merged_tags text[];
  v_old_tag_count integer;
  v_new_tag_count integer;
  v_total_songs integer := 0;
  v_total_playlists integer := 0;
  v_total_items integer := 0;
  v_moved integer := 0;
begin
  -- Step A: Deduplicate songs whose trimmed video_id collides with another canonical row
  for v_row in
    select btrim(video_id) as canon_id, count(*) as cnt
    from public.songs
    where length(btrim(video_id)) > 0
    group by btrim(video_id)
    having count(*) > 1
  loop
    -- Ensure canonical target exists (prefer exact match, else newest fetched_at)
    for v_dup in
      select video_id, tags, is_remix, version, duration_sec, description
      from public.songs
      where btrim(video_id) = v_row.canon_id
        and video_id <> v_row.canon_id
    loop
      if exists (select 1 from public.songs where video_id = v_row.canon_id) then
        select coalesce(array_length(tags, 1), 0) into v_old_tag_count
        from public.songs where video_id = v_row.canon_id;

        update public.songs canon
        set
          tags = coalesce((
            select array_agg(distinct lower(btrim(t)) order by lower(btrim(t)))
            from unnest(coalesce(canon.tags, '{}'::text[]) || coalesce(v_dup.tags, '{}'::text[])) as t
            where btrim(t) <> ''
          ), '{}'::text[]),
          is_remix = canon.is_remix or coalesce(v_dup.is_remix, false),
          version = case when canon.version = 'normal' and v_dup.version is not null and v_dup.version <> 'normal' then v_dup.version else canon.version end,
          duration_sec = coalesce(nullif(canon.duration_sec, 0), v_dup.duration_sec),
          description = case when length(coalesce(v_dup.description, '')) > length(coalesce(canon.description, '')) then v_dup.description else canon.description end
        where canon.video_id = v_row.canon_id;

        select coalesce(array_length(tags, 1), 0) into v_new_tag_count
        from public.songs where video_id = v_row.canon_id;
        v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

        -- Re-point playlist_items arrows without violating composite PK
        insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
        select pi.playlist_id, v_row.canon_id, pi.position, pi.added_at
        from public.playlist_items pi
        where pi.song_video_id = v_dup.video_id
        on conflict (playlist_id, song_video_id) do nothing;
        get diagnostics v_moved = row_count;
        v_migrated_items := v_migrated_items + v_moved;

        delete from public.playlist_items where song_video_id = v_dup.video_id;
        delete from public.songs where video_id = v_dup.video_id;
        v_merged_songs := v_merged_songs + 1;
      end if;
    end loop;
  end loop;

  -- Step B: Normalize & deduplicate tag arrays inside every canonical song row
  for v_row in
    select video_id, tags
    from public.songs
    where tags is not null and array_length(tags, 1) > 0
  loop
    select coalesce(array_agg(distinct lower(btrim(t)) order by lower(btrim(t))), '{}'::text[])
      into v_merged_tags
    from unnest(v_row.tags) as t
    where btrim(t) <> '';

    if v_merged_tags is distinct from v_row.tags then
      update public.songs
      set tags = v_merged_tags
      where video_id = v_row.video_id;
      v_unioned_tags := v_unioned_tags + 1;
    end if;
  end loop;

  -- Step C: Deduplicate playlists sharing normalized canonical/source title AND identical video_id set
  for v_row in
    with pl_sig as (
      select
        p.id,
        coalesce(nullif(lower(btrim(p.source_title)), ''), lower(btrim(p.name))) as norm_title,
        coalesce((
          select string_agg(pi.song_video_id, ',' order by pi.song_video_id)
          from public.playlist_items pi
          where pi.playlist_id = p.id
        ), '') as vid_sig,
        case when p.youtube_playlist_id is not null then 0 else 1 end as pref_rank,
        p.created_at
      from public.playlists p
    ),
    grouped as (
      select
        norm_title,
        vid_sig,
        count(*) as dup_count,
        (array_agg(id order by pref_rank asc, created_at asc, id asc))[1] as canon_id,
        array_agg(id order by pref_rank asc, created_at asc, id asc) as all_ids
      from pl_sig
      where norm_title <> ''
        and vid_sig <> ''
      group by norm_title, vid_sig
      having count(*) > 1
    )
    select canon_id, all_ids
    from grouped
  loop
    for v_dup in
      select id, tags, source_title, youtube_playlist_id
      from public.playlists
      where id = any(v_row.all_ids)
        and id <> v_row.canon_id
    loop
      -- Union-merge tags onto canonical playlist
      select coalesce(array_length(tags, 1), 0) into v_old_tag_count
      from public.playlists where id = v_row.canon_id;

      update public.playlists canon
      set
        tags = coalesce((
          select array_agg(distinct lower(btrim(t)) order by lower(btrim(t)))
          from unnest(coalesce(canon.tags, '{}'::text[]) || coalesce(v_dup.tags, '{}'::text[])) as t
          where btrim(t) <> ''
        ), '{}'::text[]),
        source_title = coalesce(nullif(btrim(canon.source_title), ''), v_dup.source_title)
      where canon.id = v_row.canon_id;

      select coalesce(array_length(tags, 1), 0) into v_new_tag_count
      from public.playlists where id = v_row.canon_id;
      v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

      -- Migrate any unique playlist_items arrows
      insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
      select v_row.canon_id, pi.song_video_id, pi.position, pi.added_at
      from public.playlist_items pi
      where pi.playlist_id = v_dup.id
      on conflict (playlist_id, song_video_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_items := v_migrated_items + v_moved;

      -- Migrate any per-user custom aliases
      insert into public.user_playlists (user_id, playlist_id, custom_name, created_at, updated_at)
      select up.user_id, v_row.canon_id, up.custom_name, up.created_at, now()
      from public.user_playlists up
      where up.playlist_id = v_dup.id
      on conflict (user_id, playlist_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_aliases := v_migrated_aliases + v_moved;

      -- Delete duplicate playlist (cascades redundant junction & alias rows)
      delete from public.playlists where id = v_dup.id;
      v_removed_playlists := v_removed_playlists + 1;
    end loop;
  end loop;

  select count(*) into v_total_songs from public.songs;
  select count(*) into v_total_playlists from public.playlists;
  select count(*) into v_total_items from public.playlist_items;

  insert into public.catalog_maintenance_logs (
    merged_songs, unioned_tags, removed_playlists, migrated_items, migrated_aliases, notes
  ) values (
    v_merged_songs, v_unioned_tags, v_removed_playlists, v_migrated_items, v_migrated_aliases,
    case when v_merged_songs = 0 and v_removed_playlists = 0
      then 'Catalog already clean'
      else 'Merged duplicate entries and unioned tags'
    end
  );

  return jsonb_build_object(
    'merged_songs', v_merged_songs,
    'unioned_tags', v_unioned_tags,
    'removed_playlists', v_removed_playlists,
    'migrated_items', v_migrated_items,
    'migrated_aliases', v_migrated_aliases,
    'total_songs', v_total_songs,
    'total_playlists', v_total_playlists,
    'total_playlist_items', v_total_items,
    'ran_at', now()
  );
end;
$$;

-- 4. Admin-only Storage Size & Catalog Analytics RPC
create or replace function public.get_catalog_storage_and_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_db_bytes bigint := 0;
  v_songs_bytes bigint := 0;
  v_playlists_bytes bigint := 0;
  v_items_bytes bigint := 0;
  v_user_pl_bytes bigint := 0;
  v_quota_bytes bigint := 0;
  v_songs_count integer := 0;
  v_playlists_count integer := 0;
  v_items_count integer := 0;
  v_aliases_count integer := 0;
  v_by_source jsonb := '{}'::jsonb;
  v_top_tags jsonb := '[]'::jsonb;
  v_growth jsonb := '[]'::jsonb;
  v_quota_daily jsonb := '[]'::jsonb;
  v_maintenance jsonb := '{}'::jsonb;
begin
  select pg_database_size(current_database()) into v_db_bytes;
  select coalesce(pg_total_relation_size('public.songs'), 0) into v_songs_bytes;
  select coalesce(pg_total_relation_size('public.playlists'), 0) into v_playlists_bytes;
  select coalesce(pg_total_relation_size('public.playlist_items'), 0) into v_items_bytes;
  select coalesce(pg_total_relation_size('public.user_playlists'), 0) into v_user_pl_bytes;
  select coalesce(pg_total_relation_size('public.youtube_quota_logs'), 0) into v_quota_bytes;

  select count(*) into v_songs_count from public.songs;
  select count(*) into v_playlists_count from public.playlists;
  select count(*) into v_items_count from public.playlist_items;
  select count(*) into v_aliases_count from public.user_playlists;

  select coalesce(jsonb_object_agg(source_type, cnt), '{}'::jsonb)
    into v_by_source
  from (
    select source_type, count(*)::integer as cnt
    from public.playlists
    group by source_type
  ) s;

  select coalesce(jsonb_agg(jsonb_build_object('tag', tag, 'count', cnt) order by cnt desc), '[]'::jsonb)
    into v_top_tags
  from (
    select lower(btrim(t)) as tag, count(*)::integer as cnt
    from public.songs, unnest(coalesce(tags, '{}'::text[])) as t
    where btrim(t) <> ''
    group by lower(btrim(t))
    order by cnt desc
    limit 12
  ) tg;

  select coalesce(jsonb_agg(jsonb_build_object(
    'date', d.day::text,
    'songs', coalesce(sc.cnt, 0),
    'playlists', coalesce(pc.cnt, 0),
    'items', coalesce(ic.cnt, 0)
  ) order by d.day asc), '[]'::jsonb)
    into v_growth
  from (
    select generate_series(
      (timezone('utc', now())::date - interval '13 days')::date,
      timezone('utc', now())::date,
      interval '1 day'
    )::date as day
  ) d
  left join (
    select timezone('utc', fetched_at)::date as day, count(*)::integer as cnt
    from public.songs
    group by 1
  ) sc on sc.day = d.day
  left join (
    select timezone('utc', created_at)::date as day, count(*)::integer as cnt
    from public.playlists
    group by 1
  ) pc on pc.day = d.day
  left join (
    select timezone('utc', added_at)::date as day, count(*)::integer as cnt
    from public.playlist_items
    group by 1
  ) ic on ic.day = d.day;

  select coalesce(jsonb_agg(jsonb_build_object(
    'day_utc', day_utc::text,
    'bucket', bucket,
    'units', units
  ) order by day_utc asc), '[]'::jsonb)
    into v_quota_daily
  from public.youtube_quota_logs
  where day_utc >= (timezone('utc', now())::date - interval '13 days')::date;

  select jsonb_build_object(
    'runs', count(*)::integer,
    'total_merged_songs', coalesce(sum(merged_songs), 0)::integer,
    'total_unioned_tags', coalesce(sum(unioned_tags), 0)::integer,
    'total_removed_playlists', coalesce(sum(removed_playlists), 0)::integer,
    'last_run', (
      select jsonb_build_object(
        'ran_at', l.ran_at,
        'merged_songs', l.merged_songs,
        'unioned_tags', l.unioned_tags,
        'removed_playlists', l.removed_playlists,
        'migrated_items', l.migrated_items,
        'migrated_aliases', l.migrated_aliases
      )
      from public.catalog_maintenance_logs l
      order by l.ran_at desc
      limit 1
    )
  ) into v_maintenance
  from public.catalog_maintenance_logs;

  return jsonb_build_object(
    'db_size_bytes', v_db_bytes,
    'db_limit_bytes', 524288000,
    'table_sizes', jsonb_build_object(
      'songs', v_songs_bytes,
      'playlists', v_playlists_bytes,
      'playlist_items', v_items_bytes,
      'user_playlists', v_user_pl_bytes,
      'youtube_quota_logs', v_quota_bytes
    ),
    'counts', jsonb_build_object(
      'songs', v_songs_count,
      'playlists', v_playlists_count,
      'playlist_items', v_items_count,
      'user_playlists', v_aliases_count
    ),
    'by_source', v_by_source,
    'top_tags', v_top_tags,
    'growth_daily', v_growth,
    'quota_daily', v_quota_daily,
    'maintenance', v_maintenance,
    'measured_at', now()
  );
end;
$$;

-- 5. Lock down RLS & RPC execution strictly to server/service_role
alter table public.user_playlists enable row level security;
alter table public.catalog_maintenance_logs enable row level security;

revoke all on table public.user_playlists from anon, authenticated;
revoke all on table public.catalog_maintenance_logs from anon, authenticated;

revoke execute on function public.dedupe_and_merge_catalog() from public, anon, authenticated;
revoke execute on function public.get_catalog_storage_and_stats() from public, anon, authenticated;
