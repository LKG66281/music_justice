-- ============================================================================
-- Migration: 005_ai_tagging_fuzzy_search_and_playlist_merge.sql
-- Purpose:
--   1. AI-Verified Tagging Schema:
--      - `public.playlists`: add `mood`, `artist`, `remix_type` ('normal' | 'remix' | 'semi'),
--        and `description`.
--      - `public.songs`: add `song_name`, `track_type` ('normal' | 'remix'), and `ai_verified`.
--      - Keep ALL playlist <-> video relationships strictly inside `public.playlist_items`.
--   2. Fuzzy, YouTube-style Search RPC:
--      - `public.search_songs_fuzzy(p_query, p_limit, p_offset)` using `pg_trgm`
--        `similarity` / `word_similarity` + substring matching across `title`, `song_name`,
--        `artist_name`, `search_tags`, `tags`, and `mood`.
--   3. Near-Duplicate Playlist Merging in `public.dedupe_and_merge_catalog()`:
--      - Merges playlists whose canonical `song_video_id` sets overlap strongly
--        (Jaccard >= 0.78 OR containment >= 0.85 with at least 2 shared songs)
--        while migrating `playlist_items` and `user_playlists` safely.
--      - Preserves and merges `mood`, `artist`, `remix_type`, `song_name`,
--        `track_type`, and `ai_verified`.
-- Security:
--   - `anon` and `authenticated` remain strictly SELECT-only on catalog tables.
--   - All writes and maintenance RPCs remain locked to `service_role`.
-- Safe to re-run (idempotent).
-- ============================================================================

create extension if not exists pg_trgm;

-- 1. Playlist AI tagging columns
alter table public.playlists
  add column if not exists mood text,
  add column if not exists artist text,
  add column if not exists remix_type text not null default 'normal',
  add column if not exists description text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.playlists'::regclass
      and conname = 'playlists_remix_type_check'
  ) then
    alter table public.playlists
      add constraint playlists_remix_type_check
      check (remix_type in ('normal', 'remix', 'semi'));
  end if;
end $$;

create index if not exists idx_playlists_mood_trgm
  on public.playlists using gin (lower(coalesce(mood, '')) gin_trgm_ops);
create index if not exists idx_playlists_artist_trgm
  on public.playlists using gin (lower(coalesce(artist, '')) gin_trgm_ops);
create index if not exists idx_playlists_name_trgm
  on public.playlists using gin (lower(name) gin_trgm_ops);
create index if not exists idx_playlists_remix_type
  on public.playlists (remix_type);

-- 2. Song / video AI tagging columns
alter table public.songs
  add column if not exists song_name text,
  add column if not exists track_type text not null default 'normal',
  add column if not exists ai_verified boolean not null default false;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.songs'::regclass
      and conname = 'songs_track_type_check'
  ) then
    alter table public.songs
      add constraint songs_track_type_check
      check (track_type in ('normal', 'remix'));
  end if;
end $$;

-- Backfill song_name and track_type from existing rows safely
update public.songs
set song_name = btrim(regexp_replace(
  regexp_replace(title, '\s*\[[^\]]*\]\s*', ' ', 'g'),
  '\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|full song|full video|video song)\)\s*',
  ' ',
  'gi'
))
where song_name is null or btrim(song_name) = '';

update public.songs
set track_type = case when is_remix or version = 'remix' then 'remix' else 'normal' end
where track_type not in ('normal', 'remix')
   or (track_type = 'normal' and (is_remix or version = 'remix'));

create index if not exists idx_songs_song_name_trgm
  on public.songs using gin (lower(coalesce(song_name, '')) gin_trgm_ops);
create index if not exists idx_songs_track_type
  on public.songs (track_type);
create index if not exists idx_songs_ai_verified
  on public.songs (ai_verified);

-- 3. YouTube-style Fuzzy Search RPC (pg_trgm similarity + word_similarity + ilike)
create or replace function public.search_songs_fuzzy(
  p_query text,
  p_limit integer default 24,
  p_offset integer default 0
)
returns table (
  video_id text,
  title text,
  song_name text,
  artist_name text,
  mood text,
  search_tags text,
  tags text[],
  is_remix boolean,
  track_type text,
  version text,
  duration_sec integer,
  description text,
  ai_verified boolean,
  status text,
  fetched_at timestamptz,
  relevance_score real
)
language sql
stable
security definer
set search_path = public
as $$
  with q as (
    select
      lower(btrim(coalesce(p_query, ''))) as raw_q,
      public.normalize_song_identity_part(p_query) as norm_q
  )
  select
    s.video_id,
    s.title,
    s.song_name,
    s.artist_name,
    s.mood,
    s.search_tags,
    s.tags,
    s.is_remix,
    s.track_type,
    s.version,
    s.duration_sec,
    s.description,
    s.ai_verified,
    s.status,
    s.fetched_at,
    greatest(
      case when lower(coalesce(s.song_name, s.title)) = q.raw_q then 1.0::real else 0.0::real end,
      similarity(lower(coalesce(s.song_name, '')), q.norm_q),
      similarity(lower(s.title), q.norm_q),
      word_similarity(q.norm_q, lower(coalesce(s.song_name, '') || ' ' || s.title)),
      word_similarity(q.norm_q, lower(s.artist_name)),
      word_similarity(q.norm_q, lower(coalesce(s.search_tags, ''))),
      case when lower(s.title) like '%' || q.raw_q || '%' then 0.85::real else 0.0::real end,
      case when lower(coalesce(s.song_name, '')) like '%' || q.raw_q || '%' then 0.90::real else 0.0::real end,
      case when lower(s.artist_name) like '%' || q.raw_q || '%' then 0.70::real else 0.0::real end,
      case when lower(coalesce(s.search_tags, '')) like '%' || q.raw_q || '%' then 0.65::real else 0.0::real end
    ) as relevance_score
  from public.songs s, q
  where s.status = 'active'
    and length(q.norm_q) > 0
    and (
      lower(s.title) like '%' || q.raw_q || '%'
      or lower(coalesce(s.song_name, '')) like '%' || q.raw_q || '%'
      or lower(s.artist_name) like '%' || q.raw_q || '%'
      or lower(coalesce(s.search_tags, '')) like '%' || q.raw_q || '%'
      or similarity(lower(coalesce(s.song_name, '')), q.norm_q) >= 0.22
      or similarity(lower(s.title), q.norm_q) >= 0.22
      or word_similarity(q.norm_q, lower(coalesce(s.song_name, '') || ' ' || s.title)) >= 0.32
      or word_similarity(q.norm_q, lower(s.artist_name)) >= 0.38
      or word_similarity(q.norm_q, lower(coalesce(s.search_tags, ''))) >= 0.38
    )
  order by relevance_score desc, s.ai_verified desc, s.fetched_at desc
  limit greatest(1, least(50, coalesce(p_limit, 24)))
  offset greatest(0, coalesce(p_offset, 0));
$$;

revoke execute on function public.search_songs_fuzzy(text, integer, integer) from public, anon, authenticated;

-- 4. Upgrade dedupe_and_merge_catalog() to merge near-duplicate playlists
--    (Jaccard >= 0.78 OR containment >= 0.85 with >= 2 shared songs)
--    and preserve AI-verified tagging metadata.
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
  v_pair record;
  v_merged_tags text[];
  v_old_tag_count integer;
  v_new_tag_count integer;
  v_total_songs integer := 0;
  v_total_playlists integer := 0;
  v_total_items integer := 0;
  v_moved integer := 0;
  v_keep_id uuid;
  v_drop_id uuid;
  v_has_normal boolean;
  v_has_remix boolean;
begin
  -- Step A: Deduplicate songs representing the same canonical identity across different video_ids
  for v_row in
    with keyed as (
      select
        s.video_id,
        coalesce(s.canonical_key, public.normalize_song_identity(s.title, s.artist_name, s.version)) as song_key,
        case when s.status = 'active' then 0 else 1 end as status_rank,
        case when s.ai_verified then 0 else 1 end as ai_rank,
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
          order by status_rank asc, ai_rank asc, dur_rank asc, tag_cnt desc, desc_len desc, fetched_at asc, video_id asc
        ))[1] as canon_id,
        array_agg(
          video_id
          order by status_rank asc, ai_rank asc, dur_rank asc, tag_cnt desc, desc_len desc, fetched_at asc, video_id asc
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
      select video_id, tags, is_remix, track_type, song_name, ai_verified, version, duration_sec, description, mood, search_tags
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
        song_name = coalesce(nullif(btrim(canon.song_name), ''), v_dup.song_name),
        track_type = case when canon.track_type = 'remix' or v_dup.track_type = 'remix' then 'remix' else 'normal' end,
        ai_verified = canon.ai_verified or coalesce(v_dup.ai_verified, false),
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

  -- Step C: Merge near-duplicate playlists (same or nearly identical video_id sets)
  --         Jaccard >= 0.78 OR containment >= 0.85 with at least 2 shared songs
  for v_pair in
    with pl_counts as (
      select
        p.id,
        p.youtube_playlist_id,
        p.created_at,
        count(pi.song_video_id)::integer as track_cnt
      from public.playlists p
      join public.playlist_items pi on pi.playlist_id = p.id
      group by p.id, p.youtube_playlist_id, p.created_at
      having count(pi.song_video_id) > 0
    ),
    pl_overlaps as (
      select
        a.id as id_a,
        b.id as id_b,
        a.track_cnt as cnt_a,
        b.track_cnt as cnt_b,
        case when a.youtube_playlist_id is not null then 0 else 1 end as pref_a,
        case when b.youtube_playlist_id is not null then 0 else 1 end as pref_b,
        a.created_at as created_a,
        b.created_at as created_b,
        count(*)::integer as shared_cnt
      from pl_counts a
      join pl_counts b on a.id < b.id
      join public.playlist_items pia on pia.playlist_id = a.id
      join public.playlist_items pib on pib.playlist_id = b.id and pib.song_video_id = pia.song_video_id
      group by a.id, b.id, a.track_cnt, b.track_cnt, a.youtube_playlist_id, b.youtube_playlist_id, a.created_at, b.created_at
    )
    select id_a, id_b, cnt_a, cnt_b, pref_a, pref_b, created_a, created_b, shared_cnt
    from pl_overlaps
    where (
      (cnt_a = 1 and cnt_b = 1 and shared_cnt = 1)
      or (
        shared_cnt >= 2
        and (
          (shared_cnt::numeric / nullif(cnt_a + cnt_b - shared_cnt, 0)) >= 0.78
          or (shared_cnt::numeric / nullif(least(cnt_a, cnt_b), 0)) >= 0.85
        )
      )
    )
    order by shared_cnt desc
  loop
    -- Skip if either playlist was already removed in an earlier iteration
    if not exists (select 1 from public.playlists where id = v_pair.id_a)
       or not exists (select 1 from public.playlists where id = v_pair.id_b) then
      continue;
    end if;

    -- Keep larger / YouTube-linked / older playlist
    if (v_pair.cnt_a > v_pair.cnt_b)
       or (v_pair.cnt_a = v_pair.cnt_b and v_pair.pref_a < v_pair.pref_b)
       or (v_pair.cnt_a = v_pair.cnt_b and v_pair.pref_a = v_pair.pref_b and v_pair.created_a <= v_pair.created_b) then
      v_keep_id := v_pair.id_a;
      v_drop_id := v_pair.id_b;
    else
      v_keep_id := v_pair.id_b;
      v_drop_id := v_pair.id_a;
    end if;

    select coalesce(array_length(tags, 1), 0) into v_old_tag_count
    from public.playlists where id = v_keep_id;

    update public.playlists canon
    set
      tags = coalesce((
        select array_agg(distinct lower(btrim(t)) order by lower(btrim(t)))
        from unnest(
          coalesce(canon.tags, '{}'::text[]) ||
          coalesce((select d.tags from public.playlists d where d.id = v_drop_id), '{}'::text[])
        ) as t
        where btrim(t) <> ''
      ), '{}'::text[]),
      mood = coalesce(nullif(btrim(canon.mood), ''), (select d.mood from public.playlists d where d.id = v_drop_id)),
      artist = coalesce(nullif(btrim(canon.artist), ''), (select d.artist from public.playlists d where d.id = v_drop_id)),
      description = case
        when length(coalesce((select d.description from public.playlists d where d.id = v_drop_id), '')) > length(coalesce(canon.description, ''))
          then (select d.description from public.playlists d where d.id = v_drop_id)
        else canon.description
      end
    where canon.id = v_keep_id;

    select coalesce(array_length(tags, 1), 0) into v_new_tag_count
    from public.playlists where id = v_keep_id;
    v_unioned_tags := v_unioned_tags + greatest(0, v_new_tag_count - v_old_tag_count);

    insert into public.playlist_items (playlist_id, song_video_id, position, added_at)
    select
      v_keep_id,
      pi.song_video_id,
      coalesce((select max(x.position) from public.playlist_items x where x.playlist_id = v_keep_id), 0)
        + row_number() over (order by pi.position asc, pi.added_at asc),
      pi.added_at
    from public.playlist_items pi
    where pi.playlist_id = v_drop_id
    on conflict (playlist_id, song_video_id) do nothing;
    get diagnostics v_moved = row_count;
    v_migrated_items := v_migrated_items + v_moved;

    -- Recompute remix_type from inner verified track types
    select
      bool_or(s.track_type = 'normal'),
      bool_or(s.track_type = 'remix')
      into v_has_normal, v_has_remix
    from public.playlist_items pi
    join public.songs s on s.video_id = pi.song_video_id
    where pi.playlist_id = v_keep_id;

    update public.playlists
    set remix_type = case
      when coalesce(v_has_normal, false) and coalesce(v_has_remix, false) then 'semi'
      when coalesce(v_has_remix, false) then 'remix'
      else 'normal'
    end
    where id = v_keep_id;

    insert into public.user_playlists (user_id, playlist_id, custom_name, created_at, updated_at)
    select up.user_id, v_keep_id, up.custom_name, up.created_at, now()
    from public.user_playlists up
    where up.playlist_id = v_drop_id
    on conflict (user_id, playlist_id) do nothing;
    get diagnostics v_moved = row_count;
    v_migrated_aliases := v_migrated_aliases + v_moved;

    delete from public.playlists where id = v_drop_id;
    v_removed_playlists := v_removed_playlists + 1;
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
        'Merged %s duplicate song row(s) (%s cross-video_id), unioned %s tag(s), merged %s near-duplicate playlist(s)',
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

revoke execute on function public.dedupe_and_merge_catalog() from public, anon, authenticated;
notify pgrst, 'reload schema';
