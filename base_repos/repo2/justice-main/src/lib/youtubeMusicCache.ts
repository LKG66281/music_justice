import type { Track } from '../types/music';

export interface YouTubeMusicCacheRecord {
  videoId: string;
  title: string;
  artist: string;
  albumArtUrl?: string;
  durationSec: number;
  releaseYear?: number;
  cachedAt: number;
  expiresAt: number;
}

interface QueryCacheRecord {
  videoIds: string[];
  expiresAt: number;
}

const TRACKS_STORAGE_KEY = 'justice_yt_music_tracks_v1';
const QUERIES_STORAGE_KEY = 'justice_yt_music_queries_v1';
const TRACK_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours per video ID
const QUERY_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours per search query / popular list
const MAX_TRACKS = 250;
const MAX_QUERIES = 60;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const ACCENT_PALETTE = ['#e85d3f', '#b85c4e', '#c97b4a', '#7e8694', '#687e75'];

function pickAccent(seed: string): string {
  const num = seed.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return ACCENT_PALETTE[Math.abs(num) % ACCENT_PALETTE.length];
}

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeQueryKey(query: string, limit: number, page: number): string {
  const clean = query.trim().toLowerCase().replace(/\s+/g, ' ');
  return `search:${clean}:${limit}:${page}`;
}

export function youtubeRecordToTrack(rec: YouTubeMusicCacheRecord): Track {
  return {
    id: `youtube_${rec.videoId}`,
    providerId: 'youtube',
    providerTrackId: rec.videoId,
    title: rec.title,
    artist: rec.artist,
    album: 'YouTube Music',
    artworkUrl: rec.albumArtUrl,
    durationSec: rec.durationSec,
    genre: 'Music',
    releaseYear: rec.releaseYear,
    availability: 'embed_only',
    // Official YouTube embedded player URL only
    streamUrl: `https://www.youtube.com/embed/${rec.videoId}`,
    licenseInfo: 'Official embedded YouTube Music player',
    attribution: 'Music via YouTube',
    accentColor: pickAccent(rec.videoId),
    isDemoSynth: false,
  };
}

function pruneTrackMap(map: Record<string, YouTubeMusicCacheRecord>, now: number): Record<string, YouTubeMusicCacheRecord> {
  const entries = Object.entries(map).filter(
    ([vid, rec]) =>
      VIDEO_ID_RE.test(vid) &&
      rec &&
      typeof rec.title === 'string' &&
      typeof rec.expiresAt === 'number' &&
      rec.expiresAt > now
  );
  entries.sort((a, b) => (b[1].cachedAt ?? 0) - (a[1].cachedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_TRACKS));
}

function pruneQueryMap(map: Record<string, QueryCacheRecord>, now: number): Record<string, QueryCacheRecord> {
  const entries = Object.entries(map).filter(
    ([, rec]) => rec && Array.isArray(rec.videoIds) && typeof rec.expiresAt === 'number' && rec.expiresAt > now
  );
  entries.sort((a, b) => b[1].expiresAt - a[1].expiresAt);
  return Object.fromEntries(entries.slice(0, MAX_QUERIES));
}

export function cacheYouTubeTracks(tracks: Track[]): void {
  const ytTracks = tracks.filter(
    (t) => t.providerId === 'youtube' && VIDEO_ID_RE.test(t.providerTrackId)
  );
  if (ytTracks.length === 0) return;

  const now = Date.now();
  const map = pruneTrackMap(safeRead<Record<string, YouTubeMusicCacheRecord>>(TRACKS_STORAGE_KEY, {}), now);

  for (const track of ytTracks) {
    map[track.providerTrackId] = {
      videoId: track.providerTrackId,
      title: track.title,
      artist: track.artist,
      albumArtUrl: track.artworkUrl,
      durationSec: Number.isFinite(track.durationSec) ? Math.max(0, track.durationSec) : 0,
      releaseYear: track.releaseYear,
      cachedAt: now,
      expiresAt: now + TRACK_TTL_MS,
    };
  }

  safeWrite(TRACKS_STORAGE_KEY, pruneTrackMap(map, now));
}

export function getCachedYouTubeTrack(videoId: string): Track | null {
  if (!VIDEO_ID_RE.test(videoId)) return null;
  const now = Date.now();
  const map = safeRead<Record<string, YouTubeMusicCacheRecord>>(TRACKS_STORAGE_KEY, {});
  const rec = map[videoId];
  if (!rec || rec.expiresAt <= now) return null;
  return youtubeRecordToTrack(rec);
}

export function getCachedYouTubeSearch(query: string, limit: number, page = 1): Track[] | null {
  const key = normalizeQueryKey(query, limit, page);
  return getCachedQueryTracks(key);
}

export function cacheYouTubeSearch(query: string, limit: number, page: number, tracks: Track[]): void {
  const key = normalizeQueryKey(query, limit, page);
  cacheQueryTracks(key, tracks);
}

export function getCachedYouTubePopular(limit: number): Track[] | null {
  return getCachedQueryTracks(`popular:${limit}`);
}

export function cacheYouTubePopular(limit: number, tracks: Track[]): void {
  cacheQueryTracks(`popular:${limit}`, tracks);
}

function getCachedQueryTracks(key: string): Track[] | null {
  const now = Date.now();
  const queries = safeRead<Record<string, QueryCacheRecord>>(QUERIES_STORAGE_KEY, {});
  const qRec = queries[key];
  if (!qRec || qRec.expiresAt <= now) return null;

  const trackMap = safeRead<Record<string, YouTubeMusicCacheRecord>>(TRACKS_STORAGE_KEY, {});
  const hydrated: Track[] = [];
  for (const vid of qRec.videoIds) {
    const rec = trackMap[vid];
    if (!rec || rec.expiresAt <= now) {
      return null;
    }
    hydrated.push(youtubeRecordToTrack(rec));
  }
  return hydrated;
}

function cacheQueryTracks(key: string, tracks: Track[]): void {
  cacheYouTubeTracks(tracks);
  const now = Date.now();
  const queries = pruneQueryMap(safeRead<Record<string, QueryCacheRecord>>(QUERIES_STORAGE_KEY, {}), now);
  queries[key] = {
    videoIds: tracks
      .filter((t) => t.providerId === 'youtube' && VIDEO_ID_RE.test(t.providerTrackId))
      .map((t) => t.providerTrackId),
    expiresAt: now + QUERY_TTL_MS,
  };
  safeWrite(QUERIES_STORAGE_KEY, pruneQueryMap(queries, now));
}
