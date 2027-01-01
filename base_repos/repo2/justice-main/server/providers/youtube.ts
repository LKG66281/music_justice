import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';
import {
  cleanArtistName,
  cleanTrackTitle,
  decodeHtmlEntities,
  extractReleaseYear,
  normalizeSearchCacheKey,
  parseIsoDuration,
  pickBestAlbumArtUrl,
  youtubeMusicCache,
  type YouTubeMusicMetadata,
  type YouTubeThumbnailsMap,
} from './youtubeMusicCache.ts';

interface YouTubeSearchItem {
  id?: {
    videoId?: string;
    channelId?: string;
  };
  snippet?: {
    title?: string;
    channelTitle?: string;
    description?: string;
    publishedAt?: string;
    thumbnails?: YouTubeThumbnailsMap;
  };
}

interface YouTubeVideoDetail {
  id: string;
  contentDetails?: {
    duration?: string;
  };
  status?: {
    embeddable?: boolean;
    privacyStatus?: string;
  };
  snippet?: {
    categoryId?: string;
    title?: string;
    channelTitle?: string;
    description?: string;
    publishedAt?: string;
    thumbnails?: YouTubeThumbnailsMap;
  };
}

const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';
const MUSIC_CATEGORY_ID = '10';
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const ACCENT_PALETTE = ['#e85d3f', '#b85c4e', '#c97b4a', '#7e8694', '#687e75'];

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

export class YouTubeProviderAdapter implements MusicProviderAdapter {
  readonly id = 'youtube';
  readonly name = 'YouTube Music Data API v3';
  readonly documentationUrl = 'https://developers.google.com/youtube/v3';

  readonly capabilities: ProviderCapabilities = {
    supportsSearchTracks: true,
    supportsSearchArtists: false,
    supportsSearchAlbums: false,
    supportsFullPlayback: true,
    supportsPreviewPlayback: false,
    supportsOfflineDownloads: false,
    supportsSynchronizedRooms: false,
    requiresUserAuth: false,
    attributionRequired: true,
  };

  private getApiKey(): string {
    return process.env.YOUTUBE_API_KEY?.trim() ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  private async fetchJson<T>(path: string, query: URLSearchParams): Promise<T> {
    const key = this.getApiKey();
    if (!key) {
      throw new Error('YOUTUBE_API_KEY is not configured on the server.');
    }
    query.set('key', key);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(`${YT_API_BASE}${path}?${query.toString()}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        let message = `YouTube API returned HTTP ${res.status}.`;
        try {
          const body = (await res.json()) as { error?: { message?: string } };
          if (body?.error?.message) {
            message = body.error.message;
          }
        } catch {
          // Keep status message
        }
        throw new Error(message);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseMusicMetadata(
    videoId: string,
    snippet?: YouTubeVideoDetail['snippet'] | YouTubeSearchItem['snippet'],
    durationIso?: string
  ): YouTubeMusicMetadata | null {
    if (!VIDEO_ID_RE.test(videoId)) return null;
    const rawTitle = snippet?.title?.trim();
    if (!rawTitle) return null;

    const rawChannelTitle = decodeHtmlEntities(snippet?.channelTitle?.trim() || 'YouTube Music');
    const rawDescription =
      typeof snippet?.description === 'string'
        ? decodeHtmlEntities(snippet.description).replace(/\s+/g, ' ').trim().slice(0, 400)
        : undefined;
    return {
      videoId,
      title: cleanTrackTitle(rawTitle),
      artist: cleanArtistName(rawChannelTitle),
      channelTitle: rawChannelTitle,
      albumArtUrl: pickBestAlbumArtUrl(snippet?.thumbnails),
      durationSec: parseIsoDuration(durationIso),
      categoryId: MUSIC_CATEGORY_ID,
      releaseYear: extractReleaseYear(snippet?.publishedAt),
      ...(rawDescription ? { description: rawDescription } : {}),
      cachedAt: Date.now(),
    };
  }

  private metadataToTrack(meta: YouTubeMusicMetadata): Track {
    return {
      id: `youtube_${meta.videoId}`,
      providerId: this.id,
      providerTrackId: meta.videoId,
      title: meta.title,
      artist: meta.artist,
      album: 'YouTube Music',
      artworkUrl: meta.albumArtUrl,
      durationSec: meta.durationSec,
      genre: 'Music',
      releaseYear: meta.releaseYear,
      ...(meta.description ? { description: meta.description } : {}),
      availability: 'embed_only',
      // Official embed URL only — no direct audio scraping or MP3 extraction
      streamUrl: `https://www.youtube.com/embed/${meta.videoId}`,
      licenseInfo: 'Official embedded YouTube Music player',
      attribution: 'Music via YouTube',
      accentColor: pickAccent(meta.videoId),
      isDemoSynth: false,
    };
  }

  /**
   * Resolves detailed music metadata (duration, Music category verification, embeddable check, album art)
   * while checking local videoId cache first to conserve daily API quota.
   */
  private async resolveMusicDetails(videoIds: string[]): Promise<Map<string, YouTubeMusicMetadata>> {
    const resultMap = new Map<string, YouTubeMusicMetadata>();
    const uncachedIds: string[] = [];

    for (const id of videoIds) {
      if (!VIDEO_ID_RE.test(id) || resultMap.has(id) || uncachedIds.includes(id)) continue;
      const cached = youtubeMusicCache.getTrack(id);
      if (cached) {
        resultMap.set(id, cached);
      } else {
        uncachedIds.push(id);
      }
    }

    if (uncachedIds.length === 0) return resultMap;

    const batch = uncachedIds.slice(0, 50);
    const params = new URLSearchParams({
      part: 'contentDetails,snippet,status',
      id: batch.join(','),
    });
    const json = await this.fetchJson<{ items?: YouTubeVideoDetail[] }>('/videos', params);

    const newlyCached: YouTubeMusicMetadata[] = [];
    for (const item of json.items ?? []) {
      if (!item.id || !VIDEO_ID_RE.test(item.id)) continue;
      // Enforce embeddable Music-category tracks only
      if (item.status?.embeddable === false) continue;
      if (item.snippet?.categoryId && item.snippet.categoryId !== MUSIC_CATEGORY_ID) continue;

      const meta = this.parseMusicMetadata(item.id, item.snippet, item.contentDetails?.duration);
      if (!meta) continue;
      resultMap.set(item.id, meta);
      newlyCached.push(meta);
    }

    youtubeMusicCache.setTracks(newlyCached);
    return resultMap;
  }

  async getPopularMusic(limit = 12): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 25);
    const cacheKey = `popular:${safeLimit}`;
    const cachedMetas = youtubeMusicCache.getQuery(cacheKey);
    if (cachedMetas) {
      const items = cachedMetas.map((meta) => this.metadataToTrack(meta));
      return { items, total: items.length, providerId: this.id, page: 1, hasMore: false };
    }

    const params = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      chart: 'mostPopular',
      videoCategoryId: MUSIC_CATEGORY_ID,
      maxResults: String(safeLimit),
    });
    const json = await this.fetchJson<{ items?: YouTubeVideoDetail[] }>('/videos', params);
    const metas = (json.items ?? [])
      .filter((item) => item.status?.embeddable !== false)
      .filter((item) => !item.snippet?.categoryId || item.snippet.categoryId === MUSIC_CATEGORY_ID)
      .map((item) => this.parseMusicMetadata(item.id, item.snippet, item.contentDetails?.duration))
      .filter((meta): meta is YouTubeMusicMetadata => Boolean(meta));

    youtubeMusicCache.setQuery(cacheKey, metas);
    const items = metas.map((meta) => this.metadataToTrack(meta));

    return {
      items,
      total: items.length,
      providerId: this.id,
      page: 1,
      hasMore: false,
    };
  }

  async searchTracks(query: string, limit = 16, page = 1): Promise<SearchResult<Track>> {
    const trimmed = query.trim();
    if (!trimmed) return { items: [], total: 0, providerId: this.id, page, hasMore: false };
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 25);
    const cacheKey = normalizeSearchCacheKey(trimmed, safeLimit, page);
    const cachedMetas = youtubeMusicCache.getQuery(cacheKey);
    if (cachedMetas) {
      const items = cachedMetas.map((meta) => this.metadataToTrack(meta));
      return { items, total: items.length, providerId: this.id, page, hasMore: false };
    }

    // Filter exclusively for embeddable Music category videos
    const params = new URLSearchParams({
      part: 'snippet',
      type: 'video',
      videoCategoryId: MUSIC_CATEGORY_ID,
      videoEmbeddable: 'true',
      maxResults: String(safeLimit),
      q: trimmed,
    });
    const json = await this.fetchJson<{ items?: YouTubeSearchItem[] }>('/search', params);
    const videoIds = (json.items ?? [])
      .map((i) => i.id?.videoId)
      .filter((id): id is string => Boolean(id && VIDEO_ID_RE.test(id)));

    const detailsMap = await this.resolveMusicDetails(videoIds).catch(
      () => new Map<string, YouTubeMusicMetadata>()
    );

    const metas: YouTubeMusicMetadata[] = [];
    for (const searchItem of json.items ?? []) {
      const vid = searchItem.id?.videoId;
      if (!vid || !VIDEO_ID_RE.test(vid)) continue;
      const detailed = detailsMap.get(vid);
      if (detailed) {
        metas.push(detailed);
        continue;
      }
      // Fallback only if detail lookup failed transiently; still verified as search category 10
      if (detailsMap.size === 0) {
        const fallbackMeta = this.parseMusicMetadata(vid, searchItem.snippet);
        if (fallbackMeta) metas.push(fallbackMeta);
      }
    }

    youtubeMusicCache.setQuery(cacheKey, metas);
    const items = metas.map((meta) => this.metadataToTrack(meta));

    return {
      items,
      total: items.length,
      providerId: this.id,
      page,
      hasMore: false,
    };
  }

  async searchArtists(): Promise<SearchResult<Artist>> {
    return { items: [], total: 0, providerId: this.id, page: 1, hasMore: false };
  }

  async searchAlbums(): Promise<SearchResult<Album>> {
    return { items: [], total: 0, providerId: this.id, page: 1, hasMore: false };
  }

  async getTrack(providerTrackId: string): Promise<Track | null> {
    if (!VIDEO_ID_RE.test(providerTrackId)) return null;
    const cached = youtubeMusicCache.getTrack(providerTrackId);
    if (cached) return this.metadataToTrack(cached);

    const details = await this.resolveMusicDetails([providerTrackId]);
    const meta = details.get(providerTrackId);
    return meta ? this.metadataToTrack(meta) : null;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    if (!VIDEO_ID_RE.test(providerTrackId)) {
      return { trackId: `youtube_${providerTrackId}`, providerId: this.id, availability: 'unavailable' };
    }
    return {
      trackId: `youtube_${providerTrackId}`,
      providerId: this.id,
      availability: 'embed_only',
      streamUrl: `https://www.youtube.com/embed/${providerTrackId}`,
      attribution: 'Music via YouTube',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    return VIDEO_ID_RE.test(providerTrackId);
  }
}
