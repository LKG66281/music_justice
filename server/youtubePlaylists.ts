import {
  canSpendYouTubeQuota,
  isSupabaseCatalogConfigured,
  mapSupabaseSongRowToJusticeTrack,
  recordYouTubeQuotaUsage,
  resolveAndSaveYouTubeSongsBatch,
  supabaseRestFetch,
  type SupabaseSongRow,
  type TrackBatchSaveInput,
} from './supabaseCatalog.ts';
import {
  classifyPlaylistTagsWithAI,
  cleanSongNameFallback,
  verifyAndTagTracksWithAI,
  type AiTaggingStatus,
  type PlaylistRemixType,
  type TrackRemixType,
} from './aiCatalogTagger.ts';
import {
  computeFuzzyMatchScore,
  computePlaylistOverlap,
  derivePlaylistRemixClassification,
  extractYouTubePlaylistId,
} from '../shared/fuzzySearch.ts';
import { inferSongVersion, isValidYouTubeVideoId, mergeSongTags } from '../shared/songDedupe.ts';
import { getYouTubeApiKey } from './env.ts';
import type { JusticeTrack } from './trackAdapter.ts';

export type PlaylistSyncMode = 'mirror' | 'append_only';
export type PlaylistSourceType = 'youtube' | 'manual' | 'ai';

export interface SupabasePlaylistRow {
  id: string;
  name: string;
  source_title: string | null;
  youtube_playlist_id: string | null;
  source_type: PlaylistSourceType;
  sync_mode: PlaylistSyncMode;
  tags: string[] | null;
  mood?: string | null;
  artist?: string | null;
  remix_type?: PlaylistRemixType | null;
  description?: string | null;
  last_synced_at: string | null;
  created_at: string;
}

export interface CatalogPlaylistSummaryDTO {
  id: string;
  name: string;
  source_title: string | null;
  custom_name?: string | null;
  youtube_playlist_id: string | null;
  source_type: PlaylistSourceType;
  sync_mode: PlaylistSyncMode;
  tags: string[];
  mood?: string | null;
  artist?: string | null;
  remix_type?: PlaylistRemixType;
  description?: string | null;
  last_synced_at: string | null;
  created_at: string;
  track_count: number;
}

export interface CatalogPlaylistDetailDTO extends CatalogPlaylistSummaryDTO {
  tracks: Array<JusticeTrack & { position: number; added_at?: string }>;
}

export interface FetchedYouTubePlaylistItem {
  videoId: string;
  title: string;
  artistName: string;
  description?: string | null;
  durationSec?: number | null;
  position: number;
}

export interface FetchedYouTubePlaylistData {
  youtubePlaylistId: string;
  title: string;
  description: string | null;
  items: FetchedYouTubePlaylistItem[];
  source: 'youtube_api' | 'scraper_fallback';
  quotaUnitsUsed: number;
}

export interface ImportYouTubePlaylistResult {
  playlist: CatalogPlaylistDetailDTO;
  importedNewSongs: number;
  reusedExistingSongs: number;
  rejectedNonSongs: number;
  mergedIntoExisting: boolean;
  mergedReason: string | null;
  syncedFromYouTube: boolean;
  quotaUnitsUsed: number;
  aiTagStatus: AiTaggingStatus;
  aiError?: string;
  source: 'youtube_api' | 'scraper_fallback' | 'cache';
}

const DEFAULT_PLAYLIST_SYNC_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours

function getPlaylistSyncTtlMs(): number {
  const raw = Number(process.env.YOUTUBE_PLAYLIST_SYNC_TTL_MS || '');
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PLAYLIST_SYNC_TTL_MS;
}

function decodeHtml(raw: string): string {
  return (raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function parseIsoDuration(iso?: string | null): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!m) return null;
  const total = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}

function parseClockDuration(text?: string | null): number | null {
  if (!text) return null;
  const parts = text.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function normalizeTagList(input?: string[] | string | null): string[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string'
    ? input.split(/[,;\n]/)
    : [];
  return Array.from(
    new Set(
      raw
        .map((t) => String(t).trim().toLowerCase().slice(0, 50))
        .filter(Boolean),
    ),
  ).slice(0, 20);
}

function isQuotaErrorStatus(status: number, body: string): boolean {
  if (status === 429) return true;
  if (status !== 403 && status !== 400) return false;
  return /quotaExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded|quota/i.test(body);
}

function extractYtInitialData(html: string): unknown | null {
  const patterns = [
    /var\s+ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
    /window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/,
    /ytInitialData\s*=\s*(\{[\s\S]*?\});\s*(?:var|const|let|window)/,
  ];
  for (const re of patterns) {
    const match = re.exec(html);
    if (!match?.[1]) continue;
    try {
      return JSON.parse(match[1]);
    } catch {
      // try next pattern
    }
  }
  return null;
}

function collectObjectsByKey(node: unknown, key: string, out: unknown[], limit = 400): void {
  if (!node || typeof node !== 'object' || out.length >= limit) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectObjectsByKey(item, key, out, limit);
      if (out.length >= limit) return;
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  if (key in obj && obj[key] && typeof obj[key] === 'object') {
    out.push(obj[key]);
    if (out.length >= limit) return;
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectObjectsByKey(val, key, out, limit);
      if (out.length >= limit) return;
    }
  }
}

function readRunsText(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const rec = obj as { simpleText?: string; runs?: Array<{ text?: string }> };
  if (typeof rec.simpleText === 'string') return decodeHtml(rec.simpleText);
  if (Array.isArray(rec.runs)) {
    return decodeHtml(rec.runs.map((r) => r?.text || '').join(''));
  }
  return '';
}

function splitTitleArtist(rawTitle: string, channel: string): { title: string; artist: string } {
  const cleanTitle = decodeHtml(rawTitle);
  const cleanChannel = decodeHtml(channel)
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .trim();
  const dashIdx = cleanTitle.indexOf(' - ');
  if (dashIdx > 1 && dashIdx < 50) {
    const artistPart = cleanTitle.slice(0, dashIdx).trim();
    const titlePart = cleanTitle.slice(dashIdx + 3).trim();
    if (artistPart && titlePart) {
      return { title: titlePart, artist: artistPart };
    }
  }
  return { title: cleanTitle, artist: cleanChannel || 'YouTube Music' };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function readLockupVideoItem(node: unknown): {
  videoId: string;
  rawTitle: string;
  rawChannel: string;
  durationSec: number | null;
} | null {
  const rec = node as {
    contentId?: string;
    contentType?: string;
    metadata?: {
      lockupMetadataViewModel?: {
        title?: { content?: string };
        metadata?: {
          contentMetadataViewModel?: {
            metadataRows?: Array<{
              metadataParts?: Array<{ text?: { content?: string } }>;
            }>;
          };
        };
      };
    };
    contentImage?: {
      thumbnailViewModel?: {
        overlays?: Array<{
          thumbnailBottomOverlayViewModel?: {
            badges?: Array<{
              thumbnailBadgeViewModel?: { text?: string };
            }>;
          };
        }>;
      };
    };
  };

  if (rec.contentType && rec.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const videoId = (rec.contentId || '').trim();
  if (!isValidYouTubeVideoId(videoId)) return null;
  const rawTitle = decodeHtml(rec.metadata?.lockupMetadataViewModel?.title?.content || '');
  if (!rawTitle || /^\[(deleted|private) video\]$/i.test(rawTitle)) return null;
  const firstMetaParts =
    rec.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]
      ?.metadataParts || [];
  const rawChannel = decodeHtml(firstMetaParts[0]?.text?.content || '');

  let durationSec: number | null = null;
  for (const overlay of rec.contentImage?.thumbnailViewModel?.overlays || []) {
    for (const badge of overlay?.thumbnailBottomOverlayViewModel?.badges || []) {
      const txt = badge?.thumbnailBadgeViewModel?.text;
      if (txt && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(txt.trim())) {
        durationSec = parseClockDuration(txt.trim());
        break;
      }
    }
    if (durationSec) break;
  }

  return { videoId, rawTitle, rawChannel, durationSec };
}

/**
 * Scrapes a public YouTube playlist HTML page to extract its title, description,
 * and ALL playlist videos from `ytInitialData` (used strictly on quota exhaustion
 * or when `ALLOW_YOUTUBE_SCRAPER_FALLBACK=1` without an API key).
 */
export async function scrapeYouTubePlaylist(
  youtubePlaylistId: string,
): Promise<FetchedYouTubePlaylistData> {
  const url = `https://www.youtube.com/playlist?list=${encodeURIComponent(youtubePlaylistId)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  let html = '';
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Could not load YouTube playlist page (HTTP ${res.status}).`);
    }
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }

  const initialData = extractYtInitialData(html);
  if (!initialData) {
    throw new Error('Could not parse YouTube playlist metadata from page.');
  }

  const metaNodes: unknown[] = [];
  collectObjectsByKey(initialData, 'playlistMetadataRenderer', metaNodes, 2);
  const meta = (metaNodes[0] as { title?: string; description?: string } | undefined) || {};
  const title = decodeHtml(meta.title || '') || `YouTube Playlist (${youtubePlaylistId.slice(0, 10)})`;
  const description = meta.description ? decodeHtml(meta.description).slice(0, 1000) : null;
  const seenIds = new Set<string>();
  const items: FetchedYouTubePlaylistItem[] = [];

  // 1. Modern YouTube playlist pages use `lockupViewModel` (LOCKUP_CONTENT_TYPE_VIDEO)
  const lockupNodes: unknown[] = [];
  collectObjectsByKey(initialData, 'lockupViewModel', lockupNodes, 500);
  for (const node of lockupNodes) {
    const parsed = readLockupVideoItem(node);
    if (!parsed || seenIds.has(parsed.videoId)) continue;
    const { title: parsedTitle, artist } = splitTitleArtist(parsed.rawTitle, parsed.rawChannel);
    seenIds.add(parsed.videoId);
    items.push({
      videoId: parsed.videoId,
      title: parsedTitle || parsed.rawTitle,
      artistName: artist,
      durationSec: parsed.durationSec,
      position: items.length + 1,
    });
  }

  // 2. Classic `playlistVideoRenderer` fallback
  if (items.length === 0) {
    const videoNodes: unknown[] = [];
    collectObjectsByKey(initialData, 'playlistVideoRenderer', videoNodes, 500);
    for (const node of videoNodes) {
      const rec = node as {
        videoId?: string;
        title?: unknown;
        shortBylineText?: unknown;
        lengthSeconds?: string;
        lengthText?: unknown;
      };
      const videoId = (rec.videoId || '').trim();
      if (!isValidYouTubeVideoId(videoId) || seenIds.has(videoId)) continue;
      const rawTitle = readRunsText(rec.title);
      if (!rawTitle || /^\[(deleted|private) video\]$/i.test(rawTitle)) continue;
      const rawChannel = readRunsText(rec.shortBylineText);
      const { title: parsedTitle, artist } = splitTitleArtist(rawTitle, rawChannel);
      const durSec = rec.lengthSeconds
        ? Number(rec.lengthSeconds) || null
        : parseClockDuration(readRunsText(rec.lengthText));
      seenIds.add(videoId);
      items.push({
        videoId,
        title: parsedTitle || rawTitle,
        artistName: artist,
        durationSec: durSec && durSec > 0 ? Math.round(durSec) : null,
        position: items.length + 1,
      });
    }
  }

  // 3. Fallback for Music/Topic auto-generated playlists using `videoRenderer`
  if (items.length === 0) {
    const genericNodes: unknown[] = [];
    collectObjectsByKey(initialData, 'videoRenderer', genericNodes, 250);
    for (const node of genericNodes) {
      const rec = node as {
        videoId?: string;
        title?: unknown;
        ownerText?: unknown;
        longBylineText?: unknown;
        lengthText?: unknown;
      };
      const videoId = (rec.videoId || '').trim();
      if (!isValidYouTubeVideoId(videoId) || seenIds.has(videoId)) continue;
      const rawTitle = readRunsText(rec.title);
      if (!rawTitle) continue;
      const rawChannel = readRunsText(rec.ownerText) || readRunsText(rec.longBylineText);
      const { title: parsedTitle, artist } = splitTitleArtist(rawTitle, rawChannel);
      seenIds.add(videoId);
      items.push({
        videoId,
        title: parsedTitle || rawTitle,
        artistName: artist,
        durationSec: parseClockDuration(readRunsText(rec.lengthText)),
        position: items.length + 1,
      });
    }
  }

  return {
    youtubePlaylistId,
    title,
    description,
    items,
    source: 'scraper_fallback',
    quotaUnitsUsed: 0,
  };
}

/**
 * Fetches playlist metadata + ALL inner videos using metered YouTube Data API v3
 * (`playlists.list` + paginated `playlistItems.list` + `videos.list` ONLY for missing video_ids).
 * Strictly falls back to `scrapeYouTubePlaylist` on quota exhaustion or when
 * `ALLOW_YOUTUBE_SCRAPER_FALLBACK=1` without a key.
 */
export async function fetchYouTubePlaylistData(
  youtubePlaylistId: string,
  options: { existingVideoIds?: Set<string> } = {},
): Promise<FetchedYouTubePlaylistData> {
  const apiKey = getYouTubeApiKey();
  if (!apiKey) {
    if (process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK === '1') {
      return scrapeYouTubePlaylist(youtubePlaylistId);
    }
    throw new Error(
      'YOUTUBE_API_KEY is not configured on the server. Add YOUTUBE_API_KEY or set ALLOW_YOUTUBE_SCRAPER_FALLBACK=1 to import playlists.',
    );
  }

  let quotaUnitsUsed = 0;

  // 1. Metered playlists.list
  const plGate = await canSpendYouTubeQuota('playlists.list', 1);
  if (!plGate.allowed) {
    return scrapeYouTubePlaylist(youtubePlaylistId);
  }

  const plParams = new URLSearchParams({
    part: 'snippet',
    id: youtubePlaylistId,
    key: apiKey,
  });
  const plRes = await fetchWithTimeout(
    `https://www.googleapis.com/youtube/v3/playlists?${plParams.toString()}`,
    {},
    10_000,
  );
  await recordYouTubeQuotaUsage('playlists.list', 1);
  quotaUnitsUsed += 1;

  if (!plRes.ok) {
    const body = await plRes.text().catch(() => '');
    if (isQuotaErrorStatus(plRes.status, body)) {
      return scrapeYouTubePlaylist(youtubePlaylistId);
    }
    throw new Error(`YouTube playlists.list failed (HTTP ${plRes.status}).`);
  }

  const plData = (await plRes.json()) as {
    items?: Array<{ snippet?: { title?: string; description?: string } }>;
  };
  const plMeta = plData.items?.[0]?.snippet;
  if (!plMeta) {
    throw new Error('YouTube playlist was not found or is private.');
  }

  // 2. Paginated metered playlistItems.list (up to 500 items / 10 pages)
  const rawItems: Array<{
    videoId: string;
    title: string;
    channel: string;
    description: string;
    position: number;
  }> = [];
  const seenIds = new Set<string>();
  let pageToken = '';

  for (let page = 0; page < 10; page += 1) {
    const itemGate = await canSpendYouTubeQuota('playlistItems.list', 1);
    if (!itemGate.allowed) {
      if (rawItems.length === 0) return scrapeYouTubePlaylist(youtubePlaylistId);
      break;
    }

    const params = new URLSearchParams({
      part: 'snippet,contentDetails',
      playlistId: youtubePlaylistId,
      maxResults: '50',
      key: apiKey,
    });
    if (pageToken) params.set('pageToken', pageToken);

    const itemsRes = await fetchWithTimeout(
      `https://www.googleapis.com/youtube/v3/playlistItems?${params.toString()}`,
      {},
      10_000,
    );
    await recordYouTubeQuotaUsage('playlistItems.list', 1);
    quotaUnitsUsed += 1;

    if (!itemsRes.ok) {
      const body = await itemsRes.text().catch(() => '');
      if (isQuotaErrorStatus(itemsRes.status, body) && rawItems.length === 0) {
        return scrapeYouTubePlaylist(youtubePlaylistId);
      }
      break;
    }

    const data = (await itemsRes.json()) as {
      nextPageToken?: string;
      items?: Array<{
        snippet?: {
          title?: string;
          videoOwnerChannelTitle?: string;
          channelTitle?: string;
          description?: string;
          resourceId?: { videoId?: string };
        };
        contentDetails?: { videoId?: string };
      }>;
    };

    for (const row of data.items || []) {
      const vid = (row.contentDetails?.videoId || row.snippet?.resourceId?.videoId || '').trim();
      if (!isValidYouTubeVideoId(vid) || seenIds.has(vid)) continue;
      const rawTitle = decodeHtml(row.snippet?.title || '');
      if (!rawTitle || /^(deleted|private) video$/i.test(rawTitle)) continue;
      seenIds.add(vid);
      rawItems.push({
        videoId: vid,
        title: rawTitle,
        channel: row.snippet?.videoOwnerChannelTitle || row.snippet?.channelTitle || '',
        description: (row.snippet?.description || '').slice(0, 1200),
        position: rawItems.length + 1,
      });
    }

    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }

  // 3. Metered videos.list ONLY for video_ids NOT already in Supabase `public.songs`
  const missingIds = rawItems
    .map((r) => r.videoId)
    .filter((id) => !options.existingVideoIds?.has(id));
  const detailById = new Map<string, { durationSec: number | null; description: string | null }>();

  for (let i = 0; i < missingIds.length; i += 50) {
    const chunk = missingIds.slice(i, i + 50);
    const vGate = await canSpendYouTubeQuota('videos.list', 1);
    if (!vGate.allowed) break;
    const vParams = new URLSearchParams({
      part: 'snippet,contentDetails',
      id: chunk.join(','),
      key: apiKey,
    });
    const vRes = await fetchWithTimeout(
      `https://www.googleapis.com/youtube/v3/videos?${vParams.toString()}`,
      {},
      10_000,
    );
    await recordYouTubeQuotaUsage('videos.list', 1);
    quotaUnitsUsed += 1;
    if (!vRes.ok) break;
    const vData = (await vRes.json()) as {
      items?: Array<{
        id?: string;
        snippet?: { description?: string };
        contentDetails?: { duration?: string };
      }>;
    };
    for (const v of vData.items || []) {
      if (!v.id) continue;
      detailById.set(v.id, {
        durationSec: parseIsoDuration(v.contentDetails?.duration),
        description: v.snippet?.description ? v.snippet.description.slice(0, 1200) : null,
      });
    }
  }

  const items: FetchedYouTubePlaylistItem[] = rawItems.map((row) => {
    const { title, artist } = splitTitleArtist(row.title, row.channel);
    const det = detailById.get(row.videoId);
    return {
      videoId: row.videoId,
      title: title || row.title,
      artistName: artist,
      description: det?.description || row.description || null,
      durationSec: det?.durationSec || null,
      position: row.position,
    };
  });

  return {
    youtubePlaylistId,
    title: decodeHtml(plMeta.title || '') || `YouTube Playlist (${youtubePlaylistId.slice(0, 10)})`,
    description: plMeta.description ? decodeHtml(plMeta.description).slice(0, 1000) : null,
    items,
    source: 'youtube_api',
    quotaUnitsUsed,
  };
}

/**
 * Discovers YouTube playlists matching a normal search query (returns playlist IDs + titles).
 * Follows the same API-first, scraper-on-quota-exhaustion rule.
 */
export async function searchYouTubePlaylistsForQuery(
  query: string,
  limit = 3,
): Promise<Array<{ youtubePlaylistId: string; title: string }>> {
  const cleanQ = (query || '').trim();
  if (!cleanQ) return [];
  const safeLimit = Math.max(1, Math.min(5, limit));

  const apiKey = getYouTubeApiKey();
  if (apiKey) {
    const gate = await canSpendYouTubeQuota('search.list', 100);
    if (gate.allowed) {
      const params = new URLSearchParams({
        part: 'snippet',
        type: 'playlist',
        maxResults: String(safeLimit),
        q: cleanQ,
        key: apiKey,
      });
      try {
        const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`);
        await recordYouTubeQuotaUsage('search.list', 100);
        if (res.ok) {
          const data = (await res.json()) as {
            items?: Array<{ id?: { playlistId?: string }; snippet?: { title?: string } }>;
          };
          return (data.items || [])
            .map((it) => ({
              youtubePlaylistId: (it.id?.playlistId || '').trim(),
              title: decodeHtml(it.snippet?.title || ''),
            }))
            .filter((p) => Boolean(extractYouTubePlaylistId(p.youtubePlaylistId) && p.title));
        }
        const body = await res.text().catch(() => '');
        if (!isQuotaErrorStatus(res.status, body)) return [];
      } catch {
        return [];
      }
    }
  } else if (process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK !== '1') {
    return [];
  }

  // Scraper fallback for playlist discovery (`sp=EgIQAw%3D%3D` filters YouTube search to Playlists)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanQ)}&sp=EgIQAw%3D%3D`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      },
    ).finally(() => clearTimeout(timer));
    if (!res.ok) return [];
    const html = await res.text();
    const data = extractYtInitialData(html);
    if (!data) return [];

    const out: Array<{ youtubePlaylistId: string; title: string }> = [];
    const seen = new Set<string>();

    // Modern YouTube playlist search results use `lockupViewModel` (LOCKUP_CONTENT_TYPE_PLAYLIST)
    const lockupNodes: unknown[] = [];
    collectObjectsByKey(data, 'lockupViewModel', lockupNodes, safeLimit * 4);
    for (const n of lockupNodes) {
      const rec = n as {
        contentId?: string;
        contentType?: string;
        metadata?: { lockupMetadataViewModel?: { title?: { content?: string } } };
      };
      if (rec.contentType !== 'LOCKUP_CONTENT_TYPE_PLAYLIST') continue;
      const pid = (rec.contentId || '').trim();
      const title = decodeHtml(rec.metadata?.lockupMetadataViewModel?.title?.content || '');
      if (!pid || seen.has(pid) || !extractYouTubePlaylistId(pid) || !title) continue;
      seen.add(pid);
      out.push({ youtubePlaylistId: pid, title });
      if (out.length >= safeLimit) break;
    }

    // Legacy `playlistRenderer` fallback
    if (out.length < safeLimit) {
      const nodes: unknown[] = [];
      collectObjectsByKey(data, 'playlistRenderer', nodes, safeLimit * 3);
      for (const n of nodes) {
        const rec = n as { playlistId?: string; title?: unknown };
        const pid = (rec.playlistId || '').trim();
        const title = readRunsText(rec.title);
        if (!pid || seen.has(pid) || !extractYouTubePlaylistId(pid) || !title) continue;
        seen.add(pid);
        out.push({ youtubePlaylistId: pid, title });
        if (out.length >= safeLimit) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchExistingSongIdSet(videoIds: string[]): Promise<Map<string, SupabaseSongRow>> {
  const out = new Map<string, SupabaseSongRow>();
  if (!isSupabaseCatalogConfigured() || videoIds.length === 0) return out;
  for (let i = 0; i < videoIds.length; i += 60) {
    const chunk = videoIds.slice(i, i + 60);
    const params = new URLSearchParams();
    params.set('select', 'video_id,title,artist_name,duration_sec,is_remix,version,tags');
    params.set('video_id', `in.(${chunk.join(',')})`);
    const res = await supabaseRestFetch(`/rest/v1/songs?${params.toString()}`, { method: 'GET' });
    if (!res || !res.ok) continue;
    const rows = (await res.json().catch(() => [])) as SupabaseSongRow[];
    for (const r of rows) {
      if (r?.video_id) out.set(r.video_id.trim(), r);
    }
  }
  return out;
}

async function fetchAllPlaylistRows(): Promise<SupabasePlaylistRow[]> {
  if (!isSupabaseCatalogConfigured()) return [];
  const extendedSelect =
    'id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,mood,artist,remix_type,description,last_synced_at,created_at';
  const baseSelect =
    'id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at';

  let res = await supabaseRestFetch(
    `/rest/v1/playlists?select=${extendedSelect}&order=created_at.desc&limit=300`,
    { method: 'GET' },
  );
  if (res && res.status === 400) {
    res = await supabaseRestFetch(
      `/rest/v1/playlists?select=${baseSelect}&order=created_at.desc&limit=300`,
      { method: 'GET' },
    );
  }
  if (!res || !res.ok) return [];
  const rows = (await res.json().catch(() => [])) as SupabasePlaylistRow[];
  return Array.isArray(rows) ? rows : [];
}

async function fetchAllPlaylistItemLinks(): Promise<Map<string, string[]>> {
  const byPlaylist = new Map<string, string[]>();
  if (!isSupabaseCatalogConfigured()) return byPlaylist;
  const res = await supabaseRestFetch(
    '/rest/v1/playlist_items?select=playlist_id,song_video_id,position&order=position.asc&limit=10000',
    { method: 'GET' },
  );
  if (!res || !res.ok) return byPlaylist;
  const rows = (await res.json().catch(() => [])) as Array<{
    playlist_id: string;
    song_video_id: string;
    position: number;
  }>;
  for (const r of rows) {
    if (!r.playlist_id || !r.song_video_id) continue;
    const list = byPlaylist.get(r.playlist_id) || [];
    list.push(r.song_video_id);
    byPlaylist.set(r.playlist_id, list);
  }
  return byPlaylist;
}

async function fetchUserAliasesMap(userId?: string | null): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!userId || !isSupabaseCatalogConfigured()) return map;
  const res = await supabaseRestFetch(
    `/rest/v1/user_playlists?select=playlist_id,custom_name&user_id=eq.${encodeURIComponent(userId)}`,
    { method: 'GET' },
  );
  if (!res || !res.ok) return map;
  const rows = (await res.json().catch(() => [])) as Array<{
    playlist_id: string;
    custom_name: string;
  }>;
  for (const r of rows) {
    if (r.playlist_id && r.custom_name) map.set(r.playlist_id, r.custom_name);
  }
  return map;
}

async function upsertUserPlaylistAlias(
  userId: string,
  playlistId: string,
  customName: string,
): Promise<void> {
  if (!userId || !playlistId || !customName.trim() || !isSupabaseCatalogConfigured()) return;
  await supabaseRestFetch('/rest/v1/user_playlists?on_conflict=user_id,playlist_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      user_id: userId,
      playlist_id: playlistId,
      custom_name: customName.trim().slice(0, 120),
      updated_at: new Date().toISOString(),
    }),
  });
}

async function insertPlaylistWithMigrationFallback(
  payload: Record<string, unknown>,
): Promise<SupabasePlaylistRow> {
  let res = await supabaseRestFetch('/rest/v1/playlists', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(payload),
  });
  if (res && res.status === 400) {
    // Graceful fallback if migration 005 columns aren't added yet
    const { mood, artist, remix_type, description, ...base } = payload;
    res = await supabaseRestFetch('/rest/v1/playlists', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(base),
    });
  }
  if (!res || !res.ok) {
    const body = res ? await res.text().catch(() => '') : '';
    throw new Error(`Could not save playlist (${res?.status || 'network'}): ${body.slice(0, 140)}`);
  }
  const rows = (await res.json()) as SupabasePlaylistRow[];
  if (!rows?.[0]) throw new Error('Playlist insert returned no row.');
  return rows[0];
}

async function patchPlaylistWithMigrationFallback(
  playlistId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  let res = await supabaseRestFetch(`/rest/v1/playlists?id=eq.${encodeURIComponent(playlistId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });
  if (res && res.status === 400) {
    const { mood, artist, remix_type, description, ...base } = patch;
    if (Object.keys(base).length > 0) {
      await supabaseRestFetch(`/rest/v1/playlists?id=eq.${encodeURIComponent(playlistId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(base),
      });
    }
  }
}

async function syncPlaylistJunctionItems(
  playlistId: string,
  orderedCanonicalVideoIds: string[],
  syncMode: PlaylistSyncMode,
): Promise<void> {
  const uniqueOrdered: string[] = [];
  const seen = new Set<string>();
  for (const vid of orderedCanonicalVideoIds) {
    const clean = (vid || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    uniqueOrdered.push(clean);
  }

  if (syncMode === 'mirror') {
    await supabaseRestFetch(
      `/rest/v1/playlist_items?playlist_id=eq.${encodeURIComponent(playlistId)}`,
      { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
    );
    if (uniqueOrdered.length === 0) return;
    const rows = uniqueOrdered.map((vid, idx) => ({
      playlist_id: playlistId,
      song_video_id: vid,
      position: idx + 1,
    }));
    const insertRes = await supabaseRestFetch(
      '/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(rows),
      },
    );
    if (!insertRes || !insertRes.ok) {
      const body = insertRes ? await insertRes.text().catch(() => '') : '';
      throw new Error(
        `Failed to link tracks in playlist_items (HTTP ${insertRes?.status || 'network'}): ${body.slice(0, 140)}`,
      );
    }
    return;
  }

  // append_only: keep existing links & positions, only link missing canonical songs
  const existingRes = await supabaseRestFetch(
    `/rest/v1/playlist_items?select=song_video_id,position&playlist_id=eq.${encodeURIComponent(playlistId)}&order=position.asc`,
    { method: 'GET' },
  );
  const existingRows =
    existingRes && existingRes.ok
      ? ((await existingRes.json().catch(() => [])) as Array<{
          song_video_id: string;
          position: number;
        }>)
      : [];
  const existingSet = new Set(existingRows.map((r) => r.song_video_id));
  let maxPos = existingRows.reduce((m, r) => Math.max(m, Number(r.position || 0)), 0);

  const toAdd = uniqueOrdered
    .filter((vid) => !existingSet.has(vid))
    .map((vid) => ({
      playlist_id: playlistId,
      song_video_id: vid,
      position: ++maxPos,
    }));

  if (toAdd.length > 0) {
    const addRes = await supabaseRestFetch(
      '/rest/v1/playlist_items?on_conflict=playlist_id,song_video_id',
      {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify(toAdd),
      },
    );
    if (!addRes || !addRes.ok) {
      const body = addRes ? await addRes.text().catch(() => '') : '';
      throw new Error(
        `Failed to append tracks to playlist_items (HTTP ${addRes?.status || 'network'}): ${body.slice(0, 140)}`,
      );
    }
  }
}

export async function listCatalogPlaylists(userId?: string | null): Promise<CatalogPlaylistSummaryDTO[]> {
  if (!isSupabaseCatalogConfigured()) return [];
  const [rows, itemLinks, aliasMap] = await Promise.all([
    fetchAllPlaylistRows(),
    fetchAllPlaylistItemLinks(),
    fetchUserAliasesMap(userId),
  ]);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    source_title: row.source_title,
    custom_name: aliasMap.get(row.id) || null,
    youtube_playlist_id: row.youtube_playlist_id,
    source_type: row.source_type,
    sync_mode: row.sync_mode,
    tags: Array.isArray(row.tags) ? row.tags : [],
    mood: row.mood || null,
    artist: row.artist || null,
    remix_type: (row.remix_type as PlaylistRemixType) || 'normal',
    description: row.description || null,
    last_synced_at: row.last_synced_at,
    created_at: row.created_at,
    track_count: (itemLinks.get(row.id) || []).length,
  }));
}

export async function getCatalogPlaylistDetail(
  playlistId: string,
  userId?: string | null,
): Promise<CatalogPlaylistDetailDTO | null> {
  if (!isSupabaseCatalogConfigured()) return null;
  const extendedSelect =
    'id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,mood,artist,remix_type,description,last_synced_at,created_at';
  const baseSelect =
    'id,name,source_title,youtube_playlist_id,source_type,sync_mode,tags,last_synced_at,created_at';

  let plRes = await supabaseRestFetch(
    `/rest/v1/playlists?select=${extendedSelect}&id=eq.${encodeURIComponent(playlistId)}&limit=1`,
    { method: 'GET' },
  );
  if (plRes && plRes.status === 400) {
    plRes = await supabaseRestFetch(
      `/rest/v1/playlists?select=${baseSelect}&id=eq.${encodeURIComponent(playlistId)}&limit=1`,
      { method: 'GET' },
    );
  }
  if (!plRes || !plRes.ok) return null;
  const plRows = (await plRes.json().catch(() => [])) as SupabasePlaylistRow[];
  const row = plRows[0];
  if (!row) return null;

  const [itemsRes, aliasMap] = await Promise.all([
    supabaseRestFetch(
      `/rest/v1/playlist_items?select=song_video_id,position,added_at&playlist_id=eq.${encodeURIComponent(playlistId)}&order=position.asc`,
      { method: 'GET' },
    ),
    fetchUserAliasesMap(userId),
  ]);
  const links =
    itemsRes && itemsRes.ok
      ? ((await itemsRes.json().catch(() => [])) as Array<{
          song_video_id: string;
          position: number;
          added_at?: string;
        }>)
      : [];

  const songIds = links.map((l) => l.song_video_id).filter(Boolean);
  const songById = new Map<string, SupabaseSongRow>();
  const extSongCols =
    'video_id,title,song_name,artist_name,mood,search_tags,tags,is_remix,track_type,ai_verified,version,duration_sec,description,status,fetched_at';
  const baseSongCols =
    'video_id,title,artist_name,mood,search_tags,tags,is_remix,version,duration_sec,description,status,fetched_at';

  for (let i = 0; i < songIds.length; i += 60) {
    const chunk = songIds.slice(i, i + 60);
    let sRes = await supabaseRestFetch(
      `/rest/v1/songs?select=${extSongCols}&video_id=in.(${chunk.join(',')})`,
      { method: 'GET' },
    );
    if (sRes && sRes.status === 400) {
      sRes = await supabaseRestFetch(
        `/rest/v1/songs?select=${baseSongCols}&video_id=in.(${chunk.join(',')})`,
        { method: 'GET' },
      );
    }
    if (!sRes || !sRes.ok) continue;
    const sRows = (await sRes.json().catch(() => [])) as SupabaseSongRow[];
    for (const s of sRows) {
      if (s?.video_id) songById.set(s.video_id.trim(), s);
    }
  }

  const tracks: Array<JusticeTrack & { position: number; added_at?: string }> = [];
  for (const link of links) {
    const sRow = songById.get(link.song_video_id);
    if (!sRow) continue;
    tracks.push({
      ...mapSupabaseSongRowToJusticeTrack(sRow),
      position: link.position,
      added_at: link.added_at,
    });
  }

  return {
    id: row.id,
    name: row.name,
    source_title: row.source_title,
    custom_name: aliasMap.get(row.id) || null,
    youtube_playlist_id: row.youtube_playlist_id,
    source_type: row.source_type,
    sync_mode: row.sync_mode,
    tags: Array.isArray(row.tags) ? row.tags : [],
    mood: row.mood || null,
    artist: row.artist || null,
    remix_type: (row.remix_type as PlaylistRemixType) || 'normal',
    description: row.description || null,
    last_synced_at: row.last_synced_at,
    created_at: row.created_at,
    track_count: tracks.length,
    tracks,
  };
}

/**
 * Full end-to-end YouTube Playlist Import / Merge / AI-Tagging pipeline:
 *  1. Checks cache TTL for already-imported `youtube_playlist_id` (unless `forceSync`).
 *  2. Fetches playlist metadata + ALL inner videos (API first; scraper on quota exhaustion).
 *  3. Runs AI Save Verification & Tagging on fetched tracks (`song_name`, `type: normal|remix`, `ai_verified`).
 *  4. Deduplicates every song against `public.songs` before insert (never creates duplicate rows).
 *  5. Checks existing playlists for near-duplicate overlap (Jaccard >= 0.78 or containment >= 0.85):
 *     if matched, merges into the existing playlist instead of saving a duplicate!
 *  6. Classifies playlist tags via AI (`mood`, `artist`, `remix: normal|remix|semi`).
 *  7. Links ALL songs strictly through the `public.playlist_items` junction table.
 */
export async function importOrSyncYouTubePlaylist(input: {
  youtubePlaylistIdOrUrl: string;
  customName?: string;
  tags?: string[] | string;
  syncMode?: PlaylistSyncMode;
  forceSync?: boolean;
  userId?: string | null;
  searchContext?: string;
}): Promise<ImportYouTubePlaylistResult> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be configured to import shared catalog playlists.');
  }

  const youtubePlaylistId = extractYouTubePlaylistId(input.youtubePlaylistIdOrUrl);
  if (!youtubePlaylistId) {
    throw new Error('Invalid YouTube playlist URL or ID. Paste a full playlist link (?list=PL...) or playlist ID.');
  }

  const syncMode: PlaylistSyncMode = input.syncMode === 'mirror' ? 'mirror' : 'append_only';
  const userTags = normalizeTagList(input.tags);

  const existingPlaylists = await fetchAllPlaylistRows();
  const existingByYtId = existingPlaylists.find(
    (p) => p.youtube_playlist_id && p.youtube_playlist_id.trim() === youtubePlaylistId,
  );

  // Return cached playlist if synced recently and not forced
  if (
    existingByYtId &&
    !input.forceSync &&
    existingByYtId.last_synced_at &&
    Date.now() - new Date(existingByYtId.last_synced_at).getTime() < getPlaylistSyncTtlMs()
  ) {
    if (input.userId && input.customName?.trim()) {
      await upsertUserPlaylistAlias(input.userId, existingByYtId.id, input.customName);
    }
    const detail = await getCatalogPlaylistDetail(existingByYtId.id, input.userId);
    if (detail) {
      return {
        playlist: detail,
        importedNewSongs: 0,
        reusedExistingSongs: detail.track_count,
        rejectedNonSongs: 0,
        mergedIntoExisting: false,
        mergedReason: null,
        syncedFromYouTube: false,
        quotaUnitsUsed: 0,
        aiTagStatus: 'verified',
        source: 'cache',
      };
    }
  }

  const fetched = await fetchYouTubePlaylistData(youtubePlaylistId, {
    existingVideoIds: new Set(),
  });
  if (fetched.items.length === 0) {
    throw new Error(
      `No playable videos found in "${fetched.title}". Make sure the playlist is Public or Unlisted (not Private or empty).`,
    );
  }
  const existingSongRows = await fetchExistingSongIdSet(fetched.items.map((it) => it.videoId));

  // AI-verify & tag tracks that are NOT yet in the DB (or all if unverified)
  const tracksNeedingAi = fetched.items.filter((it) => !existingSongRows.has(it.videoId));
  let aiTagStatus: AiTaggingStatus = 'verified';
  let aiError: string | undefined;
  let rejectedNonSongs = 0;

  const aiByVideoId = new Map<
    string,
    { isValidSong: boolean; songName: string; type: TrackRemixType; tags: string[] }
  >();
  if (tracksNeedingAi.length > 0) {
    const aiRes = await verifyAndTagTracksWithAI(
      tracksNeedingAi.map((it) => ({
        videoId: it.videoId,
        title: it.title,
        artistName: it.artistName,
        description: it.description,
        durationSec: it.durationSec,
      })),
    );
    aiTagStatus = aiRes.status;
    aiError = aiRes.error;
    for (const r of aiRes.results) {
      aiByVideoId.set(r.videoId, {
        isValidSong: r.isValidSong,
        songName: r.songName,
        type: r.type,
        tags: r.tags,
      });
    }
  }

  const verifiedBatch: TrackBatchSaveInput[] = [];
  const innerTrackTypesForPlaylist: Array<{
    songName: string;
    artistName: string;
    type: TrackRemixType;
  }> = [];

  for (const item of fetched.items) {
    const existing = existingSongRows.get(item.videoId);
    const aiCheck = aiByVideoId.get(item.videoId);

    // Reject videos explicitly flagged as non-music by AI verification
    if (!existing && aiTagStatus === 'verified' && aiCheck && !aiCheck.isValidSong) {
      rejectedNonSongs += 1;
      continue;
    }

    const version = inferSongVersion(item.title);
    const fallbackType: TrackRemixType =
      existing?.is_remix || version === 'remix' || /\b(remix|mashup|slowed|nightcore|flip)\b/i.test(item.title)
        ? 'remix'
        : 'normal';
    const trackType: TrackRemixType = aiCheck?.type || fallbackType;
    const songName = aiCheck?.songName || cleanSongNameFallback(item.title);

    verifiedBatch.push({
      videoId: item.videoId,
      title: item.title,
      songName,
      artistName: item.artistName,
      providerId: 'youtube',
      description: item.description,
      durationSec: item.durationSec,
      version,
      isRemix: trackType === 'remix',
      trackType,
      aiVerified: aiTagStatus === 'verified' && Boolean(aiCheck),
      tags: mergeSongTags(aiCheck?.tags || [], userTags),
    });

    innerTrackTypesForPlaylist.push({
      songName,
      artistName: item.artistName,
      type: trackType,
    });
  }

  if (verifiedBatch.length === 0) {
    throw new Error(
      `All ${fetched.items.length} video(s) in "${fetched.title}" were skipped as non-music tracks.`,
    );
  }

  // Deduplicate & insert only genuinely new song rows; resolve canonical video_ids for junction links
  const { stats: saveStats, canonicalByInputVideoId } = await resolveAndSaveYouTubeSongsBatch(
    verifiedBatch,
    input.searchContext || fetched.title,
  );
  if (saveStats.error) {
    throw new Error(`Could not save songs to Supabase (${saveStats.error}).`);
  }

  const orderedCanonicalIds = verifiedBatch
    .map((t) => canonicalByInputVideoId.get(t.videoId) || t.videoId)
    .filter((id, idx, arr) => Boolean(id) && arr.indexOf(id) === idx);

  // Near-duplicate playlist merge detection
  let targetPlaylist: SupabasePlaylistRow | undefined = existingByYtId;
  let mergedIntoExisting = false;
  let mergedReason: string | null = null;

  if (!targetPlaylist && orderedCanonicalIds.length > 0) {
    const allLinks = await fetchAllPlaylistItemLinks();
    let bestOverlap: { playlist: SupabasePlaylistRow; jaccard: number; containment: number; sharedCount: number } | null = null;

    for (const candidatePl of existingPlaylists) {
      const candidateIds = allLinks.get(candidatePl.id) || [];
      if (candidateIds.length === 0) continue;
      const overlap = computePlaylistOverlap(orderedCanonicalIds, candidateIds);
      if (overlap.isNearDuplicate) {
        if (!bestOverlap || overlap.jaccard > bestOverlap.jaccard) {
          bestOverlap = {
            playlist: candidatePl,
            jaccard: overlap.jaccard,
            containment: overlap.containment,
            sharedCount: overlap.sharedCount,
          };
        }
      }
    }

    if (bestOverlap) {
      targetPlaylist = bestOverlap.playlist;
      mergedIntoExisting = true;
      mergedReason = `Merged into "${bestOverlap.playlist.name}" (${bestOverlap.sharedCount} shared tracks, ${Math.round(bestOverlap.jaccard * 100)}% overlap).`;
    }
  }

  // AI playlist classification (mood, artist, remix: normal | remix | semi)
  const playlistAi = await classifyPlaylistTagsWithAI({
    title: fetched.title,
    description: fetched.description,
    tracks: innerTrackTypesForPlaylist,
  });
  const deterministicRemix = derivePlaylistRemixClassification(
    innerTrackTypesForPlaylist.map((t) => t.type),
  );
  const combinedTags = mergeSongTags(
    mergeSongTags(targetPlaylist?.tags || [], userTags),
    playlistAi.tags,
  );
  const nowIso = new Date().toISOString();

  if (targetPlaylist) {
    const effectiveSyncMode: PlaylistSyncMode = mergedIntoExisting ? 'append_only' : syncMode;
    await patchPlaylistWithMigrationFallback(targetPlaylist.id, {
      source_title: targetPlaylist.source_title || fetched.title,
      tags: combinedTags,
      mood: playlistAi.mood || targetPlaylist.mood || null,
      artist: playlistAi.artist || targetPlaylist.artist || 'mixed',
      remix_type: deterministicRemix,
      description: fetched.description || targetPlaylist.description || null,
      last_synced_at: nowIso,
      ...(existingByYtId ? { sync_mode: syncMode } : {}),
    });
    await syncPlaylistJunctionItems(targetPlaylist.id, orderedCanonicalIds, effectiveSyncMode);
  } else {
    targetPlaylist = await insertPlaylistWithMigrationFallback({
      name: fetched.title.slice(0, 200),
      source_title: fetched.title.slice(0, 200),
      youtube_playlist_id: youtubePlaylistId,
      source_type: 'youtube',
      sync_mode: syncMode,
      tags: combinedTags,
      mood: playlistAi.mood || null,
      artist: playlistAi.artist || 'mixed',
      remix_type: deterministicRemix,
      description: fetched.description,
      last_synced_at: nowIso,
    });
    await syncPlaylistJunctionItems(targetPlaylist.id, orderedCanonicalIds, 'mirror');
  }

  if (input.userId && input.customName?.trim()) {
    await upsertUserPlaylistAlias(input.userId, targetPlaylist.id, input.customName);
  }

  const finalDetail = await getCatalogPlaylistDetail(targetPlaylist.id, input.userId);
  if (!finalDetail) {
    throw new Error('Playlist saved but could not be reloaded.');
  }

  return {
    playlist: finalDetail,
    importedNewSongs: saveStats.inserted,
    reusedExistingSongs: saveStats.skippedDuplicate,
    rejectedNonSongs,
    mergedIntoExisting,
    mergedReason,
    syncedFromYouTube: true,
    quotaUnitsUsed: fetched.quotaUnitsUsed,
    aiTagStatus: aiTagStatus === 'verified' ? playlistAi.status : aiTagStatus,
    aiError: aiError || playlistAi.error,
    source: fetched.source,
  };
}

export async function createManualCatalogPlaylist(input: {
  name: string;
  tags?: string[] | string;
  syncMode?: PlaylistSyncMode;
  sourceType?: 'manual' | 'ai';
  videoIds?: string[];
  userId?: string | null;
}): Promise<CatalogPlaylistDetailDTO> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('Supabase is not configured on the server.');
  }
  const name = (input.name || '').trim().slice(0, 200);
  if (!name) throw new Error('Playlist name is required.');

  const tags = normalizeTagList(input.tags);
  const created = await insertPlaylistWithMigrationFallback({
    name,
    source_title: name,
    youtube_playlist_id: null,
    source_type: input.sourceType === 'ai' ? 'ai' : 'manual',
    sync_mode: input.syncMode === 'mirror' ? 'mirror' : 'append_only',
    tags,
    remix_type: 'normal',
    last_synced_at: null,
  });

  if (Array.isArray(input.videoIds) && input.videoIds.length > 0) {
    await syncPlaylistJunctionItems(
      created.id,
      input.videoIds.filter((id) => isValidYouTubeVideoId(id)),
      'mirror',
    );
  }

  const detail = await getCatalogPlaylistDetail(created.id, input.userId);
  if (!detail) throw new Error('Could not reload created playlist.');
  return detail;
}

export async function updateCatalogPlaylist(
  playlistId: string,
  patch: {
    name?: string;
    customName?: string;
    tags?: string[] | string;
    syncMode?: PlaylistSyncMode;
  },
  userId?: string | null,
): Promise<CatalogPlaylistDetailDTO> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('Supabase is not configured on the server.');
  }
  if (patch.customName?.trim() && userId) {
    await upsertUserPlaylistAlias(userId, playlistId, patch.customName.trim());
  }
  const dbPatch: Record<string, unknown> = {};
  if (patch.name?.trim()) dbPatch.name = patch.name.trim().slice(0, 200);
  if (patch.tags !== undefined) dbPatch.tags = normalizeTagList(patch.tags);
  if (patch.syncMode === 'mirror' || patch.syncMode === 'append_only') {
    dbPatch.sync_mode = patch.syncMode;
  }
  if (Object.keys(dbPatch).length > 0) {
    await patchPlaylistWithMigrationFallback(playlistId, dbPatch);
  }
  const detail = await getCatalogPlaylistDetail(playlistId, userId);
  if (!detail) throw new Error('Playlist not found.');
  return detail;
}

export async function deleteCatalogPlaylist(playlistId: string): Promise<void> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('Supabase is not configured on the server.');
  }
  const res = await supabaseRestFetch(
    `/rest/v1/playlists?id=eq.${encodeURIComponent(playlistId)}`,
    { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
  );
  if (!res || !res.ok) {
    throw new Error(`Could not delete playlist (HTTP ${res?.status || 'network'}).`);
  }
}

export async function removeCatalogPlaylistTrack(
  playlistId: string,
  videoId: string,
  userId?: string | null,
): Promise<CatalogPlaylistDetailDTO> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('Supabase is not configured on the server.');
  }
  await supabaseRestFetch(
    `/rest/v1/playlist_items?playlist_id=eq.${encodeURIComponent(playlistId)}&song_video_id=eq.${encodeURIComponent(videoId)}`,
    { method: 'DELETE', headers: { Prefer: 'return=minimal' } },
  );
  const detail = await getCatalogPlaylistDetail(playlistId, userId);
  if (!detail) throw new Error('Playlist not found.');
  return detail;
}

export async function reorderCatalogPlaylistItems(
  playlistId: string,
  orderedVideoIds: string[],
  userId?: string | null,
): Promise<CatalogPlaylistDetailDTO> {
  if (!isSupabaseCatalogConfigured()) {
    throw new Error('Supabase is not configured on the server.');
  }
  await syncPlaylistJunctionItems(playlistId, orderedVideoIds, 'mirror');
  const detail = await getCatalogPlaylistDetail(playlistId, userId);
  if (!detail) throw new Error('Playlist not found.');
  return detail;
}

export async function resolveCatalogPlaylistFuzzy(input: {
  query: string;
  seedVideoId?: string;
  tags?: string[];
}): Promise<{
  mode: 'seed_auto_queue' | 'playlist_match' | 'low_coverage';
  winner: CatalogPlaylistDetailDTO | null;
  orderedTracks: JusticeTrack[];
  ranked: Array<{ playlist: CatalogPlaylistSummaryDTO; score: number; reasons: string[] }>;
  matchReason: string;
  lowCoverage: boolean;
}> {
  const summaries = await listCatalogPlaylists(null);
  if (summaries.length === 0) {
    return {
      mode: 'low_coverage',
      winner: null,
      orderedTracks: [],
      ranked: [],
      matchReason: 'No shared catalog playlists imported yet.',
      lowCoverage: true,
    };
  }

  const allLinks = await fetchAllPlaylistItemLinks();
  const ranked = summaries
    .map((pl) => {
      const match = computeFuzzyMatchScore(input.query || '', {
        title: `${pl.name} ${pl.source_title || ''}`.trim(),
        artist: pl.artist || '',
        mood: pl.mood || '',
        tags: [...(pl.tags || []), pl.remix_type || ''],
      });
      const reasons: string[] = [];
      let score = match.score;
      if (match.score >= 30) reasons.push(`fuzzy match (${match.score}%)`);
      if (input.seedVideoId && (allLinks.get(pl.id) || []).includes(input.seedVideoId)) {
        score += 40;
        reasons.push('contains seed track');
      }
      if (Array.isArray(input.tags)) {
        const tagSet = new Set(pl.tags.map((t) => t.toLowerCase()));
        const shared = input.tags.filter((t) => tagSet.has(t.toLowerCase())).length;
        if (shared > 0) {
          score += shared * 15;
          reasons.push(`${shared} shared tag(s)`);
        }
      }
      return { playlist: pl, score, reasons };
    })
    .filter((entry) => entry.score >= 35)
    .sort((a, b) => b.score - a.score);

  const top = ranked[0];
  if (!top) {
    return {
      mode: 'low_coverage',
      winner: null,
      orderedTracks: [],
      ranked: [],
      matchReason: 'No matching shared playlist found.',
      lowCoverage: true,
    };
  }

  const winner = await getCatalogPlaylistDetail(top.playlist.id, null);
  const orderedTracks = winner?.tracks || [];
  return {
    mode: input.seedVideoId && top.reasons.includes('contains seed track') ? 'seed_auto_queue' : 'playlist_match',
    winner,
    orderedTracks,
    ranked: ranked.slice(0, 5),
    matchReason: top.reasons.join(' · ') || 'Best fuzzy match',
    lowCoverage: orderedTracks.length < 3,
  };
}
