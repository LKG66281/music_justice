import type { Album, Artist, ProviderStatusInfo, Track } from '../types/music';
import { apiFetch, parseApiJson } from './apiOrigin';
import {
  cacheYouTubePopular,
  cacheYouTubeSearch,
  cacheYouTubeTracks,
  getCachedYouTubePopular,
  getCachedYouTubeSearch,
  getCachedYouTubeTrack,
} from './youtubeMusicCache';

export type CatalogueProviderFilter =
  | 'all'
  | 'youtube'
  | 'soundcloud'
  | 'jiosaavn'
  | 'deezer'
  | 'itunes'
  | 'audius'
  | 'jamendo'
  | 'archive'
  | 'radio';

export interface HealthResponse {
  ok: boolean;
  timestamp: string;
  integrations: {
    geminiConfigured: boolean;
    musicProvidersConfigured: number;
    firebaseConfigured: boolean;
  };
}

export interface ProvidersStatusResponse {
  activeCount: number;
  configured: boolean;
  providers: ProviderStatusInfo[];
  message: string;
}

export interface CatalogueSearchResponse<T = Track | Artist | Album> {
  code?: string;
  error?: string;
  detail?: string;
  providerId?: string;
  items: T[];
  total?: number;
  page?: number;
  hasMore?: boolean;
  sourceCounts?: Record<string, number>;
  youtubeSource?: string;
  youtubeQuotaReason?: string | null;
  debugLogs?: string[];
}

export interface AssistantResponse {
  reply: string;
  moods: string[];
  genres: string[];
  searchQueries: string[];
  actions?: import('../types/assistant').AssistantAction[];
  playlistDraft?: {
    title: string;
    description: string;
    targetEnergy: string;
    recommendedTrackCount: number;
  };
  toolStatus: string;
  providerConnected: boolean;
  debugLogs?: string[];
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await apiFetch('/api/health');
  if (!res.ok) throw new Error(`Health check failed (${res.status}).`);
  return parseApiJson<HealthResponse>(res, 'Health check failed');
}

export async function fetchProvidersStatus(): Promise<ProvidersStatusResponse> {
  const res = await apiFetch('/api/providers/status');
  if (!res.ok) throw new Error(`Unable to fetch provider status (${res.status}).`);
  return parseApiJson<ProvidersStatusResponse>(res, 'Unable to fetch provider status');
}

export async function fetchTrendingTracks(options: {
  limit?: number;
  page?: number;
  time?: 'week' | 'month' | 'allTime';
  genre?: string;
} = {}): Promise<CatalogueSearchResponse<Track>> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 12),
    page: String(options.page ?? 1),
    time: options.time ?? 'week',
  });
  if (options.genre && options.genre !== 'All') {
    params.set('genre', options.genre);
  }
  const res = await apiFetch(`/api/catalogue/trending?${params.toString()}`);
  const data = await parseApiJson<CatalogueSearchResponse<Track>>(res, 'Unable to fetch trending tracks');
  if (!res.ok) {
    throw new Error(data.error || `Unable to fetch trending tracks (${res.status}).`);
  }
  return data;
}

export async function fetchJamendoPopular(options: {
  limit?: number;
  page?: number;
  order?: 'popularity_week' | 'popularity_month' | 'popularity_total';
  tag?: string;
} = {}): Promise<CatalogueSearchResponse<Track>> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 12),
    page: String(options.page ?? 1),
    order: options.order ?? 'popularity_week',
  });
  if (options.tag && options.tag !== 'all') {
    params.set('tag', options.tag);
  }
  const res = await apiFetch(`/api/catalogue/jamendo/popular?${params.toString()}`);
  const data = await parseApiJson<CatalogueSearchResponse<Track>>(res, 'Unable to fetch Jamendo tracks');
  if (!res.ok) {
    throw new Error(data.error || `Unable to fetch Jamendo tracks (${res.status}).`);
  }
  return data;
}

export async function fetchYouTubePopular(limit = 10): Promise<CatalogueSearchResponse<Track>> {
  const cached = getCachedYouTubePopular(limit);
  if (cached) {
    return {
      providerId: 'youtube',
      items: cached,
      total: cached.length,
      page: 1,
      hasMore: false,
    };
  }

  const res = await apiFetch(`/api/catalogue/youtube/popular?limit=${encodeURIComponent(String(limit))}`);
  const data = await parseApiJson<CatalogueSearchResponse<Track>>(res, 'Unable to fetch YouTube Music tracks');
  if (!res.ok) {
    throw new Error(data.error || `Unable to fetch YouTube Music tracks (${res.status}).`);
  }
  if (Array.isArray(data.items) && data.items.length > 0) {
    cacheYouTubePopular(limit, data.items);
  }
  return data;
}

export async function fetchRadioStations(options: {
  tag?: string;
  limit?: number;
  page?: number;
} = {}): Promise<CatalogueSearchResponse<Track>> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 16),
    page: String(options.page ?? 1),
  });
  if (options.tag && options.tag !== 'all') {
    params.set('tag', options.tag);
  }
  const res = await apiFetch(`/api/catalogue/radio?${params.toString()}`);
  const data = await parseApiJson<CatalogueSearchResponse<Track>>(res, 'Unable to load live radio stations');
  if (!res.ok) {
    throw new Error(data.error || `Unable to load live radio stations (${res.status}).`);
  }
  return data;
}

export async function searchCatalogue<T = Track>(
  query: string,
  type: 'tracks' | 'artists' | 'albums' = 'tracks',
  limit = 24,
  options: {
    provider?: CatalogueProviderFilter;
    page?: number;
    reason?: string;
    allowYoutubeFallback?: boolean;
  } = {}
): Promise<{ status: number; data: CatalogueSearchResponse<T> }> {
  const provider = options.provider ?? 'all';
  const page = options.page ?? 1;

  const params = new URLSearchParams({
    q: query,
    type,
    limit: String(limit),
    provider,
    page: String(page),
  });
  if (options.reason) {
    params.set('reason', options.reason.slice(0, 40));
  }
  if (options.allowYoutubeFallback === false) {
    params.set('ytFallback', '0');
  }

  let res: Response;
  try {
    res = await apiFetch(`/api/catalogue/search?${params.toString()}`);
  } catch (err) {
    // Only fall back to localStorage cache when the server is unreachable
    if (type === 'tracks' && provider === 'youtube') {
      const cached = getCachedYouTubeSearch(query, limit, page);
      if (cached) {
        return {
          status: 200,
          data: {
            providerId: 'youtube',
            items: cached as unknown as T[],
            total: cached.length,
            page,
            hasMore: false,
          },
        };
      }
    }
    throw err;
  }

  const data = await parseApiJson<CatalogueSearchResponse<T>>(res, 'Search failed');

  if (Array.isArray(data.debugLogs)) {
    for (const line of data.debugLogs) {
      console.log(line);
    }
  }

  if (res.ok && type === 'tracks' && Array.isArray(data.items)) {
    const trackItems = data.items as unknown as Track[];
    if (provider === 'youtube') {
      if (trackItems.length > 0) {
        cacheYouTubeSearch(query, limit, page, trackItems);
      }
    } else if (trackItems.length > 0) {
      cacheYouTubeTracks(trackItems);
    }
  }

  return { status: res.status, data };
}

export async function fetchPlaylistTracks(providerId: string, playlistId: string): Promise<Track[]> {
  const res = await apiFetch(
    `/api/catalogue/playlist/${encodeURIComponent(providerId)}/${encodeURIComponent(playlistId)}`
  );
  if (!res.ok) return [];
  const data = await parseApiJson<{ items?: Track[] }>(res, 'Unable to load playlist tracks');
  return data.items ?? [];
}

export async function fetchTrackById(providerId: string, trackId: string): Promise<Track | null> {
  if (providerId === 'youtube') {
    const cached = getCachedYouTubeTrack(trackId);
    if (cached) return cached;
  }

  const res = await apiFetch(`/api/catalogue/track/${encodeURIComponent(providerId)}/${encodeURIComponent(trackId)}`);
  if (!res.ok) return null;
  const track = await parseApiJson<Track>(res, 'Unable to load track');
  if (track?.providerId === 'youtube') {
    cacheYouTubeTracks([track]);
  }
  return track;
}

const AI_REQUEST_TIMEOUT_MS = 25_000;

export async function sendAssistantMessage(payload: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  playerContext: import('../types/assistant').AssistantAppContext;
  tasteSummary?: string;
  tasteWeights?: Record<string, number>;
}): Promise<AssistantResponse> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);
  try {
    const res = await apiFetch('/api/ai/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await parseApiJson<AssistantResponse & { error?: string; debugLogs?: string[] }>(
      res,
      'Assistant request failed'
    );
    if (!res.ok) {
      throw new Error(data?.error || `Assistant request failed (${res.status}).`);
    }
    if (Array.isArray(data?.debugLogs)) {
      for (const line of data.debugLogs) {
        console.log(line);
      }
    }
    return data as AssistantResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Assistant request timed out. Please try again.');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Assistant request timed out. Please try again.');
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

export async function pickBestTrackWithAI(payload: {
  userRequest: string;
  query: string;
  tasteSummary?: string;
  tasteWeights?: Record<string, number>;
  allowClarification?: boolean;
  candidates: Array<{
    index: number;
    title: string;
    artist: string;
    album?: string;
    genre?: string;
    providerId: string;
    durationSec?: number;
    isLive?: boolean;
    isRemix?: boolean;
    version?: string;
    tags?: string[];
    description?: string;
  }>;
}): Promise<{
  chosenIndex: number;
  reason: string;
  needsClarification?: boolean;
  clarificationQuestion?: string;
  options?: Array<{ index: number; label: string }>;
}> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);
  try {
    const res = await apiFetch('/api/ai/pick-track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { chosenIndex: 0, reason: 'Closest match.', needsClarification: false };
    }
    return await parseApiJson<{
      chosenIndex: number;
      reason: string;
      needsClarification?: boolean;
      clarificationQuestion?: string;
      options?: Array<{ index: number; label: string }>;
    }>(res, 'Track selection failed');
  } catch {
    return { chosenIndex: 0, reason: 'Closest match.', needsClarification: false };
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

