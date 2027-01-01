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
  quota?: AnalyticsQuotaSnapshot | null;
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
