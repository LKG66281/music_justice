import fs from 'node:fs';
import path from 'node:path';

export interface YouTubeThumbnail {
  url?: string;
}

export interface YouTubeThumbnailsMap {
  maxres?: YouTubeThumbnail;
  standard?: YouTubeThumbnail;
  high?: YouTubeThumbnail;
  medium?: YouTubeThumbnail;
  default?: YouTubeThumbnail;
}

export interface YouTubeMusicMetadata {
  videoId: string;
  title: string;
  artist: string;
  channelTitle: string;
  albumArtUrl?: string;
  durationSec: number;
  categoryId: string;
  releaseYear?: number;
  description?: string;
  cachedAt: number;
}

interface QueryCacheEntry {
  videoIds: string[];
  cachedAt: number;
  expiresAt: number;
}

interface PersistedCachePayload {
  version: 1;
  tracks: Record<string, YouTubeMusicMetadata>;
  queries: Record<string, QueryCacheEntry>;
}

const TRACK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per video ID
const QUERY_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours per search query / chart
const MAX_TRACK_ENTRIES = 600;
const MAX_QUERY_ENTRIES = 180;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function parseIsoDuration(iso?: string): number {
  if (!iso) return 0;
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return 0;
  const hours = Number(match[1] ?? 0);
  const mins = Number(match[2] ?? 0);
  const secs = Number(match[3] ?? 0);
  return hours * 3600 + mins * 60 + secs;
}

export function cleanArtistName(channelTitle?: string): string {
  const decoded = decodeHtmlEntities(channelTitle?.trim() || '');
  if (!decoded) return 'YouTube Music';
  // YouTube auto-generated Topic channels append " - Topic"
  const stripped = decoded.replace(/\s*-\s*Topic$/i, '').trim();
  return stripped || decoded;
}

export function cleanTrackTitle(rawTitle: string): string {
  return decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
}

export function pickBestAlbumArtUrl(thumbs?: YouTubeThumbnailsMap): string | undefined {
  const candidate =
    thumbs?.maxres?.url ||
    thumbs?.standard?.url ||
    thumbs?.high?.url ||
    thumbs?.medium?.url ||
    thumbs?.default?.url;
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function extractReleaseYear(publishedAt?: string): number | undefined {
  if (!publishedAt) return undefined;
  const year = Number(publishedAt.slice(0, 4));
  return Number.isFinite(year) && year > 2004 && year < 2100 ? year : undefined;
}

export function normalizeSearchCacheKey(query: string, limit: number, page: number): string {
  const normalized = query.trim().toLowerCase().replace(/\s+/g, ' ');
  return `search:${normalized}:${limit}:${page}`;
}

export class YouTubeMusicCache {
  private tracks = new Map<string, YouTubeMusicMetadata>();
  private queries = new Map<string, QueryCacheEntry>();
  private cacheFilePath: string;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(cacheDir = path.resolve(process.cwd(), '.cache')) {
    this.cacheFilePath = path.join(cacheDir, 'youtube-music-cache.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.cacheFilePath)) return;
      const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedCachePayload>;
      const now = Date.now();

      if (parsed.tracks && typeof parsed.tracks === 'object') {
        for (const [vid, meta] of Object.entries(parsed.tracks)) {
          if (
            VIDEO_ID_RE.test(vid) &&
            meta &&
            typeof meta.title === 'string' &&
            typeof meta.artist === 'string' &&
            typeof meta.cachedAt === 'number' &&
            now - meta.cachedAt < TRACK_TTL_MS
          ) {
            this.tracks.set(vid, meta);
          }
        }
      }

      if (parsed.queries && typeof parsed.queries === 'object') {
        for (const [key, entry] of Object.entries(parsed.queries)) {
          if (
            entry &&
            Array.isArray(entry.videoIds) &&
            typeof entry.expiresAt === 'number' &&
            entry.expiresAt > now
          ) {
            this.queries.set(key, entry);
          }
        }
      }
    } catch {
      // Corrupt or unreadable disk cache starts fresh
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.writeToDisk();
    }, 800);
    this.persistTimer.unref?.();
  }

  private writeToDisk(): void {
    try {
      const dir = path.dirname(this.cacheFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const payload: PersistedCachePayload = {
        version: 1,
        tracks: Object.fromEntries(this.tracks.entries()),
        queries: Object.fromEntries(this.queries.entries()),
      };
      fs.writeFileSync(this.cacheFilePath, JSON.stringify(payload), 'utf8');
    } catch {
      // Ignore disk write issues on read-only environments
    }
  }

  getTrack(videoId: string): YouTubeMusicMetadata | null {
    if (!VIDEO_ID_RE.test(videoId)) return null;
    const entry = this.tracks.get(videoId);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt >= TRACK_TTL_MS) {
      this.tracks.delete(videoId);
      return null;
    }
    // Refresh insertion order for LRU behavior
    this.tracks.delete(videoId);
    this.tracks.set(videoId, entry);
    return entry;
  }

  setTrack(meta: YouTubeMusicMetadata): void {
    if (!VIDEO_ID_RE.test(meta.videoId)) return;
    if (this.tracks.size >= MAX_TRACK_ENTRIES) {
      const oldest = this.tracks.keys().next().value;
      if (oldest) this.tracks.delete(oldest);
    }
    this.tracks.set(meta.videoId, meta);
    this.schedulePersist();
  }

  setTracks(metas: YouTubeMusicMetadata[]): void {
    if (metas.length === 0) return;
    for (const meta of metas) {
      if (!VIDEO_ID_RE.test(meta.videoId)) continue;
      if (this.tracks.size >= MAX_TRACK_ENTRIES) {
        const oldest = this.tracks.keys().next().value;
        if (oldest) this.tracks.delete(oldest);
      }
      this.tracks.set(meta.videoId, meta);
    }
    this.schedulePersist();
  }

  getQuery(cacheKey: string): YouTubeMusicMetadata[] | null {
    const entry = this.queries.get(cacheKey);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.queries.delete(cacheKey);
      return null;
    }
    const items: YouTubeMusicMetadata[] = [];
    for (const vid of entry.videoIds) {
      const meta = this.getTrack(vid);
      if (!meta) {
        // Any evicted track invalidates the query slice cleanly
        this.queries.delete(cacheKey);
        return null;
      }
      items.push(meta);
    }
    return items;
  }

  setQuery(cacheKey: string, metas: YouTubeMusicMetadata[]): void {
    this.setTracks(metas);
    if (this.queries.size >= MAX_QUERY_ENTRIES) {
      const oldest = this.queries.keys().next().value;
      if (oldest) this.queries.delete(oldest);
    }
    const now = Date.now();
    this.queries.set(cacheKey, {
      videoIds: metas.map((m) => m.videoId),
      cachedAt: now,
      expiresAt: now + QUERY_TTL_MS,
    });
    this.schedulePersist();
  }
}

export const youtubeMusicCache = new YouTubeMusicCache();
