import { apiFetch } from './apiOrigin';

const SESSION_KEY = 'justice_analytics_session_id_v1';
const INSTALL_REPORTED_KEY = 'justice_pwa_install_reported_v1';

function getActorId(uid?: string | null): string {
  if (uid && uid.trim()) return uid.trim();
  if (typeof window === 'undefined') return 'server';
  try {
    let existing = window.localStorage.getItem(SESSION_KEY);
    if (!existing) {
      existing = `anon_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      window.localStorage.setItem(SESSION_KEY, existing);
    }
    return existing;
  } catch {
    return 'guest';
  }
}

export type AnalyticsEventPayload =
  | { type: 'user_seen'; uid?: string | null; isNewSignup?: boolean }
  | { type: 'pwa_installed'; uid?: string | null }
  | {
      type: 'track_play';
      uid?: string | null;
      trackId: string;
      title: string;
      artist: string;
      providerId: string;
      moods?: string[];
      isLive?: boolean;
    }
  | { type: 'listen_time'; uid?: string | null; seconds: number }
  | { type: 'playlist_lookup'; uid?: string | null; hit: boolean }
  | { type: 'ai_query'; uid?: string | null; kind: 'song_command' | 'non_playback' }
  | { type: 'device_error'; uid?: string | null; kind: 'audio' | 'mic' };

export function trackAnalyticsEvent(event: AnalyticsEventPayload): void {
  if (typeof window === 'undefined') return;

  if (event.type === 'pwa_installed') {
    try {
      if (window.localStorage.getItem(INSTALL_REPORTED_KEY) === '1') return;
      window.localStorage.setItem(INSTALL_REPORTED_KEY, '1');
    } catch {
      // Ignore storage errors
    }
  }

  const actorId = getActorId(event.uid);
  const body = JSON.stringify({
    ...event,
    actorId,
    ...(event.type === 'pwa_installed' ? { installKey: getActorId(null) } : {}),
  });

  try {
    apiFetch('/api/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Never disrupt UX for analytics
  }
}

export interface CatalogAdminAnalyticsResponse {
  rpcAvailable: boolean;
  measuredAt: string;
  dbSizeBytes: number;
  dbLimitBytes: number;
  tableSizes: {
    songs: number;
    playlists: number;
    playlist_items: number;
    user_playlists: number;
    youtube_quota_logs: number;
  };
  counts: {
    songs: number;
    playlists: number;
    playlist_items: number;
    user_playlists: number;
  };
  bySource: Record<string, number>;
  topTags: Array<{ tag: string; count: number }>;
  growthDaily: Array<{ date: string; songs: number; playlists: number; items: number }>;
  quotaDaily: Array<{ day_utc: string; bucket: string; units: number }>;
  maintenance: {
    runs: number;
    totalMergedSongs: number;
    totalUnionedTags: number;
    totalRemovedPlaylists: number;
    lastRun: {
      ran_at: string;
      merged_songs: number;
      unioned_tags: number;
      removed_playlists: number;
      migrated_items: number;
      migrated_aliases: number;
    } | null;
  };
}

export interface AnalyticsQuotaSnapshot {
  dayUtc: string;
  dayPt?: string;
  totalUnitsUsed: number;
  dailyCap: number;
  youtubeDailyLimit?: number;
  remainingDaily: number;
  remainingOfYouTubeLimit?: number;
  searchDailyCap: number;
  buckets: {
    'search.list': number;
    'playlistItems.list': number;
    'videos.list': number;
    'playlists.list': number;
  };
}

export interface AnalyticsSummaryResponse {
  generatedAt: string;
  verifiedAs?: string;
  kpis: {
    totalTrackedUsers: number;
    signupsToday: number;
    signups7d: number;
    dauToday: number;
    totalPlays: number;
    playsToday: number;
    listenMinutesToday: number;
    listenMinutesAllTime: number;
    pwaInstalls: number;
  };
  content: {
    topTracks: Array<{
      trackId: string;
      title: string;
      artist: string;
      providerId: string;
      plays: number;
    }>;
    topMoods: Array<{ name: string; count: number }>;
    playlistLookupHits: number;
    externalSearchFallbacks: number;
    liveRadioPlays: number;
  };
  assistantAndReliability: {
    aiSongCommands: number;
    aiNonPlaybackQueries: number;
    audioErrors: number;
    micErrors: number;
    devices: Record<string, number>;
    browsers: Record<string, number>;
    os: Record<string, number>;
  };
  dailySeries: Array<{
    date: string;
    dau: number;
    plays: number;
    listenMinutes: number;
    signups: number;
  }>;
  catalog?: CatalogAdminAnalyticsResponse | null;
  catalogDiagnostic?: SupabaseCatalogDiagnostic | null;
  quota?: AnalyticsQuotaSnapshot | null;
  youtubeStatus?: YouTubeLiveStatusResponse | null;
  ytdlpControl?: AdminYtDlpControlState | null;
  envDiagnostics?: SafeEnvDiagnostics | null;
}

export interface SafeEnvDiagnostics {
  envFiles: {
    dotEnvExists: boolean;
    dotEnvLocalExists: boolean;
  };
  youtube: {
    configured: boolean;
    matchedVar: string | null;
    checkedVars: string[];
  };
  supabase: {
    configured: boolean;
    urlVar: string | null;
    keyVar: string | null;
    missingVars: string[];
    checkedUrlVars: string[];
    checkedKeyVars: string[];
  };
  gemini: {
    configured: boolean;
    matchedVar: string | null;
    checkedVars: string[];
  };
  jamendo: {
    configured: boolean;
  };
}

export interface SupabaseCatalogDiagnostic {
  status: 'ok' | 'env_missing' | 'auth_error' | 'rpc_missing' | 'network_error' | 'http_error';
  supabaseConfigured: boolean;
  rpcAvailable: boolean;
  canonicalKeyColumnAvailable: boolean | null;
  httpStatus: number | null;
  message: string;
}

export interface YouTubeFetchLogEntry {
  id: string;
  timestamp: string;
  kind: 'search' | 'popular' | 'probe';
  query: string;
  source:
    | 'supabase_cache'
    | 'youtube_api'
    | 'scraper_quota_fallback'
    | 'youtube_api_unconfigured'
    | 'youtube_api_error'
    | 'quota_exhausted_no_results';
  returnedCount: number;
  quotaReason: string | null;
  savedStats?: {
    attempted: number;
    inserted: number;
    updatedExisting: number;
    skippedDuplicate: number;
    skippedDisabled: boolean;
    error?: string;
  };
}

export interface YouTubeLiveStatusResponse {
  youtubeApiConfigured: boolean;
  supabaseConfigured: boolean;
  youtubeApiStatus: 'working' | 'quota_exhausted' | 'unconfigured' | 'error' | 'unknown';
  scraperStatus: 'active_fallback' | 'standby' | 'disabled';
  scraperAllowedWithoutKey: boolean;
  activeMode: string;
  exhaustedReason: string | null;
  cacheMissSavingActive: boolean;
  telemetry: {
    cacheHits: number;
    apiFetches: number;
    scraperFetches: number;
    apiErrors: number;
    totalInserted: number;
    totalUpdated: number;
    totalSkippedDuplicates: number;
    saveErrors: number;
    lastSource: YouTubeFetchLogEntry['source'] | null;
    lastFetchedAt: string | null;
    lastQuery: string | null;
    lastError: string | null;
    lastSaveStats: YouTubeFetchLogEntry['savedStats'] | null;
    recentLogs: YouTubeFetchLogEntry[];
  };
}

export interface AdminYtDlpControlState {
  allowOnDeviceYtDlp: boolean;
  allowServerYtDlp: boolean;
  effectiveOnDeviceYtDlp: boolean;
  effectiveServerYtDlp: boolean;
  envServerEnabled: boolean;
  envOnDeviceDisabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ProviderHealthEntry {
  id: string;
  name: string;
  group: 'database' | 'youtube' | 'primary_music' | 'saavn_mirror' | 'invidious_mirror' | 'piped_mirror';
  targetHost: string;
  status: 'healthy' | 'degraded' | 'down' | 'unconfigured';
  latencyMs: number;
  httpStatus: number | null;
  message: string;
  checkedAt: string;
}

export interface ProviderHealthReport {
  checkedAt: string;
  cached: boolean;
  summary: {
    total: number;
    healthy: number;
    degraded: number;
    down: number;
    unconfigured: number;
  };
  items: ProviderHealthEntry[];
}

export async function fetchAnalyticsSummary(idToken: string): Promise<AnalyticsSummaryResponse> {
  const res = await apiFetch('/api/analytics/summary', {
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { error?: string })?.error || `Analytics request failed (${res.status}).`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as AnalyticsSummaryResponse;
}

export async function updateAdminYtDlpSettings(
  idToken: string,
  patch: { allowOnDeviceYtDlp?: boolean; allowServerYtDlp?: boolean }
): Promise<AdminYtDlpControlState> {
  const res = await apiFetch('/api/admin/settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { error?: string })?.error || `Could not update yt-dlp settings (${res.status}).`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return (data as { ytdlpControl: AdminYtDlpControlState }).ytdlpControl;
}

export async function fetchProviderHealth(
  idToken: string,
  options: { refresh?: boolean; probeYoutube?: boolean } = {}
): Promise<ProviderHealthReport> {
  const qs = new URLSearchParams();
  if (options.refresh) qs.set('refresh', '1');
  if (options.probeYoutube) qs.set('probeYoutube', '1');
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/admin/providers/health${suffix}`, {
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { error?: string })?.error || `Health check failed (${res.status}).`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as ProviderHealthReport;
}

export interface ClearSupabaseResult {
  ok: boolean;
  clearedTables: Record<string, 'cleared' | 'skipped' | 'error'>;
  clearedBy?: string;
  clearedAt?: string;
  error?: string;
}

export async function clearSupabaseCatalog(idToken: string): Promise<ClearSupabaseResult> {
  const res = await apiFetch('/api/admin/supabase/clear', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ confirm: 'CLEAR' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      (data as { error?: string })?.error || `Failed to clear Supabase database (${res.status}).`
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as ClearSupabaseResult;
}
