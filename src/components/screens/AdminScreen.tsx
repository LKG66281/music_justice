import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Database,
  GitMerge,
  Globe,
  HardDrive,
  Headphones,
  Loader2,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  XCircle,
  Youtube,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { collection, getCountFromServer, getDocs, limit, query } from 'firebase/firestore';
import { useAuth } from '../../context/AuthContext';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import {
  clearSupabaseCatalog,
  fetchAnalyticsSummary,
  fetchProviderHealth,
  updateAdminYtDlpSettings,
  type AdminYtDlpControlState,
  type AnalyticsSummaryResponse,
  type ClearSupabaseResult,
  type ProviderHealthEntry,
  type ProviderHealthReport,
} from '../../lib/analytics';
import { runCatalogDedupe, type CatalogDedupeResult } from '../../lib/catalogPlaylistsApi';
import { formatRelativeTime } from '../../lib/format';
import {
  CatalogGrowthChart,
  HorizontalBarChart,
  SessionActivityChart,
  StorageDonutGauge,
  YouTubeQuotaChart,
} from '../admin/AnalyticsCharts';
import { FirebaseStorageCard } from '../admin/FirebaseStorageCard';

const HEALTH_GROUP_LABELS: Record<ProviderHealthEntry['group'], string> = {
  database: 'Supabase Database & Migrations',
  youtube: 'YouTube API & Scraper',
  primary_music: 'Primary Music Providers',
  saavn_mirror: 'Saavn Mirrors (Individual)',
  invidious_mirror: 'Invidious Mirrors',
  piped_mirror: 'Piped Mirrors',
};

const HEALTH_GROUP_ORDER: ProviderHealthEntry['group'][] = [
  'database',
  'youtube',
  'primary_music',
  'saavn_mirror',
  'invidious_mirror',
  'piped_mirror',
];

function healthStatusStyles(status: ProviderHealthEntry['status']) {
  if (status === 'healthy') return { dot: 'bg-emerald-400', text: 'text-emerald-400', label: 'Working' };
  if (status === 'degraded') return { dot: 'bg-amber-400', text: 'text-amber-400', label: 'Degraded' };
  if (status === 'down') return { dot: 'bg-rose-400', text: 'text-rose-400', label: 'Down' };
  return { dot: 'bg-[#71717A]', text: 'text-[#A1A1AA]', label: 'Unconfigured' };
}

function sourceLabel(src: string | null | undefined): string {
  switch (src) {
    case 'supabase_cache':
      return 'Supabase Cache';
    case 'youtube_api':
      return 'YouTube API v3';
    case 'scraper_quota_fallback':
      return 'Scraper Fallback';
    case 'youtube_api_unconfigured':
      return 'API Key Missing';
    case 'youtube_api_error':
      return 'API Error';
    case 'quota_exhausted_no_results':
      return 'Quota Exhausted';
    default:
      return 'None yet';
  }
}

const SOURCE_COLORS: Record<string, string> = {
  youtube: '#e85d3f',
  manual: '#38bdf8',
  ai: '#10b981',
};

export function AdminScreen() {
  const { user, profile, authReady, isAnalyticsAdmin } = useAuth();
  const [summary, setSummary] = useState<AnalyticsSummaryResponse | null>(null);
  const [firestoreCounts, setFirestoreCounts] = useState<{
    users: number;
    groups: number;
    liveRooms: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [deduping, setDeduping] = useState(false);
  const [dedupeResult, setDedupeResult] = useState<CatalogDedupeResult | null>(null);
  const [healthReport, setHealthReport] = useState<ProviderHealthReport | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [probingYoutube, setProbingYoutube] = useState(false);
  const [updatingYtDlp, setUpdatingYtDlp] = useState(false);
  const [ytdlpNotice, setYtdlpNotice] = useState<string | null>(null);
  const [confirmingSupabaseClear, setConfirmingSupabaseClear] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [clearingSupabase, setClearingSupabase] = useState(false);
  const [clearSupabaseResult, setClearSupabaseResult] = useState<ClearSupabaseResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(
    async (options: { refresh?: boolean; probeYoutube?: boolean } = {}) => {
      if (!user || !isAnalyticsAdmin) return;
      if (options.probeYoutube) setProbingYoutube(true);
      else setCheckingHealth(true);
      try {
        let token = await user.getIdToken(false);
        let report: ProviderHealthReport;
        try {
          report = await fetchProviderHealth(token, options);
        } catch (firstErr) {
          const status = (firstErr as Error & { status?: number })?.status;
          if (status === 401 || status === 403) {
            token = await user.getIdToken(true);
            report = await fetchProviderHealth(token, options);
          } else {
            throw firstErr;
          }
        }
        setHealthReport(report);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to check provider health.');
      } finally {
        setCheckingHealth(false);
        setProbingYoutube(false);
      }
    },
    [user, isAnalyticsAdmin]
  );

  const loadData = useCallback(
    async (isRefresh = false) => {
      if (!user || !isAnalyticsAdmin) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        // Fetch summary with automatic one-time forced token refresh on 401/403 stale token
        let token = await user.getIdToken(false);
        let sumRes: AnalyticsSummaryResponse;
        try {
          sumRes = await fetchAnalyticsSummary(token);
        } catch (firstErr) {
          const status = (firstErr as Error & { status?: number })?.status;
          if (status === 401 || status === 403) {
            token = await user.getIdToken(true);
            sumRes = await fetchAnalyticsSummary(token);
          } else {
            throw firstErr;
          }
        }

        if (!isFirebaseConfigured) {
          const extra = sumRes.kpis as unknown as { totalChatGroups?: number; totalLiveRooms?: number };
          setSummary(sumRes);
          setFirestoreCounts({
            users: sumRes.kpis.totalTrackedUsers,
            groups: extra.totalChatGroups ?? 0,
            liveRooms: extra.totalLiveRooms ?? 0,
          });
          return;
        }

        const [usersCountSnap, groupsCountSnap, liveRoomsSnap] = await Promise.all([
          getCountFromServer(collection(db, 'users')).catch(() => ({ data: () => ({ count: 0 }) })),
          getCountFromServer(collection(db, 'chatGroups')).catch(() => ({ data: () => ({ count: 0 }) })),
          getDocs(query(collection(db, 'liveRooms'), limit(50))).catch(() => ({ docs: [] })),
        ]);

        setSummary(sumRes);
        setFirestoreCounts({
          users: usersCountSnap.data().count || sumRes.kpis.totalTrackedUsers,
          groups: groupsCountSnap.data().count,
          liveRooms: liveRoomsSnap.docs.length,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load analytics data.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user, isAnalyticsAdmin]
  );

  useEffect(() => {
    if (!authReady) return;
    void loadData();
    void loadHealth({ refresh: false });
  }, [authReady, loadData, loadHealth]);

  const handleToggleYtDlp = async (patch: {
    allowOnDeviceYtDlp?: boolean;
    allowServerYtDlp?: boolean;
  }) => {
    if (!user) return;
    setUpdatingYtDlp(true);
    setYtdlpNotice(null);
    setError(null);
    try {
      const token = await user.getIdToken(true);
      const updated: AdminYtDlpControlState = await updateAdminYtDlpSettings(token, patch);
      setSummary((prev) => (prev ? { ...prev, ytdlpControl: updated } : prev));
      setYtdlpNotice(
        `Saved · Android yt-dlp is now ${updated.effectiveOnDeviceYtDlp ? 'ON' : 'OFF'} · Server yt-dlp is ${updated.effectiveServerYtDlp ? 'ON' : 'OFF'}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update yt-dlp settings.');
    } finally {
      setUpdatingYtDlp(false);
    }
  };

  const handleTestYouTubeApi = async () => {
    await loadHealth({ refresh: true, probeYoutube: true });
    await loadData(true);
  };

  const handleRunDedupe = async () => {
    if (!user) return;
    setDeduping(true);
    setError(null);
    setDedupeResult(null);
    try {
      const token = await user.getIdToken(true);
      const res = await runCatalogDedupe(token);
      setDedupeResult(res);
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalog merge & dedupe failed.');
    } finally {
      setDeduping(false);
    }
  };

  const handleClearSupabase = async () => {
    if (!user || clearConfirmText.trim() !== 'CLEAR') return;
    setClearingSupabase(true);
    setError(null);
    setClearSupabaseResult(null);
    try {
      const token = await user.getIdToken(true);
      const res = await clearSupabaseCatalog(token);
      setClearSupabaseResult(res);
      setConfirmingSupabaseClear(false);
      setClearConfirmText('');
      await loadData(true);
      await loadHealth({ refresh: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear Supabase database.');
    } finally {
      setClearingSupabase(false);
    }
  };

  if (!authReady) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-[#A1A1AA]">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-[var(--accent-color)]" />
        Checking account permissions…
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <ShieldCheck className="h-12 w-12 text-[var(--accent-color)]" aria-hidden="true" />
        <h1 className="mt-4 font-display text-2xl font-bold text-[#F4F1F2]">Sign In Required</h1>
        <p className="mt-2 max-w-md text-sm text-[#A1A1AA]">
          Please sign in from the Profile tab with an authorized administrator account (<span className="font-mono text-[#F4F1F2]">admin</span> or <span className="font-mono text-[#F4F1F2]">lkg</span>) to view analytics.
        </p>
      </div>
    );
  }

  if (!isAnalyticsAdmin) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <ShieldCheck className="h-12 w-12 text-[var(--accent-color)]" aria-hidden="true" />
        <h1 className="mt-4 font-display text-2xl font-bold text-[#F4F1F2]">Restricted Access</h1>
        <p className="mt-2 max-w-md text-sm text-[#A1A1AA]">
          Signed in as <span className="font-mono text-[#F4F1F2]">@{profile?.username || 'unknown'}</span>. The Analytics Admin Panel is restricted strictly to <span className="font-mono text-[#F4F1F2]">admin</span> and <span className="font-mono text-[#F4F1F2]">lkg</span> accounts.
        </p>
      </div>
    );
  }

  const kpis = summary?.kpis;
  const content = summary?.content;
  const assistant = summary?.assistantAndReliability;
  const catalog = summary?.catalog;
  const catalogDiagnostic = summary?.catalogDiagnostic;
  const quota = summary?.quota;
  const ytStatus = summary?.youtubeStatus;
  const ytdlpControl = summary?.ytdlpControl;
  const envDiag = summary?.envDiagnostics;

  const ytDailyLimit = quota?.youtubeDailyLimit ?? 10000;
  const ytUsed = quota?.totalUnitsUsed ?? 0;
  const ytRemaining = Math.max(0, ytDailyLimit - ytUsed);
  const ytPct = Math.min(100, Math.round((ytUsed / ytDailyLimit) * 100));

  const hitCount = content?.playlistLookupHits ?? 0;
  const missCount = content?.externalSearchFallbacks ?? 0;
  const cacheHitRate = hitCount + missCount > 0 ? Math.round((hitCount / (hitCount + missCount)) * 100) : 0;

  const sourceBars = catalog
    ? Object.entries(catalog.bySource)
        .map(([label, value]) => ({
          label,
          value,
          color: SOURCE_COLORS[label] ?? '#a1a1aa',
        }))
        .sort((a, b) => b.value - a.value)
    : [];

  return (
    <div className="space-y-8 pb-12">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4.5 w-4.5 text-[var(--accent-color)]" aria-hidden="true" />
            <span className="font-display text-xs font-semibold tracking-wider text-[var(--accent-color)]">
              ADMIN ANALYTICS &amp; CATALOG HEALTH
            </span>
          </div>
          <h1 className="mt-1 font-display text-3xl font-bold tracking-tight text-[#F4F1F2]">
            System Analytics Dashboard
          </h1>
          <p className="mt-1 text-sm text-[#A1A1AA]">
            Verified as @{summary?.verifiedAs || profile?.username} · Live Postgres storage, YouTube quota, deduplication, and listening graphs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRunDedupe()}
            disabled={deduping || loading}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[var(--accent-color)] px-4 py-2 text-xs font-semibold text-[#09090C] transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
          >
            <GitMerge className={`h-3.5 w-3.5 ${deduping ? 'animate-spin' : ''}`} aria-hidden="true" />
            {deduping ? 'Merging…' : 'Merge & Dedupe Now'}
          </button>
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/[0.08] bg-[#121217] px-4 py-2 text-xs font-semibold text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent-color)] ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-2xl border border-[#F18A48]/40 bg-[#121217] p-4 text-xs text-[#F4F1F2]">
          {error}
        </div>
      )}

      {dedupeResult && (
        <div className="rounded-2xl border border-emerald-500/35 bg-[#121217] p-4 text-xs text-[#F4F1F2]">
          <p className="font-semibold text-emerald-400">
            Merge &amp; Dedupe complete: {dedupeResult.merged_songs} songs merged · {dedupeResult.unioned_tags} tag updates · {dedupeResult.removed_playlists} duplicate playlists removed · {dedupeResult.migrated_items} junction arrows migrated · {dedupeResult.migrated_aliases} aliases moved.
          </p>
          {dedupeResult.notice && (
            <p className="mt-1 text-[#A1A1AA]">{dedupeResult.notice}</p>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-20 text-sm text-[#A1A1AA]">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-[var(--accent-color)]" />
          Loading visual analytics…
        </div>
      ) : !summary ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.08] bg-[#121217] px-6 py-16 text-center">
          <AlertTriangle className="h-9 w-9 text-[#F18A48]" aria-hidden="true" />
          <h2 className="mt-3 text-base font-semibold text-[#F4F1F2]">
            Analytics Could Not Load
          </h2>
          <p className="mt-1.5 max-w-md text-xs text-[#A1A1AA]">
            {error || 'The server did not return analytics data. Check your admin sign-in session and try again.'}
          </p>
          <button
            type="button"
            onClick={() => {
              void loadData(true);
              void loadHealth({ refresh: true });
            }}
            className="mt-4 inline-flex min-h-[38px] items-center gap-2 rounded-xl bg-[var(--accent-color)] px-4 py-2 text-xs font-semibold text-[#09090C] transition-opacity hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Primary KPI Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-white/[0.08] bg-[#121217] p-5">
              <div className="flex items-center justify-between text-[#A1A1AA]">
                <span className="text-xs font-medium">Catalog Songs</span>
                <Database className="h-4.5 w-4.5 text-[var(--accent-color)]" />
              </div>
              <p className="mt-3 font-mono text-3xl font-bold tracking-tight text-[#F4F1F2] tabular-nums">
                {catalog?.counts.songs ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-[#A1A1AA]">
                {catalog?.counts.playlists ?? 0} playlists · {catalog?.counts.playlist_items ?? 0} arrows
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-[#121217] p-5">
              <div className="flex items-center justify-between text-[#A1A1AA]">
                <span className="text-xs font-medium">Total Users</span>
                <Users className="h-4.5 w-4.5 text-[#38bdf8]" />
              </div>
              <p className="mt-3 font-mono text-3xl font-bold tracking-tight text-[#F4F1F2] tabular-nums">
                {firestoreCounts?.users ?? kpis?.totalTrackedUsers ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-[#A1A1AA]">
                {kpis?.dauToday ?? 0} DAU today · +{kpis?.signups7d ?? 0} this week
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-[#121217] p-5">
              <div className="flex items-center justify-between text-[#A1A1AA]">
                <span className="text-xs font-medium">Cache Hit Rate</span>
                <Activity className="h-4.5 w-4.5 text-emerald-400" />
              </div>
              <p className="mt-3 font-mono text-3xl font-bold tracking-tight text-emerald-400 tabular-nums">
                {cacheHitRate}%
              </p>
              <p className="mt-1 text-[11px] text-[#A1A1AA]">
                {hitCount} DB/playlist hits · {missCount} YT fallbacks
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-[#121217] p-5">
              <div className="flex items-center justify-between text-[#A1A1AA]">
                <span className="text-xs font-medium">Total Plays</span>
                <Headphones className="h-4.5 w-4.5 text-[var(--accent-color)]" />
              </div>
              <p className="mt-3 font-mono text-3xl font-bold tracking-tight text-[#F4F1F2] tabular-nums">
                {kpis?.totalPlays ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-[#A1A1AA]">
                {kpis?.playsToday ?? 0} today · {Math.round(((kpis?.listenMinutesAllTime ?? 0) / 60) * 10) / 10}h total
              </p>
            </div>
          </div>

          {/* Supabase Diagnostic Banner when not fully OK */}
          {catalogDiagnostic && catalogDiagnostic.status !== 'ok' && (
            <div
              role="status"
              className="flex flex-wrap items-start gap-3 rounded-2xl border border-amber-500/35 bg-[#121217] p-4 text-xs"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold text-amber-300">
                  Supabase Status: {catalogDiagnostic.status.replace(/_/g, ' ')}
                  {catalogDiagnostic.httpStatus ? ` (HTTP ${catalogDiagnostic.httpStatus})` : ''}
                </p>
                <p className="text-[#D4D4D8]">{catalogDiagnostic.message}</p>
                {catalogDiagnostic.status === 'env_missing' && envDiag && (
                  <p className="font-mono text-[10px] text-[#A1A1AA]">
                    Missing: {envDiag.supabase.missingVars.join(', ') || 'SUPABASE_URL, SUPABASE_SECRET_KEY'} · .env:{' '}
                    {envDiag.envFiles.dotEnvExists ? 'found' : 'none'} · .env.local:{' '}
                    {envDiag.envFiles.dotEnvLocalExists ? 'found' : 'none'} · Restart/redeploy server after saving Secrets.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* YouTube Engine (API vs Scraper) & Fetch/Save Monitor */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Youtube className="h-4.5 w-4.5 text-[var(--accent-color)]" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-[#F4F1F2]">
                    YouTube Live Source &amp; Database Save Monitor
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => void handleTestYouTubeApi()}
                  disabled={probingYoutube}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#09090C] px-3 py-1.5 text-[11px] font-semibold text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 text-[var(--accent-color)] ${probingYoutube ? 'animate-spin' : ''}`} />
                  {probingYoutube ? 'Testing API…' : 'Test YouTube API (1u)'}
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3.5">
                  <p className="text-[11px] text-[#A1A1AA]">Currently Active</p>
                  <p className="mt-1 text-xs font-semibold text-[#F4F1F2]">
                    {ytStatus?.activeMode || 'Unknown'}
                  </p>
                  <p className="mt-1 text-[10px] text-[#A1A1AA]">
                    Last: {sourceLabel(ytStatus?.telemetry.lastSource)}
                  </p>
                </div>

                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3.5">
                  <p className="text-[11px] text-[#A1A1AA]">YouTube Data API v3</p>
                  <p
                    className={`mt-1 flex items-center gap-1.5 text-xs font-semibold ${
                      ytStatus?.youtubeApiStatus === 'working'
                        ? 'text-emerald-400'
                        : ytStatus?.youtubeApiStatus === 'quota_exhausted'
                          ? 'text-amber-400'
                          : ytStatus?.youtubeApiStatus === 'error'
                            ? 'text-rose-400'
                            : 'text-[#A1A1AA]'
                    }`}
                  >
                    {ytStatus?.youtubeApiStatus === 'working' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : ytStatus?.youtubeApiStatus === 'error' ? (
                      <XCircle className="h-3.5 w-3.5" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5" />
                    )}
                    {(ytStatus?.youtubeApiStatus || 'unknown').replace(/_/g, ' ')}
                  </p>
                  <p className="mt-1 text-[10px] text-[#A1A1AA]">
                    Key:{' '}
                    {ytStatus?.youtubeApiConfigured
                      ? `Active${envDiag?.youtube.matchedVar ? ` (${envDiag.youtube.matchedVar})` : ''}`
                      : 'Missing'}
                  </p>
                </div>

                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3.5">
                  <p className="text-[11px] text-[#A1A1AA]">Scraper Fallback</p>
                  <p
                    className={`mt-1 text-xs font-semibold ${
                      ytStatus?.scraperStatus === 'active_fallback'
                        ? 'text-amber-400'
                        : ytStatus?.scraperStatus === 'disabled'
                          ? 'text-[#A1A1AA]'
                          : 'text-emerald-400'
                    }`}
                  >
                    {ytStatus?.scraperStatus === 'active_fallback'
                      ? 'ACTIVE (Quota Exhausted)'
                      : ytStatus?.scraperStatus === 'disabled'
                        ? 'Disabled'
                        : 'Standby (Safe)'}
                  </p>
                  <p className="mt-1 text-[10px] text-[#A1A1AA]">
                    DB Save: {ytStatus?.cacheMissSavingActive ? 'ON' : 'OFF'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-6">
                {[
                  { label: 'DB Hits', value: ytStatus?.telemetry.cacheHits ?? 0, color: 'text-emerald-400' },
                  { label: 'API Calls', value: ytStatus?.telemetry.apiFetches ?? 0, color: 'text-[#38bdf8]' },
                  { label: 'Scrapes', value: ytStatus?.telemetry.scraperFetches ?? 0, color: 'text-amber-400' },
                  { label: 'Inserted', value: ytStatus?.telemetry.totalInserted ?? 0, color: 'text-emerald-400' },
                  { label: 'Merged', value: ytStatus?.telemetry.totalUpdated ?? 0, color: 'text-[#38bdf8]' },
                  { label: 'Dupes Skip', value: ytStatus?.telemetry.totalSkippedDuplicates ?? 0, color: 'text-[#F4F1F2]' },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-white/[0.06] bg-[#09090C] px-3 py-2 text-center">
                    <p className={`font-mono text-base font-bold tabular-nums ${stat.color}`}>{stat.value}</p>
                    <p className="text-[10px] text-[#A1A1AA]">{stat.label}</p>
                  </div>
                ))}
              </div>

              {!ytStatus?.youtubeApiConfigured && envDiag && (
                <p className="rounded-xl border border-amber-500/25 bg-[#09090C] px-3 py-2 text-[11px] text-amber-200/90">
                  No YouTube API key detected in this running server environment. Checked:{' '}
                  <span className="font-mono text-[10px]">{envDiag.youtube.checkedVars.join(', ')}</span>. Files on disk —{' '}
                  <span className="font-mono text-[10px]">
                    .env: {envDiag.envFiles.dotEnvExists ? 'yes' : 'no'}, .env.local:{' '}
                    {envDiag.envFiles.dotEnvLocalExists ? 'yes' : 'no'}
                  </span>
                  . Add the key to your server&rsquo;s Secrets / Environment Variables and restart the server.
                </p>
              )}

              {ytStatus?.telemetry.lastError && (
                <p className="rounded-xl border border-rose-500/25 bg-[#09090C] px-3 py-2 text-[11px] text-rose-300">
                  Last error: {ytStatus.telemetry.lastError}
                </p>
              )}

              <div className="space-y-1.5 border-t border-white/[0.08] pt-3">
                <p className="text-xs font-semibold text-[#F4F1F2]">Recent YouTube Fetch &amp; Save Activity</p>
                {!ytStatus?.telemetry.recentLogs || ytStatus.telemetry.recentLogs.length === 0 ? (
                  <p className="py-2 text-[11px] text-[#A1A1AA]">
                    No YouTube searches recorded yet since tracking started. Run a search to verify live fetch &amp; DB save behavior.
                  </p>
                ) : (
                  <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                    {ytStatus.telemetry.recentLogs.slice(0, 10).map((entry) => (
                      <div
                        key={entry.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#09090C] px-3 py-2 text-[11px]"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-mono font-semibold text-[#F4F1F2]">{sourceLabel(entry.source)}</span>
                          <span className="mx-1.5 text-[#71717A]">·</span>
                          <span className="text-[#D4D4D8]">&ldquo;{entry.query}&rdquo;</span>
                          <span className="ml-1.5 text-[#71717A]">({entry.returnedCount} tracks)</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2 font-mono text-[10px]">
                          {entry.savedStats ? (
                            entry.savedStats.error ? (
                              <span className="text-rose-400">save err: {entry.savedStats.error}</span>
                            ) : entry.savedStats.skippedDisabled ? (
                              <span className="text-[#A1A1AA]">save off</span>
                            ) : (
                              <span className="text-emerald-400">
                                +{entry.savedStats.inserted} / ~{entry.savedStats.updatedExisting} / dup {entry.savedStats.skippedDuplicate}
                              </span>
                            )
                          ) : null}
                          <span className="text-[#71717A]">{formatRelativeTime(entry.timestamp)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Admin yt-dlp Kill Switch Panel */}
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Power className="h-4.5 w-4.5 text-[var(--accent-color)]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">yt-dlp Mode Control</h2>
              </div>
              <p className="text-xs leading-relaxed text-[#A1A1AA]">
                Turn yt-dlp OFF immediately from the admin panel across clients. Changes apply on the next config check and stream request.
              </p>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#09090C] p-3.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F4F1F2]">Android APK yt-dlp</p>
                    <p className="mt-0.5 text-[10px] text-[#A1A1AA]">
                      {ytdlpControl?.envOnDeviceDisabled
                        ? 'Locked OFF by DISABLE_ON_DEVICE_YTDLP=1'
                        : ytdlpControl?.effectiveOnDeviceYtDlp
                          ? 'Active on APK builds'
                          : 'Turned OFF by admin'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(ytdlpControl?.allowOnDeviceYtDlp)}
                    disabled={updatingYtDlp || Boolean(ytdlpControl?.envOnDeviceDisabled)}
                    onClick={() =>
                      void handleToggleYtDlp({
                        allowOnDeviceYtDlp: !ytdlpControl?.allowOnDeviceYtDlp,
                      })
                    }
                    className={`min-h-[34px] min-w-[64px] rounded-xl px-3 text-[11px] font-bold transition-colors disabled:opacity-45 ${
                      ytdlpControl?.effectiveOnDeviceYtDlp
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                    }`}
                  >
                    {ytdlpControl?.effectiveOnDeviceYtDlp ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#09090C] p-3.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#F4F1F2]">Server / Web yt-dlp</p>
                    <p className="mt-0.5 text-[10px] text-[#A1A1AA]">
                      {!ytdlpControl?.envServerEnabled
                        ? 'Disabled on web host (ENABLE_SERVER_YTDLP != 1)'
                        : ytdlpControl?.effectiveServerYtDlp
                          ? 'Active on server host'
                          : 'Turned OFF by admin'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(ytdlpControl?.effectiveServerYtDlp)}
                    disabled={updatingYtDlp || !ytdlpControl?.envServerEnabled}
                    onClick={() =>
                      void handleToggleYtDlp({
                        allowServerYtDlp: !ytdlpControl?.allowServerYtDlp,
                      })
                    }
                    className={`min-h-[34px] min-w-[64px] rounded-xl px-3 text-[11px] font-bold transition-colors disabled:opacity-45 ${
                      ytdlpControl?.effectiveServerYtDlp
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                    }`}
                  >
                    {ytdlpControl?.effectiveServerYtDlp ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>

              {ytdlpNotice && (
                <p className="text-[11px] text-emerald-400">{ytdlpNotice}</p>
              )}
              {ytdlpControl?.updatedAt && (
                <p className="text-[10px] text-[#71717A]">
                  Last updated by @{ytdlpControl.updatedBy || 'admin'} · {formatRelativeTime(ytdlpControl.updatedAt)}
                </p>
              )}
            </div>
          </div>

          {/* Third-Party Providers & Mirror Health Monitor */}
          <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Globe className="h-4.5 w-4.5 text-[var(--accent-color)]" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-[#F4F1F2]">
                    Third-Party Sites &amp; Mirror Health Monitor
                  </h2>
                </div>
                {healthReport && (
                  <p className="mt-1 text-[11px] text-[#A1A1AA]">
                    {healthReport.summary.healthy} working · {healthReport.summary.degraded} degraded ·{' '}
                    {healthReport.summary.down} down · {healthReport.summary.unconfigured} unconfigured
                    {healthReport.cached ? ' · cached' : ''} · checked {formatRelativeTime(healthReport.checkedAt)}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => void loadHealth({ refresh: true })}
                disabled={checkingHealth}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 py-2 text-xs font-semibold text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent-color)] ${checkingHealth ? 'animate-spin' : ''}`} />
                {checkingHealth ? 'Checking Sites…' : 'Check All Sites Now'}
              </button>
            </div>

            {!healthReport && checkingHealth ? (
              <div className="flex items-center justify-center py-8 text-xs text-[#A1A1AA]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent-color)]" />
                Probing SoundCloud, JioSaavn, Saavn mirrors, and APIs…
              </div>
            ) : healthReport ? (
              <div className="space-y-4">
                {HEALTH_GROUP_ORDER.map((groupKey) => {
                  const groupItems = healthReport.items.filter((i) => i.group === groupKey);
                  if (groupItems.length === 0) return null;
                  return (
                    <div key={groupKey} className="space-y-2">
                      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                        {HEALTH_GROUP_LABELS[groupKey]}
                      </h3>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {groupItems.map((item) => {
                          const st = healthStatusStyles(item.status);
                          return (
                            <div
                              key={item.id}
                              className="flex flex-col justify-between gap-1.5 rounded-xl border border-white/[0.06] bg-[#09090C] px-3.5 py-3"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate text-xs font-semibold text-[#F4F1F2]">{item.name}</p>
                                  <p className="truncate font-mono text-[10px] text-[#71717A]">{item.targetHost}</p>
                                </div>
                                <span className={`inline-flex shrink-0 items-center gap-1.5 text-[10px] font-semibold ${st.text}`}>
                                  <span className={`h-2 w-2 rounded-full ${st.dot}`} aria-hidden="true" />
                                  {st.label}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[10px] text-[#A1A1AA]">
                                <span className="truncate">{item.message}</span>
                                <span className="shrink-0 font-mono tabular-nums">
                                  {item.latencyMs > 0 ? `${item.latencyMs}ms` : ''}
                                  {item.httpStatus ? ` · ${item.httpStatus}` : ''}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="py-4 text-xs text-[#A1A1AA]">Click &ldquo;Check All Sites Now&rdquo; to probe providers.</p>
            )}
          </div>

          {/* Storage Meter & YouTube Quota Tracker */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Database Storage Meter */}
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                  <h2 className="text-base font-semibold text-[#F4F1F2]">Database Storage Meter (500 MB Free)</h2>
                </div>
                <span className="font-mono text-[11px] text-[#A1A1AA]">
                  {catalog?.counts.user_playlists ?? 0} custom aliases
                </span>
              </div>
              <StorageDonutGauge
                usedBytes={catalog?.dbSizeBytes ?? 0}
                limitBytes={catalog?.dbLimitBytes ?? 524288000}
                tableSizes={
                  catalog?.tableSizes ?? {
                    songs: 0,
                    playlists: 0,
                    playlist_items: 0,
                    user_playlists: 0,
                    youtube_quota_logs: 0,
                  }
                }
                totalRows={
                  catalog
                    ? catalog.counts.songs +
                      catalog.counts.playlists +
                      catalog.counts.playlist_items +
                      catalog.counts.user_playlists
                    : undefined
                }
                rpcAvailable={Boolean(catalog?.rpcAvailable)}
                diagnosticMessage={catalogDiagnostic?.message}
              />

              <div className="border-t border-white/[0.08] pt-3">
                {clearSupabaseResult?.ok && (
                  <p className="mb-2 text-[11px] font-medium text-emerald-400">
                    Supabase catalog cleared ({Object.keys(clearSupabaseResult.clearedTables).join(', ')}).
                  </p>
                )}
                {!confirmingSupabaseClear ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[10px] text-[#A1A1AA]">
                      Only YouTube metadata (valid 11-char video IDs) is saved to <span className="font-mono text-[#F4F1F2]">songs</span>.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmingSupabaseClear(true);
                        setClearConfirmText('');
                        setClearSupabaseResult(null);
                      }}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold text-rose-300 transition-colors hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      Clear Supabase DB
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2 rounded-xl border border-rose-500/35 bg-[#09090C] p-3">
                    <p className="text-[11px] font-semibold text-rose-300">
                      This deletes all songs, playlists, junction items, quota logs, and maintenance history from Supabase. Type <span className="font-mono text-[#F4F1F2]">CLEAR</span> to confirm.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={clearConfirmText}
                        onChange={(e) => setClearConfirmText(e.target.value)}
                        placeholder="Type CLEAR"
                        aria-label="Type CLEAR to confirm wiping Supabase database"
                        className="min-h-[34px] flex-1 rounded-lg border border-white/[0.12] bg-[#121217] px-3 font-mono text-xs text-[#F4F1F2] outline-none focus:border-rose-400"
                      />
                      <button
                        type="button"
                        onClick={() => void handleClearSupabase()}
                        disabled={clearingSupabase || clearConfirmText.trim() !== 'CLEAR'}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-[11px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45"
                      >
                        {clearingSupabase ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        )}
                        {clearingSupabase ? 'Clearing…' : 'Confirm Clear'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingSupabaseClear(false);
                          setClearConfirmText('');
                        }}
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-white/[0.1] px-3 text-[11px] font-semibold text-[#A1A1AA] hover:text-[#F4F1F2]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* YouTube API Quota Tracker */}
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Youtube className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                  <h2 className="text-base font-semibold text-[#F4F1F2]">YouTube API Quota Tracker</h2>
                </div>
                <span className="font-mono text-[11px] text-[#A1A1AA]">
                  UTC {quota?.dayUtc || '—'} · PT {quota?.dayPt || '—'}
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
                  <p className="text-[11px] text-[#A1A1AA]">Used Today</p>
                  <p className="mt-0.5 font-mono text-lg font-bold text-[#F4F1F2] tabular-nums">
                    {ytUsed.toLocaleString()} u
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
                  <p className="text-[11px] text-[#A1A1AA]">Remaining / 10k</p>
                  <p className="mt-0.5 font-mono text-lg font-bold text-emerald-400 tabular-nums">
                    {ytRemaining.toLocaleString()} u
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-3">
                  <p className="text-[11px] text-[#A1A1AA]">App Safety Cap</p>
                  <p className="mt-0.5 font-mono text-lg font-bold text-[#38bdf8] tabular-nums">
                    {(quota?.dailyCap ?? 8000).toLocaleString()} u
                  </p>
                </div>
              </div>

              <svg viewBox="0 0 100 4" preserveAspectRatio="none" className="h-2 w-full overflow-hidden rounded-full">
                <rect x="0" y="0" width="100" height="4" fill="rgba(255,255,255,0.06)" />
                <rect
                  x="0"
                  y="0"
                  width={Math.max(ytUsed > 0 ? 1 : 0, ytPct)}
                  height="4"
                  fill={ytPct >= 80 ? '#f59e0b' : '#e85d3f'}
                />
              </svg>

              <YouTubeQuotaChart quotaDaily={catalog?.quotaDaily ?? []} dailyLimit={ytDailyLimit} />

              <p className="text-[11px] leading-relaxed text-[#A1A1AA]">
                YouTube Data API v3 does not provide a live remaining-quota endpoint, so these counts are tracked from every server-side call (`search.list`, `playlistItems.list`, `videos.list`, `playlists.list`) stored in `youtube_quota_logs`.
              </p>
            </div>
          </div>

          {/* Firebase Firestore Data Usage */}
          <FirebaseStorageCard db={db} isFirebaseConfigured={isFirebaseConfigured} />

          {/* Catalog Growth Graph & Playlists by Source */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6 lg:col-span-2">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Catalog Growth (14 Days)</h2>
              </div>
              <CatalogGrowthChart data={catalog?.growthDaily ?? []} />
            </div>

            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Database className="h-4.5 w-4.5 text-[#38bdf8]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Playlists by Source</h2>
              </div>
              <HorizontalBarChart
                items={sourceBars}
                emptyText="No playlists stored yet."
                unitLabel="playlists"
              />
              <div className="border-t border-white/[0.08] pt-3 text-xs">
                <p className="font-semibold text-[#F4F1F2]">Deduplication Totals</p>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center font-mono">
                  <div className="rounded-lg bg-[#09090C] p-2">
                    <p className="text-sm font-bold text-[#F4F1F2]">{catalog?.maintenance.totalMergedSongs ?? 0}</p>
                    <p className="text-[10px] text-[#A1A1AA]">Merged</p>
                  </div>
                  <div className="rounded-lg bg-[#09090C] p-2">
                    <p className="text-sm font-bold text-emerald-400">{catalog?.maintenance.totalUnionedTags ?? 0}</p>
                    <p className="text-[10px] text-[#A1A1AA]">Tags</p>
                  </div>
                  <div className="rounded-lg bg-[#09090C] p-2">
                    <p className="text-sm font-bold text-[#38bdf8]">{catalog?.maintenance.totalRemovedPlaylists ?? 0}</p>
                    <p className="text-[10px] text-[#A1A1AA]">Removed</p>
                  </div>
                </div>
                {catalog?.maintenance.lastRun && (
                  <p className="mt-2 text-[11px] text-[#A1A1AA]">
                    Last run {formatRelativeTime(catalog.maintenance.lastRun.ran_at)}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Tag Distribution & 7-Day Listening Activity */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Top Tags / Genres Distribution</h2>
              </div>
              <HorizontalBarChart
                items={(catalog?.topTags ?? []).map((t) => ({ label: t.tag, value: t.count }))}
                accentColor="#e85d3f"
                emptyText="Import playlists to populate song tags."
                unitLabel="songs"
              />
            </div>

            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Clock className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Listening &amp; Session Activity</h2>
              </div>
              <SessionActivityChart dailySeries={summary?.dailySeries ?? []} />
              <div className="grid grid-cols-3 gap-3 border-t border-white/[0.08] pt-3 text-xs">
                <div className="rounded-xl bg-[#09090C] p-3">
                  <p className="text-[#A1A1AA]">PWA Installs</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-[#F4F1F2]">{kpis?.pwaInstalls ?? 0}</p>
                </div>
                <div className="rounded-xl bg-[#09090C] p-3">
                  <p className="text-[#A1A1AA]">Chat Groups</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-[#F4F1F2]">{firestoreCounts?.groups ?? 0}</p>
                </div>
                <div className="rounded-xl bg-[#09090C] p-3">
                  <p className="text-[#A1A1AA]">Live Rooms</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-[#F4F1F2]">{firestoreCounts?.liveRooms ?? 0}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Top Tracks & Reliability */}
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Headphones className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Top Played Tracks</h2>
              </div>
              {!content?.topTracks || content.topTracks.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#A1A1AA]">No track play telemetry recorded yet.</p>
              ) : (
                <div className="space-y-2">
                  {content.topTracks.slice(0, 8).map((tr, idx) => (
                    <div
                      key={tr.trackId || idx}
                      className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#09090C] px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="w-5 font-mono text-xs text-[#A1A1AA] tabular-nums">#{idx + 1}</span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#F4F1F2]">{tr.title}</p>
                          <p className="truncate text-[11px] text-[#A1A1AA]">
                            {tr.artist} · {tr.providerId}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-semibold text-[var(--accent-color)] tabular-nums">
                        {tr.plays} plays
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-6">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4.5 w-4.5 text-[var(--accent-color)]" />
                <h2 className="text-base font-semibold text-[#F4F1F2]">Voice &amp; Reliability</h2>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-4">
                  <div className="flex items-center gap-1.5 text-xs text-[#A1A1AA]">
                    <Volume2 className="h-3.5 w-3.5" />
                    Song Commands
                  </div>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#F4F1F2] tabular-nums">
                    {assistant?.aiSongCommands ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-4">
                  <p className="text-xs text-[#A1A1AA]">Non-Playback Queries</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#F4F1F2] tabular-nums">
                    {assistant?.aiNonPlaybackQueries ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-4">
                  <p className="text-xs text-[#A1A1AA]">Audio Errors</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#F4F1F2] tabular-nums">
                    {assistant?.audioErrors ?? 0}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#09090C] p-4">
                  <p className="text-xs text-[#A1A1AA]">Mic / Voice Errors</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-[#F4F1F2] tabular-nums">
                    {assistant?.micErrors ?? 0}
                  </p>
                </div>
              </div>
              <HorizontalBarChart
                items={(content?.topMoods ?? []).slice(0, 5).map((m) => ({ label: m.name, value: m.count }))}
                accentColor="#38bdf8"
                emptyText="No mood signals recorded yet."
                unitLabel="signals"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
