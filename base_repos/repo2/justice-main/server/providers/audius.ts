import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface AudiusArtwork {
  '150x150'?: string;
  '480x480'?: string;
  '1000x1000'?: string;
}

interface AudiusUser {
  id: string;
  name: string;
  handle: string;
  profile_picture?: AudiusArtwork;
}

interface AudiusTrackRaw {
  id: string;
  title: string;
  duration: number;
  genre?: string;
  mood?: string;
  release_date?: string;
  artwork?: AudiusArtwork;
  user?: AudiusUser;
  is_streamable?: boolean;
  is_unlisted?: boolean;
}

interface AudiusPlaylistRaw {
  id: string;
  playlist_name: string;
  is_album?: boolean;
  artwork?: AudiusArtwork;
  user?: AudiusUser;
  track_count?: number;
  release_date?: string;
}

const APP_NAME = 'Sona';
const FALLBACK_HOST = 'https://discoveryprovider.audius.co';
const HOST_DISCOVERY_URL = 'https://api.audius.co';
const CACHE_TTL_MS = 5 * 60 * 1000;
const HOST_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

const ACCENT_PALETTE = ['#e85d3f', '#c97b4a', '#b56e35', '#7e8694', '#b85c4e'];

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function pickArtwork(art?: AudiusArtwork): string | undefined {
  if (!art) return undefined;
  return art['480x480'] || art['1000x1000'] || art['150x150'];
}

function extractYear(releaseDate?: string): number | undefined {
  if (!releaseDate) return undefined;
  const year = Number(releaseDate.slice(0, 4));
  return Number.isFinite(year) && year > 1900 && year < 2100 ? year : undefined;
}

export class AudiusProviderAdapter implements MusicProviderAdapter {
  readonly id = 'audius';
  readonly name = 'Audius Public API';
  readonly documentationUrl = 'https://docs.audius.org/developers/api/';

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

  private host: string = FALLBACK_HOST;
  private hostExpiresAt = 0;
  private cache = new Map<string, CacheEntry<unknown>>();

  isConfigured(): boolean {
    return true;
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

  private async resolveHost(): Promise<string> {
    if (this.host && Date.now() < this.hostExpiresAt) return this.host;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(HOST_DISCOVERY_URL, { signal: controller.signal });
      if (res.ok) {
        const json = (await res.json()) as { data?: string[] };
        const candidate = json.data?.find((u) => typeof u === 'string' && u.startsWith('https://'));
        if (candidate) {
          this.host = candidate.replace(/\/$/, '');
          this.hostExpiresAt = Date.now() + HOST_TTL_MS;
          return this.host;
        }
      }
    } catch {
      // Use fallback host
    } finally {
      clearTimeout(timer);
    }
    this.host = FALLBACK_HOST;
    this.hostExpiresAt = Date.now() + 2 * 60 * 1000;
    return this.host;
  }

  private async fetchJson<T>(pathAndQuery: string): Promise<T> {
    const host = await this.resolveHost();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(`${host}${pathAndQuery}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Audius API returned HTTP ${res.status}.`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private mapTrack(raw: AudiusTrackRaw, host: string): Track | null {
    if (!raw?.id || !raw.title) return null;
    if (raw.is_unlisted || raw.is_streamable === false) return null;
    const duration = Number.isFinite(raw.duration) && raw.duration > 0 ? Math.round(raw.duration) : 0;
    const streamUrl = `${host}/v1/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${APP_NAME}`;

    return {
      id: `audius_${raw.id}`,
      providerId: this.id,
      providerTrackId: raw.id,
      title: raw.title,
      artist: raw.user?.name || raw.user?.handle || 'Independent Artist',
      album: raw.genre ? `${raw.genre} Single` : 'Audius Release',
      artworkUrl: pickArtwork(raw.artwork),
      durationSec: duration,
      genre: raw.genre,
      releaseYear: extractYear(raw.release_date),
      mood: raw.mood || raw.genre,
      availability: 'full',
      streamUrl,
      licenseInfo: 'Full-length independent artist stream via Audius Public API',
      attribution: 'Streamed via Audius',
      accentColor: pickAccent(raw.id),
      isDemoSynth: false,
    };
  }

  async getTrendingTracks(
    options: number | { limit?: number; page?: number; time?: 'week' | 'month' | 'allTime'; genre?: string } = 12
  ): Promise<SearchResult<Track>> {
    const opts = typeof options === 'number' ? { limit: options } : options;
    const safeLimit = Math.min(Math.max(Math.trunc(opts.limit ?? 12), 1), 30);
    const safePage = Math.max(Math.trunc(opts.page ?? 1), 1);
    const offset = (safePage - 1) * safeLimit;
    const time: 'week' | 'month' | 'allTime' =
      opts.time === 'month' || opts.time === 'allTime' ? opts.time : 'week';
    const genre = opts.genre && opts.genre !== 'All' ? opts.genre.trim() : '';

    const cacheKey = `trending:${time}:${genre}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const host = await this.resolveHost();
    const params = new URLSearchParams({
      limit: String(safeLimit),
      offset: String(offset),
      time,
      app_name: APP_NAME,
    });
    if (genre) {
      params.set('genre', genre);
    }

    const json = await this.fetchJson<{ data?: AudiusTrackRaw[] }>(
      `/v1/tracks/trending?${params.toString()}`
    );

    const raw = json.data ?? [];
    const items = raw
      .map((item) => this.mapTrack(item, host))
      .filter((t): t is Track => Boolean(t));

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

  async getPlaylistTracks(playlistId: string, limit = 30): Promise<Track[]> {
    if (!/^[a-zA-Z0-9]+$/.test(playlistId)) return [];
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
    const cacheKey = `playlist_tracks:${playlistId}:${safeLimit}`;
    const cached = this.getCached<Track[]>(cacheKey);
    if (cached) return cached;

    const host = await this.resolveHost();
    const json = await this.fetchJson<{ data?: AudiusTrackRaw[] }>(
      `/v1/playlists/${encodeURIComponent(playlistId)}/tracks?app_name=${APP_NAME}`
    );
    const items = (json.data ?? [])
      .map((item) => this.mapTrack(item, host))
      .filter((t): t is Track => Boolean(t))
      .slice(0, safeLimit);

    this.setCached(cacheKey, items);
    return items;
  }

  async searchTracks(query: string, limit = 20, page = 1): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 40);
    const safePage = Math.max(Math.trunc(page), 1);
    const offset = (safePage - 1) * safeLimit;
    const cacheKey = `tracks:${query.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const host = await this.resolveHost();
    const params = new URLSearchParams({
      query,
      limit: String(safeLimit),
      offset: String(offset),
      app_name: APP_NAME,
    });
    const json = await this.fetchJson<{ data?: AudiusTrackRaw[] }>(`/v1/tracks/search?${params.toString()}`);

    const raw = json.data ?? [];
    const items = raw
      .map((item) => this.mapTrack(item, host))
      .filter((t): t is Track => Boolean(t))
      .slice(0, safeLimit);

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
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
    const cacheKey = `artists:${query.toLowerCase()}:${safeLimit}:${page}`;
    const cached = this.getCached<SearchResult<Artist>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      query,
      app_name: APP_NAME,
    });
    const json = await this.fetchJson<{ data?: AudiusUser[] }>(`/v1/users/search?${params.toString()}`);

    const items: Artist[] = (json.data ?? [])
      .filter((u) => u?.id && u.name)
      .slice(0, safeLimit)
      .map((u) => ({
        id: `audius_artist_${u.id}`,
        providerId: this.id,
        providerArtistId: u.id,
        name: u.name,
        artworkUrl: pickArtwork(u.profile_picture),
        genres: u.handle ? [`@${u.handle}`] : [],
        attribution: 'Artist profile via Audius',
      }));

    const result: SearchResult<Artist> = {
      items,
      total: items.length,
      providerId: this.id,
      page,
      hasMore: false,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchAlbums(query: string, limit = 20, page = 1): Promise<SearchResult<Album>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
    const cacheKey = `albums:${query.toLowerCase()}:${safeLimit}:${page}`;
    const cached = this.getCached<SearchResult<Album>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      query,
      app_name: APP_NAME,
    });
    const json = await this.fetchJson<{ data?: AudiusPlaylistRaw[] }>(
      `/v1/playlists/search?${params.toString()}`
    );

    const items: Album[] = (json.data ?? [])
      .filter((p) => p?.id && p.playlist_name)
      .slice(0, safeLimit)
      .map((p) => ({
        id: `audius_album_${p.id}`,
        providerId: this.id,
        providerAlbumId: p.id,
        title: p.playlist_name,
        artist: p.user?.name || p.user?.handle || 'Audius Curator',
        artworkUrl: pickArtwork(p.artwork),
        releaseYear: extractYear(p.release_date),
        trackCount: p.track_count,
      }));

    const result: SearchResult<Album> = {
      items,
      total: items.length,
      providerId: this.id,
      page,
      hasMore: false,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async getTrack(providerTrackId: string): Promise<Track | null> {
    if (!/^[a-zA-Z0-9]+$/.test(providerTrackId)) return null;
    const cacheKey = `track:${providerTrackId}`;
    const cached = this.getCached<Track>(cacheKey);
    if (cached) return cached;

    const host = await this.resolveHost();
    const json = await this.fetchJson<{ data?: AudiusTrackRaw }>(
      `/v1/tracks/${encodeURIComponent(providerTrackId)}?app_name=${APP_NAME}`
    );
    const mapped = json.data ? this.mapTrack(json.data, host) : null;
    if (mapped) {
      this.setCached(cacheKey, mapped);
    }
    return mapped;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    const host = await this.resolveHost();
    return {
      trackId: `audius_${providerTrackId}`,
      providerId: this.id,
      availability: 'full',
      streamUrl: `${host}/v1/tracks/${encodeURIComponent(providerTrackId)}/stream?app_name=${APP_NAME}`,
      attribution: 'Streamed via Audius',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    const track = await this.getTrack(providerTrackId);
    return Boolean(track && track.availability === 'full');
  }
}
