import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface ItunesRawItem {
  wrapperType?: string;
  kind?: string;
  trackId?: number;
  artistId?: number;
  collectionId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
  previewUrl?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  releaseDate?: string;
  trackCount?: number;
}

interface ItunesApiResponse {
  resultCount: number;
  results: ItunesRawItem[];
}

const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP_URL = 'https://itunes.apple.com/lookup';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;

const ACCENT_PALETTE = ['#e85d3f', '#c97b4a', '#b56e35', '#7e8694', '#b85c4e'];

function pickAccent(seed: number | string): string {
  const num = typeof seed === 'number' ? seed : seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function upgradeArtwork(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/\d+x\d+bb\./i, '/600x600bb.');
}

function extractYear(releaseDate?: string): number | undefined {
  if (!releaseDate) return undefined;
  const year = Number(releaseDate.slice(0, 4));
  return Number.isFinite(year) && year > 1900 && year < 2100 ? year : undefined;
}

export class ItunesProviderAdapter implements MusicProviderAdapter {
  readonly id = 'itunes';
  readonly name = 'iTunes Search API';
  readonly documentationUrl =
    'https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/';

  readonly capabilities: ProviderCapabilities = {
    supportsSearchTracks: true,
    supportsSearchArtists: true,
    supportsSearchAlbums: true,
    supportsFullPlayback: false,
    supportsPreviewPlayback: true,
    supportsOfflineDownloads: false,
    supportsSynchronizedRooms: false,
    requiresUserAuth: false,
    attributionRequired: true,
  };

  private cache = new Map<string, CacheEntry<unknown>>();

  isConfigured(): boolean {
    // Public Apple Search API requires no API key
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

  private async fetchJson(url: string): Promise<ItunesApiResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        throw new Error(`iTunes Search API returned HTTP ${res.status}.`);
      }
      const data = (await res.json()) as ItunesApiResponse;
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  private mapTrack(raw: ItunesRawItem): Track | null {
    if (!raw.trackId || !raw.trackName || !raw.artistName) return null;
    const providerTrackId = String(raw.trackId);
    const hasPreview = Boolean(raw.previewUrl && raw.previewUrl.startsWith('https://'));

    return {
      id: `itunes_${providerTrackId}`,
      providerId: this.id,
      providerTrackId,
      title: raw.trackName,
      artist: raw.artistName,
      album: raw.collectionName ?? 'Single',
      artworkUrl: upgradeArtwork(raw.artworkUrl100 ?? raw.artworkUrl60),
      // Preview streams are ~30s; store full track length separately in metadata if needed
      durationSec: hasPreview ? 30 : Math.max(0, Math.round((raw.trackTimeMillis ?? 0) / 1000)),
      genre: raw.primaryGenreName,
      releaseYear: extractYear(raw.releaseDate),
      mood: raw.primaryGenreName,
      availability: hasPreview ? 'preview' : 'unavailable',
      streamUrl: hasPreview ? raw.previewUrl : undefined,
      licenseInfo: hasPreview ? '30-second preview via iTunes Search API' : 'No preview available',
      attribution: 'Courtesy of Apple / iTunes Search API',
      accentColor: pickAccent(raw.trackId),
      isDemoSynth: false,
    };
  }

  async searchTracks(query: string, limit = 20, page = 1): Promise<SearchResult<Track>> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);
    const cacheKey = `tracks:${query.toLowerCase()}:${safeLimit}:${page}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      term: query,
      media: 'music',
      entity: 'song',
      limit: String(safeLimit),
      country: 'IN',
    });

    const data = await this.fetchJson(`${ITUNES_SEARCH_URL}?${params.toString()}`);
    const items = (data.results ?? [])
      .map((item) => this.mapTrack(item))
      .filter((t): t is Track => Boolean(t));

    const result: SearchResult<Track> = {
      items,
      total: items.length,
      providerId: this.id,
      page,
      hasMore: false,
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
      term: query,
      media: 'music',
      entity: 'musicArtist',
      limit: String(safeLimit),
      country: 'IN',
    });

    const data = await this.fetchJson(`${ITUNES_SEARCH_URL}?${params.toString()}`);
    const items: Artist[] = (data.results ?? [])
      .filter((item) => item.artistId && item.artistName)
      .map((item) => ({
        id: `itunes_artist_${item.artistId}`,
        providerId: this.id,
        providerArtistId: String(item.artistId),
        name: item.artistName!,
        genres: item.primaryGenreName ? [item.primaryGenreName] : [],
        attribution: 'Courtesy of Apple / iTunes Search API',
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
      term: query,
      media: 'music',
      entity: 'album',
      limit: String(safeLimit),
      country: 'IN',
    });

    const data = await this.fetchJson(`${ITUNES_SEARCH_URL}?${params.toString()}`);
    const items: Album[] = (data.results ?? [])
      .filter((item) => item.collectionId && item.collectionName && item.artistName)
      .map((item) => ({
        id: `itunes_album_${item.collectionId}`,
        providerId: this.id,
        providerAlbumId: String(item.collectionId),
        title: item.collectionName!,
        artist: item.artistName!,
        artworkUrl: upgradeArtwork(item.artworkUrl100 ?? item.artworkUrl60),
        releaseYear: extractYear(item.releaseDate),
        trackCount: item.trackCount,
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
    if (!/^\d+$/.test(providerTrackId)) return null;
    const cacheKey = `track:${providerTrackId}`;
    const cached = this.getCached<Track>(cacheKey);
    if (cached) return cached;

    const data = await this.fetchJson(`${ITUNES_LOOKUP_URL}?id=${encodeURIComponent(providerTrackId)}`);
    const mapped = data.results?.[0] ? this.mapTrack(data.results[0]) : null;
    if (mapped) {
      this.setCached(cacheKey, mapped);
    }
    return mapped;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    const track = await this.getTrack(providerTrackId);
    if (!track || !track.streamUrl) {
      return {
        trackId: `itunes_${providerTrackId}`,
        providerId: this.id,
        availability: 'unavailable',
        restrictionReason: 'No preview URL supplied by iTunes Search API.',
        attribution: 'Courtesy of Apple / iTunes Search API',
      };
    }

    return {
      trackId: track.id,
      providerId: this.id,
      availability: 'preview',
      streamUrl: track.streamUrl,
      restrictionReason: 'Official iTunes API supplies 30-second preview clips only.',
      attribution: 'Courtesy of Apple / iTunes Search API',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    const info = await this.getPlaybackInfo(providerTrackId);
    return info.availability === 'preview' || info.availability === 'full';
  }
}
