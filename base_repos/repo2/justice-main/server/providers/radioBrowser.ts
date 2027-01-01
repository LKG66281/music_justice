import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface RadioStationRaw {
  stationuuid: string;
  name: string;
  url_resolved?: string;
  url?: string;
  favicon?: string;
  tags?: string;
  country?: string;
  countrycode?: string;
  language?: string;
  codec?: string;
  bitrate?: number;
  hls?: number;
  votes?: number;
  clickcount?: number;
}

const FALLBACK_HOSTS = [
  'https://de1.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
  'https://nl1.api.radio-browser.info',
];
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

const ACCENT_PALETTE = ['#e85d3f', '#687e75', '#7e8694', '#c97b4a', '#b85c4e'];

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

export class RadioBrowserProviderAdapter implements MusicProviderAdapter {
  readonly id = 'radio';
  readonly name = 'Radio Browser Live';
  readonly documentationUrl = 'https://api.radio-browser.info/';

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

  private hostIndex = 0;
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

  private async fetchJson<T>(pathAndQuery: string): Promise<T> {
    let lastError: unknown = new Error('Unable to reach Radio Browser.');
    for (let attempt = 0; attempt < FALLBACK_HOSTS.length; attempt++) {
      const host = FALLBACK_HOSTS[(this.hostIndex + attempt) % FALLBACK_HOSTS.length];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch(`${host}${pathAndQuery}`, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'SonaMusicApp/1.0',
          },
        });
        if (!res.ok) {
          lastError = new Error(`Radio Browser returned HTTP ${res.status}.`);
          continue;
        }
        this.hostIndex = (this.hostIndex + attempt) % FALLBACK_HOSTS.length;
        return (await res.json()) as T;
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  private mapStation(raw: RadioStationRaw): Track | null {
    if (!raw?.stationuuid || !raw.name?.trim()) return null;
    // Skip HLS playlists because Chrome/Firefox HTMLAudioElement does not play .m3u8 natively.
    if (raw.hls === 1) return null;
    const streamUrl = isHttpsUrl(raw.url_resolved) || isHttpsUrl(raw.url);
    if (!streamUrl) return null;
    if (/\.m3u8(\?|$)/i.test(streamUrl)) return null;

    const tags = (raw.tags ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const primaryGenre = tags[0] ? tags[0].charAt(0).toUpperCase() + tags[0].slice(1) : 'Live Radio';
    const country = raw.country?.trim() || undefined;
    const bitrate = typeof raw.bitrate === 'number' && raw.bitrate > 0 ? Math.round(raw.bitrate) : undefined;
    const subtitleParts = [country, bitrate ? `${bitrate} kbps` : undefined].filter(Boolean);

    return {
      id: `radio_${raw.stationuuid}`,
      providerId: this.id,
      providerTrackId: raw.stationuuid,
      title: raw.name.trim(),
      artist: subtitleParts.length > 0 ? subtitleParts.join(' · ') : 'Live Internet Radio',
      album: raw.language ? `${raw.language} Broadcast` : 'Global Live Radio',
      artworkUrl: isHttpsUrl(raw.favicon),
      durationSec: 0,
      genre: primaryGenre,
      availability: 'full',
      streamUrl,
      licenseInfo: 'Live free broadcast indexed by Radio Browser',
      attribution: 'Live stream via Radio Browser',
      accentColor: pickAccent(raw.stationuuid),
      isDemoSynth: false,
      isLive: true,
      country,
      bitrateKbps: bitrate,
    };
  }

  async getPopularStations(params: { tag?: string; limit?: number; page?: number } = {}): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(params.limit ?? 18), 1), 40);
    const safePage = Math.max(Math.trunc(params.page ?? 1), 1);
    const offset = (safePage - 1) * safeLimit;
    const tag = (params.tag ?? '').trim().toLowerCase();
    const cacheKey = `popular:${tag}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const query = new URLSearchParams({
      limit: String(safeLimit + 8), // buffer for HLS/invalid filtering
      offset: String(offset),
      order: 'clickcount',
      reverse: 'true',
      hidebroken: 'true',
      is_https: 'true',
    });
    if (tag && tag !== 'all') {
      query.set('tag', tag);
    }

    const raw = await this.fetchJson<RadioStationRaw[]>(`/json/stations/search?${query.toString()}`);
    const items = raw
      .map((s) => this.mapStation(s))
      .filter((t): t is Track => Boolean(t))
      .slice(0, safeLimit);

    const result: SearchResult<Track> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: raw.length >= safeLimit + 4,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchTracks(query: string, limit = 20, page = 1): Promise<SearchResult<Track>> {
    const trimmed = query.trim();
    if (!trimmed) return { items: [], total: 0, providerId: this.id, page, hasMore: false };
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 40);
    const safePage = Math.max(Math.trunc(page), 1);
    const offset = (safePage - 1) * safeLimit;
    const cacheKey = `search:${trimmed.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    // Query both station name and genre tag in parallel for rich coverage
    const base = {
      limit: String(safeLimit + 6),
      offset: String(offset),
      order: 'clickcount',
      reverse: 'true',
      hidebroken: 'true',
      is_https: 'true',
    };

    const byName = new URLSearchParams({ ...base, name: trimmed });
    const byTag = new URLSearchParams({ ...base, tag: trimmed.toLowerCase() });

    const [nameRes, tagRes] = await Promise.allSettled([
      this.fetchJson<RadioStationRaw[]>(`/json/stations/search?${byName.toString()}`),
      this.fetchJson<RadioStationRaw[]>(`/json/stations/search?${byTag.toString()}`),
    ]);

    const merged: RadioStationRaw[] = [];
    const seen = new Set<string>();
    for (const settled of [nameRes, tagRes]) {
      if (settled.status !== 'fulfilled') continue;
      for (const st of settled.value) {
        if (!st.stationuuid || seen.has(st.stationuuid)) continue;
        seen.add(st.stationuuid);
        merged.push(st);
      }
    }

    const items = merged
      .map((s) => this.mapStation(s))
      .filter((t): t is Track => Boolean(t))
      .slice(0, safeLimit);

    const result: SearchResult<Track> = {
      items,
      total: offset + items.length,
      providerId: this.id,
      page: safePage,
      hasMore: merged.length > safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchArtists(): Promise<SearchResult<Artist>> {
    return { items: [], total: 0, providerId: this.id, page: 1, hasMore: false };
  }

  async searchAlbums(): Promise<SearchResult<Album>> {
    return { items: [], total: 0, providerId: this.id, page: 1, hasMore: false };
  }

  async getTrack(providerTrackId: string): Promise<Track | null> {
    if (!/^[a-zA-Z0-9-]+$/.test(providerTrackId)) return null;
    const cacheKey = `station:${providerTrackId}`;
    const cached = this.getCached<Track>(cacheKey);
    if (cached) return cached;

    const raw = await this.fetchJson<RadioStationRaw[]>(
      `/json/stations/byuuid?uuids=${encodeURIComponent(providerTrackId)}`
    );
    const mapped = raw[0] ? this.mapStation(raw[0]) : null;
    if (mapped) {
      this.setCached(cacheKey, mapped);
    }
    return mapped;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    const track = await this.getTrack(providerTrackId);
    return {
      trackId: `radio_${providerTrackId}`,
      providerId: this.id,
      availability: track ? 'full' : 'unavailable',
      streamUrl: track?.streamUrl,
      attribution: 'Live stream via Radio Browser',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    const track = await this.getTrack(providerTrackId);
    return Boolean(track?.streamUrl);
  }
}
