import {
  extractNormalizedSongRecord,
  getSongIdentityKey,
  isValidYouTubeVideoId,
  mergeSearchTagsText,
  mergeSongTags,
  normalizeSongIdentityPart,
  type NormalizedSongRecord,
} from '../shared/songDedupe.ts';
import { computeFuzzyMatchScore, extractFuzzyTokens } from '../shared/fuzzySearch.ts';
import type { JusticeTrack } from './trackAdapter.ts';
import {
  getSupabaseEnvSource,
  getSupabaseSecretKey,
  getSupabaseUrl,
} from './env.ts';

export type YouTubeQuotaBucket =
  | 'search.list'
  | 'videos.list'
  | 'playlistItems.list'
  | 'playlists.list';

export interface SupabaseSongRow {
  video_id: string;
  title: string;
  song_name?: string | null;
  artist_name: string;
  mood?: string | null;
  search_tags?: string | null;
  tags?: string[] | null;
  is_remix?: boolean | null;
  track_type?: string | null;
  ai_verified?: boolean | null;
  version?: string | null;
  duration_sec?: number | null;
  description?: string | null;
  canonical_key?: string | null;
  status?: string | null;
  fetched_at?: string | null;
  relevance_score?: number | null;
}

export interface BatchSaveStats {
  attempted: number;
  inserted: number;
  updatedExisting: number;
  skippedDuplicate: number;
  skippedNonYouTube?: number;
  skippedDisabled: boolean;
  error?: string;
}

export interface YouTubeQuotaStatus {
  dayUtc: string;
  totalUnits: number;
  searchUnits: number;
  videosUnits: number;
  playlistItemsUnits: number;
  playlistsUnits: number;
  dailyCap: number;
  searchDailyCap: number;
  exhaustedReason: string | null;
  isTotalExhausted: boolean;
  isSearchExhausted: boolean;
}

const REQUEST_TIMEOUT_MS = 5500;
const QUOTA_HYDRATE_TTL_MS = 30_000;

function getSupabaseConfig(): { url: string; secretKey: string } | null {
  const url = getSupabaseUrl();
  const secretKey = getSupabaseSecretKey();
  if (!url || !secretKey) return null;
  return { url, secretKey };
}

export function isSupabaseCatalogConfigured(): boolean {
  return Boolean(getSupabaseConfig());
}

export function isCacheMissSavingEnabled(): boolean {
  return isSupabaseCatalogConfigured() && process.env.SUPABASE_DISABLE_CACHE_WRITES !== '1';
}

function getUtcDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name] || '');
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return fallback;
}

interface QuotaLedgerState {
  dayUtc: string;
  buckets: Record<YouTubeQuotaBucket, number>;
  total: number;
  exhaustedReason: string | null;
  lastHydratedAt: number;
}

const quotaState: QuotaLedgerState = {
  dayUtc: getUtcDayKey(),
  buckets: {
    'search.list': 0,
    'videos.list': 0,
    'playlistItems.list': 0,
    'playlists.list': 0,
  },
  total: 0,
  exhaustedReason: null,
  lastHydratedAt: 0,
};

function ensureCurrentUtcDay(): void {
  const today = getUtcDayKey();
  if (quotaState.dayUtc !== today) {
    quotaState.dayUtc = today;
    quotaState.buckets = {
      'search.list': 0,
      'videos.list': 0,
      'playlistItems.list': 0,
      'playlists.list': 0,
    };
    quotaState.total = 0;
    quotaState.exhaustedReason = null;
    quotaState.lastHydratedAt = 0;
  }
}

export async function supabaseRestFetch(
  pathWithQuery: string,
  init: RequestInit = {},
): Promise<Response | null> {
  const cfg = getSupabaseConfig();
  if (!cfg) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers = new Headers(init.headers);
    headers.set('apikey', cfg.secretKey);
    headers.set('Authorization', `Bearer ${cfg.secretKey}`);
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json');
    }
    return await fetch(`${cfg.url}${pathWithQuery}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sanitizePostgrestLikeTerm(raw: string): string {
  return (raw || '')
    .replace(/[%*,()"'\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function sanitizePostgrestInValue(raw: string): string {
  return (raw || '').replace(/[",()\\]/g, '').trim();
}

export function mapSupabaseSongRowToJusticeTrack(row: SupabaseSongRow): JusticeTrack {
  const videoId = (row.video_id || '').trim();
  const version = (row.version || 'normal').trim().toLowerCase();
  const durationSec =
    typeof row.duration_sec === 'number' && Number.isFinite(row.duration_sec) && row.duration_sec > 0
      ? Math.round(row.duration_sec)
      : 0;
  const tags = Array.isArray(row.tags)
    ? row.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : undefined;

  const trackType: 'normal' | 'remix' =
    row.track_type === 'remix' || row.is_remix || version === 'remix' ? 'remix' : 'normal';

  return {
    id: `ytm-${videoId}`,
    providerId: 'youtube',
    providerTrackId: videoId,
    title: (row.title || 'Untitled').trim(),
    songName: (row.song_name || '').trim() || undefined,
    artist: (row.artist_name || 'YouTube Music').trim(),
    album: 'YouTube Music',
    artworkUrl: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : undefined,
    durationSec,
    genre: row.mood || 'YouTube Music',
    mood: row.mood || undefined,
    availability: 'embed_only',
    streamUrl: videoId ? `https://www.youtube.com/embed/${videoId}` : undefined,
    attribution: 'Cached YouTube catalog (Supabase)',
    accentColor: '#FF2A3B',
    isDemoSynth: false,
    isLive: version === 'live',
    isRemix: trackType === 'remix',
    trackType,
    aiVerified: Boolean(row.ai_verified),
    version,
    description: row.description || undefined,
    tags: tags && tags.length > 0 ? tags : undefined,
    licenseInfo: 'Official embedded YouTube Music player',
    youtubeVideoId: videoId,
  };
}

/**
 * Hydrates today's UTC YouTube quota usage from Supabase RPC `get_youtube_quota_today`
 * when configured, keeping in-memory counts in sync across restarts.
 */
async function hydrateQuotaFromSupabase(force = false): Promise<void> {
  ensureCurrentUtcDay();
  if (!isSupabaseCatalogConfigured()) return;
  if (!force && Date.now() - quotaState.lastHydratedAt < QUOTA_HYDRATE_TTL_MS) return;

  quotaState.lastHydratedAt = Date.now();
  const res = await supabaseRestFetch('/rest/v1/rpc/get_youtube_quota_today', {
    method: 'POST',
    body: '{}',
  });
  if (!res || !res.ok) return;

  try {
    const data = (await res.json()) as Record<string, number> | null;
    if (!data || typeof data !== 'object') return;
    quotaState.buckets['search.list'] = Math.max(
      quotaState.buckets['search.list'],
      Number(data['search.list'] || 0),
    );
    quotaState.buckets['videos.list'] = Math.max(
      quotaState.buckets['videos.list'],
      Number(data['videos.list'] || 0),
    );
    quotaState.buckets['playlistItems.list'] = Math.max(
      quotaState.buckets['playlistItems.list'],
      Number(data['playlistItems.list'] || 0),
    );
    quotaState.buckets['playlists.list'] = Math.max(
      quotaState.buckets['playlists.list'],
      Number(data['playlists.list'] || 0),
    );
    const computedSum =
      quotaState.buckets['search.list'] +
      quotaState.buckets['videos.list'] +
      quotaState.buckets['playlistItems.list'] +
      quotaState.buckets['playlists.list'];
    quotaState.total = Math.max(quotaState.total, Number(data.total || 0), computedSum);
  } catch {
    // Ignore malformed RPC response
  }
}

export async function getYouTubeQuotaStatus(): Promise<YouTubeQuotaStatus> {
  await hydrateQuotaFromSupabase(false);
  ensureCurrentUtcDay();

  const dailyCap = parsePositiveIntEnv('YOUTUBE_DAILY_QUOTA_CAP', 8000);
  const searchDailyCap = parsePositiveIntEnv('YOUTUBE_SEARCH_DAILY_CAP', 2500);
  const searchUnits = quotaState.buckets['search.list'];
  const totalUnits = quotaState.total;

  return {
    dayUtc: quotaState.dayUtc,
    totalUnits,
    searchUnits,
    videosUnits: quotaState.buckets['videos.list'],
    playlistItemsUnits: quotaState.buckets['playlistItems.list'],
    playlistsUnits: quotaState.buckets['playlists.list'],
    dailyCap,
    searchDailyCap,
    exhaustedReason: quotaState.exhaustedReason,
    isTotalExhausted: Boolean(quotaState.exhaustedReason) || totalUnits >= dailyCap,
    isSearchExhausted:
      Boolean(quotaState.exhaustedReason) ||
      totalUnits >= dailyCap ||
      searchUnits >= searchDailyCap,
  };
}

export async function canSpendYouTubeQuota(
  bucket: YouTubeQuotaBucket,
  units: number,
): Promise<{ allowed: boolean; reason: string | null }> {
  const status = await getYouTubeQuotaStatus();
  const cost = Math.max(0, Math.floor(units));

  if (status.exhaustedReason) {
    return { allowed: false, reason: status.exhaustedReason };
  }
  if (status.totalUnits + cost > status.dailyCap) {
    return { allowed: false, reason: 'daily_quota_cap_reached' };
  }
  if (bucket === 'search.list' && status.searchUnits + cost > status.searchDailyCap) {
    return { allowed: false, reason: 'search_quota_cap_reached' };
  }
  return { allowed: true, reason: null };
}

export async function recordYouTubeQuotaUsage(
  bucket: YouTubeQuotaBucket,
  units: number,
): Promise<void> {
  ensureCurrentUtcDay();
  const safeUnits = Math.max(0, Math.floor(units));
  if (safeUnits === 0) return;

  quotaState.buckets[bucket] += safeUnits;
  quotaState.total += safeUnits;

  if (!isSupabaseCatalogConfigured()) return;
  await supabaseRestFetch('/rest/v1/rpc/increment_youtube_quota', {
    method: 'POST',
    body: JSON.stringify({
      p_bucket: bucket,
      p_units: safeUnits,
    }),
  });
}

export function markYouTubeQuotaExhausted(reason: string): void {
  ensureCurrentUtcDay();
  quotaState.exhaustedReason = reason || 'youtube_quota_exceeded';
}

export function resetQuotaStateForTests(): void {
  quotaState.dayUtc = getUtcDayKey();
  quotaState.buckets = {
    'search.list': 0,
    'videos.list': 0,
    'playlistItems.list': 0,
    'playlists.list': 0,
  };
  quotaState.total = 0;
  quotaState.exhaustedReason = null;
  quotaState.lastHydratedAt = 0;
}

/**
 * Step 1 of the strict YouTube lookup waterfall:
 * Query Supabase `public.songs` FIRST using YouTube-style fuzzy search:
 *   1. Tries migration 005 `rpc/search_songs_fuzzy` (pg_trgm similarity + word_similarity).
 *   2. Falls back to broadened token OR ilike query + JS Damerau-Levenshtein fuzzy re-ranking
 *      so typos, partial words, and missing vowels work even before migration 005 is run.
 */
export async function searchSupabaseSongs(
  rawQuery: string,
  options: { page?: number; limit?: number; popular?: boolean } = {},
): Promise<{ tracks: JusticeTrack[]; total: number; hasMore: boolean }> {
  if (!isSupabaseCatalogConfigured()) {
    return { tracks: [], total: 0, hasMore: false };
  }

  const page = Math.max(1, Math.floor(options.page || 1));
  const limit = Math.max(1, Math.min(48, Math.floor(options.limit || 24)));
  const offset = (page - 1) * limit;

  // Non-popular queries: try migration 005 pg_trgm fuzzy RPC first
  if (!options.popular) {
    const clean = sanitizePostgrestLikeTerm(rawQuery);
    if (!clean) return { tracks: [], total: 0, hasMore: false };

    const rpcRes = await supabaseRestFetch('/rest/v1/rpc/search_songs_fuzzy', {
      method: 'POST',
      body: JSON.stringify({
        p_query: clean,
        p_limit: limit + 1,
        p_offset: offset,
      }),
    });
    if (rpcRes && rpcRes.ok) {
      try {
        const rpcRows = (await rpcRes.json()) as SupabaseSongRow[];
        if (Array.isArray(rpcRows) && rpcRows.length > 0) {
          const hasMore = rpcRows.length > limit;
          const sliced = rpcRows.slice(0, limit);
          return {
            tracks: sliced.map(mapSupabaseSongRowToJusticeTrack),
            total: offset + sliced.length + (hasMore ? 1 : 0),
            hasMore,
          };
        }
      } catch {
        // Fall through to broadened PostgREST + JS fuzzy matcher
      }
    }
  }

  const baseSelect =
    'video_id,title,artist_name,mood,search_tags,tags,is_remix,version,duration_sec,description,status,fetched_at';
  const extendedSelect = `${baseSelect},song_name,track_type,ai_verified`;

  const params = new URLSearchParams();
  params.set('select', extendedSelect);
  params.set('status', 'eq.active');
  params.set('order', 'fetched_at.desc');

  if (options.popular) {
    params.set('limit', String(limit + 1));
    params.set('offset', String(offset));
  } else {
    const clean = sanitizePostgrestLikeTerm(rawQuery);
    const norm = sanitizePostgrestLikeTerm(normalizeSongIdentityPart(rawQuery));
    if (!clean && !norm) {
      return { tracks: [], total: 0, hasMore: false };
    }
    const term = norm || clean;
    const tokens = extractFuzzyTokens(term)
      .filter((t) => t.length >= 2)
      .slice(0, 5);
    const orClauses = [
      `title.ilike.*${term}*`,
      `artist_name.ilike.*${term}*`,
      `search_tags.ilike.*${term}*`,
    ];
    if (clean && clean.toLowerCase() !== term.toLowerCase()) {
      orClauses.push(`title.ilike.*${clean}*`, `artist_name.ilike.*${clean}*`);
    }
    // Broaden with individual words & 3-char prefixes so typos like "jo tum meray ho" still hit DB candidates
    for (const tok of tokens) {
      const safeTok = sanitizePostgrestLikeTerm(tok);
      if (!safeTok) continue;
      orClauses.push(`title.ilike.*${safeTok}*`, `search_tags.ilike.*${safeTok}*`);
      if (safeTok.length >= 4) {
        const prefix = safeTok.slice(0, 3);
        orClauses.push(`title.ilike.*${prefix}*`, `search_tags.ilike.*${prefix}*`);
      }
    }
    const dedupedOr = Array.from(new Set(orClauses)).slice(0, 18);
    params.set('or', `(${dedupedOr.join(',')})`);
    params.set('limit', String(Math.max(limit * 3, 60)));
    params.set('offset', '0');
  }

  let res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, {
    method: 'GET',
  });
  if (res && res.status === 400) {
    // Graceful fallback if migration 005 columns aren't added yet
    params.set('select', baseSelect);
    res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, {
      method: 'GET',
    });
  }
  if (!res || !res.ok) {
    return { tracks: [], total: 0, hasMore: false };
  }

  try {
    const rows = (await res.json()) as SupabaseSongRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return { tracks: [], total: 0, hasMore: false };
    }

    if (options.popular) {
      const hasMore = rows.length > limit;
      const sliced = rows.slice(0, limit);
      return {
        tracks: sliced.map(mapSupabaseSongRowToJusticeTrack),
        total: offset + sliced.length + (hasMore ? 1 : 0),
        hasMore,
      };
    }

    // Re-rank candidates using YouTube-style fuzzy matcher
    const scored = rows
      .map((row) => ({
        row,
        match: computeFuzzyMatchScore(rawQuery, {
          title: row.title,
          songName: row.song_name,
          artist: row.artist_name,
          tags: row.tags,
          searchTags: row.search_tags,
          mood: row.mood,
        }),
      }))
      .filter((entry) => entry.match.isMatch)
      .sort((a, b) => b.match.score - a.match.score);

    const sliced = scored.slice(offset, offset + limit).map((e) => e.row);
    const hasMore = offset + limit < scored.length;
    return {
      tracks: sliced.map(mapSupabaseSongRowToJusticeTrack),
      total: scored.length,
      hasMore,
    };
  } catch {
    return { tracks: [], total: 0, hasMore: false };
  }
}

async function fetchExistingSongsForDedup(
  records: NormalizedSongRecord[],
): Promise<{
  byVideoId: Map<string, SupabaseSongRow>;
  byCanonicalKey: Map<string, SupabaseSongRow>;
  supportsCanonicalKeyColumn: boolean;
}> {
  const byVideoId = new Map<string, SupabaseSongRow>();
  const byCanonicalKey = new Map<string, SupabaseSongRow>();
  let supportsCanonicalKeyColumn = true;

  const indexRow = (row: SupabaseSongRow) => {
    if (!row?.video_id) return;
    byVideoId.set(row.video_id.trim(), row);
    const key =
      row.canonical_key ||
      getSongIdentityKey({
        title: row.title,
        artist: row.artist_name,
        version: row.version || undefined,
      });
    if (key && !byCanonicalKey.has(key)) {
      byCanonicalKey.set(key, row);
    }
  };

  // 1. Lookup existing rows by video_id (chunked across ALL tracks, no 60-item cap)
  const videoIds = Array.from(
    new Set(records.map((r) => sanitizePostgrestInValue(r.video_id)).filter(Boolean)),
  );

  for (let i = 0; i < videoIds.length; i += 60) {
    const chunk = videoIds.slice(i, i + 60);
    const params = new URLSearchParams();
    params.set(
      'select',
      'video_id,title,artist_name,tags,search_tags,duration_sec,description,version,is_remix,canonical_key,status',
    );
    params.set('video_id', `in.(${chunk.join(',')})`);
    let res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, { method: 'GET' });
    if (res && res.status === 400) {
      // Fallback if migration 004 (canonical_key column) has not been applied yet
      supportsCanonicalKeyColumn = false;
      params.set(
        'select',
        'video_id,title,artist_name,tags,search_tags,duration_sec,description,version,is_remix,status',
      );
      res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, { method: 'GET' });
    }
    if (res && res.ok) {
      const rows = (await res.json()) as SupabaseSongRow[];
      if (Array.isArray(rows)) rows.forEach(indexRow);
    }
  }

  // 2. Lookup existing rows by canonical_key (chunked across ALL tracks)
  const canonicalKeys = Array.from(
    new Set(
      records
        .map((r) => r.canonical_key)
        .filter((k): k is string => Boolean(k))
        .map(sanitizePostgrestInValue)
        .filter(Boolean),
    ),
  );

  if (supportsCanonicalKeyColumn && canonicalKeys.length > 0) {
    for (let i = 0; i < canonicalKeys.length; i += 50) {
      const chunk = canonicalKeys.slice(i, i + 50);
      const params = new URLSearchParams();
      params.set(
        'select',
        'video_id,title,artist_name,tags,search_tags,duration_sec,description,version,is_remix,canonical_key,status',
      );
      params.set('canonical_key', `in.(${chunk.map((k) => `"${k}"`).join(',')})`);
      const res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, { method: 'GET' });
      if (res && res.ok) {
        const rows = (await res.json()) as SupabaseSongRow[];
        if (Array.isArray(rows)) rows.forEach(indexRow);
      } else if (res && res.status === 400) {
        supportsCanonicalKeyColumn = false;
        break;
      }
    }
  }

  if (!supportsCanonicalKeyColumn && records.length > 0) {
    const titleTerms = Array.from(
      new Set(
        records
          .map((r) => sanitizePostgrestLikeTerm(normalizeSongIdentityPart(r.title)))
          .filter((t) => t.length >= 2),
      ),
    );
    for (let i = 0; i < titleTerms.length; i += 20) {
      const chunk = titleTerms.slice(i, i + 20);
      const params = new URLSearchParams();
      params.set(
        'select',
        'video_id,title,artist_name,tags,search_tags,duration_sec,description,version,is_remix,status',
      );
      params.set('or', `(${chunk.map((t) => `title.ilike.*${t}*`).join(',')})`);
      params.set('limit', '100');
      const res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, { method: 'GET' });
      if (res && res.ok) {
        const rows = (await res.json()) as SupabaseSongRow[];
        if (Array.isArray(rows)) rows.forEach(indexRow);
      }
    }
  }

  return { byVideoId, byCanonicalKey, supportsCanonicalKeyColumn };
}

function buildMetadataMergePatch(
  existing: SupabaseSongRow,
  incoming: NormalizedSongRecord,
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};

  const existingTags = mergeSongTags(existing.tags, null);
  const mergedTags = mergeSongTags(existing.tags, incoming.tags);
  if (
    mergedTags.length !== existingTags.length ||
    mergedTags.some((t, i) => t !== existingTags[i])
  ) {
    patch.tags = mergedTags;
  }

  const mergedSearchTags = mergeSearchTagsText(existing.search_tags, incoming.search_tags);
  if (mergedSearchTags && mergedSearchTags !== (existing.search_tags || '').trim()) {
    patch.search_tags = mergedSearchTags;
  }

  if ((!existing.duration_sec || existing.duration_sec <= 0) && incoming.duration_sec) {
    patch.duration_sec = incoming.duration_sec;
  }

  if (
    incoming.description &&
    incoming.description.length > (existing.description || '').length
  ) {
    patch.description = incoming.description;
  }

  if (!existing.is_remix && incoming.is_remix) {
    patch.is_remix = true;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Deduplicates a raw batch inside memory before talking to Supabase so identical
 * songs within the same API response collapse to ONE richest record with merged tags.
 */
function collapseBatchDuplicates(records: NormalizedSongRecord[]): NormalizedSongRecord[] {
  const byKey = new Map<string, NormalizedSongRecord>();
  const ordered: string[] = [];

  for (const rec of records) {
    const key = rec.canonical_key ? `song:${rec.canonical_key}` : `vid:${rec.video_id}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...rec });
      ordered.push(key);
      continue;
    }
    // Keep richer metadata without overwriting existing richer fields
    const winnerHasBetterDur = Boolean(prev.duration_sec && prev.duration_sec > 0);
    const merged: NormalizedSongRecord = {
      ...prev,
      duration_sec: winnerHasBetterDur ? prev.duration_sec : rec.duration_sec,
      description:
        (rec.description || '').length > (prev.description || '').length
          ? rec.description
          : prev.description,
      is_remix: prev.is_remix || rec.is_remix,
      tags: mergeSongTags(prev.tags, rec.tags),
      search_tags: mergeSearchTagsText(prev.search_tags, rec.search_tags),
    };
    byKey.set(key, merged);
  }

  return ordered.map((k) => byKey.get(k)!).filter(Boolean);
}

export interface TrackBatchSaveInput {
  videoId: string;
  title: string;
  songName?: string | null;
  artistName: string;
  providerId?: string;
  description?: string | null;
  durationSec?: number | null;
  version?: string;
  isRemix?: boolean;
  trackType?: 'normal' | 'remix';
  aiVerified?: boolean;
  tags?: string[];
}

/**
 * Resolves existing canonical `video_id`s and inserts only genuinely new YouTube tracks
 * into `public.songs`. Returns BOTH `stats` AND `canonicalByInputVideoId` so playlist
 * junction tables (`playlist_items`) always link to the single canonical row.
 */
export async function resolveAndSaveYouTubeSongsBatch(
  tracks: TrackBatchSaveInput[],
  searchQuery?: string,
): Promise<{ stats: BatchSaveStats; canonicalByInputVideoId: Map<string, string> }> {
  const canonicalByInputVideoId = new Map<string, string>();
  if (!isCacheMissSavingEnabled()) {
    return {
      stats: {
        attempted: tracks.length,
        inserted: 0,
        updatedExisting: 0,
        skippedDuplicate: 0,
        skippedNonYouTube: 0,
        skippedDisabled: true,
      },
      canonicalByInputVideoId,
    };
  }

  let skippedNonYouTube = 0;
  const youtubeOnlyTracks = tracks.filter((t) => {
    const provider = (t.providerId || 'youtube').trim().toLowerCase();
    const isYouTubeProvider = provider === 'youtube' || provider === 'youtube_music';
    const isValidId = isValidYouTubeVideoId(t.videoId);
    if (!isYouTubeProvider || !isValidId) {
      skippedNonYouTube += 1;
      return false;
    }
    return true;
  });

  const normalized = youtubeOnlyTracks
    .map((t) =>
      extractNormalizedSongRecord({
        videoId: t.videoId,
        title: t.title,
        songName: t.songName,
        artistName: t.artistName,
        description: t.description,
        durationSec: t.durationSec,
        version: t.version,
        isRemix: t.isRemix,
        trackType: t.trackType,
        aiVerified: t.aiVerified,
        tags: t.tags,
        searchQuery,
      }),
    )
    .filter((r): r is NormalizedSongRecord => Boolean(r));

  if (normalized.length === 0) {
    return {
      stats: {
        attempted: tracks.length,
        inserted: 0,
        updatedExisting: 0,
        skippedDuplicate: 0,
        skippedNonYouTube,
        skippedDisabled: false,
      },
      canonicalByInputVideoId,
    };
  }

  const collapsed = collapseBatchDuplicates(normalized);
  // Map every input video_id inside this batch to its collapsed canonical batch video_id
  const batchCanonByKey = new Map<string, string>();
  for (const rec of collapsed) {
    const key = rec.canonical_key ? `song:${rec.canonical_key}` : `vid:${rec.video_id}`;
    batchCanonByKey.set(key, rec.video_id);
  }
  const inputToBatchCanon = new Map<string, string>();
  for (const rec of normalized) {
    const key = rec.canonical_key ? `song:${rec.canonical_key}` : `vid:${rec.video_id}`;
    inputToBatchCanon.set(rec.video_id, batchCanonByKey.get(key) || rec.video_id);
  }

  let inserted = 0;
  let updatedExisting = 0;
  let skippedDuplicate = normalized.length - collapsed.length;

  try {
    const { byVideoId, byCanonicalKey, supportsCanonicalKeyColumn } =
      await fetchExistingSongsForDedup(collapsed);

    const toInsert: Array<Record<string, unknown>> = [];
    const patchTasks: Array<{ videoId: string; body: Record<string, unknown> }> = [];
    const batchCanonToDbCanon = new Map<string, string>();

    for (const rec of collapsed) {
      const existing =
        byVideoId.get(rec.video_id) ||
        (rec.canonical_key ? byCanonicalKey.get(rec.canonical_key) : undefined);

      if (existing) {
        skippedDuplicate += 1;
        batchCanonToDbCanon.set(rec.video_id, existing.video_id);
        const patch = buildMetadataMergePatch(existing, rec) || {};
        if (rec.ai_verified) {
          patch.song_name = rec.song_name;
          patch.track_type = rec.track_type;
          patch.ai_verified = true;
        }
        if (Object.keys(patch).length > 0) {
          patchTasks.push({ videoId: existing.video_id, body: patch });
        }
        continue;
      }

      batchCanonToDbCanon.set(rec.video_id, rec.video_id);
      const rowPayload: Record<string, unknown> = {
        video_id: rec.video_id,
        title: rec.title,
        song_name: rec.song_name,
        artist_name: rec.artist_name,
        description: rec.description,
        duration_sec: rec.duration_sec,
        version: rec.version,
        is_remix: rec.is_remix,
        track_type: rec.track_type,
        ai_verified: rec.ai_verified,
        tags: rec.tags,
        search_tags: rec.search_tags,
        status: rec.status,
      };
      if (supportsCanonicalKeyColumn) {
        rowPayload.canonical_key = rec.canonical_key;
      }
      toInsert.push(rowPayload);
    }

    // Apply existing-row metadata merges in bounded parallel batches (single PATCH per row)
    for (let i = 0; i < patchTasks.length; i += 8) {
      const slice = patchTasks.slice(i, i + 8);
      const results = await Promise.all(
        slice.map(async ({ videoId, body }) => {
          let patchRes = await supabaseRestFetch(
            `/rest/v1/songs?video_id=eq.${encodeURIComponent(videoId)}`,
            {
              method: 'PATCH',
              headers: { Prefer: 'return=minimal' },
              body: JSON.stringify(body),
            },
          );
          if (patchRes && patchRes.status === 400 && ('song_name' in body || 'track_type' in body || 'ai_verified' in body)) {
            const { song_name: _sn, track_type: _tt, ai_verified: _av, ...basePatch } = body;
            if (Object.keys(basePatch).length > 0) {
              patchRes = await supabaseRestFetch(
                `/rest/v1/songs?video_id=eq.${encodeURIComponent(videoId)}`,
                {
                  method: 'PATCH',
                  headers: { Prefer: 'return=minimal' },
                  body: JSON.stringify(basePatch),
                },
              );
            }
          }
          return Boolean(patchRes && patchRes.ok);
        }),
      );
      updatedExisting += results.filter(Boolean).length;
    }

    for (const [inputId, batchId] of inputToBatchCanon.entries()) {
      canonicalByInputVideoId.set(inputId, batchCanonToDbCanon.get(batchId) || batchId);
    }

    if (toInsert.length > 0) {
      let insertRes = await supabaseRestFetch('/rest/v1/songs?on_conflict=video_id', {
        method: 'POST',
        headers: {
          Prefer: 'resolution=ignore-duplicates,return=representation',
        },
        body: JSON.stringify(toInsert),
      });
      if (insertRes && insertRes.status === 400) {
        // Fallback if migration 005 columns (song_name, track_type, ai_verified) haven't been run yet
        const stripped = toInsert.map(({ song_name, track_type, ai_verified, ...rest }) => rest);
        insertRes = await supabaseRestFetch('/rest/v1/songs?on_conflict=video_id', {
          method: 'POST',
          headers: {
            Prefer: 'resolution=ignore-duplicates,return=representation',
          },
          body: JSON.stringify(stripped),
        });
      }
      if (insertRes && insertRes.ok) {
        const created = (await insertRes.json()) as SupabaseSongRow[];
        inserted = Array.isArray(created) ? created.length : toInsert.length;
      } else if (insertRes) {
        return {
          stats: {
            attempted: tracks.length,
            inserted: 0,
            updatedExisting,
            skippedDuplicate,
            skippedNonYouTube,
            skippedDisabled: false,
            error: `supabase_insert_${insertRes.status}`,
          },
          canonicalByInputVideoId,
        };
      }
    }

    return {
      stats: {
        attempted: tracks.length,
        inserted,
        updatedExisting,
        skippedDuplicate,
        skippedNonYouTube,
        skippedDisabled: false,
      },
      canonicalByInputVideoId,
    };
  } catch (err) {
    return {
      stats: {
        attempted: tracks.length,
        inserted,
        updatedExisting,
        skippedDuplicate,
        skippedNonYouTube,
        skippedDisabled: false,
        error: err instanceof Error ? err.message : 'supabase_save_failed',
      },
      canonicalByInputVideoId,
    };
  }
}

/**
 * Batch-saves ALL returned YouTube tracks from a cache-miss API or scraper batch
 * into Supabase `public.songs`.
 * - Enabled by default whenever Supabase is configured (no default-off test flag).
 * - Deduplicates by BOTH `video_id` AND canonical normalized `(title, artist_name, version)`.
 * - Existing rows never get duplicated; only missing metadata or new tags are merged.
 */
export async function saveYouTubeTracksBatchToSupabase(
  tracks: TrackBatchSaveInput[],
  searchQuery?: string,
): Promise<BatchSaveStats> {
  const { stats } = await resolveAndSaveYouTubeSongsBatch(tracks, searchQuery);
  return stats;
}

export type SupabaseDiagnosticStatus =
  | 'ok'
  | 'env_missing'
  | 'auth_error'
  | 'rpc_missing'
  | 'network_error'
  | 'http_error';

export interface SupabaseCatalogDiagnostic {
  status: SupabaseDiagnosticStatus;
  supabaseConfigured: boolean;
  rpcAvailable: boolean;
  canonicalKeyColumnAvailable: boolean | null;
  httpStatus: number | null;
  message: string;
}

export interface SupabaseCatalogAnalyticsPayload {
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

function emptyCatalogAnalytics(rpcAvailable = false): SupabaseCatalogAnalyticsPayload {
  return {
    rpcAvailable,
    measuredAt: new Date().toISOString(),
    dbSizeBytes: 0,
    dbLimitBytes: 524288000,
    tableSizes: {
      songs: 0,
      playlists: 0,
      playlist_items: 0,
      user_playlists: 0,
      youtube_quota_logs: 0,
    },
    counts: {
      songs: 0,
      playlists: 0,
      playlist_items: 0,
      user_playlists: 0,
    },
    bySource: {},
    topTags: [],
    growthDaily: [],
    quotaDaily: [],
    maintenance: {
      runs: 0,
      totalMergedSongs: 0,
      totalUnionedTags: 0,
      totalRemovedPlaylists: 0,
      lastRun: null,
    },
  };
}

async function fetchTableRowCount(tableName: string): Promise<number> {
  const res = await supabaseRestFetch(`/rest/v1/${encodeURIComponent(tableName)}?select=*&limit=1`, {
    method: 'HEAD',
    headers: { Prefer: 'count=exact' },
  });
  if (!res || !res.ok) return 0;
  const contentRange = res.headers.get('content-range') || '';
  const totalPart = contentRange.split('/')[1];
  const parsed = Number(totalPart);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

async function checkCanonicalKeyColumn(): Promise<boolean> {
  const res = await supabaseRestFetch('/rest/v1/songs?select=canonical_key&limit=1', {
    method: 'GET',
  });
  return Boolean(res && res.ok);
}

/**
 * Calls migration 002 RPC `public.get_catalog_storage_and_stats()` and returns
 * accurate diagnostics (never falsely blaming migration 002 if env vars or auth failed).
 */
export async function getSupabaseCatalogAnalytics(): Promise<{
  catalog: SupabaseCatalogAnalyticsPayload;
  diagnostic: SupabaseCatalogDiagnostic;
}> {
  if (!isSupabaseCatalogConfigured()) {
    const envSource = getSupabaseEnvSource();
    const missingLabel = envSource.missing.length > 0 ? envSource.missing.join(' / ') : 'SUPABASE_URL / SUPABASE_SECRET_KEY';
    return {
      catalog: emptyCatalogAnalytics(false),
      diagnostic: {
        status: 'env_missing',
        supabaseConfigured: false,
        rpcAvailable: false,
        canonicalKeyColumnAvailable: null,
        httpStatus: null,
        message: `${missingLabel} is not configured on the server (also checked SUPABASE_SERVICE_ROLE_KEY and SUPABASE_SERVICE_KEY).`,
      },
    };
  }

  const res = await supabaseRestFetch('/rest/v1/rpc/get_catalog_storage_and_stats', {
    method: 'POST',
    body: '{}',
  });

  if (!res) {
    return {
      catalog: emptyCatalogAnalytics(false),
      diagnostic: {
        status: 'network_error',
        supabaseConfigured: true,
        rpcAvailable: false,
        canonicalKeyColumnAvailable: null,
        httpStatus: null,
        message: 'Could not reach Supabase REST API (network error or timeout).',
      },
    };
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const [songsCount, playlistsCount, itemsCount, aliasesCount, hasCanonicalKey] = await Promise.all([
      fetchTableRowCount('songs'),
      fetchTableRowCount('playlists'),
      fetchTableRowCount('playlist_items'),
      fetchTableRowCount('user_playlists'),
      checkCanonicalKeyColumn(),
    ]);
    const fallback = emptyCatalogAnalytics(false);
    fallback.counts = {
      songs: songsCount,
      playlists: playlistsCount,
      playlist_items: itemsCount,
      user_playlists: aliasesCount,
    };

    if (res.status === 401 || res.status === 403) {
      return {
        catalog: fallback,
        diagnostic: {
          status: 'auth_error',
          supabaseConfigured: true,
          rpcAvailable: false,
          canonicalKeyColumnAvailable: hasCanonicalKey,
          httpStatus: res.status,
          message:
            'Supabase rejected SUPABASE_SECRET_KEY (verify you set the service_role/secret key, not the anon key).',
        },
      };
    }

    if (res.status === 404 || /PGRST202|could not find the function/i.test(bodyText)) {
      return {
        catalog: fallback,
        diagnostic: {
          status: 'rpc_missing',
          supabaseConfigured: true,
          rpcAvailable: false,
          canonicalKeyColumnAvailable: hasCanonicalKey,
          httpStatus: res.status,
          message:
            'Connected to Supabase, but RPC get_catalog_storage_and_stats() is missing or PostgREST schema cache is stale. Re-run migration 002 (or NOTIFY pgrst, \'reload schema\').',
        },
      };
    }

    return {
      catalog: fallback,
      diagnostic: {
        status: 'http_error',
        supabaseConfigured: true,
        rpcAvailable: false,
        canonicalKeyColumnAvailable: hasCanonicalKey,
        httpStatus: res.status,
        message: `Supabase RPC failed (HTTP ${res.status}): ${bodyText.slice(0, 180) || 'unknown error'}`,
      },
    };
  }

  try {
    const raw = (await res.json()) as Record<string, unknown>;
    const rawTableSizes = (raw.table_sizes as Record<string, unknown> | undefined) || {};
    const rawCounts = (raw.counts as Record<string, unknown> | undefined) || {};
    const rawMaint = (raw.maintenance as Record<string, unknown> | undefined) || {};
    const rawLastRun = (rawMaint.last_run as Record<string, unknown> | null | undefined) || null;
    const hasCanonicalKey = await checkCanonicalKeyColumn();

    const catalog: SupabaseCatalogAnalyticsPayload = {
      rpcAvailable: true,
      measuredAt: String(raw.measured_at || new Date().toISOString()),
      dbSizeBytes: Number(raw.db_size_bytes || 0),
      dbLimitBytes: Number(raw.db_limit_bytes || 524288000),
      tableSizes: {
        songs: Number(rawTableSizes.songs || 0),
        playlists: Number(rawTableSizes.playlists || 0),
        playlist_items: Number(rawTableSizes.playlist_items || 0),
        user_playlists: Number(rawTableSizes.user_playlists || 0),
        youtube_quota_logs: Number(rawTableSizes.youtube_quota_logs || 0),
      },
      counts: {
        songs: Number(rawCounts.songs || 0),
        playlists: Number(rawCounts.playlists || 0),
        playlist_items: Number(rawCounts.playlist_items || 0),
        user_playlists: Number(rawCounts.user_playlists || 0),
      },
      bySource:
        raw.by_source && typeof raw.by_source === 'object'
          ? Object.fromEntries(
              Object.entries(raw.by_source as Record<string, unknown>).map(([k, v]) => [k, Number(v || 0)]),
            )
          : {},
      topTags: Array.isArray(raw.top_tags)
        ? raw.top_tags.map((t) => {
            const obj = t as Record<string, unknown>;
            return { tag: String(obj.tag || ''), count: Number(obj.count || 0) };
          })
        : [],
      growthDaily: Array.isArray(raw.growth_daily)
        ? raw.growth_daily.map((d) => {
            const obj = d as Record<string, unknown>;
            return {
              date: String(obj.date || ''),
              songs: Number(obj.songs || 0),
              playlists: Number(obj.playlists || 0),
              items: Number(obj.items || 0),
            };
          })
        : [],
      quotaDaily: Array.isArray(raw.quota_daily)
        ? raw.quota_daily.map((q) => {
            const obj = q as Record<string, unknown>;
            return {
              day_utc: String(obj.day_utc || ''),
              bucket: String(obj.bucket || ''),
              units: Number(obj.units || 0),
            };
          })
        : [],
      maintenance: {
        runs: Number(rawMaint.runs || 0),
        totalMergedSongs: Number(rawMaint.total_merged_songs || 0),
        totalUnionedTags: Number(rawMaint.total_unioned_tags || 0),
        totalRemovedPlaylists: Number(rawMaint.total_removed_playlists || 0),
        lastRun: rawLastRun
          ? {
              ran_at: String(rawLastRun.ran_at || ''),
              merged_songs: Number(rawLastRun.merged_songs || 0),
              unioned_tags: Number(rawLastRun.unioned_tags || 0),
              removed_playlists: Number(rawLastRun.removed_playlists || 0),
              migrated_items: Number(rawLastRun.migrated_items || 0),
              migrated_aliases: Number(rawLastRun.migrated_aliases || 0),
            }
          : null,
      },
    };

    return {
      catalog,
      diagnostic: {
        status: 'ok',
        supabaseConfigured: true,
        rpcAvailable: true,
        canonicalKeyColumnAvailable: hasCanonicalKey,
        httpStatus: 200,
        message: hasCanonicalKey
          ? 'Supabase connected · Migration 002 RPC & Migration 004 canonical_key active.'
          : 'Supabase connected · Migration 002 RPC active (run migration 004 to add canonical_key index).',
      },
    };
  } catch (err) {
    return {
      catalog: emptyCatalogAnalytics(false),
      diagnostic: {
        status: 'http_error',
        supabaseConfigured: true,
        rpcAvailable: false,
        canonicalKeyColumnAvailable: null,
        httpStatus: 200,
        message: err instanceof Error ? err.message : 'Malformed JSON from Supabase RPC.',
      },
    };
  }
}

export async function runSupabaseCatalogDedupe(): Promise<{
  ok: boolean;
  status: number;
  data?: Record<string, unknown>;
  error?: string;
}> {
  if (!isSupabaseCatalogConfigured()) {
    return {
      ok: false,
      status: 503,
      error: 'SUPABASE_URL and SUPABASE_SECRET_KEY are not configured on the server.',
    };
  }

  const res = await supabaseRestFetch('/rest/v1/rpc/dedupe_and_merge_catalog', {
    method: 'POST',
    body: '{}',
  });
  if (!res) {
    return { ok: false, status: 502, error: 'Unable to reach Supabase RPC endpoint.' };
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    return {
      ok: false,
      status: res.status,
      error:
        res.status === 404
          ? 'RPC dedupe_and_merge_catalog() not found. Re-run migration 002 in Supabase.'
          : `Dedupe RPC failed (HTTP ${res.status}): ${bodyText.slice(0, 180)}`,
    };
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: true, status: 200, data };
}

export async function probeSupabaseHealth(): Promise<{
  configured: boolean;
  dbReachable: boolean;
  rpc002Ok: boolean;
  migration004Ok: boolean;
  songCount: number | null;
  latencyMs: number;
  diagnostic: SupabaseCatalogDiagnostic;
}> {
  const started = Date.now();
  const { catalog, diagnostic } = await getSupabaseCatalogAnalytics();
  return {
    configured: diagnostic.supabaseConfigured,
    dbReachable: diagnostic.status === 'ok' || diagnostic.status === 'rpc_missing',
    rpc002Ok: diagnostic.rpcAvailable,
    migration004Ok: diagnostic.canonicalKeyColumnAvailable === true,
    songCount: diagnostic.supabaseConfigured ? catalog.counts.songs : null,
    latencyMs: Date.now() - started,
    diagnostic,
  };
}

/**
 * Deletes all rows from the Supabase catalog tables in safe foreign-key order
 * and resets the in-memory YouTube quota ledger.
 * Strictly requires service-role credentials (never exposed to browser clients).
 */
export async function clearSupabaseCatalogDatabase(): Promise<{
  ok: boolean;
  status: number;
  clearedTables: Record<string, 'cleared' | 'skipped' | 'error'>;
  error?: string;
}> {
  if (!isSupabaseCatalogConfigured()) {
    const envSource = getSupabaseEnvSource();
    const missingLabel =
      envSource.missing.length > 0 ? envSource.missing.join(' / ') : 'SUPABASE_URL / SUPABASE_SECRET_KEY';
    return {
      ok: false,
      status: 503,
      clearedTables: {},
      error: `${missingLabel} is not configured on the server.`,
    };
  }

  const targets: Array<{ table: string; filter: string; optional?: boolean }> = [
    { table: 'playlist_items', filter: 'playlist_id=not.is.null' },
    { table: 'user_playlists', filter: 'user_id=not.is.null', optional: true },
    { table: 'playlists', filter: 'id=not.is.null' },
    { table: 'songs', filter: 'video_id=not.is.null' },
    { table: 'youtube_quota_logs', filter: 'bucket=not.is.null', optional: true },
    { table: 'catalog_maintenance_logs', filter: 'id=gt.0', optional: true },
  ];

  const clearedTables: Record<string, 'cleared' | 'skipped' | 'error'> = {};
  const errors: string[] = [];

  for (const target of targets) {
    const res = await supabaseRestFetch(`/rest/v1/${target.table}?${target.filter}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    });
    if (!res) {
      clearedTables[target.table] = 'error';
      errors.push(`${target.table}: network_error`);
      continue;
    }
    if (res.ok) {
      clearedTables[target.table] = 'cleared';
      continue;
    }
    if (target.optional && res.status === 404) {
      clearedTables[target.table] = 'skipped';
      continue;
    }
    clearedTables[target.table] = 'error';
    const body = await res.text().catch(() => '');
    errors.push(`${target.table}: HTTP ${res.status}${body ? ` (${body.slice(0, 80)})` : ''}`);
  }

  if (errors.length === 0) {
    resetQuotaStateForTests();
    return { ok: true, status: 200, clearedTables };
  }

  return {
    ok: false,
    status: 502,
    clearedTables,
    error: `Some tables could not be cleared: ${errors.join('; ')}`,
  };
}
