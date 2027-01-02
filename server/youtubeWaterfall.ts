import {
  canSpendYouTubeQuota,
  markYouTubeQuotaExhausted,
  recordYouTubeQuotaUsage,
  saveYouTubeTracksBatchToSupabase,
  searchSupabaseSongs,
  type BatchSaveStats,
} from './supabaseCatalog.ts';
import type { JusticeTrack } from './trackAdapter.ts';
import { inferSongVersion, isValidYouTubeVideoId, mergeSongTags } from '../shared/songDedupe.ts';
import { recordYouTubeWaterfallEvent } from './adminControlStore.ts';
import { getGeminiApiKey, getYouTubeApiKey } from './env.ts';
import { verifyAndTagTracksWithAI, type TrackRemixType } from './aiCatalogTagger.ts';
import {
  importOrSyncYouTubePlaylist,
  searchYouTubePlaylistsForQuery,
} from './youtubePlaylists.ts';

export type YouTubeWaterfallSource =
  | 'supabase_cache'
  | 'youtube_api'
  | 'scraper_quota_fallback'
  | 'youtube_api_unconfigured'
  | 'youtube_api_error'
  | 'quota_exhausted_no_results';

export interface YouTubeWaterfallResult {
  tracks: JusticeTrack[];
  total: number;
  page: number;
  hasMore: boolean;
  source: YouTubeWaterfallSource;
  savedStats?: BatchSaveStats;
  quotaReason?: string | null;
}

export type ScraperFallbackFn = (
  query: string,
  page: number,
  limit: number,
) => Promise<{ tracks: JusticeTrack[]; total: number; page: number; hasMore: boolean }>;

interface YouTubeSearchApiItem {
  id?: { videoId?: string };
  snippet?: {
    title?: string;
    channelTitle?: string;
    description?: string;
    liveBroadcastContent?: string;
  };
}

interface YouTubeVideoApiItem {
  id?: string;
  snippet?: {
    title?: string;
    channelTitle?: string;
    description?: string;
    tags?: string[];
    categoryId?: string;
  };
  contentDetails?: {
    duration?: string;
  };
}

export function parseIso8601Duration(iso?: string | null): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function isQuotaExhaustedApiError(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  if (status !== 403 && status !== 400) return false;
  return /quotaExceeded|dailyLimitExceeded|rateLimitExceeded|userRateLimitExceeded|quota/i.test(
    bodyText || '',
  );
}

export function extractYouTubeApiErrorReason(status: number, bodyText: string): string {
  const base = `http_${status}`;
  if (!bodyText || !bodyText.trim()) return base;

  let reason = '';
  let message = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    const firstErr = Array.isArray(parsed?.error?.errors) ? parsed.error.errors[0] : undefined;
    if (firstErr?.reason) reason = String(firstErr.reason).trim();
    if (parsed?.error?.message) message = String(parsed.error.message).trim();
    else if (firstErr?.message) message = String(firstErr.message).trim();
  } catch {
    // Non-JSON response body; keep concise HTTP code only
  }

  const sanitize = (s: string) =>
    s
      .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
      .replace(/key=[^&\s"']+/gi, 'key=[redacted]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);

  const cleanReason = sanitize(reason);
  const cleanMessage = sanitize(message);

  if (cleanReason && cleanMessage && cleanMessage.toLowerCase() !== cleanReason.toLowerCase()) {
    return `${base}: ${cleanReason} — ${cleanMessage}`;
  }
  if (cleanReason) return `${base}: ${cleanReason}`;
  if (cleanMessage) return `${base}: ${cleanMessage}`;
  return base;
}

function decodeHtmlEntities(raw: string): string {
  return (raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function splitYouTubeTitleArtist(
  rawTitle: string,
  channelTitle: string,
): { title: string; artist: string } {
  const cleanTitle = decodeHtmlEntities(rawTitle);
  const cleanChannel = decodeHtmlEntities(channelTitle)
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s+(?:Official|Music|Records)$/i, '')
    .trim();

  const dashIdx = cleanTitle.indexOf(' - ');
  if (dashIdx > 1 && dashIdx < 55) {
    const artistPart = cleanTitle.slice(0, dashIdx).trim();
    const titlePart = cleanTitle
      .slice(dashIdx + 3)
      .replace(/\s*\((?:official|audio|video|lyrics?|mv|visualizer)[^)]*\)/gi, '')
      .trim();
    if (artistPart && titlePart) {
      return { title: titlePart, artist: artistPart };
    }
  }
  return {
    title: cleanTitle,
    artist: cleanChannel || 'YouTube Music',
  };
}

function mapVideoItemToJusticeTrack(item: YouTubeVideoApiItem): JusticeTrack | null {
  const videoId = (item.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;
  const rawTitle = item.snippet?.title || '';
  const channel = item.snippet?.channelTitle || '';
  const { title, artist } = splitYouTubeTitleArtist(rawTitle, channel);
  if (!title) return null;

  const durationSec = parseIso8601Duration(item.contentDetails?.duration) || 0;
  const version = inferSongVersion(rawTitle);
  const isRemix =
    version === 'remix' ||
    /\b(remix|flip|mashup|edit|rework|slowed|reverb|lofi|lo-fi)\b/i.test(rawTitle);
  const tags = Array.isArray(item.snippet?.tags)
    ? item.snippet.tags
        .map((t) => String(t).trim().toLowerCase())
        .filter((t) => t && t.length <= 40)
        .slice(0, 12)
    : undefined;

  return {
    id: `ytm-${videoId}`,
    providerId: 'youtube',
    providerTrackId: videoId,
    title,
    artist,
    album: 'YouTube Music',
    artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSec,
    genre: 'YouTube Music',
    availability: 'embed_only',
    streamUrl: `https://www.youtube.com/embed/${videoId}`,
    attribution: 'YouTube Data API v3',
    accentColor: '#FF2A3B',
    isDemoSynth: false,
    isLive: version === 'live',
    isRemix,
    version,
    description: item.snippet?.description?.slice(0, 1500) || undefined,
    tags: tags && tags.length > 0 ? tags : undefined,
    licenseInfo: 'Official embedded YouTube Music player',
    youtubeVideoId: videoId,
  };
}

function tracksToSaveBatch(tracks: JusticeTrack[]) {
  return tracks
    .filter((t) => {
      const provider = (t.providerId || '').trim().toLowerCase();
      if (provider !== 'youtube' && provider !== 'youtube_music') return false;
      const vid = (t.youtubeVideoId || t.providerTrackId || '').trim();
      return isValidYouTubeVideoId(vid);
    })
    .map((t) => ({
      videoId: (t.youtubeVideoId || t.providerTrackId || '').trim(),
      title: t.title,
      songName: t.songName || null,
      artistName: t.artist,
      providerId: 'youtube' as const,
      description: t.description || null,
      durationSec: t.durationSec > 0 ? t.durationSec : null,
      version: t.version || inferSongVersion(t.title),
      isRemix: Boolean(t.isRemix),
      trackType: t.trackType,
      aiVerified: Boolean(t.aiVerified),
      tags: t.tags,
    }));
}

async function verifyAndSaveBatchWithAI(tracks: JusticeTrack[], searchQuery: string) {
  const candidates = tracksToSaveBatch(tracks);
  if (candidates.length === 0) {
    return saveYouTubeTracksBatchToSupabase([], searchQuery);
  }

  // Only invoke Gemini save verification when GEMINI_API_KEY is configured
  if (!getGeminiApiKey()) {
    return saveYouTubeTracksBatchToSupabase(candidates, searchQuery);
  }

  const aiRes = await verifyAndTagTracksWithAI(
    candidates.map((c) => ({
      videoId: c.videoId,
      title: c.title,
      artistName: c.artistName,
      description: c.description,
      durationSec: c.durationSec,
    })),
    { searchQuery },
  );

  if (aiRes.status !== 'verified' || aiRes.results.length === 0) {
    return saveYouTubeTracksBatchToSupabase(candidates, searchQuery);
  }

  const byId = new Map(aiRes.results.map((r) => [r.videoId, r]));
  const approved = candidates
    .filter((c) => {
      const check = byId.get(c.videoId);
      // Reject videos AI explicitly flagged as invalid or unrelated to the song query
      return !check || check.isValidSong;
    })
    .map((c) => {
      const check = byId.get(c.videoId);
      if (!check) return c;
      const trackType: TrackRemixType = check.type === 'remix' ? 'remix' : 'normal';
      return {
        ...c,
        songName: check.songName || c.songName,
        trackType,
        isRemix: trackType === 'remix',
        aiVerified: true,
        tags: mergeSongTags(c.tags, check.tags),
      };
    });

  return saveYouTubeTracksBatchToSupabase(approved, searchQuery);
}

function triggerBackgroundPlaylistDiscovery(query: string): void {
  if (process.env.YOUTUBE_SAVE_SEARCH_PLAYLISTS === '0') return;
  const cleanQ = (query || '').trim();
  if (cleanQ.length < 3) return;
  void (async () => {
    try {
      const discovered = await searchYouTubePlaylistsForQuery(cleanQ, 2);
      for (const pl of discovered) {
        try {
          await importOrSyncYouTubePlaylist({
            youtubePlaylistIdOrUrl: pl.youtubePlaylistId,
            searchContext: cleanQ,
            syncMode: 'append_only',
          });
        } catch {
          // Best-effort background save/merge; never interrupt user search
        }
      }
    } catch {
      // Ignore background discovery failures
    }
  })();
}

async function fetchVideoDetailsMetered(
  apiKey: string,
  videoIds: string[],
): Promise<{
  items: YouTubeVideoApiItem[];
  quotaExhausted: boolean;
  error?: string;
}> {
  const uniqueIds = Array.from(
    new Set(videoIds.map((v) => v.trim()).filter((v) => /^[a-zA-Z0-9_-]{11}$/.test(v))),
  ).slice(0, 50);
  if (uniqueIds.length === 0) {
    return { items: [], quotaExhausted: false };
  }

  const gate = await canSpendYouTubeQuota('videos.list', 1);
  if (!gate.allowed) {
    return { items: [], quotaExhausted: true, error: gate.reason || 'quota_exhausted' };
  }

  const params = new URLSearchParams({
    part: 'snippet,contentDetails',
    id: uniqueIds.join(','),
    key: apiKey,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params.toString()}`, {
      signal: controller.signal,
    });
    // Always meter every YouTube API call against daily quota
    await recordYouTubeQuotaUsage('videos.list', 1);

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const reason = extractYouTubeApiErrorReason(res.status, bodyText);
      if (isQuotaExhaustedApiError(res.status, bodyText)) {
        markYouTubeQuotaExhausted(`videos_list_${reason}`);
        return { items: [], quotaExhausted: true, error: reason };
      }
      return { items: [], quotaExhausted: false, error: reason };
    }

    const data = (await res.json()) as { items?: YouTubeVideoApiItem[] };
    return {
      items: Array.isArray(data.items) ? data.items : [],
      quotaExhausted: false,
    };
  } catch (err) {
    return {
      items: [],
      quotaExhausted: false,
      error: err instanceof Error ? err.message : 'videos_list_network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runYouTubeSearchApiMetered(
  apiKey: string,
  query: string,
  limit: number,
): Promise<{
  tracks: JusticeTrack[];
  quotaExhausted: boolean;
  error?: string;
}> {
  const gate = await canSpendYouTubeQuota('search.list', 100);
  if (!gate.allowed) {
    return { tracks: [], quotaExhausted: true, error: gate.reason || 'search_quota_exhausted' };
  }

  const maxResults = Math.max(5, Math.min(25, limit));
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoCategoryId: '10', // Music
    maxResults: String(maxResults),
    q: query,
    key: apiKey,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
      signal: controller.signal,
    });
    // Meter search.list cost (100 units) on every executed API request
    await recordYouTubeQuotaUsage('search.list', 100);

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const reason = extractYouTubeApiErrorReason(res.status, bodyText);
      if (isQuotaExhaustedApiError(res.status, bodyText)) {
        markYouTubeQuotaExhausted(`search_list_${reason}`);
        return { tracks: [], quotaExhausted: true, error: reason };
      }
      return { tracks: [], quotaExhausted: false, error: reason };
    }

    const data = (await res.json()) as { items?: YouTubeSearchApiItem[] };
    const searchItems = (Array.isArray(data.items) ? data.items : []).filter(
      (i) => i?.id?.videoId && i?.snippet?.liveBroadcastContent !== 'live',
    );
    const ids = searchItems
      .map((i) => i.id?.videoId || '')
      .filter((id) => /^[a-zA-Z0-9_-]{11}$/.test(id));

    if (ids.length === 0) {
      return { tracks: [], quotaExhausted: false };
    }

    // Metered videos.list call to enrich duration_sec, tags, and full description
    const detailRes = await fetchVideoDetailsMetered(apiKey, ids);
    if (detailRes.items.length > 0) {
      const mapped = detailRes.items
        .map(mapVideoItemToJusticeTrack)
        .filter((t): t is JusticeTrack => Boolean(t));
      return { tracks: mapped, quotaExhausted: false };
    }

    // Fall back to search snippet metadata if videos.list returned empty or hit quota
    const fallbackMapped: JusticeTrack[] = searchItems
      .map((item): JusticeTrack | null => {
        const videoId = (item.id?.videoId || '').trim();
        if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;
        const rawTitle = item.snippet?.title || '';
        const { title, artist } = splitYouTubeTitleArtist(
          rawTitle,
          item.snippet?.channelTitle || '',
        );
        if (!title) return null;
        const version = inferSongVersion(rawTitle);
        return {
          id: `ytm-${videoId}`,
          providerId: 'youtube',
          providerTrackId: videoId,
          title,
          artist,
          album: 'YouTube Music',
          artworkUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          durationSec: 0,
          genre: 'YouTube Music',
          availability: 'embed_only',
          streamUrl: `https://www.youtube.com/embed/${videoId}`,
          attribution: 'YouTube Data API v3',
          accentColor: '#FF2A3B',
          isDemoSynth: false,
          isLive: version === 'live',
          isRemix: version === 'remix',
          version,
          description: item.snippet?.description?.slice(0, 1500) || undefined,
          licenseInfo: 'Official embedded YouTube Music player',
          youtubeVideoId: videoId,
        };
      })
      .filter((t): t is JusticeTrack => Boolean(t));

    return {
      tracks: fallbackMapped,
      quotaExhausted: detailRes.quotaExhausted,
    };
  } catch (err) {
    return {
      tracks: [],
      quotaExhausted: false,
      error: err instanceof Error ? err.message : 'search_list_network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * STRICT 3-TIER YOUTUBE SEARCH WATERFALL (used by ALL manual & AI searches):
 *   1. Supabase Database First (cache hit -> immediate return, ZERO API/scraper calls)
 *   2. YouTube Data API v3 (cache miss -> metered search.list + videos.list -> batch save & dedupe)
 *   3. Scraper Fallback (STRICTLY when quota is exhausted / limit error -> batch save & dedupe)
 */
export async function searchYouTubeWithStrictWaterfall(params: {
  query: string;
  page?: number;
  limit?: number;
  scraperFallback: ScraperFallbackFn;
  discoverPlaylists?: boolean;
}): Promise<YouTubeWaterfallResult> {
  const query = (params.query || '').trim();
  const page = Math.max(1, Math.floor(params.page || 1));
  const limit = Math.max(1, Math.min(36, Math.floor(params.limit || 20)));
  if (!query) {
    return { tracks: [], total: 0, page, hasMore: false, source: 'supabase_cache' };
  }

  // Tier 1: Supabase Database First (Cache Hit)
  const dbHit = await searchSupabaseSongs(query, { page, limit });
  if (dbHit.tracks.length > 0) {
    recordYouTubeWaterfallEvent({
      kind: 'search',
      query,
      source: 'supabase_cache',
      returnedCount: dbHit.tracks.length,
    });
    return {
      tracks: dbHit.tracks,
      total: dbHit.total,
      page,
      hasMore: dbHit.hasMore,
      source: 'supabase_cache',
    };
  }

  // Tier 2: YouTube Data API v3 (Cache Miss)
  const apiKey = getYouTubeApiKey();
  if (!apiKey) {
    if (process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK === '1') {
      const scraped = await params.scraperFallback(query, page, limit);
      const savedStats =
        scraped.tracks.length > 0
          ? await saveYouTubeTracksBatchToSupabase(tracksToSaveBatch(scraped.tracks), query)
          : undefined;
      recordYouTubeWaterfallEvent({
        kind: 'search',
        query,
        source: 'scraper_quota_fallback',
        returnedCount: scraped.tracks.length,
        quotaReason: 'allow_scraper_without_key',
        savedStats,
      });
      return {
        tracks: scraped.tracks,
        total: scraped.total,
        page: scraped.page,
        hasMore: scraped.hasMore,
        source: 'scraper_quota_fallback',
        quotaReason: 'allow_scraper_without_key',
        savedStats,
      };
    }
    recordYouTubeWaterfallEvent({
      kind: 'search',
      query,
      source: 'youtube_api_unconfigured',
      returnedCount: 0,
      quotaReason: 'YOUTUBE_API_KEY not configured',
    });
    return {
      tracks: [],
      total: 0,
      page,
      hasMore: false,
      source: 'youtube_api_unconfigured',
      quotaReason: 'YOUTUBE_API_KEY not configured',
    };
  }

  const apiRes = await runYouTubeSearchApiMetered(apiKey, query, Math.max(limit, 15));
  if (!apiRes.quotaExhausted) {
    if (apiRes.tracks.length > 0) {
      // AI-verify & batch-save ALL valid returned tracks (deduping before insert)
      const savedStats = await verifyAndSaveBatchWithAI(apiRes.tracks, query);
      if (params.discoverPlaylists) {
        triggerBackgroundPlaylistDiscovery(query);
      }
      const start = (page - 1) * limit;
      const sliced = apiRes.tracks.slice(start, start + limit);
      recordYouTubeWaterfallEvent({
        kind: 'search',
        query,
        source: 'youtube_api',
        returnedCount: sliced.length,
        savedStats,
      });
      return {
        tracks: sliced,
        total: apiRes.tracks.length,
        page,
        hasMore: start + limit < apiRes.tracks.length,
        source: 'youtube_api',
        savedStats,
      };
    }
    if (apiRes.error) {
      // NEVER scrape while API key still has quota
      recordYouTubeWaterfallEvent({
        kind: 'search',
        query,
        source: 'youtube_api_error',
        returnedCount: 0,
        quotaReason: apiRes.error,
      });
      return {
        tracks: [],
        total: 0,
        page,
        hasMore: false,
        source: 'youtube_api_error',
        quotaReason: apiRes.error,
      };
    }
    recordYouTubeWaterfallEvent({
      kind: 'search',
      query,
      source: 'youtube_api',
      returnedCount: 0,
    });
    return {
      tracks: [],
      total: 0,
      page,
      hasMore: false,
      source: 'youtube_api',
    };
  }

  // Tier 3: Scraper Fallback (STRICTLY because YouTube Data API quota is exhausted!)
  const scraped = await params.scraperFallback(query, page, limit);
  const savedStats =
    scraped.tracks.length > 0
      ? await verifyAndSaveBatchWithAI(scraped.tracks, query)
      : undefined;
  if (params.discoverPlaylists && scraped.tracks.length > 0) {
    triggerBackgroundPlaylistDiscovery(query);
  }
  const fallbackSource: YouTubeWaterfallSource =
    scraped.tracks.length > 0 ? 'scraper_quota_fallback' : 'quota_exhausted_no_results';
  recordYouTubeWaterfallEvent({
    kind: 'search',
    query,
    source: fallbackSource,
    returnedCount: scraped.tracks.length,
    quotaReason: apiRes.error || 'youtube_quota_exhausted',
    savedStats,
  });

  return {
    tracks: scraped.tracks,
    total: scraped.total,
    page: scraped.page,
    hasMore: scraped.hasMore,
    source: fallbackSource,
    quotaReason: apiRes.error || 'youtube_quota_exhausted',
    savedStats,
  };
}

/**
 * Strict metered waterfall for YouTube Popular charts (`GET /api/catalogue/youtube/popular`):
 *   1. Supabase cache first (`popular: true`)
 *   2. YouTube Data API v3 `videos.list?chart=mostPopular` (metered at 1 unit under `videos.list`)
 *   3. Scraper fallback strictly on quota exhaustion
 */
export async function fetchYouTubePopularWithWaterfall(params: {
  limit?: number;
  scraperFallback: ScraperFallbackFn;
}): Promise<YouTubeWaterfallResult> {
  const limit = Math.max(1, Math.min(24, Math.floor(params.limit || 10)));

  // Tier 1: Supabase cache
  const dbHit = await searchSupabaseSongs('', { page: 1, limit, popular: true });
  if (dbHit.tracks.length >= Math.min(limit, 5)) {
    recordYouTubeWaterfallEvent({
      kind: 'popular',
      query: 'popular',
      source: 'supabase_cache',
      returnedCount: Math.min(limit, dbHit.tracks.length),
    });
    return {
      tracks: dbHit.tracks.slice(0, limit),
      total: dbHit.total,
      page: 1,
      hasMore: false,
      source: 'supabase_cache',
    };
  }

  // Tier 2: Metered YouTube Data API v3 `videos.list`
  const apiKey = getYouTubeApiKey();
  if (!apiKey) {
    if (process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK === '1') {
      const scraped = await params.scraperFallback('trending music hits official', 1, limit);
      const savedStats =
        scraped.tracks.length > 0
          ? await saveYouTubeTracksBatchToSupabase(
              tracksToSaveBatch(scraped.tracks),
              'trending music',
            )
          : undefined;
      recordYouTubeWaterfallEvent({
        kind: 'popular',
        query: 'popular',
        source: 'scraper_quota_fallback',
        returnedCount: Math.min(limit, scraped.tracks.length),
        quotaReason: 'allow_scraper_without_key',
        savedStats,
      });
      return {
        tracks: scraped.tracks.slice(0, limit),
        total: scraped.tracks.length,
        page: 1,
        hasMore: false,
        source: 'scraper_quota_fallback',
        savedStats,
      };
    }
    recordYouTubeWaterfallEvent({
      kind: 'popular',
      query: 'popular',
      source: 'youtube_api_unconfigured',
      returnedCount: 0,
      quotaReason: 'YOUTUBE_API_KEY not configured',
    });
    return {
      tracks: [],
      total: 0,
      page: 1,
      hasMore: false,
      source: 'youtube_api_unconfigured',
      quotaReason: 'YOUTUBE_API_KEY not configured',
    };
  }

  const gate = await canSpendYouTubeQuota('videos.list', 1);
  if (gate.allowed) {
    const urlParams = new URLSearchParams({
      part: 'snippet,contentDetails',
      chart: 'mostPopular',
      videoCategoryId: '10',
      maxResults: String(Math.max(limit, 12)),
      key: apiKey,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?${urlParams.toString()}`,
        { signal: controller.signal },
      );
      await recordYouTubeQuotaUsage('videos.list', 1);
      if (res.ok) {
        const data = (await res.json()) as { items?: YouTubeVideoApiItem[] };
        const tracks = (Array.isArray(data.items) ? data.items : [])
          .map(mapVideoItemToJusticeTrack)
          .filter((t): t is JusticeTrack => Boolean(t));
        const savedStats =
          tracks.length > 0
            ? await saveYouTubeTracksBatchToSupabase(tracksToSaveBatch(tracks), 'trending music')
            : undefined;
        recordYouTubeWaterfallEvent({
          kind: 'popular',
          query: 'popular',
          source: 'youtube_api',
          returnedCount: Math.min(limit, tracks.length),
          savedStats,
        });
        return {
          tracks: tracks.slice(0, limit),
          total: tracks.length,
          page: 1,
          hasMore: false,
          source: 'youtube_api',
          savedStats,
        };
      }
      const bodyText = await res.text().catch(() => '');
      const reason = extractYouTubeApiErrorReason(res.status, bodyText);
      if (!isQuotaExhaustedApiError(res.status, bodyText)) {
        recordYouTubeWaterfallEvent({
          kind: 'popular',
          query: 'popular',
          source: 'youtube_api_error',
          returnedCount: 0,
          quotaReason: reason,
        });
        return {
          tracks: [],
          total: 0,
          page: 1,
          hasMore: false,
          source: 'youtube_api_error',
          quotaReason: reason,
        };
      }
      markYouTubeQuotaExhausted(`popular_videos_${reason}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'popular_network_error';
      recordYouTubeWaterfallEvent({
        kind: 'popular',
        query: 'popular',
        source: 'youtube_api_error',
        returnedCount: 0,
        quotaReason: msg,
      });
      return {
        tracks: [],
        total: 0,
        page: 1,
        hasMore: false,
        source: 'youtube_api_error',
        quotaReason: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Tier 3: Quota exhausted only
  const scraped = await params.scraperFallback('trending music hits official', 1, limit);
  const savedStats =
    scraped.tracks.length > 0
      ? await saveYouTubeTracksBatchToSupabase(tracksToSaveBatch(scraped.tracks), 'trending music')
      : undefined;
  const fallbackSource: YouTubeWaterfallSource =
    scraped.tracks.length > 0 ? 'scraper_quota_fallback' : 'quota_exhausted_no_results';
  recordYouTubeWaterfallEvent({
    kind: 'popular',
    query: 'popular',
    source: fallbackSource,
    returnedCount: Math.min(limit, scraped.tracks.length),
    quotaReason: gate.reason || 'youtube_quota_exhausted',
    savedStats,
  });
  return {
    tracks: scraped.tracks.slice(0, limit),
    total: scraped.tracks.length,
    page: 1,
    hasMore: false,
    source: fallbackSource,
    quotaReason: gate.reason || 'youtube_quota_exhausted',
    savedStats,
  };
}

/**
 * Explicit admin-triggered 1-unit YouTube Data API v3 health check (`videos.list`).
 * Never runs automatically on page load so quota is never wasted.
 */
export async function probeYouTubeApiLive(): Promise<{
  ok: boolean;
  status: 'working' | 'quota_exhausted' | 'unconfigured' | 'error';
  httpStatus: number | null;
  latencyMs: number;
  message: string;
}> {
  const apiKey = getYouTubeApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 'unconfigured',
      httpStatus: null,
      latencyMs: 0,
      message: 'YOUTUBE_API_KEY is not configured on the server.',
    };
  }

  const started = Date.now();
  const res = await fetchVideoDetailsMetered(apiKey, ['W0DM5lcj6mw']);
  const latencyMs = Date.now() - started;

  if (res.quotaExhausted) {
    recordYouTubeWaterfallEvent({
      kind: 'probe',
      query: 'admin_probe:W0DM5lcj6mw',
      source: 'quota_exhausted_no_results',
      returnedCount: 0,
      quotaReason: res.error || 'quota_exhausted',
    });
    return {
      ok: false,
      status: 'quota_exhausted',
      httpStatus: 403,
      latencyMs,
      message: `YouTube Data API quota exhausted (${res.error || 'limit reached'}). Scraper fallback active.`,
    };
  }

  if (res.error) {
    recordYouTubeWaterfallEvent({
      kind: 'probe',
      query: 'admin_probe:W0DM5lcj6mw',
      source: 'youtube_api_error',
      returnedCount: 0,
      quotaReason: res.error,
    });
    return {
      ok: false,
      status: 'error',
      httpStatus: null,
      latencyMs,
      message: `YouTube Data API error: ${res.error}`,
    };
  }

  recordYouTubeWaterfallEvent({
    kind: 'probe',
    query: 'admin_probe:W0DM5lcj6mw',
    source: 'youtube_api',
    returnedCount: res.items.length,
  });
  return {
    ok: true,
    status: 'working',
    httpStatus: 200,
    latencyMs,
    message: `YouTube Data API v3 responded OK (${latencyMs} ms, 1 unit metered).`,
  };
}
