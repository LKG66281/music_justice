import { AlertCircle, ArrowLeft, Search as SearchIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayer } from '../../context/PlayerContext';
import {
  fetchPlaylistTracks,
  searchCatalogue,
  type CatalogueProviderFilter,
} from '../../lib/api';
import { dedupeTracksBySongIdentity } from '../../../shared/songDedupe';
import type { Album, Artist, Track } from '../../types/music';
import { DynamicText } from '../DynamicText';
import { SafeImage } from '../SafeImage';
import { TrackRow } from '../TrackRow';

type SearchTab = 'tracks' | 'artists' | 'albums';

const SOURCE_FILTERS: Array<{ id: CatalogueProviderFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'jiosaavn', label: 'JioSaavn' },
  { id: 'deezer', label: 'Deezer' },
  { id: 'itunes', label: 'iTunes' },
  { id: 'radio', label: 'Radio' },
];

function formatSourceLabel(key: string): string {
  const lower = key.toLowerCase();
  if (lower === 'youtube') return 'YouTube';
  if (lower === 'soundcloud') return 'SoundCloud';
  if (lower === 'jiosaavn') return 'JioSaavn';
  if (lower === 'itunes') return 'iTunes';
  if (lower === 'deezer') return 'Deezer';
  if (lower === 'radio') return 'Radio';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function formatYouTubeIssueNotice(
  source: string | null,
  reason: string | null,
): string | null {
  if (!source) return null;
  if (source === 'youtube_api_unconfigured') {
    return 'YouTube search is not configured on this server (missing YOUTUBE_API_KEY). Add YOUTUBE_API_KEY in server secrets, or set ALLOW_YOUTUBE_SCRAPER_FALLBACK=1 to enable fallback search.';
  }
  if (source === 'youtube_api_error') {
    const detail = reason ? ` (${reason})` : '';
    return `YouTube Data API returned an error${detail}. Check your API key, API enablement, or key restrictions.`;
  }
  if (source === 'quota_exhausted_no_results') {
    const detail = reason ? ` (${reason})` : '';
    return `YouTube Data API daily quota is exhausted${detail} and fallback search returned no tracks.`;
  }
  return null;
}

const CATEGORY_CHIPS: Array<{ label: string; query: string }> = [
  { label: 'Romantic Songs', query: 'romantic songs' },
  { label: 'Sad Songs', query: 'sad songs' },
  { label: 'Mind Music', query: 'mind relaxing instrumental music' },
  { label: 'Bhakti Songs', query: 'bhakti songs' },
];

export function SearchScreen() {
  const { searchSeedQuery, setSearchSeedQuery, recordEvent } = usePlayer();
  const [query, setQuery] = useState(searchSeedQuery);
  const [activeTab, setActiveTab] = useState<SearchTab>('tracks');
  const [sourceFilter, setSourceFilter] = useState<CatalogueProviderFilter>('all');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [sourceCounts, setSourceCounts] = useState<Record<string, number> | null>(null);
  const [allSourceCounts, setAllSourceCounts] = useState<Record<string, number> | null>(null);
  const [youtubeSource, setYoutubeSource] = useState<string | null>(null);
  const [youtubeQuotaReason, setYoutubeQuotaReason] = useState<string | null>(null);
  const lastQueryRef = useRef('');

  const [tracks, setTracks] = useState<Track[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);

  // Playlist / Archive album expansion state
  const [openedCollection, setOpenedCollection] = useState<Album | null>(null);
  const [collectionTracks, setCollectionTracks] = useState<Track[]>([]);
  const [collectionLoading, setCollectionLoading] = useState(false);

  const executeSearch = useCallback(
    async (
      rawQuery: string,
      tab: SearchTab,
      provider: CatalogueProviderFilter = 'all',
      nextPage = 1,
      append = false
    ) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      if (append) setLoadingMore(true);
      else {
        setLoading(true);
        setOpenedCollection(null);
        if (trimmed.toLowerCase() !== lastQueryRef.current.toLowerCase()) {
          setAllSourceCounts(null);
          lastQueryRef.current = trimmed;
        }
      }
      setError(null);
      if (!append) {
        setYoutubeSource(null);
        setYoutubeQuotaReason(null);
      }
      setSearchedQuery(trimmed);

      if (!append) {
        recordEvent({
          providerId: provider,
          trackId: `search:${trimmed}`,
          eventType: 'search_performed',
          query: trimmed,
        });
      }

      try {
        if (tab === 'tracks') {
          const { status, data } = await searchCatalogue<Track>(trimmed, 'tracks', 24, {
            provider,
            page: nextPage,
            reason: 'manual_search',
          });
          if (status >= 400) throw new Error(data.error || `Search failed (${status}).`);
          const items = data.items ?? [];
          setTracks((prev) => {
            const combined = append ? [...prev, ...items] : items;
            if (provider === 'youtube') {
              const seen = new Set<string>();
              return combined.filter((t) => {
                if (seen.has(t.id)) return false;
                seen.add(t.id);
                return true;
              });
            }
            return dedupeTracksBySongIdentity(combined);
          });
          setSourceCounts(data.sourceCounts ?? null);
          if (provider === 'all' && data.sourceCounts) {
            setAllSourceCounts(data.sourceCounts);
          }
          if (provider === 'youtube' || provider === 'all') {
            setYoutubeSource(data.youtubeSource ?? null);
            setYoutubeQuotaReason(data.youtubeQuotaReason ?? null);
          }
          setHasMore(Boolean(data.hasMore));
          setPage(nextPage);
        } else if (tab === 'artists') {
          const { status, data } = await searchCatalogue<Artist>(trimmed, 'artists', 20, {
            provider: 'all',
            page: nextPage,
            reason: 'manual_search',
          });
          if (status >= 400) throw new Error(data.error || `Search failed (${status}).`);
          const items = data.items ?? [];
          setArtists((prev) => {
            if (!append) return items;
            const seen = new Set(prev.map((a) => a.id));
            return [...prev, ...items.filter((a) => !seen.has(a.id))];
          });
          setSourceCounts(null);
          setHasMore(Boolean(data.hasMore));
          setPage(nextPage);
        } else {
          const { status, data } = await searchCatalogue<Album>(trimmed, 'albums', 20, {
            provider: 'all',
            page: nextPage,
            reason: 'manual_search',
          });
          if (status >= 400) throw new Error(data.error || `Search failed (${status}).`);
          const items = data.items ?? [];
          setAlbums((prev) => {
            if (!append) return items;
            const seen = new Set(prev.map((a) => a.id));
            return [...prev, ...items.filter((a) => !seen.has(a.id))];
          });
          setSourceCounts(null);
          setHasMore(Boolean(data.hasMore));
          setPage(nextPage);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to reach music catalogue.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [recordEvent]
  );

  useEffect(() => {
    if (searchSeedQuery.trim()) {
      setQuery(searchSeedQuery);
      setActiveTab('tracks');
      executeSearch(searchSeedQuery, 'tracks', sourceFilter, 1, false);
      setSearchSeedQuery('');
    }
  }, [searchSeedQuery, setSearchSeedQuery, executeSearch, sourceFilter]);

  const jumpToTrackSearch = (term: string) => {
    setQuery(term);
    setActiveTab('tracks');
    executeSearch(term, 'tracks', sourceFilter, 1, false);
  };

  const openAlbumOrPlaylist = async (album: Album) => {
    setOpenedCollection(album);
    setCollectionLoading(true);
    setCollectionTracks([]);
    try {
      const items = await fetchPlaylistTracks(album.providerId, album.providerAlbumId);
      setCollectionTracks(items);
    } finally {
      setCollectionLoading(false);
    }
  };

  return (
    <div className="space-y-7">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1F2]">
          <DynamicText text="Search" animKey="search-h1" />
        </h1>
        <p className="mt-1 text-sm text-[#A1A1AA]">
          <DynamicText
            text="Find songs, artists, albums, YouTube Music tracks, and live radio."
            animKey="search-sub"
          />
        </p>
      </div>

      {/* Real search form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          executeSearch(query, activeTab, sourceFilter, 1, false);
        }}
        className="flex flex-col gap-3 sm:flex-row"
      >
        <div className="relative flex-1">
          <SearchIcon
            className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-[#A1A1AA]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search songs, artists, albums, jazz, bollywood, lofi, radio…"
            className="h-12 w-full rounded-lg border border-white/[0.08] bg-[#121217] pl-11 pr-4 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="hud-btn h-12 bg-[#FF2A3B] px-6 font-display text-xs font-semibold tracking-wider text-[#0F0F12] transition-colors hover:bg-[#FF5533] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
        >
          {loading ? 'Searching…' : 'Search'}
        </button>
      </form>

      {/* Result type tabs + source filter bar */}
      <div className="flex flex-col gap-3">
        <div className="hud-panel-sm flex w-fit flex-wrap items-center gap-1 border-2 border-[#2C2C36] bg-[#16161C] p-1">
          {(['tracks', 'artists', 'albums'] as SearchTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setActiveTab(tab);
                if (query.trim()) executeSearch(query, tab, sourceFilter, 1, false);
              }}
              className={`hud-btn min-h-[36px] px-4 py-2 font-display text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                activeTab === tab
                  ? 'bg-[#FF2A3B] text-[#0F0F12]'
                  : 'text-[#A1A1B5] hover:text-[#E6E6EE]'
              }`}
            >
              {tab === 'albums' ? 'Playlists & Albums' : tab}
            </button>
          ))}
        </div>

        {activeTab === 'tracks' && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label="Filter search results by source"
          >
            {SOURCE_FILTERS.map((src) => {
              const isActive = sourceFilter === src.id;
              const badgeCount =
                src.id === 'all'
                  ? null
                  : sourceFilter === src.id
                  ? sourceCounts?.[src.id] ?? null
                  : allSourceCounts?.[src.id] ?? null;
              return (
                <button
                  key={src.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    if (src.id === sourceFilter) return;
                    setSourceFilter(src.id);
                    const targetQ = query.trim() || searchedQuery.trim();
                    if (targetQ) {
                      setQuery(targetQ);
                      executeSearch(targetQ, 'tracks', src.id, 1, false);
                    }
                  }}
                  className={`hud-btn inline-flex min-h-[34px] items-center gap-1.5 border px-3 py-1.5 font-display text-[11px] font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'border-[#FF2A3B] bg-[#FF2A3B] text-[#0F0F12]'
                      : 'border-[#2C2C36] bg-[#16161C] text-[#A1A1B5] hover:border-[#FF2A3B]/60 hover:text-[#F4F1F2]'
                  }`}
                >
                  <span>{src.label}</span>
                  {badgeCount !== null && badgeCount > 0 && (
                    <span
                      className={`text-[10px] font-semibold ${
                        isActive ? 'text-[#0F0F12]/80' : 'text-[#71717A]'
                      }`}
                    >
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-[#E34855]/30 bg-[var(--accent-soft)]/20 p-4 text-sm text-[#F4F1F2]">
          <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[#E34855]" aria-hidden="true" />
          <p>{error}</p>
        </div>
      )}

      {loading && (
        <div className="rounded-xl border border-white/[0.08] bg-[#121217] px-5 py-8 text-center text-sm text-[#A1A1AA]">
          Searching music sources for “{searchedQuery || query}”…
        </div>
      )}

      {/* Expanded playlist/album tracks view */}
      {!loading && openedCollection && (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => setOpenedCollection(null)}
            className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to results
          </button>

          <div className="flex flex-col gap-4 rounded-xl border border-white/[0.08] bg-[#121217] p-5 sm:flex-row sm:items-center">
            <SafeImage
              src={openedCollection.artworkUrl}
              alt={openedCollection.title}
              className="h-20 w-20 shrink-0 rounded-lg border border-white/[0.08]"
            />
            <div className="min-w-0">
              <p className="text-xs text-[#E34855]">
                {openedCollection.providerId === 'archive'
                  ? 'Collection'
                  : openedCollection.providerId === 'jamendo'
                  ? 'Album'
                  : 'Playlist'}
              </p>
              <h2 className="mt-0.5 truncate font-display text-xl font-bold text-[#F4F1F2]">
                <DynamicText text={openedCollection.title} animKey={openedCollection.id} />
              </h2>
              <p className="mt-0.5 text-sm text-[#A1A1AA]">
                <DynamicText text={openedCollection.artist} animKey={`${openedCollection.id}:a`} />
              </p>
            </div>
          </div>

          {collectionLoading ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#121217] px-5 py-8 text-center text-sm text-[#A1A1AA]">
              Loading full-length tracks…
            </div>
          ) : collectionTracks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-8 text-center text-sm text-[#A1A1AA]">
              No playable audio files were returned for this collection.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[#121217]">
              {collectionTracks.map((track) => (
                <TrackRow key={track.id} track={track} queueContext={collectionTracks} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Results: Tracks */}
      {!loading && !openedCollection && searchedQuery && activeTab === 'tracks' && (() => {
        const ytIssue = formatYouTubeIssueNotice(youtubeSource, youtubeQuotaReason);
        const showInlineYtNotice =
          Boolean(ytIssue) &&
          (sourceFilter === 'youtube' || sourceFilter === 'all') &&
          (sourceCounts?.youtube ?? 0) === 0;

        return tracks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-10 text-center text-sm text-[#A1A1AA]">
            {showInlineYtNotice ? (
              <div className="mx-auto max-w-xl space-y-2">
                <p className="font-medium text-[#F4F1F2]">{ytIssue}</p>
                <p className="text-xs text-[#A1A1AA]">
                  No playable tracks found for “{searchedQuery}”.
                </p>
              </div>
            ) : (
              <>No matching tracks or stations found for “{searchedQuery}”. Try another keyword.</>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {showInlineYtNotice && (
              <div className="flex items-start gap-2.5 rounded-xl border border-[#E34855]/30 bg-[var(--accent-soft)]/15 px-4 py-3 text-xs text-[#F4F1F2]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E34855]" aria-hidden="true" />
                <p>{ytIssue}</p>
              </div>
            )}
            <p className="text-xs text-[#A1A1AA]">
              <DynamicText
                text={`Showing ${tracks.length} playable results for “${searchedQuery}”${
                  sourceFilter !== 'all' ? ` on ${formatSourceLabel(sourceFilter)}` : ''
                }${
                  sourceCounts
                    ? ` · ${Object.entries(sourceCounts)
                        .filter(([, count]) => count > 0)
                        .map(([k, count]) => `${formatSourceLabel(k)} ${count}`)
                        .join(', ')}`
                    : ''
                }`}
                animKey={`${searchedQuery}:${sourceFilter}:${tracks.length}`}
              />
            </p>
            <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[#121217]">
              {tracks.map((track) => (
                <TrackRow key={track.id} track={track} queueContext={tracks} />
              ))}
            </div>
            {hasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => executeSearch(searchedQuery, 'tracks', sourceFilter, page + 1, true)}
                  className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#121217] px-5 py-2.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/40 hover:bg-[#19191F] disabled:opacity-50"
                >
                  {loadingMore
                    ? 'Loading more…'
                    : sourceFilter === 'youtube'
                    ? 'Load more YouTube results'
                    : sourceFilter === 'soundcloud'
                    ? 'Load more SoundCloud results'
                    : 'Load more results'}
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* Results: Artists */}
      {!loading && !openedCollection && searchedQuery && activeTab === 'artists' && (
        artists.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-10 text-center text-sm text-[#A1A1AA]">
            No artists found for “{searchedQuery}”.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {artists.map((artist) => (
                <button
                  key={artist.id}
                  type="button"
                  onClick={() => jumpToTrackSearch(artist.name)}
                  className="flex min-h-[44px] items-center gap-3.5 rounded-xl border border-white/[0.08] bg-[#121217] p-4 text-left transition-colors hover:border-[#E34855]/45 hover:bg-[#19191F]"
                >
                  <SafeImage src={artist.artworkUrl} alt={artist.name} className="h-11 w-11 shrink-0 rounded-full border border-white/[0.08]" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#F4F1F2]">
                      <DynamicText text={artist.name} animKey={artist.id} />
                    </p>
                    <p className="mt-0.5 truncate text-xs text-[#A1A1AA]">
                      <DynamicText
                        text={artist.genres.length > 0 ? artist.genres[0] : 'Artist'}
                        animKey={`${artist.id}:g`}
                      />
                    </p>
                  </div>
                </button>
              ))}
            </div>
            {hasMore && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => executeSearch(searchedQuery, 'artists', sourceFilter, page + 1, true)}
                  className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#121217] px-5 py-2.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/40 hover:bg-[#19191F] disabled:opacity-50"
                >
                  {loadingMore ? 'Loading more…' : 'Load more artists'}
                </button>
              </div>
            )}
          </div>
        )
      )}

      {/* Results: Playlists & Albums (clickable to expand real tracks!) */}
      {!loading && !openedCollection && searchedQuery && activeTab === 'albums' && (
        albums.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/[0.12] bg-[#121217]/50 px-6 py-10 text-center text-sm text-[#A1A1AA]">
            No playlists or albums found for “{searchedQuery}”.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {albums.map((album) => (
                <button
                  key={album.id}
                  type="button"
                  onClick={() => openAlbumOrPlaylist(album)}
                  className="group overflow-hidden rounded-xl border border-white/[0.08] bg-[#121217] text-left transition-colors hover:border-[#E34855]/45"
                >
                  <div className="aspect-square overflow-hidden">
                    <SafeImage
                      src={album.artworkUrl}
                      alt={album.title}
                      className="h-full w-full transition-transform duration-300 group-hover:scale-105"
                    />
                  </div>
                  <div className="p-3.5">
                    <p className="truncate text-sm font-semibold text-[#F4F1F2]">
                      <DynamicText text={album.title} animKey={album.id} />
                    </p>
                    <p className="mt-0.5 truncate text-xs text-[#A1A1AA]">
                      <DynamicText
                        text={`${album.artist}${album.trackCount ? ` · ${album.trackCount} tracks` : ''}`}
                        animKey={`${album.id}:m`}
                      />
                    </p>
                    <p className="mt-1 text-[11px] text-[#E34855]">
                      {album.providerId === 'archive' ? 'Open collection' : 'Open tracks'}
                    </p>
                  </div>
                </button>
              ))}
            </div>
            {hasMore && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => executeSearch(searchedQuery, 'albums', sourceFilter, page + 1, true)}
                  className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#121217] px-5 py-2.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/40 hover:bg-[#19191F] disabled:opacity-50"
                >
                  {loadingMore ? 'Loading more…' : 'Load more collections'}
                </button>
              </div>
            )}
          </div>
        )
      )}

      {!searchedQuery && !loading && (
        <div className="space-y-3">
          <h2 className="font-display text-sm font-semibold text-[#E6E6EE]">Moods &amp; Categories</h2>
          <div className="flex flex-wrap gap-2.5">
            {CATEGORY_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => jumpToTrackSearch(chip.query)}
                className="hud-btn min-h-[42px] border-2 border-[#2C2C36] bg-[#16161C] px-4 py-2 font-display text-xs font-medium text-[#E6E6EE] transition-colors hover:border-[#FF2A3B]/70 hover:bg-[#1C1C24] whitespace-nowrap"
              >
                <DynamicText text={chip.label} animKey={`chip-${chip.label}`} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
