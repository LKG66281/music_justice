import {
  Activity,
  BarChart3,
  Clock,
  Database,
  GitMerge,
  HardDrive,
  Headphones,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Users,
  Volume2,
  Youtube,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { collection, getCountFromServer, getDocs, limit, query } from 'firebase/firestore';
import { useAuth } from '../../context/AuthContext';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { fetchAnalyticsSummary, type AnalyticsSummaryResponse } from '../../lib/analytics';
import { runCatalogDedupe, type CatalogDedupeResult } from '../../lib/catalogPlaylistsApi';
import { formatRelativeTime } from '../../lib/format';
import {
  CatalogGrowthChart,
  HorizontalBarChart,
  SessionActivityChart,
  StorageDonutGauge,
  YouTubeQuotaChart,
} from '../admin/AnalyticsCharts';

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
  const [error, setError] = useState<string | null>(null);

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
  }, [authReady, loadData]);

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
  const quota = summary?.quota;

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
                rpcAvailable={Boolean(catalog?.rpcAvailable)}
              />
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
