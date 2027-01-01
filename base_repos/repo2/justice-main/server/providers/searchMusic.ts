/**
 * Unified Music Search & Supabase-First Catalog Pipeline
 *
 * Open-source setup assumptions:
 * - Supabase env vars (server-side only):
 *   - `SUPABASE_URL`: HTTPS project URL (or http://localhost / 127.0.0.1 for local dev)
 *   - `SUPABASE_SECRET_KEY`: required for server-side upserts (never expose to browser)
 *   - `SUPABASE_PUBLISHABLE_KEY`: optional read-only SELECT fallback when secret key is absent
 *   - `SUPABASE_CACHE_TEST_MODE`: set to "true" to auto-tag & upsert YouTube misses (default false)
 *   - `SUPABASE_CACHE_MAX_SAVE`: max new tracks saved per miss (default 5, clamped 1..25)
 * - RLS policy expectation: `anon`/`authenticated` clients can only SELECT `public.playlists`
 *   and active rows in `public.songs`. Writes happen exclusively through this server helper.
 * - Fallback order for track searches:
 *   1) Supabase `public.songs` (normalized title, tags[], search_tags, remix/version clues)
 *   2) Non-quota providers (Audius, Internet Archive, Radio Browser, Jamendo when configured)
 *   3) YouTube Data API v3 fallback ONLY on DB miss -> batched AI tagging -> upsert by `video_id`
 * - Backward-compatible schema handling: if newer columns (`tags`, `is_remix`, `version`,
 *   `duration_sec`, `description`, `search_tags`) have not been migrated yet, queries and
 *   upserts retry cleanly using the base columns for 60 seconds before re-checking.
 */
import {
  archiveProvider,
  audiusProvider,
  jamendoProvider,
  providerRegistry,
  radioProvider,
  youtubeProvider,
} from './registry.ts';
import {
  extractCanonicalYouTubeVideoId,
  generateSongTagsWithAI,
  parseSongQueryHints,
  type GeneratedSongTags,
  type SongQueryHints,
} from './songTagging.ts';
import {
  canConsumeYouTubeQuota,
  checkSearchCooldown,
  markSearchCooldown,
  recordYouTubeQuotaUsage,
} from './youtubeQuota.ts';
import { normalizeSearchCacheKey, youtubeMusicCache } from './youtubeMusicCache.ts';
import type { Album, Artist, Track } from '../../src/types/music.ts';

const SUPABASE_TIMEOUT_MS = 12000;
const SUPABASE_MAX_CONCURRENT_READS = 3;
const SUPABASE_QUERY_CACHE_TTL_MS = 90_000;
const ACCENT_PALETTE = ['#e85d3f', '#b85c4e', '#c97b4a', '#7e8694', '#687e75'];
const SEARCH_FILLER_WORDS = new Set([
  'song',
  'songs',
  'music',
  'track',
  'tracks',
  'audio',
  'video',
  'official',
  'lyrics',
  'lyric',
  'full',
  'hd',
  '4k',
  '8k',
  'feat',
  'ft',
  'version',
  'the',
  'and',
  'for',
  'with',
  'from',
  'play',
  'me',
  'my',
]);

// Temporary backoff flags so the server still works smoothly before running SQL migrations
let searchTagsMissingUntil = 0;
let extendedColsMissingUntil = 0;

type QuerySupabaseResult = {
  rows: SupabaseSongRow[];
  configured: boolean;
  matchMode?: 'exact' | 'tokens';
  log?: string;
};

const supabaseQueryCache = new Map<string, { expiresAt: number; result: QuerySupabaseResult }>();
const inFlightSupabaseQueries = new Map<string, Promise<QuerySupabaseResult>>();
let activeSupabaseReads = 0;
const supabaseReadWaiters: Array<() => void> = [];

async function withSupabaseReadSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeSupabaseReads >= SUPABASE_MAX_CONCURRENT_READS) {
    await new Promise<void>((resolve) => {
      supabaseReadWaiters.push(resolve);
    });
  }
  activeSupabaseReads += 1;
  try {
    return await task();
  } finally {
    activeSupabaseReads = Math.max(0, activeSupabaseReads - 1);
    const next = supabaseReadWaiters.shift();
    if (next) next();
  }
}

function isTransientFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'AbortError' ||
    err.name === 'TimeoutError' ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset')
  );
}

interface SupabaseSongRow {
  video_id: string;
  title: string;
  artist_name: string;
  mood?: string | null;
  search_tags?: string | null;
  tags?: string[] | null;
  is_remix?: boolean | null;
  version?: string | null;
  duration_sec?: number | null;
  description?: string | null;
  status?: string | null;
  fetched_at?: string | null;
}

export interface SearchMusicOptions {
  query: string;
  type?: 'tracks' | 'artists' | 'albums';
  provider?: string;
  limit?: number;
  page?: number;
  reason?: string;
  allowYoutubeFallback?: boolean;
}

export interface SearchMusicResult<T = Track | Artist | Album> {
  items: T[];
  total: number;
  providerId: string;
  page: number;
  hasMore: boolean;
  sourceCounts?: Record<string, number>;
  debugLogs?: string[];
}

interface SupabaseRuntimeConfig {
  url: string | null;
  readKey: string;
  secretKey: string;
  testMode: boolean;
  maxSave: number;
}

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function sanitizeLogValue(value: string, maxLen = 120): string {
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function validateSupabaseUrl(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalHttp) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getSupabaseConfig(): SupabaseRuntimeConfig {
  const url = validateSupabaseUrl(process.env.SUPABASE_URL);
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() ?? '';
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  // Prefer secret key server-side; fall back to publishable key for read-only SELECTs
  const readKey = secretKey || publishableKey;
  const testMode = process.env.SUPABASE_CACHE_TEST_MODE?.trim().toLowerCase() === 'true';
  const rawMax = Number(process.env.SUPABASE_CACHE_MAX_SAVE ?? 5);
  const maxSave = Number.isFinite(rawMax) ? Math.min(Math.max(Math.trunc(rawMax), 1), 25) : 5;
  return { url, readKey, secretKey, testMode, maxSave };
}

function sanitizePostgrestIlikeTerm(raw: string): string {
  // Strip PostgREST filter metacharacters and SQL wildcards to prevent filter injection
  return raw
    .replace(/[(){},*\\"%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function sanitizePostgrestArrayLiteral(raw: string): string {
  // Strict safe token for PostgREST array containment (`tags.cs.{...}`)
  return raw
    .toLowerCase()
    .replace(/[{}(),*"\\%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function extractSearchTokens(safeTerm: string): string[] {
  const rawTokens = safeTerm
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}]+/gu, ''))
    .filter((t) => t.length >= 2);
  const uniqueAll = Array.from(new Set(rawTokens));
  const core = uniqueAll.filter((t) => !SEARCH_FILLER_WORDS.has(t));
  return (core.length > 0 ? core : uniqueAll).slice(0, 6);
}

function isMissingColumnError(status: number, bodyText: string, colHints: string[]): boolean {
  if (status !== 400) return false;
  if (bodyText.includes('PGRST204') || bodyText.includes('42703')) return true;
  return colHints.some((col) => bodyText.includes(col));
}

function buildSupabaseHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: apiKey,
    Accept: 'application/json',
    ...extra,
  };
  // Send Bearer auth for legacy JWT keys; opaque sb_publishable_/sb_secret_ keys authenticate via apikey header
  if (apiKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function supabaseRowToTrack(row: SupabaseSongRow): Track | null {
  const videoId = extractCanonicalYouTubeVideoId(typeof row.video_id === 'string' ? row.video_id : '');
  if (!videoId) return null;
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  const artist = typeof row.artist_name === 'string' ? row.artist_name.trim() : '';
  if (!title || !artist) return null;

  const cleanTags = Array.isArray(row.tags)
    ? row.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 10)
    : undefined;
  const durationSec =
    typeof row.duration_sec === 'number' && Number.isFinite(row.duration_sec) && row.duration_sec > 0
      ? Math.round(row.duration_sec)
      : 0;

  return {
    id: `youtube_${videoId}`,
    providerId: 'youtube',
    providerTrackId: videoId,
    title,
    artist,
    album: 'YouTube Music',
    artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec,
    genre: 'Music',
    mood: typeof row.mood === 'string' && row.mood.trim() ? row.mood.trim() : undefined,
    ...(cleanTags && cleanTags.length > 0 ? { tags: cleanTags } : {}),
    ...(typeof row.is_remix === 'boolean' ? { isRemix: row.is_remix } : {}),
    ...(typeof row.version === 'string' && row.version.trim() ? { version: row.version.trim() } : {}),
    ...(typeof row.description === 'string' && row.description.trim()
      ? { description: row.description.trim().slice(0, 300) }
      : {}),
    availability: 'embed_only',
    streamUrl: `https://www.youtube.com/embed/${videoId}`,
    licenseInfo: 'Official embedded YouTube Music player',
    attribution: 'Music via YouTube',
    accentColor: pickAccent(videoId),
    isDemoSynth: false,
  };
}

function interleaveArrays<T>(groups: T[][]): T[] {
  const out: T[] = [];
  const maxLen = groups.reduce((acc, g) => Math.max(acc, g.length), 0);
  for (let i = 0; i < maxLen; i += 1) {
    for (const group of groups) {
      if (i < group.length) out.push(group[i]);
    }
  }
  return out;
}

function deduplicateSongRows(rows: SupabaseSongRow[]): SupabaseSongRow[] {
  const seen = new Set<string>();
  const unique: SupabaseSongRow[] = [];
  for (const row of rows) {
    const vid = extractCanonicalYouTubeVideoId(typeof row.video_id === 'string' ? row.video_id : '');
    if (!vid || seen.has(vid)) continue;
    seen.add(vid);
    unique.push({ ...row, video_id: vid });
  }
  return unique;
}

function deduplicateYouTubeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const unique: Track[] = [];
  for (const t of tracks) {
    if (t.providerId !== 'youtube') continue;
    const vid = extractCanonicalYouTubeVideoId(t.providerTrackId || t.streamUrl || '');
    if (!vid || seen.has(vid)) continue;
    seen.add(vid);
    unique.push({
      ...t,
      id: `youtube_${vid}`,
      providerTrackId: vid,
      streamUrl: `https://www.youtube.com/embed/${vid}`,
    });
  }
  return unique;
}

interface FetchSongsFlags {
  includeSearchTags: boolean;
  includeExtended: boolean;
}

async function fetchSupabaseSongs(
  orFilter: string,
  limit: number,
  config: SupabaseRuntimeConfig,
  flags: FetchSongsFlags
): Promise<{
  rows: SupabaseSongRow[];
  missingExtended?: boolean;
  missingSearchTags?: boolean;
  errorStatus?: number;
  errorText?: string;
}> {
  const cols = ['video_id', 'title', 'artist_name', 'mood', 'status', 'fetched_at'];
  if (flags.includeSearchTags) cols.push('search_tags');
  if (flags.includeExtended) cols.push('tags', 'is_remix', 'version', 'duration_sec', 'description');

  const params = new URLSearchParams({
    select: cols.join(','),
    status: 'eq.active',
    or: orFilter,
    limit: String(Math.min(Math.max(Math.trunc(limit), 1), 50)),
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SUPABASE_TIMEOUT_MS);
    try {
      const res = await fetch(`${config.url}/rest/v1/songs?${params.toString()}`, {
        method: 'GET',
        headers: buildSupabaseHeaders(config.readKey),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (
          flags.includeExtended &&
          isMissingColumnError(res.status, errText, ['tags', 'is_remix', 'version', 'duration_sec', 'description'])
        ) {
          extendedColsMissingUntil = Date.now() + 60_000;
          return { rows: [], missingExtended: true };
        }
        if (flags.includeSearchTags && isMissingColumnError(res.status, errText, ['search_tags'])) {
          searchTagsMissingUntil = Date.now() + 60_000;
          return { rows: [], missingSearchTags: true };
        }
        return { rows: [], errorStatus: res.status, errorText: errText };
      }
      const data = (await res.json()) as unknown;
      return { rows: Array.isArray(data) ? (data as SupabaseSongRow[]) : [] };
    } catch (err) {
      if (attempt === 0 && isTransientFetchError(err)) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  return { rows: [] };
}

function buildExactOrFilter(safeTerm: string, flags: FetchSongsFlags): string {
  const clauses = [
    `title.ilike.*${safeTerm}*`,
    `artist_name.ilike.*${safeTerm}*`,
    `mood.ilike.*${safeTerm}*`,
  ];
  if (flags.includeSearchTags) {
    clauses.push(`search_tags.ilike.*${safeTerm}*`);
  }
  if (flags.includeExtended) {
    const tagValue = sanitizePostgrestArrayLiteral(safeTerm);
    if (tagValue) {
      clauses.push(`tags.cs.{${tagValue}}`);
    }
  }
  return `(${clauses.join(',')})`;
}

function buildTokenOrFilter(tokens: string[], flags: FetchSongsFlags): string {
  const clauses: string[] = [];
  for (const token of tokens) {
    clauses.push(`title.ilike.*${token}*`, `artist_name.ilike.*${token}*`, `mood.ilike.*${token}*`);
    if (flags.includeSearchTags) {
      clauses.push(`search_tags.ilike.*${token}*`);
    }
    if (flags.includeExtended) {
      clauses.push(`tags.cs.{${token}}`);
    }
  }
  return `(${clauses.join(',')})`;
}

function rankSupabaseCandidates(
  rows: SupabaseSongRow[],
  safeTerm: string,
  tokens: string[],
  hints: SongQueryHints,
  limit: number,
  requireTokenThreshold: boolean
): SupabaseSongRow[] {
  const normQuery = safeTerm.toLowerCase();
  const minHits = tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.6);
  const scored: Array<{ row: SupabaseSongRow; score: number }> = [];

  for (const row of deduplicateSongRows(rows)) {
    const tagList = Array.isArray(row.tags) ? row.tags.map((t) => String(t).toLowerCase()) : [];
    const haystack = [row.title, row.artist_name, row.mood ?? '', row.search_tags ?? '', tagList.join(' ')]
      .join(' ')
      .toLowerCase();
    const titleLower = row.title.toLowerCase();
    const rowVersion = (row.version ?? 'normal').toLowerCase();
    const rowIsRemix = Boolean(row.is_remix) || tagList.includes('remix') || rowVersion === 'remix';

    let hits = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) hits += 1;
    }
    if (requireTokenThreshold && tokens.length >= 2 && hits < minHits) {
      continue;
    }

    let score = hits * 20;
    if (tagList.includes(normQuery)) score += 90;
    if (titleLower === normQuery) score += 85;
    else if (titleLower.includes(normQuery)) score += 45;

    // Align ranking with remix / version clues from the user request
    if (hints.wantsRemix) {
      score += rowIsRemix ? 35 : -18;
    } else if (!hints.hasVariantCue) {
      score += !rowIsRemix && rowVersion === 'normal' ? 18 : -10;
    }

    if (hints.requestedVersion) {
      const targetVer = hints.requestedVersion;
      if (rowVersion === targetVer || tagList.includes(targetVer.replace('_', ' '))) {
        score += 38;
      } else if (targetVer === 'normal' && rowVersion !== 'normal') {
        score -= 18;
      }
    }

    scored.push({ row, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.row);
}

async function querySupabaseSongs(
  query: string,
  limit: number,
  config: SupabaseRuntimeConfig
): Promise<QuerySupabaseResult> {
  if (!config.url || !config.readKey) {
    return { rows: [], configured: false };
  }
  const safeTerm = sanitizePostgrestIlikeTerm(query);
  if (!safeTerm) {
    return { rows: [], configured: true };
  }

  const clampedLimit = Math.min(Math.max(Math.trunc(limit), 1), 25);
  const cacheKey = `${safeTerm.toLowerCase()}::${clampedLimit}`;
  const cached = supabaseQueryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const pending = inFlightSupabaseQueries.get(cacheKey);
  if (pending) {
    return pending;
  }

  const hints = parseSongQueryHints(query);
  const tokens = extractSearchTokens(safeTerm);

  const task = withSupabaseReadSlot(async (): Promise<QuerySupabaseResult> => {
    const flags: FetchSongsFlags = {
      includeSearchTags: Date.now() >= searchTagsMissingUntil,
      includeExtended: Date.now() >= extendedColsMissingUntil,
    };

    const runWithSchemaFallback = async (buildFilter: (f: FetchSongsFlags) => string, fetchLimit: number) => {
      let res = await fetchSupabaseSongs(buildFilter(flags), fetchLimit, config, flags);
      if (res.missingExtended) {
        flags.includeExtended = false;
        res = await fetchSupabaseSongs(buildFilter(flags), fetchLimit, config, flags);
      }
      if (res.missingSearchTags) {
        flags.includeSearchTags = false;
        res = await fetchSupabaseSongs(buildFilter(flags), fetchLimit, config, flags);
      }
      return res;
    };

    try {
      // Pass 1: exact phrase match across title, artist_name, mood, search_tags, and tags[]
      const exactRes = await runWithSchemaFallback((f) => buildExactOrFilter(safeTerm, f), clampedLimit);
      if (exactRes.errorStatus) {
        const log = `[DB READ ERR] q="${sanitizeLogValue(query)}" status=${exactRes.errorStatus} error="${sanitizeLogValue(exactRes.errorText ?? '', 200)}"`;
        console.warn(log);
        return { rows: [], configured: true, log };
      }
      if (exactRes.rows.length > 0) {
        const rankedExact = rankSupabaseCandidates(exactRes.rows, safeTerm, tokens, hints, clampedLimit, false);
        const result: QuerySupabaseResult = { rows: rankedExact, configured: true, matchMode: 'exact' };
        supabaseQueryCache.set(cacheKey, { expiresAt: Date.now() + SUPABASE_QUERY_CACHE_TTL_MS, result });
        return result;
      }

      // Pass 2: multi-token fallback for queries split across title/artist/mood/tags
      if (tokens.length < 2) {
        const emptyResult: QuerySupabaseResult = { rows: [], configured: true };
        supabaseQueryCache.set(cacheKey, { expiresAt: Date.now() + 20_000, result: emptyResult });
        return emptyResult;
      }

      const tokenRes = await runWithSchemaFallback((f) => buildTokenOrFilter(tokens, f), 50);
      if (tokenRes.errorStatus) {
        const log = `[DB READ ERR] q="${sanitizeLogValue(query)}" status=${tokenRes.errorStatus} error="${sanitizeLogValue(tokenRes.errorText ?? '', 200)}"`;
        console.warn(log);
        return { rows: [], configured: true, log };
      }

      const rankedTokens = rankSupabaseCandidates(tokenRes.rows, safeTerm, tokens, hints, clampedLimit, true);
      if (rankedTokens.length > 0) {
        const result: QuerySupabaseResult = { rows: rankedTokens, configured: true, matchMode: 'tokens' };
        supabaseQueryCache.set(cacheKey, { expiresAt: Date.now() + SUPABASE_QUERY_CACHE_TTL_MS, result });
        return result;
      }
      const emptyResult: QuerySupabaseResult = { rows: [], configured: true };
      supabaseQueryCache.set(cacheKey, { expiresAt: Date.now() + 20_000, result: emptyResult });
      return emptyResult;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const log = `[DB READ ERR] q="${sanitizeLogValue(query)}" error="${sanitizeLogValue(message, 200)}"`;
      console.warn(log);
      return { rows: [], configured: true, log };
    }
  }).finally(() => {
    inFlightSupabaseQueries.delete(cacheKey);
    if (supabaseQueryCache.size > 150) {
      const now = Date.now();
      for (const [k, entry] of supabaseQueryCache.entries()) {
        if (entry.expiresAt <= now) supabaseQueryCache.delete(k);
      }
    }
  });

  inFlightSupabaseQueries.set(cacheKey, task);
  return task;
}

async function postSupabaseUpsert(
  rowsToSave: Array<Record<string, unknown>>,
  config: SupabaseRuntimeConfig
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUPABASE_TIMEOUT_MS);
  try {
    return await fetch(`${config.url}/rest/v1/songs?on_conflict=video_id`, {
      method: 'POST',
      headers: buildSupabaseHeaders(config.secretKey, {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      }),
      body: JSON.stringify(rowsToSave),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function applyTagsToTracks(tracks: Track[], tagMap: Map<string, GeneratedSongTags>): Track[] {
  return tracks.map((track) => {
    const tagged = tagMap.get(track.providerTrackId);
    if (!tagged) return track;
    return {
      ...track,
      tags: tagged.tags,
      isRemix: tagged.isRemix,
      version: tagged.version,
    };
  });
}

async function tagAndSaveYouTubeTracksToSupabase(
  query: string,
  ytTracks: Track[],
  config: SupabaseRuntimeConfig
): Promise<{ tracks: Track[]; logs: string[] }> {
  const logs: string[] = [];
  const uniqueTracks = deduplicateYouTubeTracks(ytTracks);
  if (uniqueTracks.length === 0) {
    const log = '[DB SAVE SKIPPED] reason=no_valid_youtube_video_ids';
    console.log(log);
    logs.push(log);
    return { tracks: ytTracks, logs };
  }

  if (!config.url) {
    const log = '[DB SAVE SKIPPED] reason=missing_supabase_url';
    console.log(log);
    logs.push(log);
    return { tracks: uniqueTracks, logs };
  }
  if (!config.secretKey) {
    const log = '[DB SAVE SKIPPED] reason=missing_secret_key';
    console.log(log);
    logs.push(log);
    return { tracks: uniqueTracks, logs };
  }
  if (!config.testMode) {
    const log = '[DB SAVE SKIPPED] reason=test_mode_off';
    console.log(log);
    logs.push(log);
    return { tracks: uniqueTracks, logs };
  }

  const tracksToSave = uniqueTracks.slice(0, config.maxSave);
  // Step: run batched AI metadata tagging before saving canonical rows keyed by video_id
  const { tagMap, log: tagLog } = await generateSongTagsWithAI(tracksToSave, query);
  console.log(tagLog);
  logs.push(tagLog);

  const nowIso = new Date().toISOString();
  const normalizedTag = sanitizePostgrestIlikeTerm(query).toLowerCase().slice(0, 120);
  const includeSearchTags = Date.now() >= searchTagsMissingUntil;
  const includeExtended = Date.now() >= extendedColsMissingUntil;

  const baseRows = tracksToSave.map((t) => {
    const tagged = tagMap.get(t.providerTrackId);
    const row: Record<string, unknown> = {
      video_id: t.providerTrackId,
      title: t.title.slice(0, 300),
      artist_name: t.artist.slice(0, 200),
      mood: t.mood?.trim().slice(0, 80) || null,
      status: 'active',
      fetched_at: nowIso,
    };
    if (includeSearchTags && normalizedTag) {
      row.search_tags = normalizedTag;
    }
    if (includeExtended && tagged) {
      row.tags = tagged.tags;
      row.is_remix = tagged.isRemix;
      row.version = tagged.version;
      row.duration_sec = t.durationSec > 0 ? Math.round(t.durationSec) : null;
      row.description = t.description ? t.description.slice(0, 400) : null;
    }
    return row;
  });

  try {
    let res = await postSupabaseUpsert(baseRows, config);
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const missingExtended =
        includeExtended &&
        isMissingColumnError(res.status, errText, ['tags', 'is_remix', 'version', 'duration_sec', 'description']);
      const missingSearchTags =
        includeSearchTags && isMissingColumnError(res.status, errText, ['search_tags']);

      if (missingExtended || missingSearchTags) {
        if (missingExtended) extendedColsMissingUntil = Date.now() + 60_000;
        if (missingSearchTags) searchTagsMissingUntil = Date.now() + 60_000;
        const fallbackRows = baseRows.map((row) => {
          const copy = { ...row };
          if (missingExtended) {
            delete copy.tags;
            delete copy.is_remix;
            delete copy.version;
            delete copy.duration_sec;
            delete copy.description;
          }
          if (missingSearchTags) {
            delete copy.search_tags;
          }
          return copy;
        });
        res = await postSupabaseUpsert(fallbackRows, config);
        if (!res.ok) {
          const retryErr = await res.text().catch(() => '');
          const log = `[DB SAVE ERR] q="${sanitizeLogValue(query)}" status=${res.status} error="${sanitizeLogValue(retryErr, 240)}"`;
          console.error(log);
          logs.push(log);
          return { tracks: applyTagsToTracks(uniqueTracks, tagMap), logs };
        }
      } else {
        const log = `[DB SAVE ERR] q="${sanitizeLogValue(query)}" status=${res.status} error="${sanitizeLogValue(errText, 240)}"`;
        console.error(log);
        logs.push(log);
        return { tracks: applyTagsToTracks(uniqueTracks, tagMap), logs };
      }
    }

    const summary = tracksToSave
      .map((t) => {
        const tagged = tagMap.get(t.providerTrackId);
        const flag = tagged?.isRemix ? 'remix' : tagged?.version ?? 'normal';
        return `"${sanitizeLogValue(t.title, 36)}"[${flag}]`;
      })
      .join(', ');
    const log = `[DB SAVE] q="${sanitizeLogValue(query)}" saved=${baseRows.length} items=[${summary}]`;
    console.log(log);
    logs.push(log);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const log = `[DB SAVE ERR] q="${sanitizeLogValue(query)}" error="${sanitizeLogValue(message, 240)}"`;
    console.error(log);
    logs.push(log);
  }

  return { tracks: applyTagsToTracks(uniqueTracks, tagMap), logs };
}

export async function searchMusic<T = Track | Artist | Album>(
  options: SearchMusicOptions
): Promise<SearchMusicResult<T>> {
  const q = options.query.trim();
  const type = options.type ?? 'tracks';
  const providerParam = options.provider ?? 'all';
  const limit = Number.isFinite(options.limit) ? Math.min(Math.max(Math.trunc(options.limit ?? 24), 1), 40) : 24;
  const page = Number.isFinite(options.page) ? Math.max(Math.trunc(options.page ?? 1), 1) : 1;
  const reason = sanitizeLogValue(options.reason || 'unspecified', 40);
  const allowYoutubeFallback = options.allowYoutubeFallback !== false;

  if (!q) {
    return { items: [], total: 0, providerId: providerParam, page, hasMore: false };
  }

  const safeLogQ = sanitizeLogValue(q);
  const debugLogs: string[] = [];
  const pushLog = (line: string, level: 'log' | 'warn' = 'log') => {
    debugLogs.push(line);
    if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  pushLog(
    `[SEARCH] reason=${reason} q="${safeLogQ}" type=${type} provider=${providerParam} page=${page} ytFallback=${allowYoutubeFallback}`
  );

  // Targeted single-provider search
  if (providerParam !== 'all') {
    const adapter = providerRegistry.getById(providerParam);
    if (!adapter) {
      throw Object.assign(new Error('Requested music source not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    }
    if (!adapter.isConfigured()) {
      throw Object.assign(
        new Error(`${adapter.name} is not configured yet. Add its secret key in AI Studio Secrets.`),
        { statusCode: 503, code: 'PROVIDER_NOT_CONFIGURED' }
      );
    }
    if (type === 'artists') {
      return { ...((await adapter.searchArtists(q, limit, page)) as SearchMusicResult<T>), debugLogs };
    }
    if (type === 'albums') {
      return { ...((await adapter.searchAlbums(q, limit, page)) as SearchMusicResult<T>), debugLogs };
    }
    if (providerParam === 'youtube') {
      const ytLimit = Math.min(Math.max(Math.trunc(limit), 1), 25);
      const supabaseConfig = getSupabaseConfig();

      if (page === 1) {
        const dbQuery = await querySupabaseSongs(q, ytLimit, supabaseConfig);
        if (dbQuery.log) debugLogs.push(dbQuery.log);
        const dbTracks = dbQuery.rows
          .map(supabaseRowToTrack)
          .filter((t): t is Track => Boolean(t));

        if (dbTracks.length >= 1) {
          pushLog(
            `[DB HIT] q="${safeLogQ}" count=${dbTracks.length} match=${dbQuery.matchMode ?? 'exact'} -> skipping YouTube API`
          );
          return {
            items: dbTracks as unknown as T[],
            total: dbTracks.length,
            providerId: 'youtube',
            page,
            hasMore: false,
            sourceCounts: { supabase: dbTracks.length },
            debugLogs,
          };
        }

        pushLog(
          dbQuery.configured
            ? `[DB MISS] q="${safeLogQ}" -> checking YouTube fallback`
            : `[DB MISS] q="${safeLogQ}" (supabase_not_configured) -> checking YouTube fallback`
        );

        if (!allowYoutubeFallback) {
          pushLog(`[YT SKIPPED] q="${safeLogQ}" reason=yt_fallback_disabled`);
          return {
            items: [],
            total: 0,
            providerId: 'youtube',
            page,
            hasMore: false,
            sourceCounts: {},
            debugLogs,
          };
        }
      }

      const wasCached = Boolean(youtubeMusicCache.getQuery(normalizeSearchCacheKey(q, ytLimit, page)));
      if (!wasCached) {
        const cooldown = checkSearchCooldown(q);
        if (cooldown.coolingDown) {
          pushLog(`[YT COOLDOWN] q="${safeLogQ}" retryAfterMs=${cooldown.retryAfterMs}`);
          return {
            items: [],
            total: 0,
            providerId: 'youtube',
            page,
            hasMore: false,
            sourceCounts: {},
            debugLogs,
          };
        }
        const quota = await canConsumeYouTubeQuota('search.list', 100);
        if (!quota.allowed) {
          pushLog(`[YT QUOTA BLOCKED] q="${safeLogQ}" reason=${quota.reason}`, 'warn');
          return {
            items: [],
            total: 0,
            providerId: 'youtube',
            page,
            hasMore: false,
            sourceCounts: {},
            debugLogs,
          };
        }
        markSearchCooldown(q);
      }

      const result = await youtubeProvider.searchTracks(q, ytLimit, page);
      let ytItems = result.items ?? [];
      if (!wasCached) {
        await recordYouTubeQuotaUsage('search.list', 100);
      }
      pushLog(
        wasCached
          ? `[YT CACHE HIT] q="${safeLogQ}" count=${ytItems.length}`
          : `[YT API FETCH] q="${safeLogQ}" count=${ytItems.length}`
      );
      if (page === 1 && ytItems.length > 0) {
        const saved = await tagAndSaveYouTubeTracksToSupabase(q, ytItems, supabaseConfig);
        ytItems = saved.tracks;
        debugLogs.push(...saved.logs);
      }
      return {
        ...result,
        items: ytItems,
        total: ytItems.length,
        sourceCounts: { youtube: ytItems.length },
        debugLogs,
      } as unknown as SearchMusicResult<T>;
    }
    return { ...((await adapter.searchTracks(q, limit, page)) as SearchMusicResult<T>), debugLogs };
  }

  const activeProviders = providerRegistry.getActive();
  if (activeProviders.length === 0) {
    throw Object.assign(new Error('No music provider is configured yet.'), {
      statusCode: 503,
      code: 'PROVIDER_NOT_CONFIGURED',
    });
  }

  if (type === 'artists') {
    const jobs: Array<Promise<{ items: Artist[]; hasMore: boolean }>> = [
      audiusProvider.searchArtists(q, 10, page),
      archiveProvider.searchArtists(q, 8, page),
    ];
    if (jamendoProvider.isConfigured()) {
      jobs.push(jamendoProvider.searchArtists(q, 10, page));
    }
    const settled = await Promise.allSettled(jobs);
    const groups: Artist[][] = [];
    let hasMore = false;
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        groups.push(s.value.items);
        hasMore = hasMore || s.value.hasMore;
      }
    }
    const items = interleaveArrays(groups).slice(0, limit);
    return { items: items as T[], total: items.length, providerId: 'all', page, hasMore };
  }

  if (type === 'albums') {
    const jobs: Array<Promise<{ items: Album[]; hasMore: boolean }>> = [
      audiusProvider.searchAlbums(q, 10, page),
      archiveProvider.searchAlbums(q, 8, page),
    ];
    if (jamendoProvider.isConfigured()) {
      jobs.push(jamendoProvider.searchAlbums(q, 10, page));
    }
    const settled = await Promise.allSettled(jobs);
    const groups: Album[][] = [];
    let hasMore = false;
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        groups.push(s.value.items);
        hasMore = hasMore || s.value.hasMore;
      }
    }
    const items = interleaveArrays(groups).slice(0, limit);
    return { items: items as T[], total: items.length, providerId: 'all', page, hasMore };
  }

  // Unified track search: Supabase first -> non-quota providers in parallel -> YouTube fallback only on DB miss
  const perSource = Math.max(6, Math.ceil(limit * 0.4));
  const supabaseConfig = getSupabaseConfig();
  const dbLimit = Math.min(Math.max(limit, 1), 25);

  const nonQuotaEntries: Array<{ id: string; promise: Promise<{ items: Track[]; hasMore: boolean }> }> = [
    { id: 'audius', promise: audiusProvider.searchTracks(q, perSource, page) },
    { id: 'archive', promise: archiveProvider.searchTracks(q, Math.min(perSource, 8), page) },
    { id: 'radio', promise: radioProvider.searchTracks(q, Math.min(perSource, 6), page) },
  ];
  if (jamendoProvider.isConfigured()) {
    nonQuotaEntries.push({ id: 'jamendo', promise: jamendoProvider.searchTracks(q, perSource, page) });
  }
  const nonQuotaPromise = Promise.allSettled(nonQuotaEntries.map((e) => e.promise));

  const sourceCounts: Record<string, number> = {};
  const primaryYouTubeGroups: Track[][] = [];
  let hasMore = false;

  // Step 1: Query Supabase public.songs first (only on page 1)
  const dbQuery =
    page === 1
      ? await querySupabaseSongs(q, dbLimit, supabaseConfig)
      : {
          rows: [] as SupabaseSongRow[],
          configured: Boolean(supabaseConfig.url && supabaseConfig.readKey),
          matchMode: undefined as 'exact' | 'tokens' | undefined,
        };
  if ('log' in dbQuery && dbQuery.log) {
    debugLogs.push(dbQuery.log);
  }

  const dbTracks = dbQuery.rows
    .map(supabaseRowToTrack)
    .filter((t): t is Track => Boolean(t));

  if (page === 1 && dbTracks.length >= 1) {
    // Step 2: DB HIT -> skip YouTube API completely
    pushLog(
      `[DB HIT] q="${safeLogQ}" count=${dbTracks.length} match=${dbQuery.matchMode ?? 'exact'} -> skipping YouTube API`
    );
    sourceCounts.supabase = dbTracks.length;
    primaryYouTubeGroups.push(dbTracks);
  } else if (page === 1) {
    // Step 3: DB MISS -> check YouTube fallback -> AI tag -> upsert into Supabase by video_id
    if (!dbQuery.configured) {
      pushLog(`[DB MISS] q="${safeLogQ}" (supabase_not_configured) -> checking YouTube fallback`);
    } else {
      pushLog(`[DB MISS] q="${safeLogQ}" -> checking YouTube fallback`);
    }

    if (!allowYoutubeFallback) {
      pushLog(`[YT SKIPPED] q="${safeLogQ}" reason=yt_fallback_disabled`);
    } else if (!youtubeProvider.isConfigured()) {
      pushLog(`[YT SKIPPED] q="${safeLogQ}" reason=missing_youtube_api_key`);
    } else {
      const ytLimit = Math.min(perSource, 8);
      const ytCacheKey = normalizeSearchCacheKey(q, ytLimit, 1);
      const wasYtCached = Boolean(youtubeMusicCache.getQuery(ytCacheKey));
      let blockedByQuota = false;

      if (!wasYtCached) {
        const cooldown = checkSearchCooldown(q);
        if (cooldown.coolingDown) {
          pushLog(`[YT COOLDOWN] q="${safeLogQ}" retryAfterMs=${cooldown.retryAfterMs}`);
          blockedByQuota = true;
        } else {
          const quota = await canConsumeYouTubeQuota('search.list', 100);
          if (!quota.allowed) {
            pushLog(`[YT QUOTA BLOCKED] q="${safeLogQ}" reason=${quota.reason}`, 'warn');
            blockedByQuota = true;
          } else {
            markSearchCooldown(q);
          }
        }
      }

      if (!blockedByQuota) {
        try {
          const ytResult = await youtubeProvider.searchTracks(q, ytLimit, 1);
          let ytItems = ytResult.items ?? [];
          if (!wasYtCached) {
            await recordYouTubeQuotaUsage('search.list', 100);
          }
          sourceCounts.youtube = ytItems.length;
          pushLog(
            wasYtCached
              ? `[YT CACHE HIT] q="${safeLogQ}" count=${ytItems.length}`
              : `[YT API FETCH] q="${safeLogQ}" count=${ytItems.length}`
          );
          if (ytItems.length > 0) {
            const saved = await tagAndSaveYouTubeTracksToSupabase(q, ytItems, supabaseConfig);
            ytItems = saved.tracks;
            debugLogs.push(...saved.logs);
            primaryYouTubeGroups.push(ytItems);
          }
        } catch (err) {
          sourceCounts.youtube = 0;
          const message = err instanceof Error ? err.message : String(err);
          pushLog(`[YT API ERR] q="${safeLogQ}" error="${sanitizeLogValue(message, 200)}"`, 'warn');
        }
      }
    }
  }

  // Merge/interleave with non-quota providers
  const settled = await nonQuotaPromise;
  const groups: Track[][] = [...primaryYouTubeGroups];
  settled.forEach((s, idx) => {
    const id = nonQuotaEntries[idx].id;
    if (s.status === 'fulfilled') {
      groups.push(s.value.items);
      sourceCounts[id] = s.value.items.length;
      hasMore = hasMore || s.value.hasMore;
    } else {
      sourceCounts[id] = 0;
    }
  });

  const items = interleaveArrays(groups);
  return {
    items: items as T[],
    total: items.length,
    providerId: 'all',
    page,
    hasMore,
    sourceCounts,
    debugLogs,
  };
}
