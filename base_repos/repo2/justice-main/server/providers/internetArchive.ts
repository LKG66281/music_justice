import type { Album, Artist, PlaybackInfo, ProviderCapabilities, Track } from '../../src/types/music.ts';
import type { MusicProviderAdapter, SearchResult } from './types.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface ArchiveSearchDoc {
  identifier?: string;
  title?: string | string[];
  creator?: string | string[];
  year?: string | number;
  subject?: string | string[];
  collection?: string | string[];
  downloads?: number;
}

interface ArchiveFileEntry {
  name?: string;
  format?: string;
  length?: string;
  title?: string;
  artist?: string;
  creator?: string;
  album?: string;
  track?: string;
  source?: string;
}

const ARCHIVE_BASE = 'https://archive.org';
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 160;

const ACCENT_PALETTE = ['#c97b4a', '#b56e35', '#7e8694', '#8f6b58', '#687e75'];

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function firstString(value?: string | string[]): string | undefined {
  if (!value) return undefined;
  return Array.isArray(value) ? value.find((s) => typeof s === 'string' && s.trim()) : value.trim() || undefined;
}

function sanitizeLuceneTerm(raw: string): string {
  return raw
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function parseArchiveLength(length?: string): number {
  if (!length) return 0;
  const trimmed = length.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Math.round(Number(trimmed));
    return Number.isFinite(secs) && secs > 0 ? secs : 0;
  }
  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1]);
  if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  return 0;
}

function parseYear(year?: string | number): number | undefined {
  if (year === undefined || year === null) return undefined;
  const num = Number(String(year).slice(0, 4));
  return Number.isFinite(num) && num > 1880 && num < 2100 ? num : undefined;
}

function isAudioFormat(file: ArchiveFileEntry): boolean {
  if (!file.name) return false;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('_vbr.mp3')) return false;
  const isMp3 = lower.endsWith('.mp3');
  const isOgg = lower.endsWith('.ogg');
  const isFlac = lower.endsWith('.flac');
  if (!isMp3 && !isOgg && !isFlac) return false;
  const fmt = (file.format ?? '').toLowerCase();
  return !fmt || fmt.includes('mp3') || fmt.includes('ogg') || fmt.includes('flac') || fmt.includes('audio');
}

function encodeArchivePath(filename: string): string {
  return filename
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function cleanTrackTitleFromFilename(name: string): string {
  const base = name.split('/').pop() ?? name;
  return base
    .replace(/\.(mp3|ogg|flac)$/i, '')
    .replace(/^\d+[\s._-]+/, '')
    .replace(/[_]+/g, ' ')
    .trim();
}

export class InternetArchiveProviderAdapter implements MusicProviderAdapter {
  readonly id = 'archive';
  readonly name = 'Internet Archive Audio';
  readonly documentationUrl = 'https://archive.org/services/docs/api/';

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

  private async fetchJson<T>(url: string, timeoutMs = 8000): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`Internet Archive returned HTTP ${res.status}.`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private isSafeIdentifier(id: string): boolean {
    return /^[a-zA-Z0-9._-]+$/.test(id) && !id.includes('..');
  }

  private async resolveTracksForIdentifier(
    identifier: string,
    fallbackMeta: { title?: string; creator?: string; year?: number; genre?: string },
    maxFilesPerItem = 2
  ): Promise<Track[]> {
    if (!this.isSafeIdentifier(identifier)) return [];
    const cacheKey = `item_tracks:${identifier}:${maxFilesPerItem}`;
    const cached = this.getCached<Track[]>(cacheKey);
    if (cached) return cached;

    try {
      const data = await this.fetchJson<{ result?: ArchiveFileEntry[] }>(
        `${ARCHIVE_BASE}/metadata/${encodeURIComponent(identifier)}/files`,
        6500
      );
      const files = (data.result ?? []).filter(isAudioFormat);
      // Prefer MP3 first for universal browser playback, then OGG, then FLAC
      const sorted = files.sort((a, b) => {
        const score = (name = '') => {
          const lower = name.toLowerCase();
          if (lower.endsWith('.mp3')) return 0;
          if (lower.endsWith('.ogg')) return 1;
          return 2;
        };
        const diff = score(a.name) - score(b.name);
        if (diff !== 0) return diff;
        const aIsOrig = a.source === 'original' ? 0 : 1;
        const bIsOrig = b.source === 'original' ? 0 : 1;
        return aIsOrig - bIsOrig;
      });

      const seenTitles = new Set<string>();
      const tracks: Track[] = [];
      for (const file of sorted) {
        if (!file.name) continue;
        const title = file.title?.trim() || cleanTrackTitleFromFilename(file.name) || fallbackMeta.title || identifier;
        const titleKey = title.toLowerCase();
        if (seenTitles.has(titleKey)) continue;
        seenTitles.add(titleKey);

        const durationSec = parseArchiveLength(file.length);
        const streamUrl = `${ARCHIVE_BASE}/download/${encodeURIComponent(identifier)}/${encodeArchivePath(file.name)}`;
        const encodedId = `${identifier}::${Buffer.from(file.name, 'utf8').toString('base64url')}`;

        tracks.push({
          id: `archive_${encodedId}`,
          providerId: this.id,
          providerTrackId: encodedId,
          title,
          artist: file.artist?.trim() || file.creator?.trim() || fallbackMeta.creator || 'Internet Archive Artist',
          album: file.album?.trim() || fallbackMeta.title || 'Internet Archive Audio',
          artworkUrl: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(identifier)}`,
          durationSec,
          genre: fallbackMeta.genre,
          releaseYear: fallbackMeta.year,
          availability: 'full',
          streamUrl,
          licenseInfo: 'Full-length audio hosted by the Internet Archive',
          attribution: 'Streamed via Internet Archive',
          accentColor: pickAccent(identifier),
          isDemoSynth: false,
        });

        if (tracks.length >= maxFilesPerItem) break;
      }

      this.setCached(cacheKey, tracks);
      return tracks;
    } catch {
      return [];
    }
  }

  async searchTracks(query: string, limit = 16, page = 1): Promise<SearchResult<Track>> {
    const clean = sanitizeLuceneTerm(query);
    if (!clean) {
      return { items: [], total: 0, providerId: this.id, page, hasMore: false };
    }
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
    const safePage = Math.max(Math.trunc(page), 1);
    const cacheKey = `tracks:${clean.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Track>>(cacheKey);
    if (cached) return cached;

    const itemRows = Math.min(safeLimit, 12);
    const lucene = `mediatype:audio AND (${clean}) AND -collection:librivoxaudio AND -collection:audio_bookspoetry AND -collection:podcasts`;
    const params = new URLSearchParams({
      q: lucene,
      'sort[]': 'downloads desc',
      rows: String(itemRows),
      page: String(safePage),
      output: 'json',
    });
    params.append('fl[]', 'identifier');
    params.append('fl[]', 'title');
    params.append('fl[]', 'creator');
    params.append('fl[]', 'year');
    params.append('fl[]', 'subject');

    const json = await this.fetchJson<{
      response?: { numFound?: number; docs?: ArchiveSearchDoc[] };
    }>(`${ARCHIVE_BASE}/advancedsearch.php?${params.toString()}`);

    const docs = (json.response?.docs ?? []).filter((d) => d.identifier && this.isSafeIdentifier(d.identifier));
    const perItemLimit = docs.length <= 4 ? 3 : 2;

    const batches = await Promise.all(
      docs.slice(0, 10).map((doc) =>
        this.resolveTracksForIdentifier(
          doc.identifier!,
          {
            title: firstString(doc.title),
            creator: firstString(doc.creator),
            year: parseYear(doc.year),
            genre: firstString(doc.subject)?.slice(0, 40),
          },
          perItemLimit
        )
      )
    );

    const items = batches.flat().slice(0, safeLimit);
    const numFound = json.response?.numFound ?? items.length;
    const result: SearchResult<Track> = {
      items,
      total: numFound,
      providerId: this.id,
      page: safePage,
      hasMore: safePage * itemRows < numFound && docs.length >= itemRows,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchArtists(query: string, limit = 16, page = 1): Promise<SearchResult<Artist>> {
    const clean = sanitizeLuceneTerm(query);
    if (!clean) return { items: [], total: 0, providerId: this.id, page, hasMore: false };
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
    const safePage = Math.max(Math.trunc(page), 1);
    const cacheKey = `artists:${clean.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Artist>>(cacheKey);
    if (cached) return cached;

    const lucene = `mediatype:audio AND creator:(${clean}) AND -collection:librivoxaudio`;
    const params = new URLSearchParams({
      q: lucene,
      'sort[]': 'downloads desc',
      rows: String(Math.min(safeLimit * 2, 36)),
      page: String(safePage),
      output: 'json',
    });
    params.append('fl[]', 'identifier');
    params.append('fl[]', 'creator');
    params.append('fl[]', 'subject');

    const json = await this.fetchJson<{ response?: { numFound?: number; docs?: ArchiveSearchDoc[] } }>(
      `${ARCHIVE_BASE}/advancedsearch.php?${params.toString()}`
    );

    const seen = new Set<string>();
    const items: Artist[] = [];
    for (const doc of json.response?.docs ?? []) {
      const name = firstString(doc.creator);
      if (!name || !doc.identifier) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        id: `archive_artist_${encodeURIComponent(key)}`,
        providerId: this.id,
        providerArtistId: doc.identifier,
        name,
        artworkUrl: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(doc.identifier)}`,
        genres: ['Internet Archive'],
        attribution: 'Creator archive via Internet Archive',
      });
      if (items.length >= safeLimit) break;
    }

    const result: SearchResult<Artist> = {
      items,
      total: json.response?.numFound ?? items.length,
      providerId: this.id,
      page: safePage,
      hasMore: safePage * safeLimit < (json.response?.numFound ?? 0),
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async searchAlbums(query: string, limit = 16, page = 1): Promise<SearchResult<Album>> {
    const clean = sanitizeLuceneTerm(query);
    if (!clean) return { items: [], total: 0, providerId: this.id, page, hasMore: false };
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 30);
    const safePage = Math.max(Math.trunc(page), 1);
    const cacheKey = `albums:${clean.toLowerCase()}:${safeLimit}:${safePage}`;
    const cached = this.getCached<SearchResult<Album>>(cacheKey);
    if (cached) return cached;

    const lucene = `mediatype:audio AND (${clean}) AND -collection:librivoxaudio AND -collection:audio_bookspoetry`;
    const params = new URLSearchParams({
      q: lucene,
      'sort[]': 'downloads desc',
      rows: String(safeLimit),
      page: String(safePage),
      output: 'json',
    });
    params.append('fl[]', 'identifier');
    params.append('fl[]', 'title');
    params.append('fl[]', 'creator');
    params.append('fl[]', 'year');

    const json = await this.fetchJson<{ response?: { numFound?: number; docs?: ArchiveSearchDoc[] } }>(
      `${ARCHIVE_BASE}/advancedsearch.php?${params.toString()}`
    );

    const items: Album[] = (json.response?.docs ?? [])
      .filter((doc) => doc.identifier && this.isSafeIdentifier(doc.identifier))
      .map((doc) => ({
        id: `archive_album_${doc.identifier}`,
        providerId: this.id,
        providerAlbumId: doc.identifier!,
        title: firstString(doc.title) || doc.identifier!,
        artist: firstString(doc.creator) || 'Internet Archive',
        artworkUrl: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(doc.identifier!)}`,
        releaseYear: parseYear(doc.year),
      }));

    const numFound = json.response?.numFound ?? items.length;
    const result: SearchResult<Album> = {
      items,
      total: numFound,
      providerId: this.id,
      page: safePage,
      hasMore: safePage * safeLimit < numFound && items.length >= safeLimit,
    };
    this.setCached(cacheKey, result);
    return result;
  }

  async getAlbumTracks(identifier: string, limit = 25): Promise<Track[]> {
    if (!this.isSafeIdentifier(identifier)) return [];
    const tracks = await this.resolveTracksForIdentifier(
      identifier,
      { title: identifier },
      Math.min(Math.max(Math.trunc(limit), 1), 40)
    );
    return tracks;
  }

  async getTrack(providerTrackId: string): Promise<Track | null> {
    const [identifier, encodedFile] = providerTrackId.split('::');
    if (!identifier || !this.isSafeIdentifier(identifier)) return null;
    const tracks = await this.resolveTracksForIdentifier(identifier, { title: identifier }, 40);
    if (!encodedFile) return tracks[0] ?? null;
    return tracks.find((t) => t.providerTrackId === providerTrackId) ?? tracks[0] ?? null;
  }

  async getPlaybackInfo(providerTrackId: string): Promise<PlaybackInfo> {
    const track = await this.getTrack(providerTrackId);
    return {
      trackId: `archive_${providerTrackId}`,
      providerId: this.id,
      availability: track ? 'full' : 'unavailable',
      streamUrl: track?.streamUrl,
      attribution: 'Streamed via Internet Archive',
    };
  }

  async checkAvailability(providerTrackId: string): Promise<boolean> {
    const track = await this.getTrack(providerTrackId);
    return Boolean(track?.streamUrl);
  }
}
