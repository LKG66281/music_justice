import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface JamendoTrackRaw {
  id: string;
  name: string;
  duration: number;
  artist_name?: string;
  album_name?: string;
  album_image?: string;
  image?: string;
  audio?: string;
  audiodownload?: string;
  releasedate?: string;
  license_ccurl?: string;
  musicinfo?: {
    tags?: {
      genres?: string[];
      instruments?: string[];
      vartags?: string[];
    };
  };
}

interface JamendoArtistRaw {
  id: string;
  name: string;
  image?: string;
}

interface JamendoAlbumRaw {
  id: string;
  name: string;
  artist_name?: string;
  image?: string;
  releasedate?: string;
  tracks?: JamendoTrackRaw[];
}

const JAMENDO_API_BASE = 'https://api.jamendo.com/v3.0';
const CACHE_TTL_MS = 8 * 60 * 1000;
const MAX_CACHE_ENTRIES = 160;

const ACCENT_PALETTE = ['#e85d3f', '#c97b4a', '#b56e35', '#687e75', '#7e8694'];

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function isHttpsUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function extractYear(releaseDate?: string): number | undefined {
  if (!releaseDate) return undefined;
  const year = Number(releaseDate.slice(0, 4));
  return Number.isFinite(year) && year > 1900 && year < 2100 ? year : undefined;
}

export class JamendoProviderAdapter implements MusicProviderAdapter {
  readonly id = 'jamendo';
  readonly name = 'Jamendo Music API';
  readonly documentationUrl = 'https://developer.jamendo.com/v3.0';

  readonly capabilities: ProviderCapabilities = {
    supportsSearchTracks: true,
    supportsSearchArtists: true,
    supportsSearchAlbums: true,
    supportsFullPlayback: true,
    supportsPreviewPlayback: false,
    supportsOfflineDownloads: false,
    supportsSynchronizedRooms: true,
    requiresUserAuth: false,
    attributionRequired: true,
  };

  private cache = new Map<string, CacheEntry<unknown>>();

  private getClientId(): string {
    return process.env.JAMENDO_CLIENT_ID?.trim() ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.getClientId());
  }

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private setCached<T>(key: string, value: T): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
    this.cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  private async fetchJson<T>(path: string, query: URLSearchParams): Promise<T> {
    const clientId = this.getClientId();
    if (!clientId) {
      throw new Error('JAMENDO_CLIENT_ID is not configured on the server.');
    }
    query.set('client_id', clientId);
    query.set('format', 'json');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(`${JAMENDO_API_BASE}${path}?${query.toString()}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Jamendo API returned HTTP ${res.status}.`);
      }
      const data = (await res.json()) as {
        headers?: { status?: string; error_message?: string };
      } & T;
      if (data.headers?.status === 'failed') {
        throw new Error(data.headers.error_message || 'Jamendo API request failed.');
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  private mapTrack(raw: JamendoTrackRaw): Track | null {
    if (!raw?.id || !raw.name) return null;
    const streamUrl = isHttpsUrl(raw.audio);
    if (!streamUrl) return null;
    const genre = raw.musicinfo?.tags?.genres?.[0];
    const mood = raw.musicinfo?.tags?.vartags?.[0];

    return {
      id: `jamendo_${raw.id}`,
      providerId: this.id,
      providerTrackId: String(raw.id),
      title: raw.name,
      artist: raw.artist_name || 'Jamendo Artist',
      album: raw.album_name || 'Jamendo Release',
      artworkUrl: isHttpsUrl(raw.image) || isHttpsUrl(raw.album_image),
      durationSec: Number.isFinite(raw.duration) && raw.duration > 0 ? Math.round(raw.duration) : 0,
      genre: genre ? genre.charAt(0).toUpperCase() + genre.slice(1) : undefined,
      releaseYear: extractYear(raw.releasedate),
      mood,
      availability: 'full',
      streamUrl,
      licenseInfo: raw.license_ccurl || 'Licensed full-length track via Jamendo',
      attribution: 'Streamed via Jamendo',
      accentColor: pickAccent(String(raw.id)),
      isDemoSynth: false,
    };
  }

  async getPopularTracks(
    options: { limit?: number; page?: number; order?: 'popularity_week' | 'popularity_month' | 'popularity_total'; tag?: string } = {}
  ): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(options.limit ?? 12), 1), 30);
    const safePage = Math.max(Math.trunc(options.page ?? 1), 1);
    const offset = (safePage - 1) * safeLimit;
    const order = options.order ?? 'popularity_week';
    const tag = (options.tag ?? '').trim().toLowerCase();

    const cacheKey = `popular:${order}:${tag}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      limit: String(safeLimit),
      offset: String(offset),
      order,
      audioformat: 'mp32',
      include: 'musicinfo',
      imagesize: '400',
    });
    if (tag && tag !== 'all') {
      params.set('tags', tag);
    }

    const json = await this.fetchJson<{ results?: JamendoTrackRaw[] }>('/tracks/', params);
    const raw = json.results ?? [];
    const items = raw.map((t) => this.mapTrack(t)).filter((t): t is Track => Boolean(t));

    const result: SearchResult<Track> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: raw.length >= safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchTracks(query: string, limit = 20, page = 1): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 40);
    const safePage = Math.max(Math.trunc(page), 1);
    const offset = (safePage - 1) * safeLimit;
    const cacheKey = `tracks:${query.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      search: query,
      limit: String(safeLimit),
      offset: String(offset),
      audioformat: 'mp32',
      include: 'musicinfo',
      imagesize: '400',
      order: 'relevance',
    });

    const json = await this.fetchJson<{ results?: JamendoTrackRaw[] }>('/tracks/', params);
    const raw = json.results ?? [];
    const items = raw.map((t) => this.mapTrack(t)).filter((t): t is Track => Boolean(t));

    const result: SearchResult<Track> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: raw.length >= safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchArtists(query: string, limit = 20, page = 1): Promise<SearchResult<Artist>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
    const safePage = Math.max(Math.trunc(page), 1);
    const offset = (safePage - 1) * safeLimit;
    const cacheKey = `artists:${query.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Artist>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      namesearch: query,
      limit: String(safeLimit),
      offset: String(offset),
      imagesize: '400',
    });

    const json = await this.fetchJson<{ results?: JamendoArtistRaw[] }>('/artists/', params);
    const raw = json.results ?? [];
    const items: Artist[] = raw
      .filter((a) => a?.id && a.name)
      .map((a) => ({
        id: `jamendo_artist_${a.id}`,
        providerId: this.id,
        providerArtistId: String(a.id),
        name: a.name,
        artworkUrl: isHttpsUrl(a.image),
        genres: ['Jamendo Artist'],
        attribution: 'Artist via Jamendo',
      }));

    const result: SearchResult<Artist> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: raw.length >= safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchAlbums(query: string, limit = 20, page = 1): Promise<SearchResult<Album>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
    const safePage = Math.max(Math.trunc(page), 1);
    const offset = (safePage - 1) * safeLimit;
    const cacheKey = `albums:${query.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Album>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      namesearch: query,
      limit: String(safeLimit),
      offset: String(offset),
      imagesize: '400',
    });

    const json = await this.fetchJson<{ results?: JamendoAlbumRaw[] }>('/albums/', params);
    const raw = json.results ?? [];
    const items: Album[] = raw
      .filter((a) => a?.id && a.name)
      .map((a) => ({
        id: `jamendo_album_${a.id}`,
        providerId: this.id,
        providerAlbumId: String(a.id),
        title: a.name,
        artist: a.artist_name || 'Jamendo Artist',
        artworkUrl: isHttpsUrl(a.image),
        releaseYear: extractYear(a.releasedate),
      }));

    const result: SearchResult<Album> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: raw.length >= safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async getAlbumTracks(albumId: string, limit = 40): Promise<Track[]> {
    if (!/^\d+$/.test(albumId)) return [];
    const cacheKey = `album_tracks:${albumId}:${limit}`;
    const cached = this.getCached<Track[]>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      id: albumId,
      audioformat: 'mp32',
      imagesize: '400',
    });
    const json = await this.fetchJson<{ results?: JamendoAlbumRaw[] }>('/albums/tracks/', params);
    const album = json.results?.[0];
    const items = (album?.tracks ?? [])
      .map((t) =>
        this.mapTrack({
          ...t,
          artist_name: t.artist_name || album?.artist_name,
          album_name: t.album_name || album?.name,
          album_image: t.album_image || album?.image,
        })
      )
      .filter((t): t is Track => Boolean(t))
      .slice(0, limit);

    this.setCached(cacheKey, items);
    return items;
  }

  async getTrack(providerTrackId: string): Promise<Track | null> {
    if (!/^\d+$/.test(providerTrackId)) return null;
    const cacheKey = `track:${providerTrackId}`;
    const cached = this.getCached<Track>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      id: providerTrackId,
      audioformat: 'mp32',
      include: 'musicinfo',
      imagesize: '400',
    });
    const json = await this.fetchJson<{ results?: JamendoTrackRaw[] }>('/tracks/', params);
    const mapped = json.results?.[0] ? this.mapTrack(json.results[0]) : null;
    if (mapped) this.setCached(cacheKey, mapped);
    return mapped;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    const track = await this.getTrack(providerTrackId);
    return {
      trackId: `jamendo_${providerTrackId}`,
      providerId: this.id,
      availability: track ? 'full' : 'unavailable',
      streamUrl: track?.streamUrl,
      attribution: 'Streamed via Jamendo',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    const track = await this.getTrack(providerTrackId);
    return Boolean(track?.streamUrl);
  }
}
