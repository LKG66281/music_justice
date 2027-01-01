import type { Playlist, Track } from '../types/music';
import type { ListeningEvent } from '../types/recommendations';
import { getCachedYouTubeTrack } from './youtubeMusicCache';

export interface DefaultPlaylistSpec {
  id: string;
  title: string;
  description: string;
  seedQuery: string;
}

export const DEFAULT_PLAYLIST_SPECS: DefaultPlaylistSpec[] = [
  {
    id: 'default_phonk',
    title: 'Phonk',
    description: 'High-energy drift phonk, cowbells, and heavy bass.',
    seedQuery: 'phonk',
  },
  {
    id: 'default_sad_songs',
    title: 'Sad Songs',
    description: 'Heartfelt ballads, late-night blues, and emotional tracks.',
    seedQuery: 'sad songs',
  },
  {
    id: 'default_romantic_songs',
    title: 'Romantic Songs',
    description: 'Love songs, warm acoustics, and slow romantic favourites.',
    seedQuery: 'romantic songs',
  },
  {
    id: 'default_english_songs',
    title: 'English Songs',
    description: 'Popular English tracks across pop, indie, and R&B.',
    seedQuery: 'english songs',
  },
];

const SEED_SENTINEL_PREFIX = 'justice_default_playlists_seeded_v1:';

export function hasDefaultPlaylistsSeeded(uid: string | null): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(`${SEED_SENTINEL_PREFIX}${uid ?? 'guest'}`) === '1';
  } catch {
    return false;
  }
}

export function markDefaultPlaylistsSeeded(uid: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${SEED_SENTINEL_PREFIX}${uid ?? 'guest'}`, '1');
  } catch {
    // Ignore storage errors
  }
}

export function buildMissingDefaultPlaylists(
  existingPlaylists: Playlist[],
  ownerId: string
): Array<{ playlist: Playlist; seedQuery: string }> {
  const existingIds = new Set(existingPlaylists.map((p) => p.id));
  const existingTitles = new Set(existingPlaylists.map((p) => p.title.trim().toLowerCase()));
  const now = new Date().toISOString();

  const missing: Array<{ playlist: Playlist; seedQuery: string }> = [];
  for (const spec of DEFAULT_PLAYLIST_SPECS) {
    if (existingIds.has(spec.id) || existingTitles.has(spec.title.toLowerCase())) {
      continue;
    }
    missing.push({
      playlist: {
        id: spec.id,
        title: spec.title,
        description: spec.description,
        ownerId,
        isPublic: false,
        createdAt: now,
        updatedAt: now,
        trackIds: [],
        source: 'user',
      },
      seedQuery: spec.seedQuery,
    });
  }
  return missing;
}

export function normalizeSongText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\((official|music|lyric|lyrics|audio|video|hd|4k|visualizer)[^)]*\)/gi, ' ')
    .replace(/\[(official|music|lyric|lyrics|audio|video|hd|4k|visualizer)[^\]]*\]/gi, ' ')
    .replace(/\b(feat|ft)\.?\s+/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolvePlaylistTrack(id: string, trackCache: Record<string, Track>): Track | null {
  if (trackCache[id]) return trackCache[id];
  if (id.startsWith('youtube_')) {
    const yt = getCachedYouTubeTrack(id.slice('youtube_'.length));
    if (yt) return yt;
  }
  return null;
}

export interface PlaylistLike {
  id: string;
  title: string;
  trackIds: string[];
}

export interface PlaylistMatchResult<P extends PlaylistLike = PlaylistLike> {
  playlist: P;
  track: Track;
  queue: Track[];
}

function scoreTrackMatch(queryOrTrack: string | Track, candidate: Track): number {
  if (typeof queryOrTrack !== 'string') {
    if (candidate.id === queryOrTrack.id) return 100;
    if (
      queryOrTrack.providerId &&
      queryOrTrack.providerTrackId &&
      candidate.providerId === queryOrTrack.providerId &&
      candidate.providerTrackId === queryOrTrack.providerTrackId
    ) {
      return 98;
    }
    const qTitle = normalizeSongText(queryOrTrack.title);
    const qArtist = normalizeSongText(queryOrTrack.artist);
    const cTitle = normalizeSongText(candidate.title);
    const cArtist = normalizeSongText(candidate.artist);
    if (qTitle && cTitle === qTitle && (!qArtist || cArtist === qArtist || cArtist.includes(qArtist) || qArtist.includes(cArtist))) {
      return 95;
    }
    if (qTitle && cTitle === qTitle) return 80;
    return 0;
  }

  const rawTrimmed = queryOrTrack.trim();
  if (!rawTrimmed) return 0;
  if (candidate.id.toLowerCase() === rawTrimmed.toLowerCase()) return 100;

  const qNorm = normalizeSongText(rawTrimmed);
  if (!qNorm || qNorm.length < 2) return 0;

  const cTitle = normalizeSongText(candidate.title);
  const cArtist = normalizeSongText(candidate.artist);
  const combined = `${cTitle} ${cArtist}`.trim();

  if (cTitle === qNorm || combined === qNorm) return 96;

  // Handle "Title by Artist" or "Artist - Title"
  const bySplit = qNorm.split(/\s+by\s+/);
  if (bySplit.length === 2) {
    const [partTitle, partArtist] = bySplit;
    if (
      partTitle &&
      cTitle.includes(partTitle) &&
      (!partArtist || cArtist.includes(partArtist) || combined.includes(partArtist))
    ) {
      return 92;
    }
  }

  const qTokens = qNorm.split(' ').filter((w) => w.length >= 2);
  if (qTokens.length === 0) return 0;

  if (qNorm.length >= 4 && cTitle.includes(qNorm) && cTitle.length <= qNorm.length * 2.2) {
    return 86;
  }

  const titleHits = qTokens.filter((tok) => cTitle.includes(tok)).length;
  const combinedHits = qTokens.filter((tok) => combined.includes(tok)).length;

  if (combinedHits === qTokens.length && titleHits >= Math.max(1, Math.ceil(qTokens.length * 0.6))) {
    return 84;
  }

  return 0;
}

/**
 * Checks the user's playlists for a matching song before falling back to search/API.
 * Breaks multi-playlist ties by highest play count, then first matching playlist.
 */
export function findSongInUserPlaylists<P extends PlaylistLike>(
  queryOrTrack: string | Track,
  playlists: P[],
  trackCache: Record<string, Track>,
  recentEvents: ListeningEvent[] = [],
  preferredPlaylistId?: string
): PlaylistMatchResult<P> | null {
  if (playlists.length === 0) return null;

  const playCounts = new Map<string, number>();
  for (const evt of recentEvents) {
    if (
      evt.eventType === 'track_started' ||
      evt.eventType === 'track_completed' ||
      evt.eventType === 'track_replayed'
    ) {
      playCounts.set(evt.trackId, (playCounts.get(evt.trackId) ?? 0) + 1);
    }
  }

  let best: {
    playlist: P;
    matchedIndex: number;
    tracks: Track[];
    matchQuality: number;
    playScore: number;
    playlistOrder: number;
  } | null = null;

  for (let pIdx = 0; pIdx < playlists.length; pIdx += 1) {
    const pl = playlists[pIdx];
    if (preferredPlaylistId && pl.id !== preferredPlaylistId) continue;
    if (pl.trackIds.length === 0) continue;

    const resolvedTracks: Track[] = [];
    for (const id of pl.trackIds) {
      const t = resolvePlaylistTrack(id, trackCache);
      if (t) resolvedTracks.push(t);
    }
    if (resolvedTracks.length === 0) continue;

    const playlistPlayTotal = pl.trackIds.reduce((sum, id) => sum + (playCounts.get(id) ?? 0), 0);

    for (let tIdx = 0; tIdx < resolvedTracks.length; tIdx += 1) {
      const candidate = resolvedTracks[tIdx];
      const matchQuality = scoreTrackMatch(queryOrTrack, candidate);
      if (matchQuality <= 0) continue;

      const trackPlays = playCounts.get(candidate.id) ?? 0;
      const playScore = trackPlays * 10 + playlistPlayTotal;

      const isBetter =
        !best ||
        matchQuality > best.matchQuality + 4 ||
        (Math.abs(matchQuality - best.matchQuality) <= 4 &&
          (playScore > best.playScore ||
            (playScore === best.playScore && pIdx < best.playlistOrder)));

      if (isBetter) {
        best = {
          playlist: pl,
          matchedIndex: tIdx,
          tracks: resolvedTracks,
          matchQuality,
          playScore,
          playlistOrder: pIdx,
        };
      }
    }
  }

  if (!best) return null;

  // Put matched track active first and queue the remaining songs from that playlist
  const { tracks, matchedIndex, playlist } = best;
  const matchedTrack = tracks[matchedIndex];
  const orderedQueue = [
    matchedTrack,
    ...tracks.slice(matchedIndex + 1),
    ...tracks.slice(0, matchedIndex),
  ];

  return {
    playlist,
    track: matchedTrack,
    queue: orderedQueue,
  };
}
