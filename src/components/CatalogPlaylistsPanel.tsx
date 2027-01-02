import {
  ChevronDown,
  ChevronUp,
  GitMerge,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  Youtube,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import { computeFuzzyMatchScore } from '../../shared/fuzzySearch';
import {
  createCatalogPlaylist,
  deleteCatalogPlaylistById,
  fetchCatalogPlaylistDetail,
  fetchCatalogPlaylists,
  fetchCatalogQuota,
  importYouTubeCatalogPlaylist,
  removeCatalogPlaylistItem,
  reorderCatalogPlaylist,
  runCatalogDedupe,
  syncCatalogPlaylist,
  updateCatalogPlaylistMeta,
  type CatalogPlaylistSummary,
  type CatalogPlaylistSyncMode,
  type CatalogPlaylistWithTracks,
  type QuotaSummary,
} from '../lib/catalogPlaylistsApi';
import { formatRelativeTime } from '../lib/format';
import { SafeImage } from './SafeImage';

export function CatalogPlaylistsPanel() {
  const { user, isAnalyticsAdmin } = useAuth();
  const {
    playTrack,
    activeCatalogPlaylistSource,
    setActiveCatalogPlaylistSource,
  } = usePlayer();

  const [playlists, setPlaylists] = useState<CatalogPlaylistSummary[]>([]);
  const [detailsById, setDetailsById] = useState<Record<string, CatalogPlaylistWithTracks>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [quota, setQuota] = useState<QuotaSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deduping, setDeduping] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Manual create form
  const [manualName, setManualName] = useState('');
  const [manualTags, setManualTags] = useState('');
  const [manualSyncMode, setManualSyncMode] = useState<CatalogPlaylistSyncMode>('append_only');
  const [creating, setCreating] = useState(false);

  // YouTube import form
  const [ytInput, setYtInput] = useState('');
  const [ytCustomName, setYtCustomName] = useState('');
  const [ytTags, setYtTags] = useState('');
  const [ytSyncMode, setYtSyncMode] = useState<CatalogPlaylistSyncMode>('append_only');
  const [importing, setImporting] = useState(false);

  // Fuzzy playlist search filter
  const [playlistFilterQuery, setPlaylistFilterQuery] = useState('');

  const getOptionalToken = useCallback(async () => {
    if (!user) return null;
    try {
      return await user.getIdToken();
    } catch {
      return null;
    }
  }, [user]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getOptionalToken();
      const [items, quotaInfo] = await Promise.all([
        fetchCatalogPlaylists(token),
        fetchCatalogQuota(),
      ]);
      setPlaylists(items);
      setQuota(quotaInfo);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not load shared catalog playlists.',
      });
    } finally {
      setLoading(false);
    }
  }, [getOptionalToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadDetail = useCallback(
    async (id: string) => {
      const token = await getOptionalToken();
      const detail = await fetchCatalogPlaylistDetail(id, token);
      setDetailsById((prev) => ({ ...prev, [id]: detail }));
      setPlaylists((prev) =>
        prev.map((item) =>
          item.id === id
            ? {
                ...item,
                name: detail.name,
                source_title: detail.source_title,
                custom_name: detail.custom_name,
                track_count: detail.track_count,
                tags: detail.tags,
                mood: detail.mood,
                artist: detail.artist,
                remix_type: detail.remix_type,
                description: detail.description,
                sync_mode: detail.sync_mode,
                last_synced_at: detail.last_synced_at,
              }
            : item
        )
      );
      return detail;
    },
    [getOptionalToken]
  );

  const handleRunDedupe = async () => {
    if (!user) return;
    setDeduping(true);
    setNotice(null);
    try {
      const token = await user.getIdToken(true);
      const res = await runCatalogDedupe(token);
      await loadAll();
      setNotice({
        kind: 'ok',
        text: `Merged ${res.merged_songs} songs · ${res.unioned_tags} tag updates · removed ${res.removed_playlists} duplicate playlists.${res.notice ? ` ${res.notice}` : ''}`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Merge & dedupe failed.',
      });
    } finally {
      setDeduping(false);
    }
  };

  const handleToggleExpand = async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    if (!detailsById[id]) {
      setBusyId(id);
      try {
        await loadDetail(id);
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Could not load playlist tracks.',
        });
      } finally {
        setBusyId(null);
      }
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualName.trim()) return;
    setCreating(true);
    setNotice(null);
    try {
      const created = await createCatalogPlaylist({
        name: manualName.trim(),
        tags: manualTags,
        syncMode: manualSyncMode,
      });
      setDetailsById((prev) => ({ ...prev, [created.id]: created }));
      setPlaylists((prev) => [created, ...prev]);
      setExpandedId(created.id);
      setManualName('');
      setManualTags('');
      setNotice({ kind: 'ok', text: `Created "${created.name}" in shared catalog.` });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not create playlist.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleImportYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ytInput.trim()) return;
    setImporting(true);
    setNotice(null);
    try {
      const token = await getOptionalToken();
      const result = await importYouTubeCatalogPlaylist(
        {
          youtubePlaylistId: ytInput.trim(),
          name: ytCustomName.trim() || undefined,
          tags: ytTags,
          syncMode: ytSyncMode,
        },
        token
      );
      setDetailsById((prev) => ({ ...prev, [result.playlist.id]: result.playlist }));
      setPlaylists((prev) => {
        const filtered = prev.filter((p) => p.id !== result.playlist.id);
        return [result.playlist, ...filtered];
      });
      setExpandedId(result.playlist.id);
      setYtInput('');
      setYtCustomName('');
      setYtTags('');
      const quotaInfo = await fetchCatalogQuota();
      if (quotaInfo) setQuota(quotaInfo);
      const displayLabel = result.playlist.custom_name || result.playlist.name;
      const parts: string[] = [];
      if (result.syncedFromYouTube) {
        parts.push(
          result.mergedIntoExisting
            ? result.mergedReason || `Merged into "${displayLabel}"`
            : `Imported "${displayLabel}"`,
        );
        parts.push(`${result.playlist.track_count} tracks`);
        parts.push(`${result.importedNewSongs} new`);
        if (result.reusedExistingSongs && result.reusedExistingSongs > 0) {
          parts.push(`${result.reusedExistingSongs} linked existing`);
        }
        if (result.rejectedNonSongs && result.rejectedNonSongs > 0) {
          parts.push(`${result.rejectedNonSongs} non-music skipped`);
        }
        if (result.aiTagStatus === 'verified') {
          parts.push(`AI tags: ${result.playlist.remix_type || 'normal'}`);
        } else if (result.aiTagStatus === 'unconfigured') {
          parts.push('AI verification skipped (GEMINI_API_KEY not set)');
        } else if (result.aiTagStatus === 'error') {
          parts.push(`AI tag error${result.aiError ? `: ${result.aiError}` : ''}`);
        }
        parts.push(`${result.quotaUnitsUsed} quota units`);
      } else {
        parts.push(`Loaded "${displayLabel}" from cache (${result.playlist.track_count} tracks, 0 YouTube quota).`);
      }
      setNotice({
        kind: 'ok',
        text: parts.join(' · '),
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not import YouTube playlist.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handlePlayPlaylist = async (pl: CatalogPlaylistSummary, startIndex = 0) => {
    setBusyId(pl.id);
    setNotice(null);
    try {
      const detail = detailsById[pl.id] ?? (await loadDetail(pl.id));
      if (!detail.tracks.length) {
        setNotice({ kind: 'error', text: `"${pl.name}" has no playable tracks yet.` });
        return;
      }
      const rotated =
        startIndex > 0
          ? [...detail.tracks.slice(startIndex), ...detail.tracks.slice(0, startIndex)]
          : detail.tracks;
      setActiveCatalogPlaylistSource({
        id: detail.id,
        name: detail.name,
        reason: `Playing from shared catalog (${detail.source_type})`,
        origin: 'catalog',
      });
      playTrack(rotated[0], rotated, {
        playlistId: detail.id,
        playlistTitle: detail.name,
        preserveQueue: true,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not play playlist.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncPlaylist = async (pl: CatalogPlaylistSummary) => {
    setBusyId(pl.id);
    setNotice(null);
    try {
      const token = await getOptionalToken();
      const result = await syncCatalogPlaylist(pl.id, token);
      setDetailsById((prev) => ({ ...prev, [pl.id]: result.playlist }));
      setPlaylists((prev) =>
        prev.map((item) => (item.id === pl.id ? result.playlist : item))
      );
      const quotaInfo = await fetchCatalogQuota();
      if (quotaInfo) setQuota(quotaInfo);
      const reusedPart =
        result.reusedExistingSongs && result.reusedExistingSongs > 0
          ? `, ${result.reusedExistingSongs} linked existing`
          : '';
      const rejectedPart =
        result.rejectedNonSongs && result.rejectedNonSongs > 0
          ? `, ${result.rejectedNonSongs} skipped`
          : '';
      setNotice({
        kind: 'ok',
        text: `Synced "${result.playlist.name}" (${result.importedNewSongs} new${reusedPart}${rejectedPart}, ${result.quotaUnitsUsed} quota units).`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Sync failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleSyncMode = async (pl: CatalogPlaylistSummary) => {
    const nextMode: CatalogPlaylistSyncMode =
      pl.sync_mode === 'mirror' ? 'append_only' : 'mirror';
    setBusyId(pl.id);
    setNotice(null);
    try {
      const token = await getOptionalToken();
      const updated = await updateCatalogPlaylistMeta(pl.id, { syncMode: nextMode }, token);
      setDetailsById((prev) => ({ ...prev, [pl.id]: updated }));
      setPlaylists((prev) => prev.map((item) => (item.id === pl.id ? updated : item)));
      setNotice({
        kind: 'ok',
        text: `"${pl.name}" sync mode set to ${nextMode === 'mirror' ? 'Mirror' : 'Append only'}.`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not update sync mode.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDeletePlaylist = async (pl: CatalogPlaylistSummary) => {
    setBusyId(pl.id);
    setNotice(null);
    try {
      await deleteCatalogPlaylistById(pl.id);
      setPlaylists((prev) => prev.filter((item) => item.id !== pl.id));
      setDetailsById((prev) => {
        const next = { ...prev };
        delete next[pl.id];
        return next;
      });
      if (expandedId === pl.id) setExpandedId(null);
      if (activeCatalogPlaylistSource?.id === pl.id) setActiveCatalogPlaylistSource(null);
      setNotice({ kind: 'ok', text: `Deleted "${pl.name}".` });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not delete playlist.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleReorderTrack = async (plId: string, idx: number, direction: -1 | 1) => {
    const detail = detailsById[plId];
    if (!detail) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= detail.tracks.length) return;
    const ids = detail.tracks.map((t) => t.providerTrackId);
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
    setBusyId(plId);
    try {
      const updated = await reorderCatalogPlaylist(plId, ids);
      setDetailsById((prev) => ({ ...prev, [plId]: updated }));
      setPlaylists((prev) => prev.map((item) => (item.id === plId ? updated : item)));
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not reorder tracks.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveTrack = async (plId: string, videoId: string) => {
    setBusyId(plId);
    try {
      const updated = await removeCatalogPlaylistItem(plId, videoId);
      setDetailsById((prev) => ({ ...prev, [plId]: updated }));
      setPlaylists((prev) => prev.map((item) => (item.id === plId ? updated : item)));
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not remove track.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const quotaPct = quota
    ? Math.min(100, Math.round((quota.totalUnitsUsed / Math.max(1, quota.dailyCap)) * 100))
    : 0;

  const filteredPlaylists = useMemo(() => {
    const q = playlistFilterQuery.trim();
    if (!q) return playlists;
    return playlists
      .map((pl) => {
        const detail = detailsById[pl.id];
        const trackTitles = detail
          ? detail.tracks.map((t) => `${t.songName || t.title} ${t.artist}`).join(' ')
          : '';
        const match = computeFuzzyMatchScore(q, {
          title: `${pl.custom_name || ''} ${pl.name} ${pl.source_title || ''} ${trackTitles}`.trim(),
          artist: pl.artist || '',
          mood: pl.mood || '',
          tags: [...(pl.tags || []), pl.remix_type || ''],
        });
        return { pl, match };
      })
      .filter((entry) => entry.match.isMatch)
      .sort((a, b) => b.match.score - a.match.score)
      .map((entry) => entry.pl);
  }, [playlists, playlistFilterQuery, detailsById]);

  return (
    <div className="space-y-6">
      {/* Active auto-queued playlist source */}
      {activeCatalogPlaylistSource && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-color)]/35 bg-[#121217] px-4 py-3 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-[#F4F1F2]">
              {activeCatalogPlaylistSource.origin === 'seed_auto_queue'
                ? 'Auto-queued from '
                : 'Playing from '}
              <span className="text-[var(--accent-color)]">{activeCatalogPlaylistSource.name}</span>
            </p>
            <p className="mt-0.5 text-[#A1A1AA]">{activeCatalogPlaylistSource.reason}</p>
          </div>
          <button
            type="button"
            onClick={() => setActiveCatalogPlaylistSource(null)}
            aria-label="Dismiss active playlist source"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Daily YouTube quota readout */}
      {quota && (
        <div className="rounded-xl border border-white/[0.08] bg-[#121217] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[#F4F1F2]">Daily YouTube Quota Guard</span>
            <span className="font-mono text-[#A1A1AA] tabular-nums">
              {quota.totalUnitsUsed.toLocaleString()} / {quota.dailyCap.toLocaleString()} units ({quotaPct}%)
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#09090C]">
            <div
              className={`h-full rounded-full bg-[var(--accent-color)] transition-all ${
                quotaPct >= 100
                  ? 'w-full'
                  : quotaPct >= 90
                  ? 'w-[90%]'
                  : quotaPct >= 80
                  ? 'w-4/5'
                  : quotaPct >= 70
                  ? 'w-[70%]'
                  : quotaPct >= 60
                  ? 'w-3/5'
                  : quotaPct >= 50
                  ? 'w-1/2'
                  : quotaPct >= 40
                  ? 'w-2/5'
                  : quotaPct >= 30
                  ? 'w-[30%]'
                  : quotaPct >= 20
                  ? 'w-1/5'
                  : quotaPct >= 10
                  ? 'w-[10%]'
                  : quotaPct > 0
                  ? 'w-2'
                  : 'w-0'
              }`}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#A1A1AA] tabular-nums">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>search.list: {quota.buckets['search.list']}</span>
              <span>playlistItems.list: {quota.buckets['playlistItems.list']}</span>
              <span>videos.list: {quota.buckets['videos.list']}</span>
            </div>
            {isAnalyticsAdmin && (
              <button
                type="button"
                disabled={deduping}
                onClick={() => void handleRunDedupe()}
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#09090C] px-2.5 text-[11px] font-medium text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-50"
              >
                <GitMerge className={`h-3 w-3 text-[var(--accent-color)] ${deduping ? 'animate-spin' : ''}`} />
                {deduping ? 'Merging…' : 'Merge & Dedupe Now'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Import YouTube playlist */}
      <form
        onSubmit={handleImportYouTube}
        className="space-y-3 rounded-xl border border-white/[0.08] bg-[#121217] p-5"
      >
        <div className="flex items-center gap-2">
          <Youtube className="h-4 w-4 text-[var(--accent-color)]" aria-hidden="true" />
          <h2 className="font-display text-sm font-semibold text-[#F4F1F2]">
            Import YouTube Playlist
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr_1fr_auto_auto]">
          <input
            type="text"
            value={ytInput}
            onChange={(e) => setYtInput(e.target.value)}
            placeholder="YouTube playlist ID or URL"
            className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
          />
          <input
            type="text"
            value={ytCustomName}
            onChange={(e) => setYtCustomName(e.target.value)}
            placeholder="Custom name (optional)"
            className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
          />
          <input
            type="text"
            value={ytTags}
            onChange={(e) => setYtTags(e.target.value)}
            placeholder="Tags (e.g. phonk, gym)"
            className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
          />
          <select
            value={ytSyncMode}
            onChange={(e) => setYtSyncMode(e.target.value as CatalogPlaylistSyncMode)}
            aria-label="YouTube sync mode"
            className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3 text-xs font-medium text-[#F4F1F2] focus:border-[var(--accent-color)] focus:outline-none"
          >
            <option value="append_only">Append only</option>
            <option value="mirror">Mirror</option>
          </select>
          <button
            type="submit"
            disabled={importing || !ytInput.trim()}
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent-color)] px-4 text-sm font-semibold text-[#09090C] transition-colors hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${importing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {importing ? 'Importing' : 'Import'}
          </button>
        </div>
      </form>

      {/* Create manual shared catalog playlist */}
      <form
        onSubmit={handleCreateManual}
        className="grid gap-3 rounded-xl border border-white/[0.08] bg-[#121217] p-5 sm:grid-cols-[1.2fr_1fr_auto_auto]"
      >
        <input
          type="text"
          value={manualName}
          onChange={(e) => setManualName(e.target.value)}
          placeholder="New catalog playlist name"
          className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
        />
        <input
          type="text"
          value={manualTags}
          onChange={(e) => setManualTags(e.target.value)}
          placeholder="Tags (romantic, lofi, hindi)"
          className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
        />
        <select
          value={manualSyncMode}
          onChange={(e) => setManualSyncMode(e.target.value as CatalogPlaylistSyncMode)}
          aria-label="Manual playlist sync mode"
          className="h-11 rounded-lg border border-white/[0.08] bg-[#09090C] px-3 text-xs font-medium text-[#F4F1F2] focus:border-[var(--accent-color)] focus:outline-none"
        >
          <option value="append_only">Append only</option>
          <option value="mirror">Mirror</option>
        </select>
        <button
          type="submit"
          disabled={creating || !manualName.trim()}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-4 text-sm font-medium text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-50 whitespace-nowrap"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Create
        </button>
      </form>

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            notice.kind === 'error'
              ? 'border-[#F18A48]/40 bg-[#121217] text-[#F4F1F2]'
              : 'border-[var(--accent-color)]/35 bg-[#121217] text-[#F4F1F2]'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="text-[#A1A1AA] hover:text-[#F4F1F2]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Fuzzy search bar for Shared Catalog playlists */}
      {!loading && playlists.length > 0 && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={playlistFilterQuery}
            onChange={(e) => setPlaylistFilterQuery(e.target.value)}
            placeholder="Search shared playlists (typo-tolerant: song, artist, mood, remix/semi)…"
            className="h-11 w-full rounded-lg border border-white/[0.08] bg-[#121217] pl-10 pr-4 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
          />
        </div>
      )}

      {/* Playlist list */}
      {loading ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#121217] px-6 py-10 text-center text-xs text-[#A1A1AA]">
          Loading shared catalog playlists…
        </div>
      ) : playlists.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-12 text-center">
          <p className="font-display text-sm font-medium text-[#F4F1F2]">
            No shared catalog playlists yet
          </p>
          <p className="mt-1 text-xs text-[#A1A1AA]">
            Import a YouTube playlist ID above or create a manual playlist to enable 0-quota auto-queueing.
          </p>
        </div>
      ) : filteredPlaylists.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-8 text-center text-xs text-[#A1A1AA]">
          No shared playlists matched “{playlistFilterQuery}”.
        </div>
      ) : (
        <div className="space-y-4">
          {filteredPlaylists.map((pl) => {
            const expanded = expandedId === pl.id;
            const detail = detailsById[pl.id];
            const isBusy = busyId === pl.id;
            const metaLineParts = [
              pl.mood ? `mood: ${pl.mood}` : '',
              pl.artist ? `artist: ${pl.artist}` : '',
              pl.remix_type ? `remix: ${pl.remix_type}` : '',
            ].filter(Boolean);

            return (
              <div key={pl.id} className="rounded-xl border border-white/[0.08] bg-[#121217] p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void handleToggleExpand(pl.id)}
                    className="min-h-[44px] min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <h3 className="truncate font-display text-base font-semibold text-[#F4F1F2]">
                        {pl.custom_name || pl.name}
                      </h3>
                      {expanded ? (
                        <ChevronUp className="h-4 w-4 shrink-0 text-[#A1A1AA]" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0 text-[#A1A1AA]" aria-hidden="true" />
                      )}
                    </div>
                    {pl.custom_name && pl.custom_name.toLowerCase() !== (pl.source_title || pl.name).toLowerCase() && (
                      <p className="mt-0.5 truncate text-[11px] text-[#A1A1AA]">
                        Canonical: {pl.source_title || pl.name}
                      </p>
                    )}
                    <p className="mt-0.5 text-xs text-[#A1A1AA] tabular-nums">
                      {pl.source_type} · {pl.track_count} track{pl.track_count === 1 ? '' : 's'}
                      {pl.last_synced_at
                        ? ` · Synced ${formatRelativeTime(pl.last_synced_at)}`
                        : ''}
                    </p>
                    {metaLineParts.length > 0 && (
                      <p className="mt-1 truncate font-mono text-[11px] text-[#D4D4D8]">
                        {metaLineParts.join(' · ')}
                      </p>
                    )}
                    {pl.tags.length > 0 && (
                      <p className="mt-1 truncate font-mono text-[11px] text-[#71717A]">
                        {pl.tags.join(' · ')}
                      </p>
                    )}
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleSyncMode(pl)}
                      className="min-h-[36px] rounded-lg border border-white/[0.08] bg-[#09090C] px-2.5 text-[11px] font-medium text-[#A1A1AA] transition-colors hover:border-[var(--accent-color)]/35 hover:text-[#F4F1F2] disabled:opacity-50 whitespace-nowrap"
                    >
                      {pl.sync_mode === 'mirror' ? 'Mirror' : 'Append only'}
                    </button>
                    {pl.youtube_playlist_id && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSyncPlaylist(pl)}
                        aria-label={`Sync ${pl.name}`}
                        title="Sync from YouTube"
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#09090C] text-[#A1A1AA] hover:text-[#F4F1F2] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy || pl.track_count === 0}
                      onClick={() => void handlePlayPlaylist(pl, 0)}
                      aria-label={`Play ${pl.name}`}
                      className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-color)] text-[#09090C] transition-colors hover:opacity-90 disabled:opacity-40"
                    >
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeletePlaylist(pl)}
                      aria-label={`Delete ${pl.name}`}
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[var(--accent-color)] disabled:opacity-50"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-4 border-t border-white/[0.08] pt-3">
                    {!detail ? (
                      <p className="py-3 text-xs text-[#A1A1AA]">Loading tracks…</p>
                    ) : detail.tracks.length === 0 ? (
                      <p className="py-3 text-xs text-[#A1A1AA]">No songs in this playlist yet.</p>
                    ) : (
                      <div className="divide-y divide-white/[0.05]">
                        {detail.tracks.map((track, idx) => (
                          <div
                            key={`${pl.id}:${track.providerTrackId}`}
                            className="flex items-center justify-between gap-2 py-2.5"
                          >
                            <button
                              type="button"
                              onClick={() => void handlePlayPlaylist(pl, idx)}
                              className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <span className="w-5 shrink-0 text-right font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                                {idx + 1}
                              </span>
                              <SafeImage
                                src={track.artworkUrl}
                                alt={track.title}
                                accentColor={track.accentColor}
                                className="h-9 w-9 shrink-0 rounded-md border border-white/[0.08]"
                              />
                              <div className="min-w-0">
                                <p className="truncate text-sm text-[#F4F1F2]">
                                  {track.songName || track.title}
                                </p>
                                <p className="truncate text-xs text-[#A1A1AA]">
                                  {track.artist} · {track.trackType || (track.isRemix ? 'remix' : 'normal')}
                                  {track.aiVerified ? ' · verified' : ''}
                                </p>
                              </div>
                            </button>
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                disabled={isBusy || idx === 0}
                                onClick={() => void handleReorderTrack(pl.id, idx, -1)}
                                aria-label={`Move ${track.title} up`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2] disabled:opacity-25"
                              >
                                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || idx === detail.tracks.length - 1}
                                onClick={() => void handleReorderTrack(pl.id, idx, 1)}
                                aria-label={`Move ${track.title} down`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2] disabled:opacity-25"
                              >
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRemoveTrack(pl.id, track.providerTrackId)}
                                aria-label={`Remove ${track.title}`}
                                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[var(--accent-color)] disabled:opacity-25"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
