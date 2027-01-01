-- ============================================================================
-- Migration: 003_dedupe_same_song_different_video_ids.sql
-- Purpose:
--   1. Add immutable SQL normalization helpers to identify when two DIFFERENT
--      `video_id` rows represent the SAME canonical song (same normalized
--      artist + title + version, ignoring "(Official Video)", "[4K]", etc.).
--   2. Add a functional index on canonical song identity for fast lookups and
--      deduplication.
--   3. Upgrade `public.dedupe_and_merge_catalog()` to merge same-song rows
--      with different `video_id`s across playlists:
--        - Picks ONE deterministic canonical `video_id` winner
--        - Union-merges `tags`, merges `is_remix`, fills missing metadata
--          (`duration_sec`, `mood`, `search_tags`, `description`)
--        - Re-points ALL `public.playlist_items` junction rows from removed
--          `video_id`s to the canonical `video_id` (`ON CONFLICT DO NOTHING`
--          so no playlist gets duplicate entries for the same song)
--        - Deletes orphaned duplicate `public.songs` rows
--        - Logs run metrics into `public.catalog_maintenance_logs`
-- Security:
--   - Maintenance & lookup RPCs stay locked to server/service_role only.
-- Safe to re-run (idempotent).
-- ============================================================================

-- 1. Normalization helpers for cross-video_id song identity matching
create or replace function public.normalize_song_identity_part(p_text text)
returns text
language sql
immutable
as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              lower(coalesce(p_text, '')),
              '\s*\[[^\]]*\]\s*', ' ', 'g'
            ),
            '\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|remaster(?:ed)?|explicit|radio edit|single version|full song|full video|video song|feat\.?[^)]*|ft\.?[^)]*|with [^)]*)\)\s*',
            ' ', 'gi'
          ),
          '\b(?:feat|ft)\.?\s+.*$', '', 'gi'
        ),
        '[^a-z0-9]+', ' ', 'g'
      ),
      '\s+', ' ', 'g'
    )
  );
$$;

create or replace function public.normalize_song_identity(
  p_title text,
  p_artist text,
  p_version text default 'normal'
)
returns text
language sql
immutable
as $$
  select case
    when length(public.normalize_song_identity_part(p_title)) = 0 then null
    else
      coalesce(nullif(public.normalize_song_identity_part(
        regexp_replace(coalesce(p_artist, ''), '\s*-\s*topic\s*$|\s*vevo\s*$', '', 'gi')
      ), ''), 'unknown')
      || '::'
      || public.normalize_song_identity_part(p_title)
      || '::'
      || coalesce(nullif(lower(btrim(p_version)), ''), 'normal')
  end;
$$;

create index if not exists idx_songs_canonical_identity
  on public.songs (public.normalize_song_identity(title, artist_name, version))
  where public.normalize_song_identity(title, artist_name, version) is not null;

-- Helper: return existing canonical `video_id` for a song before inserting a duplicate upload
create or replace function public.find_canonical_song_video_id(
  p_title text,
  p_artist text,
  p_version text default 'normal'
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select s.video_id
  from public.songs s
  where public.normalize_song_identity(s.title, s.artist_name, s.version)
      = public.normalize_song_identity(p_title, p_artist, p_version)
  order by
    case when s.status = 'active' then 0 else 1 end asc,
    case when coalesce(s.duration_sec, 0) > 0 then 0 else 1 end asc,
    coalesce(array_length(s.tags, 1), 0) desc,
    length(coalesce(s.description, '')) desc,
    s.fetched_at asc,
    s.video_id asc
  limit 1;
$$;

-- 2. Upgraded Deduplication & Tag Union-Merge RPC
create or replace function public.dedupe_and_merge_catalog()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_merged_songs integer := 0;
  v_merged_cross_id_songs integer := 0;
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
    for v_dup in
      select video_id, tags, is_remix, version, duration_sec, description, mood, search_tags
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
          mood = coalesce(nullif(btrim(canon.mood), ''), v_dup.mood),
          search_tags = case
            when length(coalesce(v_dup.search_tags, '')) > length(coalesce(canon.search_tags, ''))
              then v_dup.search_tags
            else canon.search_tags
          end,
          description = case
            when length(coalesce(v_dup.description, '')) > length(coalesce(canon.description, ''))
              then v_dup.description
            else canon.description
          end
        where canon.video_id = v_row.canon_id;

        select coalesce(array_length(tags, 1), 0) into v_new_tag_count
        from public.songs where video_id = v_row.canon_id;
        v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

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

  -- Step B: Deduplicate DIFFERENT video_ids that represent the SAME song
  --         (same normalized artist + normalized title + version).
  --         Merges tags & metadata into one canonical song, re-points ALL
  --         `playlist_items` across playlists safely (`ON CONFLICT DO NOTHING`),
  --         and removes the duplicate song row.
  for v_row in
    with keyed as (
      select
        s.video_id,
        public.normalize_song_identity(s.title, s.artist_name, s.version) as song_key,
        case when s.status = 'active' then 0 else 1 end as status_rank,
        case when coalesce(s.duration_sec, 0) > 0 then 0 else 1 end as dur_rank,
        coalesce(array_length(s.tags, 1), 0) as tag_cnt,
        length(coalesce(s.description, '')) as desc_len,
        s.fetched_at
      from public.songs s
    ),
    grouped as (
      select
        song_key,
        (array_agg(
          video_id
          order by status_rank asc, dur_rank asc, tag_cnt desc, desc_len desc, fetched_at asc, video_id asc
        ))[1] as canon_id,
        array_agg(
          video_id
          order by status_rank asc, dur_rank asc, tag_cnt desc, desc_len desc, fetched_at asc, video_id asc
        ) as all_ids
      from keyed
      where song_key is not null
      group by song_key
      having count(*) > 1
    )
    select canon_id, all_ids
    from grouped
  loop
    for v_dup in
      select video_id, tags, is_remix, version, duration_sec, description, mood, search_tags
      from public.songs
      where video_id = any(v_row.all_ids)
        and video_id <> v_row.canon_id
    loop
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
        duration_sec = coalesce(nullif(canon.duration_sec, 0), v_dup.duration_sec),
        mood = coalesce(nullif(btrim(canon.mood), ''), v_dup.mood),
        search_tags = coalesce((
          select string_agg(distinct token, ' ' order by token)
          from unnest(
            string_to_array(lower(btrim(coalesce(canon.search_tags, '') || ' ' || coalesce(v_dup.search_tags, ''))), ' ')
          ) as token
          where btrim(token) <> ''
        ), nullif(btrim(canon.search_tags), '')),
        description = case
          when length(coalesce(v_dup.description, '')) > length(coalesce(canon.description, ''))
            then v_dup.description
          else canon.description
        end
      where canon.video_id = v_row.canon_id;

      select coalesce(array_length(tags, 1), 0) into v_new_tag_count
      from public.songs where video_id = v_row.canon_id;
      v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

      -- Re-point every playlist link from dup video_id -> canon video_id.
      -- If a playlist already contains canon_id, ON CONFLICT keeps a single row.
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
      v_merged_cross_id_songs := v_merged_cross_id_songs + 1;
    end loop;
  end loop;

  -- Step C: Normalize & deduplicate tag arrays inside every canonical song row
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

  -- Step D: Deduplicate playlists sharing normalized canonical/source title AND identical canonical video_id set
  --         (runs AFTER Step B so playlists that previously pointed to different video_ids of the same songs
  --          now share the exact same canonical video_id set and cleanly collapse into one!)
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

      insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
      select v_row.canon_id, pi.song_video_id, pi.position, pi.added_at
      from public.playlist_items pi
      where pi.playlist_id = v_dup.id
      on conflict (playlist_id, song_video_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_items := v_migrated_items + v_moved;

      insert into public.user_playlists (user_id, playlist_id, custom_name, created_at, updated_at)
      select up.user_id, v_row.canon_id, up.custom_name, up.created_at, now()
      from public.user_playlists up
      where up.playlist_id = v_dup.id
      on conflict (user_id, playlist_id) do nothing;
      get diagnostics v_moved = row_count;
      v_migrated_aliases := v_migrated_aliases + v_moved;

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
      else format(
        'Merged %s duplicate song row(s) (%s cross-video_id), unioned %s tag(s), removed %s duplicate playlist(s)',
        v_merged_songs, v_merged_cross_id_songs, v_unioned_tags, v_removed_playlists
      )
    end
  );

  return jsonb_build_object(
    'merged_songs', v_merged_songs,
    'merged_cross_id_songs', v_merged_cross_id_songs,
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

-- 3. Lock down execution strictly to server/service_role
revoke execute on function public.find_canonical_song_video_id(text, text, text) from public, anon, authenticated;
revoke execute on function public.dedupe_and_merge_catalog() from public, anon, authenticated;
