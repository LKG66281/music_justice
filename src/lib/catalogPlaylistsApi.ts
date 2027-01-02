import type { Track } from '../types/music';
import { apiFetch, parseApiJson } from './apiOrigin';

export type CatalogPlaylistSyncMode = 'mirror' | 'append_only';
export type CatalogPlaylistSourceType = 'youtube' | 'manual' | 'ai';

export type CatalogPlaylistRemixType = 'normal' | 'remix' | 'semi';

export interface CatalogPlaylistSummary {
  id: string;
  name: string;
  source_title: string | null;
  custom_name?: string | null;
  youtube_playlist_id: string | null;
  source_type: CatalogPlaylistSourceType;
  sync_mode: CatalogPlaylistSyncMode;
  tags: string[];
  mood?: string | null;
  artist?: string | null;
  remix_type?: CatalogPlaylistRemixType;
  description?: string | null;
  last_synced_at: string | null;
  created_at: string;
  track_count: number;
}

export interface CatalogPlaylistWithTracks extends CatalogPlaylistSummary {
  tracks: Array<Track & { position: number; added_at?: string }>;
}

export interface QuotaSummary {
  dayUtc: string;
  dayPt?: string;
  totalUnitsUsed: number;
  dailyCap: number;
  youtubeDailyLimit?: number;
  remainingDaily: number;
  remainingOfYouTubeLimit?: number;
  searchDailyCap: number;
  searchCooldownMs: number;
  playlistSyncTtlMs: number;
  buckets: {
    'search.list': number;
    'playlistItems.list': number;
    'videos.list': number;
    'playlists.list': number;
  };
}

export interface CatalogDedupeResult {
  merged_songs: number;
  unioned_tags: number;
  removed_playlists: number;
  migrated_items: number;
  migrated_aliases: number;
  total_songs: number;
  total_playlists: number;
  total_playlist_items: number;
  ran_at: string;
  usedFallback?: boolean;
  notice?: string;
}

export interface ResolvePlaylistResponse {
  mode: 'seed_auto_queue' | 'playlist_match' | 'low_coverage';
  winner: CatalogPlaylistWithTracks | null;
  orderedTracks: Track[];
  ranked: Array<{ playlist: CatalogPlaylistSummary; score: number; reasons: string[] }>;
  matchReason: string;
  lowCoverage: boolean;
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const data = await parseApiJson<T & { error?: string }>(res, fallbackMsg);
  if (!res.ok) {
    throw new Error(data?.error || `${fallbackMsg} (${res.status})`);
  }
  return data as T;
}

export async function fetchCatalogQuota(): Promise<QuotaSummary | null> {
  try {
    const res = await apiFetch('/api/playlists/quota');
    if (!res.ok) return null;
    return await parseApiJson<QuotaSummary>(res, 'Unable to load quota');
  } catch {
    return null;
  }
}

function authHeaders(idToken?: string | null, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
  };
}

export async function runCatalogDedupe(idToken: string): Promise<CatalogDedupeResult> {
  const res = await apiFetch('/api/playlists/dedupe', {
    method: 'POST',
    headers: authHeaders(idToken),
  });
  return parseJsonOrThrow<CatalogDedupeResult>(res, 'Could not run merge & dedupe');
}

export async function fetchCatalogPlaylists(idToken?: string | null): Promise<CatalogPlaylistSummary[]> {
  const res = await apiFetch('/api/playlists', {
    headers: authHeaders(idToken),
  });
  const data = await parseJsonOrThrow<{ items?: CatalogPlaylistSummary[] }>(
    res,
    'Could not load shared catalog playlists'
  );
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchCatalogPlaylistDetail(
  id: string,
  idToken?: string | null
): Promise<CatalogPlaylistWithTracks> {
  const res = await apiFetch(`/api/playlists/${encodeURIComponent(id)}`, {
    headers: authHeaders(idToken),
  });
  return parseJsonOrThrow<CatalogPlaylistWithTracks>(res, 'Could not load playlist tracks');
}

export async function createCatalogPlaylist(input: {
  name: string;
  tags?: string[] | string;
  syncMode?: CatalogPlaylistSyncMode;
  sourceType?: 'manual' | 'ai';
  videoIds?: string[];
}): Promise<CatalogPlaylistWithTracks> {
  const res = await apiFetch('/api/playlists', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<CatalogPlaylistWithTracks>(res, 'Could not create playlist');
}

export interface ImportYouTubePlaylistResponse {
  playlist: CatalogPlaylistWithTracks;
  importedNewSongs: number;
  reusedExistingSongs?: number;
  rejectedNonSongs?: number;
  mergedIntoExisting?: boolean;
  mergedReason?: string | null;
  syncedFromYouTube: boolean;
  quotaUnitsUsed: number;
  aiTagStatus?: 'verified' | 'unconfigured' | 'error';
  aiError?: string;
  source?: 'youtube_api' | 'scraper_fallback' | 'cache';
}

export async function importYouTubeCatalogPlaylist(
  input: {
    youtubePlaylistId: string;
    name?: string;
    tags?: string[] | string;
    syncMode?: CatalogPlaylistSyncMode;
    forceSync?: boolean;
  },
  idToken?: string | null
): Promise<ImportYouTubePlaylistResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 55_000);
  try {
    const res = await apiFetch('/api/playlists/import-youtube', {
      method: 'POST',
      headers: authHeaders(idToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(input),
      signal: controller.signal,
    });
    return await parseJsonOrThrow<ImportYouTubePlaylistResponse>(res, 'Could not import YouTube playlist');
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Import timed out after 55 seconds. Try again or verify YOUTUBE_API_KEY / SUPABASE settings.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function updateCatalogPlaylistMeta(
  id: string,
  patch: { name?: string; customName?: string; tags?: string[] | string; syncMode?: CatalogPlaylistSyncMode },
  idToken?: string | null
): Promise<CatalogPlaylistWithTracks> {
  const res = await apiFetch(`/api/playlists/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(idToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow<CatalogPlaylistWithTracks>(res, 'Could not update playlist');
}

export async function syncCatalogPlaylist(
  id: string,
  idToken?: string | null
): Promise<ImportYouTubePlaylistResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 55_000);
  try {
    const res = await apiFetch(`/api/playlists/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
      headers: authHeaders(idToken),
      signal: controller.signal,
    });
    return await parseJsonOrThrow<ImportYouTubePlaylistResponse>(res, 'Could not sync playlist');
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Playlist sync timed out after 55 seconds.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function deleteCatalogPlaylistById(id: string): Promise<void> {
  const res = await apiFetch(`/api/playlists/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res, 'Could not delete playlist');
}

export async function removeCatalogPlaylistItem(id: string, videoId: string): Promise<CatalogPlaylistWithTracks> {
  const res = await apiFetch(
    `/api/playlists/${encodeURIComponent(id)}/items/${encodeURIComponent(videoId)}`,
    { method: 'DELETE' }
  );
  return parseJsonOrThrow<CatalogPlaylistWithTracks>(res, 'Could not remove track');
}

export async function reorderCatalogPlaylist(
  id: string,
  videoIds: string[]
): Promise<CatalogPlaylistWithTracks> {
  const res = await apiFetch(`/api/playlists/${encodeURIComponent(id)}/reorder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoIds }),
  });
  return parseJsonOrThrow<CatalogPlaylistWithTracks>(res, 'Could not reorder tracks');
}

export async function resolveCatalogPlaylist(input: {
  query: string;
  seedVideoId?: string;
  tags?: string[];
}): Promise<ResolvePlaylistResponse | null> {
  try {
    const res = await apiFetch('/api/playlists/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) return null;
    return await parseApiJson<ResolvePlaylistResponse>(res, 'Unable to resolve playlist');
  } catch {
    return null;
  }
}
