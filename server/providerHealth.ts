import { fetchJioSaavnDirectSearch } from './kova/jiosaavn-direct.ts';
import {
  DEFAULT_INVIDIOUS_MIRRORS,
  DEFAULT_PIPED_MIRRORS,
  SAAVN_MIRRORS,
  searchSoundCloudTracksPaged,
} from './kova/music-backend.ts';
import {
  getYouTubeQuotaStatus,
  isSupabaseCatalogConfigured,
  probeSupabaseHealth,
} from './supabaseCatalog.ts';
import {
  buildYouTubeLiveStatusSummary,
} from './adminControlStore.ts';
import { probeYouTubeApiLive } from './youtubeWaterfall.ts';
import {
  getJamendoClientId,
  getSupabaseUrl,
  getYouTubeApiKeySource,
  isYouTubeApiKeyConfigured,
} from './env.ts';

export type ProviderHealthState = 'healthy' | 'degraded' | 'down' | 'unconfigured';

export interface ProviderHealthEntry {
  id: string;
  name: string;
  group: 'database' | 'youtube' | 'primary_music' | 'saavn_mirror' | 'invidious_mirror' | 'piped_mirror';
  targetHost: string;
  status: ProviderHealthState;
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

const HEALTH_CACHE_TTL_MS = 45_000;
const PROBE_TIMEOUT_MS = 3_800;

let cachedReport: { expiresAt: number; report: ProviderHealthReport } | null = null;

function hostLabel(urlStr: string): string {
  try {
    return new URL(urlStr).hostname;
  } catch {
    return urlStr;
  }
}

async function probeHttpEndpoint(params: {
  id: string;
  name: string;
  group: ProviderHealthEntry['group'];
  url: string;
  validateJson?: (data: unknown) => { ok: boolean; message?: string };
}): Promise<ProviderHealthEntry> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(params.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json,text/plain,*/*',
        'User-Agent': 'KOVA-HealthCheck/1.0',
      },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;

    if (!res.ok) {
      return {
        id: params.id,
        name: params.name,
        group: params.group,
        targetHost: hostLabel(params.url),
        status: res.status === 429 ? 'degraded' : 'down',
        latencyMs,
        httpStatus: res.status,
        message: res.status === 429 ? 'Rate limited (HTTP 429)' : `HTTP ${res.status}`,
        checkedAt,
      };
    }

    if (params.validateJson) {
      const json = await res.json().catch(() => null);
      if (json === null) {
        return {
          id: params.id,
          name: params.name,
          group: params.group,
          targetHost: hostLabel(params.url),
          status: 'degraded',
          latencyMs,
          httpStatus: res.status,
          message: 'Returned non-JSON body',
          checkedAt,
        };
      }
      const verdict = params.validateJson(json);
      return {
        id: params.id,
        name: params.name,
        group: params.group,
        targetHost: hostLabel(params.url),
        status: verdict.ok ? (latencyMs > 2500 ? 'degraded' : 'healthy') : 'degraded',
        latencyMs,
        httpStatus: res.status,
        message: verdict.message || (verdict.ok ? 'Reachable & returning tracks' : 'Unexpected response shape'),
        checkedAt,
      };
    }

    return {
      id: params.id,
      name: params.name,
      group: params.group,
      targetHost: hostLabel(params.url),
      status: latencyMs > 2500 ? 'degraded' : 'healthy',
      latencyMs,
      httpStatus: res.status,
      message: 'Reachable',
      checkedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      id: params.id,
      name: params.name,
      group: params.group,
      targetHost: hostLabel(params.url),
      status: 'down',
      latencyMs,
      httpStatus: null,
      message: isAbort ? `Timeout (> ${PROBE_TIMEOUT_MS}ms)` : err instanceof Error ? err.message.slice(0, 120) : 'Network error',
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

function summarize(items: ProviderHealthEntry[]): ProviderHealthReport['summary'] {
  const s = { total: items.length, healthy: 0, degraded: 0, down: 0, unconfigured: 0 };
  for (const item of items) {
    s[item.status] += 1;
  }
  return s;
}

export async function runThirdPartyHealthCheck(options: {
  forceRefresh?: boolean;
  probeYoutubeApi?: boolean;
} = {}): Promise<ProviderHealthReport> {
  if (
    !options.forceRefresh &&
    !options.probeYoutubeApi &&
    cachedReport &&
    cachedReport.expiresAt > Date.now()
  ) {
    return { ...cachedReport.report, cached: true };
  }

  const nowIso = new Date().toISOString();

  const supabaseProbePromise = probeSupabaseHealth().then((supa): ProviderHealthEntry[] => {
    const items: ProviderHealthEntry[] = [
      {
        id: 'supabase_db',
        name: 'Supabase Database (songs)',
        group: 'database',
        targetHost: (() => {
          const supaUrl = getSupabaseUrl();
          try {
            return supaUrl ? new URL(supaUrl).hostname : 'not set';
          } catch {
            return 'invalid url';
          }
        })(),
        status: !supa.configured
          ? 'unconfigured'
          : supa.rpc002Ok
            ? 'healthy'
            : supa.dbReachable
              ? 'degraded'
              : 'down',
        latencyMs: supa.latencyMs,
        httpStatus: supa.diagnostic.httpStatus,
        message: supa.diagnostic.message,
        checkedAt: nowIso,
      },
    ];
    if (supa.configured) {
      items.push({
        id: 'supabase_migration_002',
        name: 'Supabase Migration 002 RPC',
        group: 'database',
        targetHost: 'get_catalog_storage_and_stats()',
        status: supa.rpc002Ok ? 'healthy' : 'down',
        latencyMs: supa.latencyMs,
        httpStatus: supa.diagnostic.httpStatus,
        message: supa.rpc002Ok
          ? `Active · ${supa.songCount ?? 0} songs indexed`
          : supa.diagnostic.message,
        checkedAt: nowIso,
      });
      items.push({
        id: 'supabase_migration_004',
        name: 'Supabase Migration 004 (canonical_key)',
        group: 'database',
        targetHost: 'public.songs.canonical_key',
        status: supa.migration004Ok ? 'healthy' : 'degraded',
        latencyMs: supa.latencyMs,
        httpStatus: null,
        message: supa.migration004Ok
          ? 'canonical_key column available for fast dedupe'
          : 'Column missing (fallback title matching active — run migration 004)',
        checkedAt: nowIso,
      });
    }
    return items;
  });

  const youtubeProbePromise = (async (): Promise<ProviderHealthEntry[]> => {
    const apiKeyConfigured = isYouTubeApiKeyConfigured();
    const apiKeyVarName = getYouTubeApiKeySource();
    const quota = await getYouTubeQuotaStatus();
    const live = buildYouTubeLiveStatusSummary({
      youtubeApiConfigured: apiKeyConfigured,
      supabaseConfigured: isSupabaseCatalogConfigured(),
      isTotalExhausted: quota.isTotalExhausted,
      isSearchExhausted: quota.isSearchExhausted,
      exhaustedReason: quota.exhaustedReason,
    });

    if (options.probeYoutubeApi) {
      const apiTest = await probeYouTubeApiLive();
      return [
        {
          id: 'youtube_api_v3',
          name: 'YouTube Data API v3',
          group: 'youtube',
          targetHost: 'www.googleapis.com',
          status:
            apiTest.status === 'working'
              ? 'healthy'
              : apiTest.status === 'unconfigured'
                ? 'unconfigured'
                : apiTest.status === 'quota_exhausted'
                  ? 'degraded'
                  : 'down',
          latencyMs: apiTest.latencyMs,
          httpStatus: apiTest.httpStatus,
          message: apiTest.message,
          checkedAt: nowIso,
        },
        {
          id: 'youtube_scraper_fallback',
          name: 'YouTube Scraper Fallback',
          group: 'youtube',
          targetHost: 'youtube.com (quota-only)',
          status:
            live.scraperStatus === 'active_fallback'
              ? 'degraded'
              : live.scraperStatus === 'disabled'
                ? 'unconfigured'
                : 'healthy',
          latencyMs: 0,
          httpStatus: null,
          message:
            live.scraperStatus === 'active_fallback'
              ? 'Active fallback (API quota exhausted)'
              : live.scraperStatus === 'disabled'
                ? 'Disabled (no API key and ALLOW_YOUTUBE_SCRAPER_FALLBACK != 1)'
                : 'Standby (only triggers on API quota exhaustion)',
          checkedAt: nowIso,
        },
      ];
    }

    return [
      {
        id: 'youtube_api_v3',
        name: 'YouTube Data API v3',
        group: 'youtube',
        targetHost: 'www.googleapis.com',
        status: !apiKeyConfigured
          ? 'unconfigured'
          : quota.isTotalExhausted || quota.isSearchExhausted
            ? 'degraded'
            : live.youtubeApiStatus === 'error'
              ? 'down'
              : 'healthy',
        latencyMs: 0,
        httpStatus: null,
        message: !apiKeyConfigured
          ? 'YOUTUBE_API_KEY not configured (checked YOUTUBE_DATA_API_KEY, YT_API_KEY)'
          : quota.isTotalExhausted || quota.isSearchExhausted
            ? `Quota cap reached (${quota.exhaustedReason || `${quota.totalUnits}/${quota.dailyCap} u`})`
            : live.youtubeApiStatus === 'error'
              ? `Last error: ${live.telemetry.lastError || 'API error'}`
              : `Configured via ${apiKeyVarName || 'env'} · ${quota.totalUnits}/${quota.dailyCap} u used today (click Test YT API to run 1u live probe)`,
        checkedAt: nowIso,
      },
      {
        id: 'youtube_scraper_fallback',
        name: 'YouTube Scraper Fallback',
        group: 'youtube',
        targetHost: 'youtube.com (quota-only)',
        status:
          live.scraperStatus === 'active_fallback'
            ? 'degraded'
            : live.scraperStatus === 'disabled'
              ? 'unconfigured'
              : 'healthy',
        latencyMs: 0,
        httpStatus: null,
        message:
          live.scraperStatus === 'active_fallback'
            ? 'ACTIVE FALLBACK (API quota exhausted)'
            : live.scraperStatus === 'disabled'
              ? 'Disabled until YOUTUBE_API_KEY is set or ALLOW_YOUTUBE_SCRAPER_FALLBACK=1'
              : 'Standby (never scrapes while API has quota)',
        checkedAt: nowIso,
      },
    ];
  })();

  const jioDirectPromise = (async (): Promise<ProviderHealthEntry> => {
    const started = Date.now();
    try {
      const tracks = await fetchJioSaavnDirectSearch('believer', 2, PROBE_TIMEOUT_MS);
      const latencyMs = Date.now() - started;
      const ok = Array.isArray(tracks) && tracks.length > 0;
      return {
        id: 'jiosaavn_direct',
        name: 'JioSaavn Direct',
        group: 'primary_music',
        targetHost: 'www.jiosaavn.com',
        status: ok ? (latencyMs > 2800 ? 'degraded' : 'healthy') : 'degraded',
        latencyMs,
        httpStatus: ok ? 200 : null,
        message: ok ? `Returning tracks (${tracks.length} found)` : 'No tracks returned (possible geo/rate limit)',
        checkedAt: nowIso,
      };
    } catch (err) {
      return {
        id: 'jiosaavn_direct',
        name: 'JioSaavn Direct',
        group: 'primary_music',
        targetHost: 'www.jiosaavn.com',
        status: 'down',
        latencyMs: Date.now() - started,
        httpStatus: null,
        message: err instanceof Error ? err.message.slice(0, 120) : 'Probe failed',
        checkedAt: nowIso,
      };
    }
  })();

  const soundCloudPromise = (async (): Promise<ProviderHealthEntry> => {
    const started = Date.now();
    try {
      const res = await searchSoundCloudTracksPaged('believer', 1, 2);
      const latencyMs = Date.now() - started;
      const ok = res.tracks.length > 0;
      return {
        id: 'soundcloud',
        name: 'SoundCloud',
        group: 'primary_music',
        targetHost: 'api-v2.soundcloud.com',
        status: ok ? (latencyMs > 3000 ? 'degraded' : 'healthy') : 'degraded',
        latencyMs,
        httpStatus: ok ? 200 : null,
        message: ok ? `Returning tracks (${res.tracks.length} found)` : 'No tracks returned',
        checkedAt: nowIso,
      };
    } catch (err) {
      return {
        id: 'soundcloud',
        name: 'SoundCloud',
        group: 'primary_music',
        targetHost: 'api-v2.soundcloud.com',
        status: 'down',
        latencyMs: Date.now() - started,
        httpStatus: null,
        message: err instanceof Error ? err.message.slice(0, 120) : 'Probe failed',
        checkedAt: nowIso,
      };
    }
  })();

  const saavnMirrorPromises = SAAVN_MIRRORS.map((mirrorUrl, idx) =>
    probeHttpEndpoint({
      id: `saavn_mirror_${idx + 1}`,
      name: `Saavn Mirror #${idx + 1}`,
      group: 'saavn_mirror',
      url: `${mirrorUrl}/api/search/songs?query=believer&limit=1`,
      validateJson: (data) => {
        const d = data as { data?: { results?: unknown[] }; results?: unknown[] } | null;
        const results = d?.data?.results || d?.results;
        const ok = Array.isArray(results) && results.length > 0;
        return {
          ok,
          message: ok ? `Returning songs (${results.length})` : 'Reachable, empty search payload',
        };
      },
    }),
  );

  const primaryHttpPromises = [
    probeHttpEndpoint({
      id: 'deezer',
      name: 'Deezer API',
      group: 'primary_music',
      url: 'https://api.deezer.com/search?q=believer&limit=1',
      validateJson: (data) => {
        const d = data as { data?: unknown[] } | null;
        const ok = Array.isArray(d?.data) && d.data.length > 0;
        return { ok, message: ok ? 'Returning tracks' : 'Empty Deezer response' };
      },
    }),
    probeHttpEndpoint({
      id: 'itunes',
      name: 'iTunes Search API',
      group: 'primary_music',
      url: 'https://itunes.apple.com/search?term=believer&entity=song&limit=1',
      validateJson: (data) => {
        const d = data as { results?: unknown[] } | null;
        const ok = Array.isArray(d?.results) && d.results.length > 0;
        return { ok, message: ok ? 'Returning tracks' : 'Empty iTunes response' };
      },
    }),
    probeHttpEndpoint({
      id: 'audius',
      name: 'Audius Open API',
      group: 'primary_music',
      url: 'https://api.audius.co/v1/tracks/trending?limit=1',
      validateJson: (data) => {
        const d = data as { data?: unknown[] } | null;
        const ok = Array.isArray(d?.data) && d.data.length > 0;
        return { ok, message: ok ? 'Returning tracks' : 'Empty Audius response' };
      },
    }),
    probeHttpEndpoint({
      id: 'archive_org',
      name: 'Archive.org Audio',
      group: 'primary_music',
      url: 'https://archive.org/advancedsearch.php?q=mediatype:audio&rows=1&output=json',
      validateJson: (data) => {
        const d = data as { response?: { docs?: unknown[] } } | null;
        const ok = Array.isArray(d?.response?.docs) && d.response.docs.length > 0;
        return { ok, message: ok ? 'Search responding' : 'Empty Archive response' };
      },
    }),
    probeHttpEndpoint({
      id: 'radio_browser',
      name: 'Radio Browser',
      group: 'primary_music',
      url: 'https://de1.api.radio-browser.info/json/stats',
      validateJson: (data) => {
        const d = data as { stations?: number } | null;
        const ok = typeof d?.stations === 'number' && d.stations > 0;
        return {
          ok,
          message: ok ? `${d.stations!.toLocaleString()} stations online` : 'Stats unavailable',
        };
      },
    }),
    getJamendoClientId()
      ? probeHttpEndpoint({
          id: 'jamendo',
          name: 'Jamendo Open API',
          group: 'primary_music',
          url: `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(
            getJamendoClientId(),
          )}&format=json&limit=1`,
          validateJson: (data) => {
            const d = data as { results?: unknown[] } | null;
            const ok = Array.isArray(d?.results) && d.results.length > 0;
            return { ok, message: ok ? 'Returning tracks' : 'Empty Jamendo response' };
          },
        })
      : Promise.resolve<ProviderHealthEntry>({
          id: 'jamendo',
          name: 'Jamendo Open API',
          group: 'primary_music',
          targetHost: 'api.jamendo.com',
          status: 'unconfigured',
          latencyMs: 0,
          httpStatus: null,
          message: 'JAMENDO_CLIENT_ID not set',
          checkedAt: nowIso,
        }),
  ];

  const invidiousPromises = DEFAULT_INVIDIOUS_MIRRORS.map((mirrorUrl, idx) =>
    probeHttpEndpoint({
      id: `invidious_${idx + 1}`,
      name: `Invidious Mirror #${idx + 1}`,
      group: 'invidious_mirror',
      url: `${mirrorUrl}/api/v1/stats`,
      validateJson: (data) => {
        const d = data as { version?: string; openRegistrations?: boolean } | null;
        const ok = Boolean(d && typeof d === 'object');
        return { ok, message: ok ? 'API stats reachable' : 'Invalid stats payload' };
      },
    }),
  );

  const pipedPromises = DEFAULT_PIPED_MIRRORS.map((mirrorUrl, idx) =>
    probeHttpEndpoint({
      id: `piped_${idx + 1}`,
      name: `Piped Mirror #${idx + 1}`,
      group: 'piped_mirror',
      url: `${mirrorUrl}/search?q=believer&filter=music_songs`,
      validateJson: (data) => {
        const d = data as { items?: unknown[] } | null;
        const ok = Array.isArray(d?.items) && d.items.length > 0;
        return { ok, message: ok ? `Returning streams (${d.items!.length})` : 'Empty Piped payload' };
      },
    }),
  );

  const [
    supaItems,
    ytItems,
    jioDirect,
    soundCloud,
    primaryHttp,
    saavnMirrors,
    invidiousMirrors,
    pipedMirrors,
  ] = await Promise.all([
    supabaseProbePromise,
    youtubeProbePromise,
    jioDirectPromise,
    soundCloudPromise,
    Promise.all(primaryHttpPromises),
    Promise.all(saavnMirrorPromises),
    Promise.all(invidiousPromises),
    Promise.all(pipedPromises),
  ]);

  const items: ProviderHealthEntry[] = [
    ...supaItems,
    ...ytItems,
    jioDirect,
    ...saavnMirrors,
    soundCloud,
    ...primaryHttp,
    ...invidiousMirrors,
    ...pipedMirrors,
  ];

  const report: ProviderHealthReport = {
    checkedAt: new Date().toISOString(),
    cached: false,
    summary: summarize(items),
    items,
  };

  if (!options.probeYoutubeApi) {
    cachedReport = {
      expiresAt: Date.now() + HEALTH_CACHE_TTL_MS,
      report,
    };
  }
  return report;
}
