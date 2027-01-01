/**
 * Relational Playlist Service (Supabase-First, Quota-Strict)
 *
 * Manages `public.playlists`, `public.playlist_items`, and canonical `public.songs(video_id)`:
 * - All reads cost 0 YouTube quota.
 * - `playlistItems.list` runs ONLY on first import, stale `last_synced_at`, or explicit sync.
 * - `videos.list` runs in batches of 50 ONLY for `video_id`s missing from `public.songs`.
 * - AI auto-tagging (`generateSongTagsWithAI`) runs ONLY on newly inserted `video_id` rows.
 * - Existing custom playlist `name` is never overwritten on re-sync.
 *
 * Security / RLS assumptions:
 * - Writes use `SUPABASE_SECRET_KEY` server-side only (never sent to browsers).
 * - Public browser clients only have SELECT access to playlists and active songs.
 */
import {
  cleanCanonicalSongTitle,
  extractCanonicalYouTubeVideoId,
  generateSongTagsWithAI,
  normalizeTagValue,
  parseSongQueryHints,
  VIDEO_ID_RE,
} from './songTagging.ts';
import { cleanArtistName, cleanTrackTitle, decodeHtmlEntities, parseIsoDuration } from './youtubeMusicCache.ts';
import {
  canConsumeYouTubeQuota,
  getQuotaLimits,
  recordYouTubeQuotaUsage,
} from './youtubeQuota.ts';
import type { Track } from '../../src/types/music.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YT_PLAYLIST_ID_RE = /^[a-zA-Z0-9_-]{10,80}$/;
const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';
const SUPABASE_TIMEOUT_MS = 12000;
const MAX_PLAYLIST_PAGES = 4; // Up to 200 items per sync to keep quota predictable
const ACCENT_PALETTE = ['#e85d3f', '#b85c4e', '#c97b4a', '#7e8694', '#687e75'];

export type PlaylistSourceType = 'youtube' | 'manual' | 'ai';
export type PlaylistSyncMode = 'mirror' | 'append_only';

export interface CatalogPlaylistRow {
  id: string;
  name: string;
  source_title: string | null;
  youtube_playlist_id: string | null;
  source_type: PlaylistSourceType;
  sync_mode: PlaylistSyncMode;
  tags: string[];
  last_synced_at: string | null;
  created_at: string;
}

export interface CatalogPlaylistSummary extends CatalogPlaylistRow {
  track_count: number;
  /** Per-user display alias from `public.user_playlists.custom_name` (never mutates global `name`). */
  custom_name?: string | null;
}

export interface CatalogPlaylistWithTracks extends CatalogPlaylistSummary {
  tracks: Array<Track & { position: number; added_at?: string }>;
}

export interface CatalogDedupeSummary {
  merged_songs: number;
  unioned_tags: number;
  removed_playlists: number;
  migrated_items: number;
  migrated_aliases: number;
  total_songs: number;
  total_playlists: number;
  total_playlist_items: number;
  ran_at: string;
  usedFallback?: boolean;
  notice?: string;
}

export interface CatalogAdminAnalytics {
  rpcAvailable: boolean;
  measuredAt: string;
  dbSizeBytes: number;
  dbLimitBytes: number;
  tableSizes: {
    songs: number;
    playlists: number;
    playlist_items: number;
    user_playlists: number;
    youtube_quota_logs: number;
  };
  counts: {
    songs: number;
    playlists: number;
    playlist_items: number;
    user_playlists: number;
  };
  bySource: Record<string, number>;
  topTags: Array<{ tag: string; count: number }>;
  growthDaily: Array<{ date: string; songs: number; playlists: number; items: number }>;
  quotaDaily: Array<{ day_utc: string; bucket: string; units: number }>;
  maintenance: {
    runs: number;
    totalMergedSongs: number;
    totalUnionedTags: number;
    totalRemovedPlaylists: number;
    lastRun: {
      ran_at: string;
      merged_songs: number;
      unioned_tags: number;
      removed_playlists: number;
      migrated_items: number;
      migrated_aliases: number;
    } | null;
  };
}

export interface NormalizedYouTubePlaylistPayload {
  youtube_playlist_id: string;
  name: string;
  source_title: string;
  tags: string[];
  videos: Array<{
    video_id: string;
    title: string;
    artist: string;
    position: number;
    duration_sec?: number;
    description?: string;
  }>;
}

export interface RankedPlaylistMatch {
  playlist: CatalogPlaylistSummary;
  score: number;
  reasons: string[];
}

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function getSupabaseCreds(requireSecret: boolean): { url: string; key: string } {
  const rawUrl = process.env.SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() ?? '';
  const pubKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  const key = requireSecret ? secretKey : secretKey || pubKey;
  if (!rawUrl || !key) {
    throw Object.assign(
      new Error(
        requireSecret
          ? 'SUPABASE_URL and SUPABASE_SECRET_KEY are required on the server for playlist writes.'
          : 'SUPABASE_URL and a Supabase API key are not configured on the server.'
      ),
      { statusCode: 503, code: 'SUPABASE_NOT_CONFIGURED' }
    );
  }
  let origin: string;
  try {
    const parsed = new URL(rawUrl);
    const isLocal = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocal) {
      throw new Error('Invalid Supabase protocol');
    }
    origin = parsed.origin;
  } catch {
    throw Object.assign(new Error('SUPABASE_URL is invalid.'), { statusCode: 500, code: 'INVALID_CONFIG' });
  }
  return { url: origin, key };
}

function buildSupabaseHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    Accept: 'application/json',
    ...extra,
  };
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function supabaseFetchJson<T>(
  pathWithQuery: string,
  options: { method?: string; body?: unknown; requireSecret?: boolean; prefer?: string } = {}
): Promise<T> {
  const { url, key } = getSupabaseCreds(Boolean(options.requireSecret));
  const method = options.method ?? 'GET';
  const headers = buildSupabaseHeaders(key, {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.prefer ? { Prefer: options.prefer } : {}),
  });

  const maxAttempts = method === 'GET' ? 2 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SUPABASE_TIMEOUT_MS);
    try {
      const res = await fetch(`${url}${pathWithQuery}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw Object.assign(new Error(`Supabase request failed (${res.status}): ${errText.slice(0, 220)}`), {
          statusCode: res.status >= 400 && res.status < 500 ? res.status : 502,
        });
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
    } catch (err) {
      const isTransient =
        err instanceof Error &&
        (err.name === 'AbortError' ||
          err.name === 'TimeoutError' ||
          err.message.toLowerCase().includes('aborted') ||
          err.message.toLowerCase().includes('fetch failed'));
      if (attempt === 0 && maxAttempts > 1 && isTransient) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  return undefined as T;
}

export function isValidUuid(id: string): boolean {
  return UUID_RE.test(id.trim());
}

export function normalizePlaylistTags(rawTags?: string[] | string): string[] {
  const list = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string'
    ? rawTags.split(/[,|]+/)
    : [];
  const out: string[] = [];
  for (const raw of list) {
    const clean = normalizeTagValue(String(raw), 40);
    if (clean && clean.length >= 2 && !out.includes(clean)) {
      out.push(clean);
    }
    if (out.length >= 16) break;
  }
  return out;
}

export function extractYouTubePlaylistId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (YT_PLAYLIST_ID_RE.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isYouTube =
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be';
    if (!isYouTube) return null;
    const listParam = parsed.searchParams.get('list')?.trim() ?? '';
    return YT_PLAYLIST_ID_RE.test(listParam) ? listParam : null;
  } catch {
    return null;
  }
}

function deriveTagsFromTitle(title: string, extra?: string[]): string[] {
  const keywords = [
    'phonk',
    'funk',
    'workout',
    'gym',
    'romantic',
    'love',
    'lofi',
    'lo-fi',
    'chill',
    'sad',
    'hip hop',
    'rap',
    'pop',
    'rock',
    'bollywood',
    'hindi',
    'english',
    'remix',
    'slowed',
    'super slowed',
    'fast',
    'ambient',
    'relaxing',
    'focus',
    'study',
    'party',
    'bhakti',
    'instrumental',
    'acoustic',
    'modern',
    'retro',
  ];
  const lower = title.toLowerCase();
  const inferred: string[] = [];
  for (const kw of keywords) {
    if (lower.includes(kw)) {
      inferred.push(kw === 'lo-fi' ? 'lofi' : kw);
    }
  }
  const cleanTitle = cleanCanonicalSongTitle(title);
  return normalizePlaylistTags([...(extra ?? []), ...inferred, ...(cleanTitle ? [cleanTitle] : [])]);
}

function rowToTrack(row: Record<string, unknown>, position = 1, added_at?: string): (Track & { position: number; added_at?: string }) | null {
  const vid = extractCanonicalYouTubeVideoId(String(row.video_id ?? ''));
  if (!vid) return null;
  const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : 'Untitled Track';
  const artist = typeof row.artist_name === 'string' && row.artist_name.trim() ? row.artist_name.trim() : 'YouTube Music';
  const tags = Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === 'string') : [];
  const durationSec =
    typeof row.duration_sec === 'number' && Number.isFinite(row.duration_sec) && row.duration_sec > 0
      ? Math.round(row.duration_sec)
      : 0;
  return {
    id: `youtube_${vid}`,
    providerId: 'youtube',
    providerTrackId: vid,
    title,
    artist,
    album: 'YouTube Music',
    artworkUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
    durationSec,
    genre: 'Music',
    mood: typeof row.mood === 'string' && row.mood.trim() ? row.mood.trim() : undefined,
    ...(tags.length > 0 ? { tags } : {}),
    ...(typeof row.is_remix === 'boolean' ? { isRemix: row.is_remix } : {}),
    ...(typeof row.version === 'string' && row.version.trim() ? { version: row.version.trim() } : {}),
    ...(typeof row.description === 'string' && row.description.trim() ? { description: row.description.trim().slice(0, 300) } : {}),
    availability: 'embed_only',
    streamUrl: `https://www.youtube.com/embed/${vid}`,
    licenseInfo: 'Official embedded YouTube Music player',
    attribution: 'Music via YouTube',
    accentColor: pickAccent(vid),
    isDemoSynth: false,
    position,
    ...(added_at ? { added_at } : {}),
  };
}

async function fetchYouTubeJson<T>(endpoint: string, params: URLSearchParams): Promise<T> {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(new Error('YOUTUBE_API_KEY is not configured on the server.'), {
      statusCode: 503,
      code: 'YOUTUBE_NOT_CONFIGURED',
    });
  }
  params.set('key', apiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(`${YT_API_BASE}${endpoint}?${params.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      let message = `YouTube API returned HTTP ${res.status}.`;
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body?.error?.message) message = body.error.message;
      } catch {
        // Keep status message
      }
      throw Object.assign(new Error(message), { statusCode: 502, code: 'YOUTUBE_API_ERROR' });
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function getExistingSongVideoIds(videoIds: string[]): Promise<Set<string>> {
  const existing = new Set<string>();
  const valid = Array.from(new Set(videoIds.filter((id) => VIDEO_ID_RE.test(id))));
  for (let i = 0; i < valid.length; i += 80) {
    const batch = valid.slice(i, i + 80);
    const params = new URLSearchParams({
      select: 'video_id',
      video_id: `in.(${batch.join(',')})`,
    });
    const rows = await supabaseFetchJson<Array<{ video_id: string }>>(`/rest/v1/songs?${params.toString()}`).catch(
      () => [] as Array<{ video_id: string }>
    );
    for (const r of rows ?? []) {
      if (VIDEO_ID_RE.test(r.video_id)) existing.add(r.video_id);
    }
  }
  return existing;
}

/**
 * Unwraps a YouTube playlist into normalized JSON using strict quota budgeting:
 * - `playlists.list` (1 unit) for `source_title`
 * - `playlistItems.list` paginated (`maxResults=50`, 1 unit/page)
 * - `videos.list` batched (up to 50 IDs, 1 unit/batch) ONLY for video IDs missing from Supabase
 */
export async function unwrapYouTubePlaylist(
  rawPlaylistId: string,
  options: { customName?: string; extraTags?: string[] } = {}
): Promise<{
  payload: NormalizedYouTubePlaylistPayload;
  existingIds: Set<string>;
  quotaUnitsUsed: number;
}> {
  const playlistId = extractYouTubePlaylistId(rawPlaylistId);
  if (!playlistId) {
    throw Object.assign(new Error('Invalid YouTube playlist ID or URL.'), {
      statusCode: 400,
      code: 'INVALID_PLAYLIST_ID',
    });
  }

  let quotaUnitsUsed = 0;
  let sourceTitle = options.customName?.trim() || `YouTube Playlist ${playlistId.slice(0, 8)}`;

  // 1) Fetch playlist title (1 unit)
  const titleQuota = await canConsumeYouTubeQuota('playlists.list', 1);
  if (titleQuota.allowed) {
    try {
      const plRes = await fetchYouTubeJson<{
        items?: Array<{ snippet?: { title?: string } }>;
      }>('/playlists', new URLSearchParams({ part: 'snippet', id: playlistId }));
      await recordYouTubeQuotaUsage('playlists.list', 1);
      quotaUnitsUsed += 1;
      const ytTitle = plRes.items?.[0]?.snippet?.title?.trim();
      if (ytTitle) sourceTitle = decodeHtmlEntities(ytTitle).slice(0, 200);
    } catch {
      // Non-fatal; fallback to provided/default title
    }
  }

  // 2) Paginate playlistItems.list (1 unit per page of up to 50 items)
  interface RawItem {
    video_id: string;
    title: string;
    artist: string;
    position: number;
    description?: string;
  }
  const rawItems: RawItem[] = [];
  const seenVideoIds = new Set<string>();
  let pageToken = '';

  for (let page = 0; page < MAX_PLAYLIST_PAGES; page += 1) {
    const pageQuota = await canConsumeYouTubeQuota('playlistItems.list', 1);
    if (!pageQuota.allowed) {
      throw Object.assign(new Error(`YouTube quota cap reached: ${pageQuota.reason}`), {
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
      });
    }

    const params = new URLSearchParams({
      part: 'snippet,status',
      playlistId,
      maxResults: '50',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const data = await fetchYouTubeJson<{
      nextPageToken?: string;
      items?: Array<{
        snippet?: {
          title?: string;
          description?: string;
          position?: number;
          videoOwnerChannelTitle?: string;
          channelTitle?: string;
          resourceId?: { videoId?: string };
        };
        status?: { privacyStatus?: string };
      }>;
    }>('/playlistItems', params);

    await recordYouTubeQuotaUsage('playlistItems.list', 1);
    quotaUnitsUsed += 1;

    for (const item of data.items ?? []) {
      const privacy = item.status?.privacyStatus;
      if (privacy === 'private') continue;
      const rawTitle = item.snippet?.title?.trim() ?? '';
      if (!rawTitle || rawTitle === 'Private video' || rawTitle === 'Deleted video') continue;

      const vid = extractCanonicalYouTubeVideoId(item.snippet?.resourceId?.videoId ?? '');
      if (!vid || seenVideoIds.has(vid)) continue;
      seenVideoIds.add(vid);

      const channel = item.snippet?.videoOwnerChannelTitle || item.snippet?.channelTitle || 'YouTube Music';
      const desc = typeof item.snippet?.description === 'string'
        ? decodeHtmlEntities(item.snippet.description).replace(/\s+/g, ' ').trim().slice(0, 400)
        : undefined;

      rawItems.push({
        video_id: vid,
        title: cleanTrackTitle(rawTitle).slice(0, 300),
        artist: cleanArtistName(channel).slice(0, 200),
        position: rawItems.length + 1,
        ...(desc ? { description: desc } : {}),
      });
    }

    pageToken = data.nextPageToken ?? '';
    if (!pageToken) break;
  }

  // 3) Check Supabase for already-stored video_ids (0 YT quota)
  const existingIds = await getExistingSongVideoIds(rawItems.map((i) => i.video_id));
  const missingIds = rawItems.map((i) => i.video_id).filter((id) => !existingIds.has(id));

  // 4) Batch videos.list ONLY for missing metadata (up to 50 IDs per 1 unit)
  const detailMap = new Map<string, { duration_sec?: number; description?: string; title?: string; artist?: string }>();
  for (let i = 0; i < missingIds.length; i += 50) {
    const batch = missingIds.slice(i, i + 50);
    const detQuota = await canConsumeYouTubeQuota('videos.list', 1);
    if (!detQuota.allowed) break;
    try {
      const det = await fetchYouTubeJson<{
        items?: Array<{
          id?: string;
          contentDetails?: { duration?: string };
          status?: { embeddable?: boolean; privacyStatus?: string };
          snippet?: { title?: string; channelTitle?: string; description?: string };
        }>;
      }>(
        '/videos',
        new URLSearchParams({
          part: 'snippet,contentDetails,status',
          id: batch.join(','),
        })
      );
      await recordYouTubeQuotaUsage('videos.list', 1);
      quotaUnitsUsed += 1;

      for (const v of det.items ?? []) {
        if (!v.id || !VIDEO_ID_RE.test(v.id)) continue;
        if (v.status?.privacyStatus === 'private' || v.status?.embeddable === false) {
          detailMap.set(v.id, { duration_sec: -1 }); // mark unavailable
          continue;
        }
        detailMap.set(v.id, {
          duration_sec: parseIsoDuration(v.contentDetails?.duration) || undefined,
          description: v.snippet?.description
            ? decodeHtmlEntities(v.snippet.description).replace(/\s+/g, ' ').trim().slice(0, 400)
            : undefined,
          title: v.snippet?.title ? cleanTrackTitle(v.snippet.title).slice(0, 300) : undefined,
          artist: v.snippet?.channelTitle ? cleanArtistName(v.snippet.channelTitle).slice(0, 200) : undefined,
        });
      }
    } catch {
      // Keep playlistItem metadata if detail batch fails transiently
    }
  }

  const videos: NormalizedYouTubePlaylistPayload['videos'] = [];
  for (const item of rawItems) {
    const det = detailMap.get(item.video_id);
    if (det?.duration_sec === -1) continue; // filtered out unavailable/non-embeddable video
    videos.push({
      video_id: item.video_id,
      title: det?.title || item.title,
      artist: det?.artist || item.artist,
      position: videos.length + 1,
      ...(det?.duration_sec ? { duration_sec: det.duration_sec } : {}),
      ...(det?.description || item.description ? { description: det?.description || item.description } : {}),
    });
  }

  const name = options.customName?.trim().slice(0, 120) || sourceTitle.slice(0, 120);
  const tags = deriveTagsFromTitle(`${name} ${sourceTitle}`, options.extraTags);

  return {
    payload: {
      youtube_playlist_id: playlistId,
      name,
      source_title: sourceTitle,
      tags,
      videos,
    },
    existingIds,
    quotaUnitsUsed,
  };
}

async function loadUserAliasesMap(userId?: string | null): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const uid = (userId ?? '').trim();
  if (!uid) return map;
  const rows = await supabaseFetchJson<Array<{ playlist_id: string; custom_name: string }>>(
    `/rest/v1/user_playlists?select=playlist_id,custom_name&user_id=eq.${encodeURIComponent(uid)}`,
    { requireSecret: true }
  ).catch(() => [] as Array<{ playlist_id: string; custom_name: string }>);
  for (const r of rows ?? []) {
    if (r.playlist_id && r.custom_name?.trim()) {
      map.set(r.playlist_id, r.custom_name.trim());
    }
  }
  return map;
}

async function saveUserPlaylistAlias(userId: string, playlistId: string, customName: string): Promise<void> {
  const uid = userId.trim().slice(0, 128);
  const cleanName = customName.trim().slice(0, 120);
  if (!uid || !cleanName || !isValidUuid(playlistId)) return;
  await supabaseFetchJson<unknown>('/rest/v1/user_playlists?on_conflict=user_id,playlist_id', {
    method: 'POST',
    requireSecret: true,
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: [
      {
        user_id: uid,
        playlist_id: playlistId,
        custom_name: cleanName,
        updated_at: new Date().toISOString(),
      },
    ],
  }).catch((err) => {
    // Gracefully skip if migration 002 hasn't created user_playlists yet
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('user_playlists') || msg.includes('PGRST205') || msg.includes('42P01')) {
      return;
    }
    throw err;
  });
}

async function getExistingSongsTagMap(videoIds: string[]): Promise<Map<string, { tags: string[]; is_remix: boolean; version: string }>> {
  const map = new Map<string, { tags: string[]; is_remix: boolean; version: string }>();
  const valid = Array.from(new Set(videoIds.filter((id) => VIDEO_ID_RE.test(id))));
  for (let i = 0; i < valid.length; i += 80) {
    const batch = valid.slice(i, i + 80);
    const params = new URLSearchParams({
      select: 'video_id,tags,is_remix,version',
      video_id: `in.(${batch.join(',')})`,
    });
    const rows = await supabaseFetchJson<
      Array<{ video_id: string; tags?: string[] | null; is_remix?: boolean; version?: string }>
    >(`/rest/v1/songs?${params.toString()}`).catch(() => []);
    for (const r of rows ?? []) {
      if (VIDEO_ID_RE.test(r.video_id)) {
        map.set(r.video_id, {
          tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
          is_remix: Boolean(r.is_remix),
          version: typeof r.version === 'string' && r.version ? r.version : 'normal',
        });
      }
    }
  }
  return map;
}

/**
 * List all catalog playlists with track counts and optional per-user custom alias (0 YouTube quota).
 */
export async function listCatalogPlaylists(userId?: string | null): Promise<CatalogPlaylistSummary[]> {
  const [playlists, itemRows, aliasMap] = await Promise.all([
    supabaseFetchJson<CatalogPlaylistRow[]>(
      '/rest/v1/playlists?select=id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at&order=created_at.desc'
    ),
    supabaseFetchJson<Array<{ playlist_id: string }>>(
      '/rest/v1/playlist_items?select=playlist_id'
    ).catch(() => [] as Array<{ playlist_id: string }>),
    loadUserAliasesMap(userId),
  ]);
  if (!Array.isArray(playlists) || playlists.length === 0) return [];

  const counts = new Map<string, number>();
  for (const row of itemRows ?? []) {
    counts.set(row.playlist_id, (counts.get(row.playlist_id) ?? 0) + 1);
  }

  return playlists.map((p) => {
    const customName = aliasMap.get(p.id) ?? null;
    return {
      ...p,
      tags: Array.isArray(p.tags) ? p.tags : [],
      track_count: counts.get(p.id) ?? 0,
      ...(customName ? { custom_name: customName } : {}),
    };
  });
}

/**
 * Fetch one playlist with ordered tracks joined via `playlist_items` (0 YouTube quota).
 */
export async function getCatalogPlaylistWithTracks(
  playlistId: string,
  userId?: string | null
): Promise<CatalogPlaylistWithTracks | null> {
  if (!isValidUuid(playlistId)) return null;
  const rows = await supabaseFetchJson<CatalogPlaylistRow[]>(
    `/rest/v1/playlists?select=id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at&id=eq.${encodeURIComponent(playlistId)}&limit=1`
  );
  const pl = rows?.[0];
  if (!pl) return null;

  const itemParams = new URLSearchParams({
    select: 'position,added_at,song_video_id,songs(video_id,title,artist_name,mood,tags,is_remix,version,duration_sec,description)',
    playlist_id: `eq.${playlistId}`,
    order: 'position.asc',
  });
  const [items, aliasMap] = await Promise.all([
    supabaseFetchJson<
      Array<{ position: number; added_at?: string; song_video_id: string; songs?: Record<string, unknown> | null }>
    >(`/rest/v1/playlist_items?${itemParams.toString()}`).catch(() => []),
    loadUserAliasesMap(userId),
  ]);

  const tracks: Array<Track & { position: number; added_at?: string }> = [];
  for (const item of items ?? []) {
    if (!item.songs) continue;
    const t = rowToTrack(item.songs, item.position, item.added_at);
    if (t) tracks.push(t);
  }

  const customName = aliasMap.get(pl.id) ?? null;
  return {
    ...pl,
    tags: Array.isArray(pl.tags) ? pl.tags : [],
    track_count: tracks.length,
    ...(customName ? { custom_name: customName } : {}),
    tracks,
  };
}

/**
 * Import or re-sync a YouTube playlist into Supabase.
 * - Returns cached Supabase playlist immediately if fresh & `!forceSync` (0 YT quota).
 * - ALWAYS keeps `playlists.source_title` and `playlists.name` as the canonical YouTube title.
 * - Saves any user-supplied `customName` strictly in `public.user_playlists.custom_name`.
 * - Union-merges tags on existing `songs` rows and runs AI tagging ONLY on newly inserted rows.
 */
export async function importOrSyncYouTubePlaylist(input: {
  youtubePlaylistId: string;
  customName?: string;
  userId?: string | null;
  tags?: string[] | string;
  syncMode?: PlaylistSyncMode;
  forceSync?: boolean;
}): Promise<{
  playlist: CatalogPlaylistWithTracks;
  importedNewSongs: number;
  syncedFromYouTube: boolean;
  quotaUnitsUsed: number;
  normalizedPayload?: NormalizedYouTubePlaylistPayload;
}> {
  const ytId = extractYouTubePlaylistId(input.youtubePlaylistId);
  if (!ytId) {
    throw Object.assign(new Error('Invalid YouTube playlist ID or URL.'), {
      statusCode: 400,
      code: 'INVALID_PLAYLIST_ID',
    });
  }

  const cleanCustomAlias = input.customName?.trim().slice(0, 120) || '';
  const aliasUserId = input.userId?.trim() || 'legacy_migrated';

  // Check existing playlist in Supabase first (0 YT quota)
  const existingRows = await supabaseFetchJson<CatalogPlaylistRow[]>(
    `/rest/v1/playlists?select=id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at&youtube_playlist_id=eq.${encodeURIComponent(ytId)}&limit=1`
  );
  const existing = existingRows?.[0] ?? null;
  const { playlistSyncTtlMs } = getQuotaLimits();

  if (existing && !input.forceSync && existing.last_synced_at) {
    const ageMs = Date.now() - new Date(existing.last_synced_at).getTime();
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < playlistSyncTtlMs) {
      if (cleanCustomAlias && input.userId) {
        await saveUserPlaylistAlias(input.userId, existing.id, cleanCustomAlias);
      }
      const full = await getCatalogPlaylistWithTracks(existing.id, input.userId);
      if (full) {
        return {
          playlist: full,
          importedNewSongs: 0,
          syncedFromYouTube: false,
          quotaUnitsUsed: 0,
        };
      }
    }
  }

  const extraTags = normalizePlaylistTags(input.tags);
  // Note: do NOT pass customName into unwrapYouTubePlaylist so canonical source_title stays pure
  const { payload, existingIds, quotaUnitsUsed } = await unwrapYouTubePlaylist(ytId, {
    extraTags,
  });

  const effectiveSyncMode: PlaylistSyncMode =
    input.syncMode === 'mirror' || input.syncMode === 'append_only'
      ? input.syncMode
      : existing?.sync_mode ?? 'append_only';
  // ALWAYS preserve canonical global YouTube title in `playlists.name` and `playlists.source_title`
  const canonicalTitle = (payload.source_title || existing?.source_title || existing?.name || `YouTube Playlist ${ytId.slice(0, 8)}`).trim().slice(0, 200);
  const mergedTags = normalizePlaylistTags([...(existing?.tags ?? []), ...payload.tags, ...extraTags]);
  const nowIso = new Date().toISOString();

  let savedPlaylist: CatalogPlaylistRow;
  if (existing) {
    const updated = await supabaseFetchJson<CatalogPlaylistRow[]>(
      `/rest/v1/playlists?id=eq.${encodeURIComponent(existing.id)}`,
      {
        method: 'PATCH',
        requireSecret: true,
        prefer: 'return=representation',
        body: {
          name: canonicalTitle,
          source_title: canonicalTitle,
          tags: mergedTags,
          sync_mode: effectiveSyncMode,
          last_synced_at: nowIso,
        },
      }
    );
    savedPlaylist = updated?.[0] ?? {
      ...existing,
      name: canonicalTitle,
      source_title: canonicalTitle,
      tags: mergedTags,
      sync_mode: effectiveSyncMode,
      last_synced_at: nowIso,
    };
  } else {
    try {
      const inserted = await supabaseFetchJson<CatalogPlaylistRow[]>(
        '/rest/v1/playlists',
        {
          method: 'POST',
          requireSecret: true,
          prefer: 'return=representation',
          body: [
            {
              name: canonicalTitle,
              source_title: canonicalTitle,
              youtube_playlist_id: ytId,
              source_type: 'youtube',
              sync_mode: effectiveSyncMode,
              tags: mergedTags,
              last_synced_at: nowIso,
            },
          ],
        }
      );
      if (!inserted?.[0]) {
        throw new Error('Failed to save YouTube playlist record in Supabase.');
      }
      savedPlaylist = inserted[0];
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // If a concurrent request inserted the same youtube_playlist_id, fetch and update it safely.
      if (!msg.includes('23505')) throw err;
      const raceRows = await supabaseFetchJson<CatalogPlaylistRow[]>(
        `/rest/v1/playlists?select=id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at&youtube_playlist_id=eq.${encodeURIComponent(ytId)}&limit=1`
      );
      const raceExisting = raceRows?.[0];
      if (!raceExisting) throw err;
      const updated = await supabaseFetchJson<CatalogPlaylistRow[]>(
        `/rest/v1/playlists?id=eq.${encodeURIComponent(raceExisting.id)}`,
        {
          method: 'PATCH',
          requireSecret: true,
          prefer: 'return=representation',
          body: {
            name: canonicalTitle,
            source_title: canonicalTitle,
            tags: normalizePlaylistTags([...(raceExisting.tags ?? []), ...mergedTags]),
            sync_mode: effectiveSyncMode,
            last_synced_at: nowIso,
          },
        }
      );
      savedPlaylist = updated?.[0] ?? raceExisting;
    }
  }

  // Save user-supplied custom label strictly as a per-user alias (never overwrites canonical `name`)
  if (cleanCustomAlias && cleanCustomAlias.toLowerCase() !== canonicalTitle.toLowerCase()) {
    await saveUserPlaylistAlias(aliasUserId, savedPlaylist.id, cleanCustomAlias);
  }

  // Upsert ONLY newly discovered video_id rows (and AI-tag ONLY those new rows!)
  const newVideos = payload.videos.filter((v) => !existingIds.has(v.video_id));
  if (newVideos.length > 0) {
    const tracksForAi: Track[] = newVideos.map((v) => ({
      id: `youtube_${v.video_id}`,
      providerId: 'youtube',
      providerTrackId: v.video_id,
      title: v.title,
      artist: v.artist,
      album: 'YouTube Music',
      durationSec: v.duration_sec ?? 0,
      description: v.description,
      availability: 'embed_only',
      streamUrl: `https://www.youtube.com/embed/${v.video_id}`,
    }));

    const existingTagMap = await getExistingSongsTagMap(newVideos.map((v) => v.video_id));
    const songRows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < tracksForAi.length; i += 10) {
      const slice = tracksForAi.slice(i, i + 10);
      const { tagMap, log } = await generateSongTagsWithAI(slice, canonicalTitle);
      console.log(log);
      for (const tr of slice) {
        const tagged = tagMap.get(tr.providerTrackId);
        const prev = existingTagMap.get(tr.providerTrackId);
        songRows.push({
          video_id: tr.providerTrackId,
          title: tr.title.slice(0, 300),
          artist_name: tr.artist.slice(0, 200),
          tags: normalizePlaylistTags([...(prev?.tags ?? []), ...(tagged?.tags ?? []), ...mergedTags.slice(0, 3)]),
          is_remix: Boolean(prev?.is_remix || tagged?.isRemix),
          version: prev?.version && prev.version !== 'normal' ? prev.version : (tagged?.version ?? 'normal'),
          duration_sec: tr.durationSec > 0 ? Math.round(tr.durationSec) : null,
          description: tr.description ? tr.description.slice(0, 400) : null,
          search_tags: normalizeTagValue(`${tr.title} ${tr.artist}`, 120),
          status: 'active',
          fetched_at: nowIso,
        });
      }
    }

    await supabaseFetchJson<unknown>('/rest/v1/songs?on_conflict=video_id', {
      method: 'POST',
      requireSecret: true,
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: songRows,
    });
  } else if (payload.videos.length > 0 && mergedTags.length > 0) {
    // Union-merge new playlist tags onto already-stored songs without re-running AI or YT calls
    const existingTagMap = await getExistingSongsTagMap(payload.videos.map((v) => v.video_id));
    const tagUpdates: Array<Promise<unknown>> = [];
    const contextTags = mergedTags.slice(0, 3);
    for (const v of payload.videos.slice(0, 50)) {
      const prev = existingTagMap.get(v.video_id);
      if (!prev) continue;
      const unioned = normalizePlaylistTags([...prev.tags, ...contextTags]);
      if (unioned.length > prev.tags.length) {
        tagUpdates.push(
          supabaseFetchJson<unknown>(`/rest/v1/songs?video_id=eq.${encodeURIComponent(v.video_id)}`, {
            method: 'PATCH',
            requireSecret: true,
            prefer: 'return=minimal',
            body: { tags: unioned },
          }).catch(() => undefined)
        );
      }
    }
    if (tagUpdates.length > 0) {
      await Promise.all(tagUpdates);
    }
  }

  // Upsert playlist_items preserving position
  if (payload.videos.length > 0) {
    const linkRows = payload.videos.map((v) => ({
      playlist_id: savedPlaylist.id,
      song_video_id: v.video_id,
      position: v.position,
    }));
    await supabaseFetchJson<unknown>('/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id', {
      method: 'POST',
      requireSecret: true,
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: linkRows,
    });
  }

  // In `mirror` sync mode, drop items removed from the YouTube playlist
  if (effectiveSyncMode === 'mirror') {
    const currentVideoIds = new Set(payload.videos.map((v) => v.video_id));
    const dbItems = await supabaseFetchJson<Array<{ song_video_id: string }>>(
      `/rest/v1/playlist_items?select=song_video_id&playlist_id=eq.${encodeURIComponent(savedPlaylist.id)}`
    ).catch(() => [] as Array<{ song_video_id: string }>);
    const toRemove = (dbItems ?? [])
      .map((i) => i.song_video_id)
      .filter((vid) => !currentVideoIds.has(vid));
    if (toRemove.length > 0) {
      await supabaseFetchJson<unknown>(
        `/rest/v1/playlist_items?playlist_id=eq.${encodeURIComponent(savedPlaylist.id)}&song_video_id=in.(${toRemove.join(',')})`,
        { method: 'DELETE', requireSecret: true, prefer: 'return=minimal' }
      );
    }
  }

  const hydrated = await getCatalogPlaylistWithTracks(savedPlaylist.id, input.userId);
  if (!hydrated) {
    throw new Error('Playlist saved, but could not load items.');
  }

  return {
    playlist: hydrated,
    importedNewSongs: newVideos.length,
    syncedFromYouTube: true,
    quotaUnitsUsed,
    normalizedPayload: payload,
  };
}

export async function createManualCatalogPlaylist(input: {
  name: string;
  tags?: string[] | string;
  sourceType?: 'manual' | 'ai';
  syncMode?: PlaylistSyncMode;
  videoIds?: string[];
}): Promise<CatalogPlaylistWithTracks> {
  const cleanName = input.name.trim().slice(0, 120);
  if (!cleanName) {
    throw Object.assign(new Error('Playlist name is required.'), { statusCode: 400 });
  }
  const tags = normalizePlaylistTags(input.tags);
  const sourceType = input.sourceType === 'ai' ? 'ai' : 'manual';
  const syncMode: PlaylistSyncMode = input.syncMode === 'mirror' ? 'mirror' : 'append_only';

  const inserted = await supabaseFetchJson<CatalogPlaylistRow[]>('/rest/v1/playlists', {
    method: 'POST',
    requireSecret: true,
    prefer: 'return=representation',
    body: [
      {
        name: cleanName,
        source_type: sourceType,
        sync_mode: syncMode,
        tags,
      },
    ],
  });
  const pl = inserted?.[0];
  if (!pl) throw new Error('Could not create playlist.');

  const validVideoIds = Array.from(
    new Set((input.videoIds ?? []).map((id) => extractCanonicalYouTubeVideoId(id)).filter((x): x is string => Boolean(x)))
  );
  if (validVideoIds.length > 0) {
    const existing = await getExistingSongVideoIds(validVideoIds);
    const linkRows = validVideoIds
      .filter((vid) => existing.has(vid))
      .map((vid, idx) => ({
        playlist_id: pl.id,
        song_video_id: vid,
        position: idx + 1,
      }));
    if (linkRows.length > 0) {
      await supabaseFetchJson<unknown>('/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id', {
        method: 'POST',
        requireSecret: true,
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: linkRows,
      });
    }
  }

  return (await getCatalogPlaylistWithTracks(pl.id)) ?? { ...pl, tags, track_count: 0, tracks: [] };
}

export async function updateCatalogPlaylist(
  playlistId: string,
  patch: {
    name?: string;
    customName?: string;
    userId?: string | null;
    tags?: string[] | string;
    syncMode?: PlaylistSyncMode;
  }
): Promise<CatalogPlaylistWithTracks | null> {
  if (!isValidUuid(playlistId)) {
    throw Object.assign(new Error('Invalid playlist ID.'), { statusCode: 400 });
  }

  // Save personal display alias strictly in user_playlists when provided
  if (typeof patch.customName === 'string' && patch.customName.trim() && patch.userId) {
    await saveUserPlaylistAlias(patch.userId, playlistId, patch.customName);
  }

  const updateBody: Record<string, unknown> = {};
  if (typeof patch.name === 'string' && patch.name.trim()) {
    const existingRows = await supabaseFetchJson<Array<{ source_type: PlaylistSourceType }>>(
      `/rest/v1/playlists?select=source_type&id=eq.${encodeURIComponent(playlistId)}&limit=1`
    ).catch(() => []);
    const sourceType = existingRows?.[0]?.source_type;
    // Never overwrite canonical YouTube playlist title globally; store as user alias instead
    if (sourceType === 'youtube') {
      if (patch.userId) {
        await saveUserPlaylistAlias(patch.userId, playlistId, patch.name);
      }
    } else {
      updateBody.name = patch.name.trim().slice(0, 120);
    }
  }
  if (patch.tags !== undefined) {
    updateBody.tags = normalizePlaylistTags(patch.tags);
  }
  if (patch.syncMode === 'mirror' || patch.syncMode === 'append_only') {
    updateBody.sync_mode = patch.syncMode;
  }
  if (Object.keys(updateBody).length > 0) {
    await supabaseFetchJson<unknown>(`/rest/v1/playlists?id=eq.${encodeURIComponent(playlistId)}`, {
      method: 'PATCH',
      requireSecret: true,
      prefer: 'return=minimal',
      body: updateBody,
    });
  }
  return getCatalogPlaylistWithTracks(playlistId, patch.userId);
}

export async function deleteCatalogPlaylist(playlistId: string): Promise<void> {
  if (!isValidUuid(playlistId)) {
    throw Object.assign(new Error('Invalid playlist ID.'), { statusCode: 400 });
  }
  await supabaseFetchJson<unknown>(`/rest/v1/playlists?id=eq.${encodeURIComponent(playlistId)}`, {
    method: 'DELETE',
    requireSecret: true,
    prefer: 'return=minimal',
  });
}

export async function addSongToCatalogPlaylist(
  playlistId: string,
  rawVideoId: string,
  position?: number
): Promise<CatalogPlaylistWithTracks | null> {
  if (!isValidUuid(playlistId)) {
    throw Object.assign(new Error('Invalid playlist ID.'), { statusCode: 400 });
  }
  const videoId = extractCanonicalYouTubeVideoId(rawVideoId);
  if (!videoId) {
    throw Object.assign(new Error('Invalid YouTube video_id.'), { statusCode: 400 });
  }
  const existing = await getExistingSongVideoIds([videoId]);
  if (!existing.has(videoId)) {
    throw Object.assign(new Error('Song video_id does not exist in Supabase songs catalog yet.'), {
      statusCode: 404,
    });
  }

  let nextPos = typeof position === 'number' && Number.isFinite(position) && position >= 1 ? Math.trunc(position) : 0;
  if (nextPos === 0) {
    const items = await supabaseFetchJson<Array<{ position: number }>>(
      `/rest/v1/playlist_items?select=position&playlist_id=eq.${encodeURIComponent(playlistId)}&order=position.desc&limit=1`
    ).catch(() => []);
    nextPos = (items?.[0]?.position ?? 0) + 1;
  }

  await supabaseFetchJson<unknown>('/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id', {
    method: 'POST',
    requireSecret: true,
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: [{ playlist_id: playlistId, song_video_id: videoId, position: nextPos }],
  });

  return getCatalogPlaylistWithTracks(playlistId);
}

export async function removeSongFromCatalogPlaylist(
  playlistId: string,
  rawVideoId: string
): Promise<CatalogPlaylistWithTracks | null> {
  if (!isValidUuid(playlistId)) {
    throw Object.assign(new Error('Invalid playlist ID.'), { statusCode: 400 });
  }
  const videoId = extractCanonicalYouTubeVideoId(rawVideoId);
  if (!videoId) {
    throw Object.assign(new Error('Invalid YouTube video_id.'), { statusCode: 400 });
  }
  await supabaseFetchJson<unknown>(
    `/rest/v1/playlist_items?playlist_id=eq.${encodeURIComponent(playlistId)}&song_video_id=eq.${encodeURIComponent(videoId)}`,
    { method: 'DELETE', requireSecret: true, prefer: 'return=minimal' }
  );
  return getCatalogPlaylistWithTracks(playlistId);
}

export async function reorderCatalogPlaylistItems(
  playlistId: string,
  orderedVideoIds: string[]
): Promise<CatalogPlaylistWithTracks | null> {
  if (!isValidUuid(playlistId)) {
    throw Object.assign(new Error('Invalid playlist ID.'), { statusCode: 400 });
  }
  const cleanIds = Array.from(
    new Set(orderedVideoIds.map((id) => extractCanonicalYouTubeVideoId(id)).filter((x): x is string => Boolean(x)))
  );
  if (cleanIds.length === 0) {
    return getCatalogPlaylistWithTracks(playlistId);
  }
  const rows = cleanIds.map((vid, idx) => ({
    playlist_id: playlistId,
    song_video_id: vid,
    position: idx + 1,
  }));
  await supabaseFetchJson<unknown>('/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id', {
    method: 'POST',
    requireSecret: true,
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: rows,
  });
  return getCatalogPlaylistWithTracks(playlistId);
}

function scorePlaylistAgainstContext(
  pl: CatalogPlaylistSummary,
  rawQuery: string,
  extraTags: string[] = [],
  seedConnectedBonus = false
): RankedPlaylistMatch {
  const hints = parseSongQueryHints(rawQuery);
  const normQuery = hints.normalized;
  const queryTokens = normQuery
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !['play', 'the', 'playlist', 'songs', 'song', 'music', 'for', 'me', 'my', 'a'].includes(t));
  const targetTags = Array.from(new Set([...extraTags.map((t) => normalizeTagValue(t, 40)), ...queryTokens]));
  const nameLower = pl.name.toLowerCase();
  const sourceLower = (pl.source_title ?? '').toLowerCase();
  const plTags = (pl.tags ?? []).map((t) => t.toLowerCase());

  let score = 0;
  const reasons: string[] = [];

  if (seedConnectedBonus) {
    score += 30;
    reasons.push('contains seed track');
  }

  const maybeYtId = extractYouTubePlaylistId(rawQuery);
  if (maybeYtId && pl.youtube_playlist_id === maybeYtId) {
    score += 200;
    reasons.push('exact youtube_playlist_id match');
  }

  if (normQuery && nameLower === normQuery) {
    score += 120;
    reasons.push('exact name match');
  } else if (normQuery && nameLower.includes(normQuery)) {
    score += 75;
    reasons.push('name match');
  } else if (normQuery && sourceLower && sourceLower.includes(normQuery)) {
    score += 55;
    reasons.push('source title match');
  }

  let tagOverlap = 0;
  for (const tag of targetTags) {
    if (!tag) continue;
    if (plTags.includes(tag)) {
      score += 32;
      tagOverlap += 1;
    } else if (nameLower.includes(tag) || plTags.some((pt) => pt.includes(tag))) {
      score += 18;
      tagOverlap += 1;
    }
  }
  if (tagOverlap > 0) {
    reasons.push(`${tagOverlap} tag/context match${tagOverlap === 1 ? '' : 'es'}`);
  }

  if (hints.wantsRemix && (plTags.includes('remix') || nameLower.includes('remix'))) {
    score += 28;
    reasons.push('remix match');
  }
  if (hints.requestedVersion && hints.requestedVersion !== 'normal') {
    const vToken = hints.requestedVersion.replace('_', ' ');
    if (plTags.includes(vToken) || nameLower.includes(vToken)) {
      score += 24;
      reasons.push(`${vToken} match`);
    }
  }

  if (pl.track_count >= 5) score += 6;
  return { playlist: pl, score, reasons };
}

/**
 * Song-anchored multi-playlist auto-queue scorer (0 YouTube quota).
 * Finds ALL playlists containing `seedVideoId` in `playlist_items`, ranks them
 * against requested mood/genre/remix/artist context, and returns the winning queue.
 */
export async function findBestPlaylistForSeedVideo(
  rawSeedVideoId: string,
  contextText: string,
  contextTags: string[] = []
): Promise<{
  winner: CatalogPlaylistWithTracks | null;
  ranked: RankedPlaylistMatch[];
  orderedTracks: Track[];
}> {
  const seedVideoId = extractCanonicalYouTubeVideoId(rawSeedVideoId);
  if (!seedVideoId) {
    return { winner: null, ranked: [], orderedTracks: [] };
  }

  const linkRows = await supabaseFetchJson<Array<{ playlist_id: string }>>(
    `/rest/v1/playlist_items?select=playlist_id&song_video_id=eq.${encodeURIComponent(seedVideoId)}`
  ).catch(() => [] as Array<{ playlist_id: string }>);

  const connectedIds = Array.from(new Set((linkRows ?? []).map((r) => r.playlist_id)));
  if (connectedIds.length === 0) {
    return { winner: null, ranked: [], orderedTracks: [] };
  }

  const allPlaylists = await listCatalogPlaylists();
  const connectedPlaylists = allPlaylists.filter((p) => connectedIds.includes(p.id));
  const ranked = connectedPlaylists
    .map((pl) => scorePlaylistAgainstContext(pl, contextText, contextTags, true))
    .sort((a, b) => b.score - a.score || b.playlist.track_count - a.playlist.track_count);

  if (ranked.length === 0) {
    return { winner: null, ranked: [], orderedTracks: [] };
  }

  const winner = await getCatalogPlaylistWithTracks(ranked[0].playlist.id);
  if (!winner) {
    return { winner: null, ranked, orderedTracks: [] };
  }

  // Rotate queue so the seed track starts first while preserving the playlist sequence
  const seedIdx = winner.tracks.findIndex((t) => t.providerTrackId === seedVideoId);
  const orderedTracks =
    seedIdx > 0
      ? [...winner.tracks.slice(seedIdx), ...winner.tracks.slice(0, seedIdx)]
      : winner.tracks;

  return { winner, ranked, orderedTracks };
}

/**
 * Quota-first intent resolver for explicit playlists, vibe requests, and seed auto-queue.
 */
export async function resolveCatalogPlaylistIntent(input: {
  query: string;
  seedVideoId?: string;
  tags?: string[];
}): Promise<{
  mode: 'seed_auto_queue' | 'playlist_match' | 'low_coverage';
  winner: CatalogPlaylistWithTracks | null;
  orderedTracks: Track[];
  ranked: RankedPlaylistMatch[];
  matchReason: string;
  lowCoverage: boolean;
}> {
  // 1) Song-anchored multi-playlist resolution when a seed video_id is provided
  if (input.seedVideoId) {
    const seeded = await findBestPlaylistForSeedVideo(input.seedVideoId, input.query, input.tags);
    if (seeded.winner && seeded.orderedTracks.length > 0) {
      const topReason = seeded.ranked[0]?.reasons.join(', ') || 'connected to seed song';
      return {
        mode: 'seed_auto_queue',
        winner: seeded.winner,
        orderedTracks: seeded.orderedTracks,
        ranked: seeded.ranked,
        matchReason: topReason,
        lowCoverage: false,
      };
    }
  }

  // 2) Direct playlist match by youtube_playlist_id, normalized name, or overlapping tags[]
  const all = await listCatalogPlaylists();
  const ranked = all
    .map((pl) => scorePlaylistAgainstContext(pl, input.query, input.tags, false))
    .filter((r) => r.score >= 18)
    .sort((a, b) => b.score - a.score || b.playlist.track_count - a.playlist.track_count);

  if (ranked.length > 0) {
    const winner = await getCatalogPlaylistWithTracks(ranked[0].playlist.id);
    if (winner && winner.tracks.length > 0) {
      const lowCoverage = winner.tracks.length < 3;
      return {
        mode: lowCoverage ? 'low_coverage' : 'playlist_match',
        winner,
        orderedTracks: winner.tracks,
        ranked: ranked.slice(0, 5),
        matchReason: ranked[0].reasons.join(', ') || 'tag match',
        lowCoverage,
      };
    }
  }

  return {
    mode: 'low_coverage',
    winner: null,
    orderedTracks: [],
    ranked: [],
    matchReason: 'no matching playlist in database yet',
    lowCoverage: true,
  };
}

/**
 * Runs the server-only Postgres RPC `dedupe_and_merge_catalog()` to union-merge duplicate
 * song tags, merge identical playlists, migrate junction arrows & user aliases, and log the run.
 */
export async function runCatalogDedupeAndMerge(): Promise<CatalogDedupeSummary> {
  try {
    const rpcRes = await supabaseFetchJson<CatalogDedupeSummary>(
      '/rest/v1/rpc/dedupe_and_merge_catalog',
      {
        method: 'POST',
        requireSecret: true,
        body: {},
      }
    );
    if (rpcRes && typeof rpcRes.total_songs === 'number') {
      return rpcRes;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (!msg.includes('dedupe_and_merge_catalog') && !msg.includes('PGRST202') && !msg.includes('404')) {
      throw err;
    }
  }

  // Safe fallback if migration 002 hasn't been executed yet: normalize tags in JS & report clearly
  const [songs, playlists, items] = await Promise.all([
    supabaseFetchJson<Array<{ video_id: string; tags?: string[] | null }>>(
      '/rest/v1/songs?select=video_id,tags&limit=500'
    ).catch(() => []),
    supabaseFetchJson<CatalogPlaylistRow[]>(
      '/rest/v1/playlists?select=id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at'
    ).catch(() => []),
    supabaseFetchJson<Array<{ playlist_id: string; song_video_id: string }>>(
      '/rest/v1/playlist_items?select=playlist_id,song_video_id&limit=1000'
    ).catch(() => []),
  ]);

  let unionedTags = 0;
  for (const s of songs ?? []) {
    const orig = Array.isArray(s.tags) ? s.tags : [];
    const norm = normalizePlaylistTags(orig);
    if (norm.length !== orig.length || norm.some((t, i) => t !== orig[i])) {
      await supabaseFetchJson<unknown>(`/rest/v1/songs?video_id=eq.${encodeURIComponent(s.video_id)}`, {
        method: 'PATCH',
        requireSecret: true,
        prefer: 'return=minimal',
        body: { tags: norm },
      }).catch(() => undefined);
      unionedTags += 1;
    }
  }

  return {
    merged_songs: 0,
    unioned_tags: unionedTags,
    removed_playlists: 0,
    migrated_items: 0,
    migrated_aliases: 0,
    total_songs: songs?.length ?? 0,
    total_playlists: playlists?.length ?? 0,
    total_playlist_items: items?.length ?? 0,
    ran_at: new Date().toISOString(),
    usedFallback: true,
    notice: 'Run /supabase/migrations/002_canonical_names_dedupe_and_admin_rpc.sql in Supabase to enable full SQL dedupe & storage RPCs.',
  };
}

/**
 * Fetches database storage size (`pg_database_size`), table sizes, growth series, top tags,
 * YouTube quota history, and deduplication stats via the admin-only RPC (with safe fallback).
 */
export async function fetchCatalogAdminAnalytics(): Promise<CatalogAdminAnalytics> {
  try {
    const data = await supabaseFetchJson<{
      db_size_bytes: number;
      db_limit_bytes: number;
      table_sizes: CatalogAdminAnalytics['tableSizes'];
      counts: CatalogAdminAnalytics['counts'];
      by_source: Record<string, number>;
      top_tags: Array<{ tag: string; count: number }>;
      growth_daily: Array<{ date: string; songs: number; playlists: number; items: number }>;
      quota_daily: Array<{ day_utc: string; bucket: string; units: number }>;
      maintenance: {
        runs: number;
        total_merged_songs: number;
        total_unioned_tags: number;
        total_removed_playlists: number;
        last_run: CatalogAdminAnalytics['maintenance']['lastRun'];
      };
      measured_at: string;
    }>('/rest/v1/rpc/get_catalog_storage_and_stats', {
      method: 'POST',
      requireSecret: true,
      body: {},
    });

    if (data && typeof data.db_size_bytes === 'number') {
      return {
        rpcAvailable: true,
        measuredAt: data.measured_at || new Date().toISOString(),
        dbSizeBytes: data.db_size_bytes,
        dbLimitBytes: data.db_limit_bytes || 524288000,
        tableSizes: data.table_sizes,
        counts: data.counts,
        bySource: data.by_source ?? {},
        topTags: Array.isArray(data.top_tags) ? data.top_tags : [],
        growthDaily: Array.isArray(data.growth_daily) ? data.growth_daily : [],
        quotaDaily: Array.isArray(data.quota_daily) ? data.quota_daily : [],
        maintenance: {
          runs: data.maintenance?.runs ?? 0,
          totalMergedSongs: data.maintenance?.total_merged_songs ?? 0,
          totalUnionedTags: data.maintenance?.total_unioned_tags ?? 0,
          totalRemovedPlaylists: data.maintenance?.total_removed_playlists ?? 0,
          lastRun: data.maintenance?.last_run ?? null,
        },
      };
    }
  } catch {
    // Fall back cleanly to read-only table aggregation if migration 002 hasn't been executed yet
  }

  const [songs, playlists, items, quotaRows] = await Promise.all([
    supabaseFetchJson<Array<{ tags?: string[] | null; fetched_at?: string }>>(
      '/rest/v1/songs?select=tags,fetched_at&limit=1000'
    ).catch(() => []),
    supabaseFetchJson<Array<{ source_type?: string; created_at?: string }>>(
      '/rest/v1/playlists?select=source_type,created_at&limit=500'
    ).catch(() => []),
    supabaseFetchJson<Array<{ added_at?: string }>>(
      '/rest/v1/playlist_items?select=added_at&limit=2000'
    ).catch(() => []),
    supabaseFetchJson<Array<{ day_utc: string; bucket: string; units: number }>>(
      '/rest/v1/youtube_quota_logs?select=day_utc,bucket,units&order=day_utc.asc&limit=200',
      { requireSecret: true }
    ).catch(() => []),
  ]);

  const bySource: Record<string, number> = {};
  for (const p of playlists ?? []) {
    const key = p.source_type || 'manual';
    bySource[key] = (bySource[key] ?? 0) + 1;
  }

  const tagCounts = new Map<string, number>();
  for (const s of songs ?? []) {
    for (const t of Array.isArray(s.tags) ? s.tags : []) {
      const clean = String(t).trim().toLowerCase();
      if (clean) tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + 1);
    }
  }
  const topTags = Array.from(tagCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const dayMap = new Map<string, { songs: number; playlists: number; items: number }>();
  const days: string[] = [];
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    days.push(d);
    dayMap.set(d, { songs: 0, playlists: 0, items: 0 });
  }
  for (const s of songs ?? []) {
    const k = s.fetched_at?.slice(0, 10);
    if (k && dayMap.has(k)) dayMap.get(k)!.songs += 1;
  }
  for (const p of playlists ?? []) {
    const k = p.created_at?.slice(0, 10);
    if (k && dayMap.has(k)) dayMap.get(k)!.playlists += 1;
  }
  for (const it of items ?? []) {
    const k = it.added_at?.slice(0, 10);
    if (k && dayMap.has(k)) dayMap.get(k)!.items += 1;
  }

  return {
    rpcAvailable: false,
    measuredAt: new Date().toISOString(),
    dbSizeBytes: 0,
    dbLimitBytes: 524288000,
    tableSizes: { songs: 0, playlists: 0, playlist_items: 0, user_playlists: 0, youtube_quota_logs: 0 },
    counts: {
      songs: songs?.length ?? 0,
      playlists: playlists?.length ?? 0,
      playlist_items: items?.length ?? 0,
      user_playlists: 0,
    },
    bySource,
    topTags,
    growthDaily: days.map((date) => ({ date, ...dayMap.get(date)! })),
    quotaDaily: quotaRows ?? [],
    maintenance: {
      runs: 0,
      totalMergedSongs: 0,
      totalUnionedTags: 0,
      totalRemovedPlaylists: 0,
      lastRun: null,
    },
  };
}
