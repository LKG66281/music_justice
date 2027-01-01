import type { ChatGroupSummary } from '../context/ChatContext';
import type { AppScreen, CatalogPlaylistSourceBadge } from '../context/PlayerContext';
import type { RoomTarget, SocialViewTab } from '../context/RoomsContext';
import type {
  AssistantAction,
  AssistantActionResult,
  AssistantAppContext,
} from '../types/assistant';
import type { Track } from '../types/music';
import type { ListeningEvent } from '../types/recommendations';
import type { ActiveRoomSession, GroupListeningRoom, LiveRoom } from '../types/social';
import { fetchTrackById, pickBestTrackWithAI, searchCatalogue } from './api';
import { importYouTubeCatalogPlaylist, resolveCatalogPlaylist } from './catalogPlaylistsApi';
import { findSongInUserPlaylists } from './defaultPlaylists';
import { dispatchRobotCommand } from './robotEvents';
import { scoreTrackByMoodWeights, type TasteProfileData } from './tasteProfile';

export interface AssistantPlaylistRef {
  id: string;
  title: string;
  trackIds: string[];
}

export interface AssistantExecutorDeps {
  currentTrack: Track | null;
  queue: Track[];
  likedIds: string[];
  recentEvents?: ListeningEvent[];
  tasteProfile?: TasteProfileData;
  tasteWeights?: Record<string, number>;
  trackCache: Record<string, Track>;
  isPlaying: boolean;
  volume: number;
  activeScreen: AppScreen;
  setActiveScreen: (screen: AppScreen) => void;
  setSearchSeedQuery: (q: string) => void;
  setFocusedPlaylistId?: (id: string | null) => void;
  setActiveCatalogPlaylistSource?: (source: CatalogPlaylistSourceBadge | null) => void;
  playTrack: (
    track: Track,
    newQueue?: Track[],
    options?: {
      startAtSec?: number;
      fromRoom?: boolean;
      playlistId?: string;
      playlistTitle?: string;
      preserveQueue?: boolean;
    }
  ) => void;
  addToQueue: (track: Track) => void;
  clearQueue: () => void;
  togglePlayPause: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  toggleShuffle: () => void;
  toggleMute: () => void;
  setVolume: (vol: number) => void;
  toggleLike: (track: Track) => void;
  createPlaylist: (title: string, description: string, source?: 'user' | 'ai_draft' | 'shared') => { id: string; title: string };
  renamePlaylist?: (playlistId: string, newTitle: string, newDescription?: string) => void;
  deletePlaylist?: (playlistId: string) => void;
  playlists: AssistantPlaylistRef[];
  localFiles?: Track[];
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  removeTrackFromPlaylist?: (playlistId: string, trackId: string) => void;
  reorderPlaylistTracks?: (playlistId: string, nextTrackIds: string[]) => void;
  mergePlaylists?: (sourceIds: string[], targetTitle: string, deleteSources?: boolean) => { id: string; title: string } | null;
  rememberTrack?: (track: Track) => void;
  onRequestPlaylistChoice?: (candidates: AssistantPlaylistRef[], promptText: string) => void;
  onRequestDeleteMergedSources?: (sources: AssistantPlaylistRef[], mergedTitle: string, promptText: string) => void;
  onProgress?: (statusText: string) => void;
  onDanceRobot?: () => void;
  onBeforeStartPlayback?: () => Promise<void> | void;
  groups: ChatGroupSummary[];
  activeGroupId: string | null;
  setActiveGroupId: (id: string | null) => void;
  createGroup?: (
    name: string,
    description: string,
    usernames: string[]
  ) => Promise<{ groupId: string; addedHandles: string[]; missingHandles: string[] }>;
  addMemberByUsername?: (groupId: string, rawUsername: string) => Promise<{ username: string }>;
  sendGroupMessage: (groupId: string, text: string, track?: Track | null) => Promise<void>;
  activeGroupRooms?: GroupListeningRoom[];
  liveRooms?: LiveRoom[];
  activeRoomSession?: ActiveRoomSession | null;
  activeGroupRoomDoc?: GroupListeningRoom | null;
  activeLiveRoomDoc?: LiveRoom | null;
  joinGroupRoom?: (
    groupId: string,
    slot: 1 | 2,
    opts?: { beforePlay?: () => Promise<void> | void }
  ) => Promise<void>;
  createLiveRoom?: (
    input: { title: string; description?: string; initialTrack?: Track | null },
    opts?: { beforePlay?: () => Promise<void> | void }
  ) => Promise<string>;
  joinLiveRoom?: (
    roomId: string,
    opts?: { beforePlay?: () => Promise<void> | void }
  ) => Promise<void>;
  leaveRoom?: () => void;
  playTrackInRoom?: (target: RoomTarget, track: Track) => Promise<void>;
  enqueueTrackInRoom?: (
    target: RoomTarget,
    track: Track,
    opts?: { autoPlayIfIdle?: boolean }
  ) => Promise<{ startedPlaying: boolean }>;
  startRoomQueue?: (target: RoomTarget) => Promise<void>;
  skipRoomNext?: (target: RoomTarget) => Promise<void>;
  clearRoomQueue?: (target: RoomTarget) => Promise<void>;
  sendLiveRoomMessage?: (roomId: string, text: string, track?: Track | null) => Promise<void>;
  requestSocialTab?: (tab: SocialViewTab) => void;
  tasteSummary?: string;
  isSignedIn: boolean;
  currentUserId?: string | null;
}

export function buildAssistantAppContext(deps: AssistantExecutorDeps): AssistantAppContext {
  const likedTitles = deps.likedIds
    .map((id) => deps.trackCache[id])
    .filter((t): t is Track => Boolean(t))
    .slice(0, 35)
    .map((t) => `${t.title} — ${t.artist}`);

  const activeGroup = deps.groups.find((g) => g.id === deps.activeGroupId) ?? null;

  let activeRoomSummary: AssistantAppContext['activeRoomSummary'] = null;
  if (deps.activeRoomSession?.kind === 'group' && deps.activeGroupRoomDoc) {
    const grp = deps.groups.find((g) => g.id === deps.activeGroupRoomDoc?.groupId);
    activeRoomSummary = {
      kind: 'group',
      title: deps.activeGroupRoomDoc.name,
      groupName: grp?.name,
      slot: deps.activeGroupRoomDoc.slot,
      currentTitle: deps.activeGroupRoomDoc.currentTrack?.title ?? null,
      isPlaying: deps.activeGroupRoomDoc.isPlaying,
      queueTitles: deps.activeGroupRoomDoc.queue.slice(0, 10).map((t) => t.title),
    };
  } else if (deps.activeRoomSession?.kind === 'live' && deps.activeLiveRoomDoc) {
    activeRoomSummary = {
      kind: 'live',
      title: deps.activeLiveRoomDoc.title,
      currentTitle: deps.activeLiveRoomDoc.currentTrack?.title ?? null,
      isPlaying: deps.activeLiveRoomDoc.isPlaying,
      queueTitles: deps.activeLiveRoomDoc.queue.slice(0, 10).map((t) => t.title),
    };
  }

  return {
    isPlaying: deps.isPlaying,
    currentTitle: deps.currentTrack?.title ?? null,
    currentArtist: deps.currentTrack?.artist ?? null,
    isDemoSynth: Boolean(deps.currentTrack?.isDemoSynth),
    volumePercent: Math.round(deps.volume * 100),
    queueCount: deps.queue.length,
    queueTitles: deps.queue.slice(0, 15).map((t) => t.title),
    likedCount: deps.likedIds.length,
    likedTitles,
    localFileCount: deps.localFiles?.length ?? 0,
    playlistNames: deps.playlists.slice(0, 20).map((p) => p.title),
    playlistsSummary: deps.playlists.slice(0, 10).map((p) => ({
      title: p.title,
      trackCount: p.trackIds.length,
      tracks: p.trackIds.slice(0, 15).map((tid, idx) => {
        const meta = deps.trackCache[tid];
        return meta ? `${idx + 1}. ${meta.title} — ${meta.artist}` : `${idx + 1}. (${tid})`;
      }),
    })),
    chatGroupNames: deps.groups.map((g) => g.name),
    activeGroupName: activeGroup?.name ?? null,
    activeGroupRooms: (deps.activeGroupRooms ?? []).map((r) => ({
      slot: r.slot,
      name: r.name,
      currentTitle: r.currentTrack?.title ?? null,
      queueCount: r.queue.length,
    })),
    liveRoomNames: (deps.liveRooms ?? []).slice(0, 15).map((r) => r.title),
    activeRoomSummary,
    activeScreen: deps.activeScreen,
  };
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function findLikedMatch(deps: AssistantExecutorDeps, rawQuery: string): Track | null {
  const q = normalizeText(rawQuery);
  if (!q) return null;

  const likedTracks = deps.likedIds
    .map((id) => deps.trackCache[id])
    .filter((t): t is Track => Boolean(t));

  // Exact or substring title/artist match first
  const direct = likedTracks.find((t) => {
    const title = normalizeText(t.title);
    const combined = normalizeText(`${t.title} ${t.artist}`);
    return title.includes(q) || q.includes(title) || combined.includes(q);
  });
  if (direct) return direct;

  // Token overlap fallback
  const tokens = q.split(' ').filter((w) => w.length >= 2);
  if (tokens.length === 0) return null;
  let best: { track: Track; score: number } | null = null;
  for (const track of likedTracks) {
    const hay = normalizeText(`${track.title} ${track.artist}`);
    const hits = tokens.filter((tok) => hay.includes(tok)).length;
    if (hits > 0 && (!best || hits > best.score)) {
      best = { track, score: hits };
    }
  }
  return best && best.score >= Math.ceil(tokens.length * 0.6) ? best.track : null;
}

function findTargetGroup(deps: AssistantExecutorDeps, groupName?: string): ChatGroupSummary | null {
  if (deps.groups.length === 0) return null;
  if (groupName && groupName.trim()) {
    const target = normalizeText(groupName);
    const match = deps.groups.find((g) => {
      const name = normalizeText(g.name);
      return name === target || name.includes(target) || target.includes(name);
    });
    if (match) return match;
  }
  if (deps.activeGroupId) {
    const active = deps.groups.find((g) => g.id === deps.activeGroupId);
    if (active) return active;
  }
  return deps.groups[0] ?? null;
}

function rankTopCandidates(
  tracks: Track[],
  rawQuery: string,
  rawRequest: string,
  maxCount = 5,
  tasteProfile?: TasteProfileData
): Track[] {
  const q = normalizeText(rawQuery);
  const req = normalizeText(rawRequest);
  const qTokens = q.split(' ').filter((w) => w.length >= 2);
  const wantsRadio = /\b(radio|live station|fm)\b/.test(req);
  const wantsRemix = /\b(remix|slowed|super slowed|reverb|lofi|lo fi|cover|mashup|sped up|fast|nightcore|karaoke|instrumental|8d)\b/.test(req);
  const wantsSuperSlowed = /\b(super slowed|ultra slowed)\b/.test(req);
  const wantsFast = /\b(sped up|fast version|nightcore|fast)\b/.test(req);

  const scored = tracks.map((track, originalIdx) => {
    const titleNorm = normalizeText(track.title);
    const artistNorm = normalizeText(track.artist);
    const tagsNorm = Array.isArray(track.tags) ? track.tags.map(normalizeText).join(' ') : '';
    const versionNorm = normalizeText(track.version ?? '');
    const combined = `${titleNorm} ${artistNorm} ${tagsNorm} ${versionNorm}`.trim();
    const isTrackRemix = Boolean(track.isRemix) || /\bremix\b/.test(combined);
    let score = 0;

    if (q && titleNorm === q) score += 120;
    else if (q && titleNorm.startsWith(q)) score += 78;
    else if (q && titleNorm.includes(q)) score += 62;
    else if (q && tagsNorm && tagsNorm.includes(q)) score += 55;
    else if (q && combined.includes(q)) score += 36;

    if (qTokens.length > 0) {
      const titleHits = qTokens.filter((tok) => titleNorm.includes(tok)).length;
      const anyHits = qTokens.filter((tok) => combined.includes(tok)).length;
      score += (titleHits / qTokens.length) * 38;
      score += (anyHits / qTokens.length) * 18;
      // Reward concise titles closely matching the requested song (avoids unrelated lyric-line replies)
      if (titleHits === qTokens.length) {
        const extraWords = Math.max(0, titleNorm.split(' ').length - qTokens.length);
        score -= Math.min(20, extraWords * 2);
      }
    }

    if (track.isLive && !wantsRadio) score -= 45;
    if (wantsSuperSlowed && (versionNorm === 'super slowed' || /\bsuper slowed\b/.test(combined))) {
      score += 36;
    } else if (wantsFast && (versionNorm === 'fast' || /\b(sped up|fast|nightcore)\b/.test(combined))) {
      score += 34;
    } else if (/\bremix\b/.test(req) && isTrackRemix) {
      score += 32;
    }

    if (!wantsRemix && (isTrackRemix || /\b(slowed|reverb|mashup|karaoke|parody|8d|sped up)\b/.test(combined))) {
      score -= 18;
    }
    if (!wantsRemix && /\b(cover|reply|female version|lofi)\b/.test(titleNorm)) {
      score -= 8;
    }
    // Slight preference for full-length playable tracks over unknown duration
    if (track.availability === 'full' || track.availability === 'embed_only') score += 6;
    if (track.providerId === 'youtube' && /\bofficial\b/.test(titleNorm)) score += 10;

    if (tasteProfile && tasteProfile.totalSignals > 0) {
      score += scoreTrackByMoodWeights(track, tasteProfile) * 14;
    }

    // Gentle tie-breaker preserving original order
    score -= originalIdx * 0.15;

    return { track, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Deduplicate nearly identical titles from same artist while keeping top candidates
  const picked: Track[] = [];
  const seen = new Set<string>();
  for (const item of scored) {
    const key = `${normalizeText(item.track.title)}|${normalizeText(item.track.artist)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item.track);
    if (picked.length >= maxCount) break;
  }
  return picked.length > 0 ? picked : tracks.slice(0, maxCount);
}

async function selectSmartTrack(
  tracks: Track[],
  query: string,
  userRequest: string,
  tasteSummary?: string,
  tasteWeights?: Record<string, number>,
  tasteProfile?: TasteProfileData,
  allowClarification = false
): Promise<{
  track: Track;
  reason: string;
  needsClarification?: boolean;
  clarificationQuestion?: string;
  options?: Array<{ index: number; label: string }>;
}> {
  const topFive = rankTopCandidates(tracks, query, userRequest, 5, tasteProfile);
  if (topFive.length <= 1) {
    return { track: topFive[0], reason: '', needsClarification: false };
  }

  try {
    const result = await pickBestTrackWithAI({
      userRequest: userRequest || query,
      query,
      tasteSummary,
      tasteWeights,
      allowClarification,
      candidates: topFive.map((t, index) => ({
        index,
        title: t.title,
        artist: t.artist,
        album: t.album,
        genre: t.genre,
        providerId: t.providerId,
        durationSec: t.durationSec,
        isLive: t.isLive,
        ...(typeof t.isRemix === 'boolean' ? { isRemix: t.isRemix } : {}),
        ...(t.version ? { version: t.version } : {}),
        ...(Array.isArray(t.tags) && t.tags.length > 0 ? { tags: t.tags } : {}),
        ...(t.description ? { description: t.description.slice(0, 180) } : {}),
      })),
    });
    const safeIdx =
      typeof result.chosenIndex === 'number' && result.chosenIndex >= 0 && result.chosenIndex < topFive.length
        ? result.chosenIndex
        : 0;
    return {
      track: topFive[safeIdx],
      reason: result.reason || '',
      needsClarification: Boolean(allowClarification && result.needsClarification),
      clarificationQuestion: result.clarificationQuestion,
      options: result.options,
    };
  } catch {
    return { track: topFive[0], reason: '', needsClarification: false };
  }
}

async function resolveAndAddSongsToPlaylist(
  playlistId: string,
  songs: string[],
  deps: AssistantExecutorDeps,
  originalUserRequest?: string
): Promise<{ added: string[]; missed: string[]; addedTracks: Track[] }> {
  const uniqueSongs = Array.from(
    new Set(
      songs
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
  ).slice(0, 12);

  const added: string[] = [];
  const missed: string[] = [];
  const addedTracks: Track[] = [];

  const MAX_BULK_YT_FALLBACKS = 3;
  let ytFallbacksUsed = 0;

  for (const songQuery of uniqueSongs) {
    try {
      deps.onProgress?.(`Searching for "${songQuery}"…`);
      const allowYoutubeFallback = ytFallbacksUsed < MAX_BULK_YT_FALLBACKS;
      const { status, data } = await searchCatalogue<Track>(songQuery, 'tracks', 16, {
        provider: 'all',
        reason: 'ai_playlist_fill',
        allowYoutubeFallback,
      });
      if (allowYoutubeFallback && data.sourceCounts && 'youtube' in data.sourceCounts) {
        ytFallbacksUsed += 1;
      }
      const tracks = status < 400 ? data.items ?? [] : [];
      if (tracks.length === 0) {
        missed.push(songQuery);
        continue;
      }
      const { track: chosen } = await selectSmartTrack(
        tracks,
        songQuery,
        originalUserRequest ? `${songQuery} (from request: ${originalUserRequest})` : songQuery,
        deps.tasteSummary,
        deps.tasteWeights,
        deps.tasteProfile
      );
      deps.addTrackToPlaylist(playlistId, chosen);
      addedTracks.push(chosen);
      added.push(`${chosen.title} (${chosen.artist})`);
    } catch {
      missed.push(songQuery);
    }
  }

  return { added, missed, addedTracks };
}

function findTargetPlaylist(
  deps: AssistantExecutorDeps,
  playlistName: string | undefined,
  lastCreatedPlaylist: { id: string; title: string } | null
): { id: string; title: string } | null {
  const target = normalizeText(playlistName ?? '');
  if (target) {
    if (lastCreatedPlaylist) {
      const createdNorm = normalizeText(lastCreatedPlaylist.title);
      if (createdNorm === target || createdNorm.includes(target) || target.includes(createdNorm)) {
        return lastCreatedPlaylist;
      }
    }
    const exactOrSub = deps.playlists.find((p) => {
      const norm = normalizeText(p.title);
      return norm === target || norm.includes(target) || target.includes(norm);
    });
    if (exactOrSub) return { id: exactOrSub.id, title: exactOrSub.title };
  }
  if (lastCreatedPlaylist) return lastCreatedPlaylist;
  const first = deps.playlists[0];
  return first ? { id: first.id, title: first.title } : null;
}

function findMatchingPlaylists(playlists: AssistantPlaylistRef[], rawName: string): AssistantPlaylistRef[] {
  const target = normalizeText(rawName);
  if (!target) return [];

  const exact = playlists.filter((p) => normalizeText(p.title) === target);
  if (exact.length > 0) return exact;

  const substring = playlists.filter((p) => {
    const norm = normalizeText(p.title);
    return norm.includes(target) || target.includes(norm);
  });
  if (substring.length > 0) return substring;

  const tokens = target.split(' ').filter((t) => t.length >= 2);
  if (tokens.length === 0) return [];
  const scored = playlists
    .map((p) => {
      const norm = normalizeText(p.title);
      const hits = tokens.filter((tok) => norm.includes(tok)).length;
      return { p, hits, ratio: hits / tokens.length };
    })
    .filter((item) => item.hits > 0 && item.ratio >= 0.5)
    .sort((a, b) => b.ratio - a.ratio || b.hits - a.hits);

  if (scored.length === 0) return [];
  const bestRatio = scored[0].ratio;
  return scored.filter((s) => s.ratio === bestRatio).map((s) => s.p);
}

/**
 * Matches a spoken or typed playlist selection ("first", "2", "Her Touching Song", "pehla", "random", etc.).
 */
export function matchPlaylistChoiceFromReply(
  reply: string,
  candidates: AssistantPlaylistRef[]
): AssistantPlaylistRef | null {
  if (candidates.length === 0) return null;
  const norm = normalizeText(reply);
  if (!norm) return null;

  // Explicit random / any (English + Hinglish)
  if (/\b(random|any|anyone|anything|whatever|koi bhi|jo bhi|kuch bhi|you choose|you pick|apne hisab)\b/.test(norm)) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  // Ordinal / number picks (English + Hinglish)
  const ordinalRules: Array<{ pattern: RegExp; index: number }> = [
    { pattern: /\b(1|one|first|1st|pehla|pehle|ek)\b/, index: 0 },
    { pattern: /\b(2|two|second|2nd|doosra|dusra|do)\b/, index: 1 },
    { pattern: /\b(3|three|third|3rd|teesra|tisra|teen)\b/, index: 2 },
    { pattern: /\b(4|four|fourth|4th|chautha|char)\b/, index: 3 },
    { pattern: /\b(5|five|fifth|5th|panchwa|paanch)\b/, index: 4 },
    { pattern: /\b(last|aakhiri|akhiri)\b/, index: candidates.length - 1 },
  ];

  // Try title match FIRST so a playlist named "One Love" isn't hijacked by "one"
  const byName = findMatchingPlaylists(candidates, norm);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return byName[0];

  for (const rule of ordinalRules) {
    if (rule.pattern.test(norm) && rule.index >= 0 && rule.index < candidates.length) {
      return candidates[rule.index];
    }
  }

  return null;
}

export async function playSavedPlaylist(
  playlist: AssistantPlaylistRef,
  deps: AssistantExecutorDeps
): Promise<{ played: boolean; trackCount: number; message: string }> {
  if (playlist.trackIds.length === 0) {
    deps.setActiveScreen('library');
    return {
      played: false,
      trackCount: 0,
      message: `Playlist "${playlist.title}" is empty. Ask me to add songs to it first!`,
    };
  }

  const resolvedMap = new Map<string, Track>();
  const missingIds: string[] = [];

  const localFileMap = new Map<string, Track>((deps.localFiles ?? []).map((t) => [t.id, t]));

  for (const id of playlist.trackIds) {
    const cached = localFileMap.get(id) ?? deps.trackCache[id];
    if (cached) {
      resolvedMap.set(id, cached);
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length > 0) {
    const toFetch = missingIds
      .map((fullId) => {
        const match = fullId.match(/^(youtube|yt|audius|jamendo|archive|radio|itunes)_(.+)$/);
        if (!match) return null;
        return {
          fullId,
          providerId: match[1] === 'yt' ? 'youtube' : match[1],
          providerTrackId: match[2],
        };
      })
      .filter((x): x is { fullId: string; providerId: string; providerTrackId: string } => Boolean(x))
      .slice(0, 12);

    if (toFetch.length > 0) {
      const settled = await Promise.allSettled(
        toFetch.map((item) => fetchTrackById(item.providerId, item.providerTrackId))
      );
      settled.forEach((res, idx) => {
        if (res.status === 'fulfilled' && res.value) {
          const track = res.value;
          resolvedMap.set(toFetch[idx].fullId, track);
          deps.rememberTrack?.(track);
        }
      });
    }
  }

  const playableTracks = playlist.trackIds
    .map((id) => resolvedMap.get(id))
    .filter((t): t is Track => Boolean(t));

  if (playableTracks.length === 0) {
    deps.setActiveScreen('library');
    return {
      played: false,
      trackCount: 0,
      message: `Could not load playable tracks from "${playlist.title}".`,
    };
  }

  await deps.onBeforeStartPlayback?.();
  deps.playTrack(playableTracks[0], playableTracks, {
    playlistId: playlist.id,
    playlistTitle: playlist.title,
  });
  const sourceLabel =
    playlist.id === '__favourites__'
      ? 'Favourites'
      : playlist.id === '__local__'
      ? 'Local Files'
      : `playlist "${playlist.title}"`;
  return {
    played: true,
    trackCount: playableTracks.length,
    message: `Playing ${sourceLabel} (${playableTracks.length} track${playableTracks.length === 1 ? '' : 's'}) — starting with "${playableTracks[0].title}" by ${playableTracks[0].artist}.`,
  };
}

function resolveTrackIndexInPlaylist(
  trackIds: string[],
  trackCache: Record<string, Track>,
  query?: string,
  position?: number
): number {
  const len = trackIds.length;
  if (len === 0) return -1;

  if (typeof position === 'number' && Number.isFinite(position) && position !== 0) {
    if (position < 0) return Math.max(0, len + position);
    return Math.min(len - 1, Math.max(0, position - 1));
  }

  const raw = (query ?? '').trim();
  if (!raw) return -1;
  const norm = normalizeText(raw);

  // Check word-based position cues ("first", "last", "second", "1", "2")
  if (/^(first|1st|top|1|one|pehla)$/.test(norm)) return 0;
  if (/^(second|2nd|2|two|doosra|dusra)$/.test(norm)) return Math.min(len - 1, 1);
  if (/^(third|3rd|3|three|teesra)$/.test(norm)) return Math.min(len - 1, 2);
  if (/^(last|bottom|end|aakhiri|akhiri)$/.test(norm)) return len - 1;

  const exactIdx = trackIds.findIndex((tid) => {
    const t = trackCache[tid];
    return t && normalizeText(t.title) === norm;
  });
  if (exactIdx !== -1) return exactIdx;

  const subIdx = trackIds.findIndex((tid) => {
    const t = trackCache[tid];
    if (!t) return false;
    const hay = normalizeText(`${t.title} ${t.artist}`);
    return hay.includes(norm) || norm.includes(normalizeText(t.title));
  });
  if (subIdx !== -1) return subIdx;

  const tokens = norm.split(' ').filter((w) => w.length >= 2);
  if (tokens.length === 0) return -1;
  let bestIdx = -1;
  let bestHits = 0;
  trackIds.forEach((tid, idx) => {
    const t = trackCache[tid];
    if (!t) return;
    const hay = normalizeText(`${t.title} ${t.artist}`);
    const hits = tokens.filter((tok) => hay.includes(tok)).length;
    if (hits > bestHits) {
      bestHits = hits;
      bestIdx = idx;
    }
  });
  return bestHits >= Math.ceil(tokens.length * 0.5) ? bestIdx : -1;
}

function getTrackLabel(trackId: string, trackCache: Record<string, Track>): string {
  const t = trackCache[trackId];
  return t ? `"${t.title}"` : 'track';
}

function clampDestIndex(pos: number | undefined, length: number): number {
  if (length <= 0) return 0;
  if (typeof pos !== 'number' || !Number.isFinite(pos)) return 0;
  if (pos === 0) return 0; // Treat accidental 0-based "first" safely as top
  if (pos < 0) return Math.max(0, Math.min(length - 1, length + pos));
  return Math.max(0, Math.min(length - 1, pos - 1));
}

function focusPlaylistInLibrary(deps: AssistantExecutorDeps, playlistId: string) {
  deps.setFocusedPlaylistId?.(playlistId);
  deps.setActiveScreen('library');
}

export async function executeAssistantActions(
  actions: AssistantAction[],
  deps: AssistantExecutorDeps,
  originalUserRequest?: string
): Promise<AssistantActionResult[]> {
  const results: AssistantActionResult[] = [];
  let lastCreatedPlaylist: { id: string; title: string } | null = null;
  let lastCreatedGroup: { id: string; name: string } | null = null;
  let lastJoinedLiveRoomId: string | null = null;
  let lastGroupSlot: 1 | 2 = 1;
  // Track live track-order & metadata edits across chained actions in the same assistant turn
  const liveTrackIdsByPlaylist = new Map<string, string[]>();
  const liveTrackCache: Record<string, Track> = { ...deps.trackCache };
  deps.playlists.forEach((p) => liveTrackIdsByPlaylist.set(p.id, [...p.trackIds]));
  const deletedPlaylistIds = new Set<string>();
  const lastAddedTrackIdsByPlaylist = new Map<string, string[]>();
  let pendingMergeDeleteAsk: {
    sources: AssistantPlaylistRef[];
    mergedTitle: string;
    promptText: string;
  } | null = null;

  const findLiveRoomByName = (roomTitle?: string): LiveRoom | null => {
    const rooms = deps.liveRooms ?? [];
    if (rooms.length === 0) return null;
    if (roomTitle && roomTitle.trim()) {
      const target = normalizeText(roomTitle);
      const exactOrSub = rooms.find((r) => {
        const norm = normalizeText(r.title);
        return norm === target || norm.includes(target) || target.includes(norm);
      });
      if (exactOrSub) return exactOrSub;
      return null;
    }
    if (deps.activeRoomSession?.kind === 'live') {
      const active = rooms.find((r) => r.id === deps.activeRoomSession?.roomId);
      if (active) return active;
    }
    if (lastJoinedLiveRoomId) {
      const created = rooms.find((r) => r.id === lastJoinedLiveRoomId);
      if (created) return created;
    }
    return rooms[0] ?? null;
  };

  const resolveGroupWithFallback = (groupName?: string): { id: string; name: string } | null => {
    if (groupName && groupName.trim()) {
      const target = normalizeText(groupName);
      if (lastCreatedGroup) {
        const createdNorm = normalizeText(lastCreatedGroup.name);
        if (createdNorm === target || createdNorm.includes(target) || target.includes(createdNorm)) {
          return lastCreatedGroup;
        }
      }
      const found = findTargetGroup(deps, groupName);
      if (found) return { id: found.id, name: found.name };
      return null;
    }
    if (lastCreatedGroup) return lastCreatedGroup;
    const found = findTargetGroup(deps);
    return found ? { id: found.id, name: found.name } : null;
  };

  const resolveRoomTarget = (action: AssistantAction): RoomTarget | null => {
    if (action.roomTarget === 'live_room') {
      const room = findLiveRoomByName(action.roomTitle);
      const roomId = room?.id ?? lastJoinedLiveRoomId ?? (deps.activeRoomSession?.kind === 'live' ? deps.activeRoomSession.roomId : null);
      return roomId ? { kind: 'live', roomId } : null;
    }
    if (action.roomTarget === 'group_room') {
      const grp = resolveGroupWithFallback(action.groupName);
      if (!grp) return null;
      const slot = action.roomSlot === 2 ? 2 : action.roomSlot === 1 ? 1 : lastGroupSlot;
      return { kind: 'group', groupId: grp.id, roomId: slot === 2 ? 'room_2' : 'room_1' };
    }
    if (lastJoinedLiveRoomId) {
      return { kind: 'live', roomId: lastJoinedLiveRoomId };
    }
    if (deps.activeRoomSession) {
      return deps.activeRoomSession;
    }
    if (action.roomTitle) {
      const liveMatch = findLiveRoomByName(action.roomTitle);
      if (liveMatch) return { kind: 'live', roomId: liveMatch.id };
    }
    if (action.groupName || action.roomSlot) {
      const grp = resolveGroupWithFallback(action.groupName);
      if (grp) {
        const slot = action.roomSlot === 2 ? 2 : 1;
        return { kind: 'group', groupId: grp.id, roomId: slot === 2 ? 'room_2' : 'room_1' };
      }
    }
    const activeGrp = resolveGroupWithFallback();
    if (activeGrp) {
      return { kind: 'group', groupId: activeGrp.id, roomId: lastGroupSlot === 2 ? 'room_2' : 'room_1' };
    }
    return null;
  };

  const getActivePlaylists = (): AssistantPlaylistRef[] =>
    deps.playlists
      .filter((p) => !deletedPlaylistIds.has(p.id))
      .map((p) => ({
        ...p,
        trackIds: liveTrackIdsByPlaylist.get(p.id) ?? [...p.trackIds],
      }));

  const resolveSongQueryToTrack = async (songQuery: string): Promise<Track | null> => {
    const clean = songQuery.trim();
    if (!clean) return null;
    const localPlaylistMatch = findSongInUserPlaylists(
      clean,
      getActivePlaylists(),
      liveTrackCache,
      deps.recentEvents ?? []
    );
    if (localPlaylistMatch) {
      console.info(
        `[AI LOCAL PLAYLIST HIT] action=resolve_song q="${clean}" playlist="${localPlaylistMatch.playlist.title}" track="${localPlaylistMatch.track.title}" (skipped server search)`
      );
      return localPlaylistMatch.track;
    }
    const { status, data } = await searchCatalogue<Track>(clean, 'tracks', 16, {
      provider: 'all',
      reason: 'ai_resolve_song',
    });
    const tracks = status < 400 ? data.items ?? [] : [];
    if (tracks.length === 0) return null;
    const { track } = await selectSmartTrack(
      tracks,
      clean,
      originalUserRequest || clean,
      deps.tasteSummary,
      deps.tasteWeights,
      deps.tasteProfile
    );
    return track;
  };

  const resolveSingleTargetPlaylist = (rawName?: string): AssistantPlaylistRef | null => {
    const active = getActivePlaylists();
    if (rawName && rawName.trim()) {
      if (lastCreatedPlaylist && !deletedPlaylistIds.has(lastCreatedPlaylist.id)) {
        const targetNorm = normalizeText(rawName);
        const createdNorm = normalizeText(lastCreatedPlaylist.title);
        if (createdNorm === targetNorm || createdNorm.includes(targetNorm) || targetNorm.includes(createdNorm)) {
          return {
            id: lastCreatedPlaylist.id,
            title: lastCreatedPlaylist.title,
            trackIds: liveTrackIdsByPlaylist.get(lastCreatedPlaylist.id) ?? [],
          };
        }
      }
      const matched = findMatchingPlaylists(active, rawName);
      if (matched.length > 0) return matched[0];
      return null;
    }
    if (lastCreatedPlaylist && !deletedPlaylistIds.has(lastCreatedPlaylist.id)) {
      return {
        id: lastCreatedPlaylist.id,
        title: lastCreatedPlaylist.title,
        trackIds: liveTrackIdsByPlaylist.get(lastCreatedPlaylist.id) ?? [],
      };
    }
    return active[0] ?? null;
  };

  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const id = `act_${Date.now()}_${i}`;

    try {
      switch (action.type) {
        case 'search_and_play': {
          const query = (action.query ?? '').trim();
          if (!query) {
            results.push({ id, type: action.type, status: 'error', summary: 'No song query provided.' });
            break;
          }

          // Check saved playlists before running an external search
          const playlistMatch = findSongInUserPlaylists(
            query,
            getActivePlaylists(),
            liveTrackCache,
            deps.recentEvents ?? []
          );
          if (playlistMatch) {
            console.info(
              `[AI LOCAL PLAYLIST HIT] action=search_and_play q="${query}" playlist="${playlistMatch.playlist.title}" track="${playlistMatch.track.title}" (skipped server search)`
            );
            await deps.onBeforeStartPlayback?.();
            deps.playTrack(playlistMatch.track, playlistMatch.queue, {
              playlistId: playlistMatch.playlist.id,
              playlistTitle: playlistMatch.playlist.title,
            });
            results.push({
              id,
              type: action.type,
              status: 'success',
              summary: `Playing "${playlistMatch.track.title}" from your "${playlistMatch.playlist.title}" playlist`,
            });
            break;
          }

          const provider = action.provider ?? 'all';
          const { status, data } = await searchCatalogue<Track>(query, 'tracks', 18, {
            provider,
            reason: 'ai_search_and_play',
          });
          if (status >= 400) {
            throw new Error(data.error || `Search failed (${status}).`);
          }
          const tracks = data.items ?? [];
          if (tracks.length === 0) {
            deps.setSearchSeedQuery(query);
            deps.setActiveScreen('search');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `No playable song found for "${query}". Opened Search.`,
            });
            break;
          }
          const selection = await selectSmartTrack(
            tracks,
            query,
            originalUserRequest || query,
            deps.tasteSummary,
            deps.tasteWeights,
            deps.tasteProfile,
            true
          );
          if (selection.needsClarification && selection.options && selection.options.length >= 2) {
            deps.setSearchSeedQuery(query);
            deps.setActiveScreen('search');
            const optionsText = selection.options.map((o, idx) => `${idx + 1}) ${o.label}`).join(' · ');
            const promptLine =
              selection.clarificationQuestion?.trim() ||
              `Found multiple distinct matches for "${query}". Which one should I play?`;
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `${promptLine} ${optionsText}`,
            });
            break;
          }
          const { track: chosen, reason } = selection;
          let autoQueuedTracks: Track[] = [chosen];
          let autoQueueSummary = '';
          let autoQueuePlaylistId: string | undefined;
          let autoQueuePlaylistTitle: string | undefined;
          let autoQueueSource: CatalogPlaylistSourceBadge | null = null;

          if (chosen.providerId === 'youtube' && chosen.providerTrackId) {
            const resolved = await resolveCatalogPlaylist({
              query: originalUserRequest || query,
              seedVideoId: chosen.providerTrackId,
            });
            if (resolved?.winner && resolved.orderedTracks.length >= 2) {
              autoQueuedTracks = resolved.orderedTracks;
              autoQueuePlaylistId = resolved.winner.id;
              autoQueuePlaylistTitle = resolved.winner.name;
              autoQueueSource = {
                id: resolved.winner.id,
                name: resolved.winner.name,
                reason: resolved.matchReason,
                origin: 'seed_auto_queue',
              };
              autoQueueSummary = ` · Auto-queued "${resolved.winner.name}" (${resolved.orderedTracks.length} tracks)`;
            }
          }

          await deps.onBeforeStartPlayback?.();
          deps.setActiveCatalogPlaylistSource?.(autoQueueSource);
          deps.playTrack(autoQueuedTracks[0], autoQueuedTracks, {
            ...(autoQueuePlaylistId
              ? { playlistId: autoQueuePlaylistId, playlistTitle: autoQueuePlaylistTitle }
              : {}),
            preserveQueue: Boolean(autoQueuePlaylistId),
          });
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: reason
              ? `Now playing "${chosen.title}" by ${chosen.artist} (${reason})${autoQueueSummary}`
              : `Now playing "${chosen.title}" by ${chosen.artist}${autoQueueSummary}`,
          });
          break;
        }

        case 'search_only': {
          const query = (action.query ?? '').trim();
          if (!query) {
            results.push({ id, type: action.type, status: 'error', summary: 'No search query provided.' });
            break;
          }
          deps.setSearchSeedQuery(query);
          deps.setActiveScreen('search');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Opened Search for "${query}"`,
          });
          break;
        }

        case 'add_to_queue': {
          const query = (action.query ?? '').trim();
          if (!query) {
            results.push({ id, type: action.type, status: 'error', summary: 'No song query provided.' });
            break;
          }
          const localQueued = findSongInUserPlaylists(
            query,
            getActivePlaylists(),
            liveTrackCache,
            deps.recentEvents ?? []
          );
          if (localQueued) {
            console.info(
              `[AI LOCAL PLAYLIST HIT] action=add_to_queue q="${query}" playlist="${localQueued.playlist.title}" track="${localQueued.track.title}" (skipped server search)`
            );
            deps.addToQueue(localQueued.track);
            results.push({
              id,
              type: action.type,
              status: 'success',
              summary: `Added "${localQueued.track.title}" from "${localQueued.playlist.title}" to queue`,
            });
            break;
          }
          const { status, data } = await searchCatalogue<Track>(query, 'tracks', 14, {
            provider: action.provider ?? 'all',
            reason: 'ai_add_to_queue',
          });
          if (status >= 400) throw new Error(data.error || 'Search failed.');
          const tracks = data.items ?? [];
          if (tracks.length === 0) {
            results.push({ id, type: action.type, status: 'info', summary: `Could not find "${query}" to queue.` });
            break;
          }
          const { track: chosen } = await selectSmartTrack(
            tracks,
            query,
            originalUserRequest || query,
            deps.tasteSummary,
            deps.tasteWeights,
            deps.tasteProfile
          );
          deps.addToQueue(chosen);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Added "${chosen.title}" by ${chosen.artist} to queue`,
          });
          break;
        }

        case 'clear_queue': {
          deps.clearQueue();
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: deps.currentTrack
              ? `Cleared upcoming queue (kept "${deps.currentTrack.title}")`
              : 'Cleared the queue',
          });
          break;
        }

        case 'control_playback': {
          switch (action.command) {
            case 'play':
              await deps.onBeforeStartPlayback?.();
              if (deps.activeRoomSession) {
                await deps.startRoomQueue?.(deps.activeRoomSession);
                results.push({ id, type: action.type, status: 'success', summary: 'Room broadcast is playing in sync' });
              } else {
                if (!deps.isPlaying) deps.togglePlayPause();
                results.push({ id, type: action.type, status: 'success', summary: 'Resumed playback' });
              }
              break;
            case 'pause':
              await deps.onBeforeStartPlayback?.();
              if (deps.activeRoomSession) {
                results.push({
                  id,
                  type: action.type,
                  status: 'info',
                  summary: 'Broadcast rooms run on the server clock and cannot be paused locally. Say "leave room" to exit or "next" to skip.',
                });
              } else {
                if (deps.isPlaying) deps.togglePlayPause();
                results.push({ id, type: action.type, status: 'success', summary: 'Paused playback' });
              }
              break;
            case 'next':
              await deps.onBeforeStartPlayback?.();
              if (deps.activeRoomSession) {
                if (!deps.isSignedIn) {
                  results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to skip songs in a room.' });
                } else if (deps.activeRoomSession.kind === 'group') {
                  results.push({
                    id,
                    type: action.type,
                    status: 'info',
                    summary: 'Group room members can add songs to the queue, but cannot stop or skip another running song.',
                  });
                } else {
                  const liveDoc =
                    deps.activeLiveRoomDoc ??
                    deps.liveRooms?.find((r) => r.id === deps.activeRoomSession?.roomId) ??
                    null;
                  if (deps.currentUserId && liveDoc && liveDoc.hostId !== deps.currentUserId) {
                    results.push({
                      id,
                      type: action.type,
                      status: 'info',
                      summary: `Only room admin (@${liveDoc.hostUsername}) can skip songs in "${liveDoc.title}".`,
                    });
                  } else {
                    try {
                      await deps.skipRoomNext?.(deps.activeRoomSession);
                      results.push({ id, type: action.type, status: 'success', summary: 'Skipped to next song in room' });
                    } catch (err) {
                      results.push({
                        id,
                        type: action.type,
                        status: 'info',
                        summary: err instanceof Error ? err.message : 'Unable to skip room song.',
                      });
                    }
                  }
                }
              } else {
                deps.nextTrack();
                results.push({ id, type: action.type, status: 'success', summary: 'Skipped to next track' });
              }
              break;
            case 'previous':
              await deps.onBeforeStartPlayback?.();
              if (deps.activeRoomSession) {
                results.push({
                  id,
                  type: action.type,
                  status: 'info',
                  summary: 'Live broadcast rooms only advance forward through the room queue.',
                });
              } else {
                deps.prevTrack();
                results.push({ id, type: action.type, status: 'success', summary: 'Went to previous track' });
              }
              break;
            case 'toggle_shuffle':
              if (deps.activeRoomSession) {
                results.push({
                  id,
                  type: action.type,
                  status: 'info',
                  summary: 'Personal shuffle is disabled while synced to a room broadcast.',
                });
              } else {
                deps.toggleShuffle();
                results.push({ id, type: action.type, status: 'success', summary: 'Toggled shuffle' });
              }
              break;
            case 'mute':
              deps.setVolume(0);
              results.push({ id, type: action.type, status: 'success', summary: 'Muted audio' });
              break;
            case 'unmute':
              deps.toggleMute();
              results.push({ id, type: action.type, status: 'success', summary: 'Unmuted audio' });
              break;
            case 'set_volume': {
              const pct = Math.max(0, Math.min(100, Math.round(action.value ?? 70)));
              deps.setVolume(pct / 100);
              results.push({ id, type: action.type, status: 'success', summary: `Set volume to ${pct}%` });
              break;
            }
            default:
              results.push({ id, type: action.type, status: 'info', summary: 'No playback command specified.' });
          }
          break;
        }

        case 'check_liked': {
          const query = (action.query ?? '').trim();
          deps.setActiveScreen('library');
          if (!query) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `Opened Library (${deps.likedIds.length} liked songs)`,
            });
            break;
          }
          const match = findLikedMatch(deps, query);
          results.push({
            id,
            type: action.type,
            status: match ? 'success' : 'info',
            summary: match
              ? `Found "${match.title}" by ${match.artist} in Liked Songs`
              : `"${query}" is not currently in your Liked Songs`,
          });
          break;
        }

        case 'remove_liked': {
          const query = (action.query ?? '').trim();
          deps.setActiveScreen('library');
          if (!query) {
            results.push({ id, type: action.type, status: 'error', summary: 'No song name specified to remove.' });
            break;
          }
          const match = findLikedMatch(deps, query);
          if (!match) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `"${query}" wasn't found in your Liked Songs — nothing removed`,
            });
            break;
          }
          deps.toggleLike(match);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Removed "${match.title}" by ${match.artist} from Liked Songs`,
          });
          break;
        }

        case 'like_current_track': {
          if (!deps.currentTrack) {
            results.push({ id, type: action.type, status: 'info', summary: 'No song is currently playing.' });
            break;
          }
          const alreadyLiked = deps.likedIds.includes(deps.currentTrack.id);
          deps.toggleLike(deps.currentTrack);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: alreadyLiked
              ? `Removed "${deps.currentTrack.title}" from Liked Songs`
              : `Liked "${deps.currentTrack.title}"`,
          });
          break;
        }

        case 'create_group': {
          if (!deps.isSignedIn || !deps.createGroup) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to create a chat group.' });
            break;
          }
          const groupTitle = (action.title ?? action.groupName ?? 'New Group').trim();
          const handles = Array.isArray(action.usernames) ? action.usernames : [];
          deps.onProgress?.(`Creating group "${groupTitle}"…`);
          const res = await deps.createGroup(groupTitle, action.description ?? '', handles);
          lastCreatedGroup = { id: res.groupId, name: groupTitle };
          deps.setActiveGroupId(res.groupId);
          deps.requestSocialTab?.('groups');
          deps.setActiveScreen('social');
          const detailParts = [`Created group "${groupTitle}" with 2 private music rooms`];
          if (res.addedHandles.length > 0) {
            detailParts.push(`added ${res.addedHandles.map((h) => `@${h}`).join(', ')}`);
          }
          if (res.missingHandles.length > 0) {
            detailParts.push(`couldn't find ${res.missingHandles.map((h) => `@${h}`).join(', ')}`);
          }
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: detailParts.join(' · '),
          });
          break;
        }

        case 'add_group_member': {
          if (!deps.isSignedIn || !deps.addMemberByUsername) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to invite friends.' });
            break;
          }
          const target = resolveGroupWithFallback(action.groupName);
          if (!target) {
            deps.requestSocialTab?.('groups');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.groupName
                ? `Couldn't find chat group "${action.groupName}".`
                : 'No chat group found. Create a group first.',
            });
            break;
          }
          const handle = (action.username ?? '').trim();
          if (!handle) {
            results.push({ id, type: action.type, status: 'error', summary: 'No @username specified.' });
            break;
          }
          const added = await deps.addMemberByUsername(target.id, handle);
          deps.setActiveGroupId(target.id);
          deps.requestSocialTab?.('groups');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Added @${added.username} to ${target.name}`,
          });
          break;
        }

        case 'switch_group': {
          const target = resolveGroupWithFallback(action.groupName);
          if (!target) {
            deps.requestSocialTab?.('groups');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.groupName
                ? `Couldn't find chat group "${action.groupName}".`
                : 'You have no chat groups yet.',
            });
            break;
          }
          deps.setActiveGroupId(target.id);
          deps.requestSocialTab?.('groups');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Switched to "${target.name}"`,
          });
          break;
        }

        case 'send_group_message': {
          if (!deps.isSignedIn) {
            results.push({
              id,
              type: action.type,
              status: 'error',
              summary: 'Sign in first to send chat group messages.',
            });
            break;
          }
          const targetGroup = resolveGroupWithFallback(action.groupName);
          if (!targetGroup) {
            deps.requestSocialTab?.('groups');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.groupName
                ? `Could not find chat group "${action.groupName}". Opened Social & Groups.`
                : 'You have no chat groups yet. Create one using the + button.',
            });
            break;
          }
          const text = (action.message ?? '').trim();
          let attach: Track | null = null;
          if (action.query && action.query.trim()) {
            deps.onProgress?.(`Finding "${action.query.trim()}" to share…`);
            attach = await resolveSongQueryToTrack(action.query.trim());
          } else if (
            action.shareCurrentTrack &&
            deps.currentTrack &&
            deps.currentTrack.providerId !== 'local' &&
            !deps.currentTrack.streamUrl?.startsWith('blob:') &&
            !deps.currentTrack.isDemoSynth
          ) {
            attach = deps.currentTrack;
          }

          if (!text && !attach) {
            results.push({ id, type: action.type, status: 'error', summary: 'Message text or song was empty.' });
            break;
          }

          deps.setActiveGroupId(targetGroup.id);
          deps.requestSocialTab?.('groups');
          deps.setActiveScreen('social');
          await deps.sendGroupMessage(targetGroup.id, text, attach);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: attach && text
              ? `Sent "${text}" with "${attach.title}" to ${targetGroup.name}`
              : attach
              ? `Shared "${attach.title}" in ${targetGroup.name}`
              : `Sent "${text}" to ${targetGroup.name}`,
          });
          break;
        }

        case 'join_group_room': {
          if (!deps.isSignedIn || !deps.joinGroupRoom) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to join a private group music room.' });
            break;
          }
          const grp = resolveGroupWithFallback(action.groupName);
          if (!grp) {
            deps.requestSocialTab?.('rooms');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.groupName
                ? `Couldn't find group "${action.groupName}".`
                : 'No chat group found. Create a group first.',
            });
            break;
          }
          const slot: 1 | 2 = action.roomSlot === 2 ? 2 : 1;
          lastGroupSlot = slot;
          deps.setActiveGroupId(grp.id);
          await deps.joinGroupRoom(grp.id, slot, { beforePlay: deps.onBeforeStartPlayback });
          deps.requestSocialTab?.('groups');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Joined Music Room ${slot} in "${grp.name}"`,
          });
          break;
        }

        case 'create_live_room': {
          if (!deps.isSignedIn || !deps.createLiveRoom) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to start a public live room.' });
            break;
          }
          const title = (action.title ?? action.roomTitle ?? 'Community Radio').trim();
          let initialTrack: Track | null = null;
          if (action.query && action.query.trim()) {
            deps.onProgress?.(`Finding "${action.query.trim()}" to start Live Room…`);
            initialTrack = await resolveSongQueryToTrack(action.query.trim());
          }
          const roomId = await deps.createLiveRoom(
            { title, description: action.description ?? '', initialTrack },
            { beforePlay: deps.onBeforeStartPlayback }
          );
          lastJoinedLiveRoomId = roomId;
          deps.requestSocialTab?.('live');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: initialTrack
              ? `Started public Live Room "${title}" playing "${initialTrack.title}"`
              : `Started public Live Room "${title}"`,
          });
          break;
        }

        case 'join_live_room': {
          if (!deps.joinLiveRoom) {
            results.push({ id, type: action.type, status: 'error', summary: 'Live rooms are unavailable here.' });
            break;
          }
          const targetRoom = findLiveRoomByName(action.roomTitle);
          if (!targetRoom) {
            deps.requestSocialTab?.('live');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.roomTitle
                ? `Couldn't find public Live Room "${action.roomTitle}". Opened Live Rooms.`
                : 'No public Live Rooms are running yet — you can start one!',
            });
            break;
          }
          lastJoinedLiveRoomId = targetRoom.id;
          await deps.joinLiveRoom(targetRoom.id, { beforePlay: deps.onBeforeStartPlayback });
          deps.requestSocialTab?.('live');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Joined public Live Room "${targetRoom.title}"`,
          });
          break;
        }

        case 'add_to_room_queue': {
          if (!deps.isSignedIn || !deps.enqueueTrackInRoom || !deps.playTrackInRoom) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to queue songs in a room.' });
            break;
          }
          const target = resolveRoomTarget(action);
          if (!target) {
            deps.requestSocialTab?.('live');
            deps.setActiveScreen('social');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'Join a Group Music Room or Public Live Room first to queue songs into it.',
            });
            break;
          }
          const songs =
            Array.isArray(action.songs) && action.songs.length > 0
              ? action.songs.map((s) => s.trim()).filter(Boolean)
              : action.query?.trim()
              ? [action.query.trim()]
              : [];
          if (songs.length === 0) {
            results.push({ id, type: action.type, status: 'error', summary: 'No songs specified for the room.' });
            break;
          }

          if (target.kind === 'group') {
            await deps.joinGroupRoom?.(target.groupId, target.roomId === 'room_2' ? 2 : 1, {
              beforePlay: deps.onBeforeStartPlayback,
            });
            deps.requestSocialTab?.('groups');
          } else {
            await deps.joinLiveRoom?.(target.roomId, { beforePlay: deps.onBeforeStartPlayback });
            deps.requestSocialTab?.('live');
          }
          deps.setActiveScreen('social');

          if (target.kind === 'live') {
            const liveDoc =
              (deps.activeLiveRoomDoc?.id === target.roomId ? deps.activeLiveRoomDoc : null) ??
              deps.liveRooms?.find((r) => r.id === target.roomId) ??
              null;
            if (deps.currentUserId && liveDoc && liveDoc.hostId && liveDoc.hostId !== deps.currentUserId) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: `Only Live Room admin (@${liveDoc.hostUsername}) can add or remove songs in "${liveDoc.title}".`,
              });
              break;
            }
          }

          const groupHasPlayingTrack =
            target.kind === 'group' &&
            Boolean(
              (deps.activeGroupRoomDoc?.id === target.roomId &&
                deps.activeGroupRoomDoc?.groupId === target.groupId &&
                deps.activeGroupRoomDoc?.currentTrack) ||
                deps.activeGroupRooms?.find((r) => r.id === target.roomId)?.currentTrack
            );

          const addedNames: string[] = [];
          const missedNames: string[] = [];
          let firstPlayedNow = false;
          let permissionError: string | null = null;
          for (let sIdx = 0; sIdx < songs.slice(0, 8).length; sIdx += 1) {
            const q = songs[sIdx];
            deps.onProgress?.(`Finding "${q}" for room…`);
            const chosen = await resolveSongQueryToTrack(q);
            if (!chosen) {
              missedNames.push(q);
              continue;
            }
            try {
              if (action.playNow && sIdx === 0 && (target.kind === 'live' || !groupHasPlayingTrack)) {
                // RoomsContext.reconcilePlayback invokes beforePlayRef once before starting audio.
                await deps.playTrackInRoom(target, chosen);
                firstPlayedNow = true;
              } else {
                const res = await deps.enqueueTrackInRoom(target, chosen);
                if (res.startedPlaying) firstPlayedNow = true;
              }
              addedNames.push(`"${chosen.title}"`);
            } catch (err) {
              permissionError = err instanceof Error ? err.message : 'Unable to modify room queue.';
              break;
            }
          }

          if (permissionError && addedNames.length === 0) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: permissionError,
            });
            break;
          }

          const parts: string[] = [];
          if (addedNames.length > 0) {
            parts.push(
              firstPlayedNow && addedNames.length === 1
                ? `Playing ${addedNames[0]} in room`
                : `${firstPlayedNow ? 'Playing & queued' : 'Added to room queue'}: ${addedNames.join(', ')}`
            );
          }
          if (missedNames.length > 0) {
            parts.push(`couldn't find ${missedNames.join(', ')}`);
          }
          results.push({
            id,
            type: action.type,
            status: addedNames.length > 0 ? 'success' : 'info',
            summary: parts.join(' · ') || 'No songs queued.',
          });
          break;
        }

        case 'control_room_playback': {
          if (action.command === 'leave') {
            deps.leaveRoom?.();
            results.push({ id, type: action.type, status: 'success', summary: 'Left listening room' });
            break;
          }
          if (!deps.isSignedIn) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to control room playback.' });
            break;
          }
          const target = resolveRoomTarget(action);
          if (!target) {
            results.push({ id, type: action.type, status: 'info', summary: 'Not connected to any listening room.' });
            break;
          }
          if (action.command === 'next') {
            if (target.kind === 'group') {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: 'Group room members can add songs, but cannot stop or skip another running song.',
              });
              break;
            }
            try {
              await deps.skipRoomNext?.(target);
              results.push({ id, type: action.type, status: 'success', summary: 'Skipped to next song in room' });
            } catch (err) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: err instanceof Error ? err.message : 'Only the room admin can skip songs.',
              });
            }
          } else if (action.command === 'clear_queue') {
            if (target.kind === 'group') {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: 'Group room members cannot clear other members’ queued songs.',
              });
              break;
            }
            try {
              await deps.clearRoomQueue?.(target);
              results.push({ id, type: action.type, status: 'success', summary: 'Cleared room upcoming queue' });
            } catch (err) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: err instanceof Error ? err.message : 'Only the room admin can clear the queue.',
              });
            }
          } else if (action.command === 'pause') {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'Broadcast rooms play continuously from the server clock and cannot be paused locally. Say "leave room" to exit, or "next" to skip.',
            });
          } else {
            try {
              await deps.startRoomQueue?.(target);
              results.push({
                id,
                type: action.type,
                status: 'success',
                summary: 'Started synced room broadcast',
              });
            } catch (err) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: err instanceof Error ? err.message : 'Unable to start room broadcast.',
              });
            }
          }
          break;
        }

        case 'send_live_room_message': {
          if (!deps.isSignedIn || !deps.sendLiveRoomMessage) {
            results.push({ id, type: action.type, status: 'error', summary: 'Sign in first to chat in a live room.' });
            break;
          }
          const room = findLiveRoomByName(action.roomTitle);
          if (!room) {
            deps.requestSocialTab?.('live');
            deps.setActiveScreen('social');
            results.push({ id, type: action.type, status: 'info', summary: 'Join or pick a Live Room first.' });
            break;
          }
          const text = (action.message ?? '').trim();
          let attach: Track | null = null;
          if (action.query && action.query.trim()) {
            attach = await resolveSongQueryToTrack(action.query.trim());
          } else if (action.shareCurrentTrack && deps.currentTrack) {
            attach = deps.currentTrack;
          }
          if (!text && !attach) {
            results.push({ id, type: action.type, status: 'error', summary: 'Message text was empty.' });
            break;
          }
          await deps.sendLiveRoomMessage(room.id, text, attach);
          deps.requestSocialTab?.('live');
          deps.setActiveScreen('social');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: attach
              ? `Posted in Live Room "${room.title}" with "${attach.title}"`
              : `Posted "${text}" in Live Room "${room.title}"`,
          });
          break;
        }

        case 'navigate': {
          if (action.screen) {
            deps.setActiveScreen(action.screen);
            results.push({
              id,
              type: action.type,
              status: 'success',
              summary: `Opened ${action.screen[0].toUpperCase() + action.screen.slice(1)}`,
            });
          }
          break;
        }

        case 'create_playlist': {
          const title = (action.title ?? 'Justice Playlist').trim();
          const desc = (action.description ?? '').trim();
          deps.onProgress?.(`Creating playlist "${title}"…`);
          const created = deps.createPlaylist(title, desc, 'ai_draft');
          lastCreatedPlaylist = { id: created.id, title: created.title };
          liveTrackIdsByPlaylist.set(created.id, []);
          focusPlaylistInLibrary(deps, created.id);

          const requestedSongs = Array.isArray(action.songs)
            ? action.songs.filter((s) => typeof s === 'string' && s.trim().length > 0)
            : [];

          if (requestedSongs.length === 0) {
            results.push({
              id,
              type: action.type,
              status: 'success',
              summary: `Created playlist "${created.title}" in Library`,
            });
            break;
          }

          const { added, missed, addedTracks } = await resolveAndAddSongsToPlaylist(
            created.id,
            requestedSongs,
            deps,
            originalUserRequest
          );
          if (addedTracks.length > 0) {
            const current = liveTrackIdsByPlaylist.get(created.id) ?? [];
            addedTracks.forEach((tr) => {
              liveTrackCache[tr.id] = tr;
              if (!current.includes(tr.id)) current.push(tr.id);
            });
            liveTrackIdsByPlaylist.set(created.id, current);
            lastAddedTrackIdsByPlaylist.set(created.id, addedTracks.map((tr) => tr.id));
          }
          const summaryParts = [`Created "${created.title}"`];
          if (added.length > 0) {
            summaryParts.push(`added ${added.length} song${added.length === 1 ? '' : 's'}: ${added.join(', ')}`);
          }
          if (missed.length > 0) {
            summaryParts.push(`couldn't find: ${missed.join(', ')}`);
          }
          results.push({
            id,
            type: action.type,
            status: added.length > 0 ? 'success' : 'info',
            summary: summaryParts.join(' · '),
          });
          break;
        }

        case 'add_to_playlist': {
          const requestedSongs = Array.isArray(action.songs) && action.songs.length > 0
            ? action.songs
            : action.query
            ? [action.query]
            : [];
          if (requestedSongs.length === 0) {
            results.push({
              id,
              type: action.type,
              status: 'error',
              summary: 'No songs were specified to add to the playlist.',
            });
            break;
          }
          const target = findTargetPlaylist(deps, action.playlistName, lastCreatedPlaylist);
          if (!target) {
            deps.setActiveScreen('library');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.playlistName
                ? `Could not find playlist "${action.playlistName}". Create one first.`
                : 'No playlist found yet. Ask me to create one first.',
            });
            break;
          }
          focusPlaylistInLibrary(deps, target.id);
          const { added, missed, addedTracks } = await resolveAndAddSongsToPlaylist(
            target.id,
            requestedSongs,
            deps,
            originalUserRequest
          );
          if (addedTracks.length > 0) {
            const current = [...(liveTrackIdsByPlaylist.get(target.id) ?? [])];
            addedTracks.forEach((tr) => {
              liveTrackCache[tr.id] = tr;
              if (!current.includes(tr.id)) current.push(tr.id);
            });
            liveTrackIdsByPlaylist.set(target.id, current);
            lastAddedTrackIdsByPlaylist.set(target.id, addedTracks.map((tr) => tr.id));
          }
          const summaryParts: string[] = [];
          if (added.length > 0) {
            summaryParts.push(`Added ${added.length} song${added.length === 1 ? '' : 's'} to "${target.title}": ${added.join(', ')}`);
          }
          if (missed.length > 0) {
            summaryParts.push(`couldn't find: ${missed.join(', ')}`);
          }
          results.push({
            id,
            type: action.type,
            status: added.length > 0 ? 'success' : 'info',
            summary: summaryParts.join(' · ') || `No songs added to "${target.title}".`,
          });
          break;
        }

        case 'play_playlist': {
          const allPlaylists = getActivePlaylists();
          const favSource: AssistantPlaylistRef | null =
            deps.likedIds.length > 0
              ? { id: '__favourites__', title: 'Favourites', trackIds: deps.likedIds }
              : null;
          const localSource: AssistantPlaylistRef | null =
            (deps.localFiles?.length ?? 0) > 0
              ? {
                  id: '__local__',
                  title: 'Local Files',
                  trackIds: (deps.localFiles ?? []).map((t) => t.id),
                }
              : null;

          const requestedName = (action.playlistName ?? action.title ?? action.query ?? '').trim();
          const normReq = normalizeText(requestedName);
          const sourceHint = action.librarySource;

          if (sourceHint === 'favourites' || /^(fav|favourite|favourites|favorite|favorites|liked|liked songs)$/.test(normReq)) {
            if (!favSource) {
              deps.setActiveScreen('library');
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: 'Your Favourites list is empty right now.',
              });
              break;
            }
            const outcome = await playSavedPlaylist(favSource, deps);
            results.push({
              id,
              type: action.type,
              status: outcome.played ? 'success' : 'info',
              summary: outcome.message,
            });
            break;
          }

          if (sourceHint === 'local' || /^(local|local files|my files|device files|uploaded)$/.test(normReq)) {
            if (!localSource) {
              deps.setActiveScreen('library');
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: 'No local audio files have been imported on this device yet.',
              });
              break;
            }
            const outcome = await playSavedPlaylist(localSource, deps);
            results.push({
              id,
              type: action.type,
              status: outcome.played ? 'success' : 'info',
              summary: outcome.message,
            });
            break;
          }

          const allLibrarySources: AssistantPlaylistRef[] = [
            ...allPlaylists.filter((p) => p.trackIds.length > 0),
            ...(favSource ? [favSource] : []),
            ...(localSource ? [localSource] : []),
          ];

          const isGenericLibraryRequest =
            sourceHint === 'all' ||
            /^(library|my library|my songs|my music|saved songs|all songs)$/.test(normReq);

          if (isGenericLibraryRequest && (!requestedName || /^(library|my library|my songs|my music|saved songs|all songs)$/.test(normReq))) {
            if (allLibrarySources.length === 0) {
              deps.setActiveScreen('library');
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: 'Your library has no saved songs or playlists yet.',
              });
              break;
            }
            if (allLibrarySources.length === 1) {
              const outcome = await playSavedPlaylist(allLibrarySources[0], deps);
              results.push({
                id,
                type: action.type,
                status: outcome.played ? 'success' : 'info',
                summary: outcome.message,
              });
              break;
            }
            const listNames = allLibrarySources
              .slice(0, 6)
              .map((p) => `"${p.title}"`)
              .join(', ');
            const promptText = `Which playlist or library source should I play: ${listNames}?`;
            if (deps.onRequestPlaylistChoice) {
              deps.onRequestPlaylistChoice(allLibrarySources.slice(0, 6), promptText);
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: `Multiple library sources found — pick one: ${listNames}`,
              });
            } else {
              deps.setActiveScreen('library');
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: promptText,
              });
            }
            break;
          }

          if (allPlaylists.length === 0 && allLibrarySources.length === 0) {
            deps.setActiveScreen('library');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'You have no saved playlists yet. Create or ask for one first.',
            });
            break;
          }

          let candidates: AssistantPlaylistRef[] = [];
          const searchablePool = sourceHint === 'playlists' ? allPlaylists : [...allPlaylists, ...(favSource ? [favSource] : []), ...(localSource ? [localSource] : [])];

          if (requestedName) {
            const matched = findMatchingPlaylists(searchablePool, requestedName);
            if (matched.length === 1) {
              const outcome = await playSavedPlaylist(matched[0], deps);
              results.push({
                id,
                type: action.type,
                status: outcome.played ? 'success' : 'info',
                summary: outcome.message,
              });
              break;
            }
            candidates = matched.length > 1 ? matched : searchablePool;
          } else {
            if (searchablePool.length === 1) {
              const outcome = await playSavedPlaylist(searchablePool[0], deps);
              results.push({
                id,
                type: action.type,
                status: outcome.played ? 'success' : 'info',
                summary: outcome.message,
              });
              break;
            }
            candidates = searchablePool;
          }

          const listNames = candidates
            .slice(0, 6)
            .map((p) => `"${p.title}"`)
            .join(', ');
          const promptText =
            requestedName && findMatchingPlaylists(searchablePool, requestedName).length === 0
              ? `Couldn't find "${requestedName}". Which playlist should I play: ${listNames}?`
              : `Which playlist should I play: ${listNames}?`;

          if (deps.onRequestPlaylistChoice) {
            deps.onRequestPlaylistChoice(candidates.slice(0, 6), promptText);
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `Multiple playlists found — choose one: ${listNames}`,
            });
          } else {
            deps.setActiveScreen('library');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: promptText,
            });
          }
          break;
        }

        case 'open_playlist': {
          const target = resolveSingleTargetPlaylist(action.playlistName ?? action.title ?? action.query);
          if (!target) {
            deps.setActiveScreen('library');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.playlistName
                ? `Couldn't find playlist "${action.playlistName}". Opened Library.`
                : 'You have no saved playlists yet. Opened Library.',
            });
            break;
          }
          focusPlaylistInLibrary(deps, target.id);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Opened playlist "${target.title}" (${target.trackIds.length} track${target.trackIds.length === 1 ? '' : 's'})`,
          });
          break;
        }

        case 'rename_playlist': {
          const newTitle = (action.title ?? '').trim();
          if (!newTitle) {
            results.push({ id, type: action.type, status: 'error', summary: 'No new playlist name provided.' });
            break;
          }
          if (!deps.renamePlaylist) {
            results.push({ id, type: action.type, status: 'error', summary: 'Renaming playlists is unavailable here.' });
            break;
          }
          const target = resolveSingleTargetPlaylist(action.playlistName ?? action.query);
          if (!target) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.playlistName
                ? `Couldn't find playlist "${action.playlistName}" to rename.`
                : 'No saved playlist found to rename.',
            });
            break;
          }
          deps.renamePlaylist(target.id, newTitle, action.description);
          focusPlaylistInLibrary(deps, target.id);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Renamed "${target.title}" to "${newTitle}"`,
          });
          break;
        }

        case 'delete_playlist': {
          if (!deps.deletePlaylist) {
            results.push({ id, type: action.type, status: 'error', summary: 'Deleting playlists is unavailable here.' });
            break;
          }
          const requestedName = (action.playlistName ?? action.title ?? action.query ?? '').trim();
          if (!requestedName && getActivePlaylists().length > 1) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'Please tell me which playlist name you want to delete.',
            });
            break;
          }
          const target = resolveSingleTargetPlaylist(requestedName);
          if (!target) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: requestedName
                ? `Couldn't find playlist "${requestedName}" to delete.`
                : 'No saved playlist found to delete.',
            });
            break;
          }
          deps.deletePlaylist(target.id);
          deletedPlaylistIds.add(target.id);
          liveTrackIdsByPlaylist.delete(target.id);
          deps.setActiveScreen('library');
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Deleted playlist "${target.title}"`,
          });
          break;
        }

        case 'merge_playlists': {
          if (!deps.mergePlaylists) {
            results.push({ id, type: action.type, status: 'error', summary: 'Merging playlists is unavailable here.' });
            break;
          }
          const active = getActivePlaylists();
          if (active.length < 2) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'You need at least 2 saved playlists to merge.',
            });
            break;
          }
          const requestedSources = Array.isArray(action.sourcePlaylists)
            ? action.sourcePlaylists.filter((s) => typeof s === 'string' && s.trim().length > 0)
            : [];
          let matchedSources: AssistantPlaylistRef[] = [];
          if (requestedSources.length > 0) {
            const seen = new Set<string>();
            for (const name of requestedSources) {
              const found = findMatchingPlaylists(active, name);
              found.forEach((p) => {
                if (!seen.has(p.id)) {
                  seen.add(p.id);
                  matchedSources.push(p);
                }
              });
            }
          } else {
            matchedSources = active;
          }

          if (matchedSources.length < 2) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: 'Could not find at least 2 matching playlists to merge.',
            });
            break;
          }

          const mergedTitle =
            (action.title ?? '').trim() ||
            `${matchedSources[0].title} + ${matchedSources[1].title}`.slice(0, 80);
          const deleteOld = Boolean(action.deleteSources);
          const combinedIds = Array.from(new Set(matchedSources.flatMap((s) => s.trackIds))).slice(0, 100);
          const created = deps.mergePlaylists(
            matchedSources.map((s) => s.id),
            mergedTitle,
            deleteOld
          );
          if (created) {
            lastCreatedPlaylist = { id: created.id, title: created.title };
            liveTrackIdsByPlaylist.set(created.id, combinedIds);
            focusPlaylistInLibrary(deps, created.id);
          } else {
            deps.setActiveScreen('library');
          }
          if (deleteOld) {
            matchedSources.forEach((s) => {
              deletedPlaylistIds.add(s.id);
              liveTrackIdsByPlaylist.delete(s.id);
            });
          } else if (deps.onRequestDeleteMergedSources) {
            // Queue the follow-up delete question for AFTER any chained actions (like adding a new song) finish!
            const count = matchedSources.length;
            pendingMergeDeleteAsk = {
              sources: matchedSources,
              mergedTitle,
              promptText: `Should I delete the other ${count === 2 ? 'two playlists' : `${count} playlists`} (${matchedSources.map((s) => `"${s.title}"`).join(', ')}) that were before merging?`,
            };
          }
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `Merged ${matchedSources.map((s) => `"${s.title}"`).join(', ')} into "${mergedTitle}" (${combinedIds.length} track${combinedIds.length === 1 ? '' : 's'})${deleteOld ? ' and removed the originals' : ''}`,
          });
          break;
        }

        case 'remove_from_playlist': {
          if (!deps.removeTrackFromPlaylist) {
            results.push({ id, type: action.type, status: 'error', summary: 'Removing tracks is unavailable here.' });
            break;
          }
          const target = resolveSingleTargetPlaylist(action.playlistName);
          if (!target) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.playlistName
                ? `Couldn't find playlist "${action.playlistName}".`
                : 'No saved playlist found.',
            });
            break;
          }
          const requests =
            Array.isArray(action.songs) && action.songs.length > 0
              ? action.songs
              : action.query
              ? [action.query]
              : [];
          if (requests.length === 0) {
            results.push({ id, type: action.type, status: 'error', summary: 'No song specified to remove.' });
            break;
          }

          const currentIds = [...(liveTrackIdsByPlaylist.get(target.id) ?? target.trackIds)];
          const removedLabels: string[] = [];
          const missedLabels: string[] = [];

          for (const req of requests) {
            const idx = resolveTrackIndexInPlaylist(currentIds, deps.trackCache, req);
            if (idx === -1) {
              missedLabels.push(req);
              continue;
            }
            const [removedId] = currentIds.splice(idx, 1);
            deps.removeTrackFromPlaylist(target.id, removedId);
            removedLabels.push(getTrackLabel(removedId, deps.trackCache));
          }

          liveTrackIdsByPlaylist.set(target.id, currentIds);
          focusPlaylistInLibrary(deps, target.id);
          const parts: string[] = [];
          if (removedLabels.length > 0) {
            parts.push(`Removed ${removedLabels.join(', ')} from "${target.title}"`);
          }
          if (missedLabels.length > 0) {
            parts.push(`couldn't find: ${missedLabels.join(', ')}`);
          }
          results.push({
            id,
            type: action.type,
            status: removedLabels.length > 0 ? 'success' : 'info',
            summary: parts.join(' · ') || `No songs removed from "${target.title}".`,
          });
          break;
        }

        case 'reorder_playlist': {
          if (!deps.reorderPlaylistTracks) {
            results.push({ id, type: action.type, status: 'error', summary: 'Reordering playlists is unavailable here.' });
            break;
          }
          const target = resolveSingleTargetPlaylist(action.playlistName);
          if (!target) {
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: action.playlistName
                ? `Couldn't find playlist "${action.playlistName}".`
                : 'No saved playlist found to reorder.',
            });
            break;
          }

          const ids = [...(liveTrackIdsByPlaylist.get(target.id) ?? target.trackIds)];
          if (ids.length < 2) {
            focusPlaylistInLibrary(deps, target.id);
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `"${target.title}" needs at least 2 songs to reorder.`,
            });
            break;
          }

          const mode = action.reorderMode ?? 'shuffle';
          const effectiveQuery = (action.query ?? action.songs?.[0] ?? '').trim();
          let summary = '';

          const resolveMoveSourceIdx = (): number => {
            // Prefer exact song match in liveTrackCache (includes newly added tracks!)
            if (effectiveQuery) {
              const qNorm = normalizeText(effectiveQuery);
              if (/^(it|that song|this song|new song|added song|the song|latest song|last added)$/.test(qNorm)) {
                const justAdded = lastAddedTrackIdsByPlaylist.get(target.id);
                if (justAdded && justAdded.length > 0) {
                  const found = ids.indexOf(justAdded[justAdded.length - 1]);
                  if (found !== -1) return found;
                }
                return ids.length - 1;
              }
              const byQuery = resolveTrackIndexInPlaylist(ids, liveTrackCache, effectiveQuery);
              if (byQuery !== -1) return byQuery;
            }
            if (typeof action.fromPosition === 'number' && Number.isFinite(action.fromPosition) && action.fromPosition !== 0) {
              return resolveTrackIndexInPlaylist(ids, liveTrackCache, undefined, action.fromPosition);
            }
            // If neither query nor position matched, fall back to the song just added in this turn
            const justAdded = lastAddedTrackIdsByPlaylist.get(target.id);
            if (justAdded && justAdded.length > 0) {
              const found = ids.indexOf(justAdded[justAdded.length - 1]);
              if (found !== -1) return found;
            }
            return -1;
          };

          if (mode === 'shuffle') {
            // Fisher–Yates shuffle
            for (let k = ids.length - 1; k > 0; k -= 1) {
              const j = Math.floor(Math.random() * (k + 1));
              [ids[k], ids[j]] = [ids[j], ids[k]];
            }
            summary = `Shuffled songs in "${target.title}"`;
          } else if (mode === 'reverse') {
            ids.reverse();
            summary = `Reversed the song order in "${target.title}"`;
          } else if (mode === 'move_first_to_last') {
            const [first] = ids.splice(0, 1);
            ids.push(first);
            summary = `Moved ${getTrackLabel(first, liveTrackCache)} from #1 to the bottom of "${target.title}"`;
          } else if (mode === 'move_last_to_first') {
            const last = ids.pop()!;
            ids.unshift(last);
            summary = `Moved ${getTrackLabel(last, liveTrackCache)} from the bottom to #1 in "${target.title}"`;
          } else if (mode === 'swap') {
            const idxA = resolveMoveSourceIdx();
            const idxB = clampDestIndex(action.toPosition, ids.length);
            if (idxA === -1 || idxA === idxB) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: `Could not swap those positions in "${target.title}".`,
              });
              break;
            }
            const labelA = getTrackLabel(ids[idxA], liveTrackCache);
            const labelB = getTrackLabel(ids[idxB], liveTrackCache);
            [ids[idxA], ids[idxB]] = [ids[idxB], ids[idxA]];
            summary = `Swapped ${labelA} (#${idxA + 1}) and ${labelB} (#${idxB + 1}) in "${target.title}"`;
          } else {
            // 'move' mode: move song by query or fromPosition to toPosition (shifting others down/up) or relative moveBy
            const fromIdx = resolveMoveSourceIdx();
            if (fromIdx === -1) {
              results.push({
                id,
                type: action.type,
                status: 'info',
                summary: `Couldn't find "${effectiveQuery || 'that song'}" inside "${target.title}".`,
              });
              break;
            }
            let destIdx = fromIdx;
            if (typeof action.moveBy === 'number' && Number.isFinite(action.moveBy) && action.moveBy !== 0) {
              destIdx = Math.max(0, Math.min(ids.length - 1, fromIdx + Math.round(action.moveBy)));
            } else {
              destIdx = clampDestIndex(action.toPosition, ids.length);
            }
            const [moved] = ids.splice(fromIdx, 1);
            ids.splice(destIdx, 0, moved);
            summary =
              fromIdx === destIdx
                ? `${getTrackLabel(moved, liveTrackCache)} is already at position #${destIdx + 1} in "${target.title}"`
                : `Moved ${getTrackLabel(moved, liveTrackCache)} from #${fromIdx + 1} to #${destIdx + 1} in "${target.title}"`;
          }

          deps.onProgress?.(summary);
          deps.reorderPlaylistTracks(target.id, ids);
          liveTrackIdsByPlaylist.set(target.id, ids);
          focusPlaylistInLibrary(deps, target.id);
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary,
          });
          break;
        }

        case 'play_catalog_playlist': {
          const query = (action.query ?? '').trim();
          if (!query && !action.seedVideoId) {
            results.push({
              id,
              type: action.type,
              status: 'error',
              summary: 'No playlist vibe or seed track provided.',
            });
            break;
          }

          const resolved = await resolveCatalogPlaylist({
            query: query || action.seedVideoId || '',
            seedVideoId: action.seedVideoId,
            tags: action.tags,
          });

          if (resolved?.winner && resolved.orderedTracks.length > 0 && !resolved.lowCoverage) {
            await deps.onBeforeStartPlayback?.();
            deps.setActiveCatalogPlaylistSource?.({
              id: resolved.winner.id,
              name: resolved.winner.name,
              reason: resolved.matchReason,
              origin: resolved.mode === 'seed_auto_queue' ? 'seed_auto_queue' : 'catalog',
            });
            deps.playTrack(resolved.orderedTracks[0], resolved.orderedTracks, {
              playlistId: resolved.winner.id,
              playlistTitle: resolved.winner.name,
              preserveQueue: true,
            });
            results.push({
              id,
              type: action.type,
              status: 'success',
              summary: `Playing "${resolved.winner.name}" (${resolved.orderedTracks.length} tracks · ${resolved.matchReason})`,
            });
            break;
          }

          // Low DB coverage or no matching playlist -> quota-guarded search fallback
          const fallbackQuery = query || (action.tags ?? []).join(' ');
          const { status, data } = await searchCatalogue<Track>(fallbackQuery, 'tracks', 18, {
            provider: 'all',
            reason: 'ai_playlist_vibe_fallback',
          });
          if (status >= 400) {
            throw new Error(data.error || `Search failed (${status}).`);
          }
          const tracks = data.items ?? [];
          if (tracks.length === 0) {
            deps.setSearchSeedQuery(fallbackQuery);
            deps.setActiveScreen('search');
            results.push({
              id,
              type: action.type,
              status: 'info',
              summary: `No matching catalog playlist or songs found for "${fallbackQuery}". Opened Search.`,
            });
            break;
          }
          await deps.onBeforeStartPlayback?.();
          deps.setActiveCatalogPlaylistSource?.(null);
          deps.playTrack(tracks[0], tracks.slice(0, 15));
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: `No saved playlist matched "${fallbackQuery}" yet — playing ${Math.min(tracks.length, 15)} matching songs.`,
          });
          break;
        }

        case 'import_youtube_playlist': {
          const ytPlaylistId = (action.youtubePlaylistId ?? '').trim();
          if (!ytPlaylistId) {
            results.push({
              id,
              type: action.type,
              status: 'error',
              summary: 'No YouTube playlist ID or URL provided.',
            });
            break;
          }
          deps.onProgress?.('Importing YouTube playlist into shared catalog…');
          const imported = await importYouTubeCatalogPlaylist({
            youtubePlaylistId: ytPlaylistId,
            name: action.title,
            tags: action.tags,
          });
          const tracks = imported.playlist.tracks ?? [];
          if (tracks.length > 0) {
            await deps.onBeforeStartPlayback?.();
            deps.setActiveCatalogPlaylistSource?.({
              id: imported.playlist.id,
              name: imported.playlist.name,
              reason: imported.syncedFromYouTube
                ? `Synced from YouTube (${imported.importedNewSongs} new songs, ${imported.quotaUnitsUsed} quota units)`
                : 'Loaded fresh from shared catalog (0 YouTube quota)',
              origin: 'catalog',
            });
            deps.playTrack(tracks[0], tracks, {
              playlistId: imported.playlist.id,
              playlistTitle: imported.playlist.name,
              preserveQueue: true,
            });
          }
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: imported.syncedFromYouTube
              ? `Imported "${imported.playlist.name}" (${tracks.length} tracks, ${imported.importedNewSongs} new, ${imported.quotaUnitsUsed} quota units).`
              : `Loaded "${imported.playlist.name}" from shared catalog (${tracks.length} tracks, 0 quota used).`,
          });
          break;
        }

        case 'dance_robot': {
          const cmd = action.withFriend ? 'dual_dance' : 'dance';
          dispatchRobotCommand({ action: cmd, withFriend: action.withFriend });
          deps.onDanceRobot?.();
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: action.withFriend
              ? 'Dual 5-step disco routine with Girl Robot activated!'
              : 'Grooving through a 5-step dance routine!',
          });
          break;
        }

        case 'control_robot': {
          const robotAction = action.robotAction ?? 'dance';
          dispatchRobotCommand({
            action: robotAction,
            withFriend: action.withFriend,
          });
          if (robotAction === 'dance' || robotAction === 'dual_dance') {
            deps.onDanceRobot?.();
          }
          const summaryByAction: Record<string, string> = {
            dance: 'Performing 5-step dance routine!',
            dual_dance: 'Girl Robot joined — synced 5-step dance activated!',
            call_friend: 'Summoned the Girl Robot companion to hang out!',
            coffee_break: 'Sitting at the coffee table together for a cozy coffee break!',
            transform_bird: 'Transformed into Crimson Bird form for extended flight!',
            normal_form: 'Transformed back into Demon Robot form.',
            dismiss_friend: 'Waving goodbye — Girl Robot warped away.',
            fight_trex: 'Cyber T-Rex boss challenged in mid-screen!',
            fight_boss: 'Portal opened — dueling the Katana Boss Robot!',
            fight_crow: 'Shadow Crow intercepted in mid-screen!',
            fight_elephant: 'Armored Cyber-Elephant boss battle started!',
          };
          results.push({
            id,
            type: action.type,
            status: 'success',
            summary: summaryByAction[robotAction] ?? 'Robot companion action triggered!',
          });
          break;
        }

        default:
          break;
      }
    } catch (err) {
      results.push({
        id,
        type: action.type,
        status: 'error',
        summary: err instanceof Error ? err.message : 'Action could not be completed.',
      });
    }
  }

  // Trigger post-merge confirmation question AFTER all chained actions (like adding a new song) complete!
  if (pendingMergeDeleteAsk && deps.onRequestDeleteMergedSources) {
    deps.onRequestDeleteMergedSources(
      pendingMergeDeleteAsk.sources,
      pendingMergeDeleteAsk.mergedTitle,
      pendingMergeDeleteAsk.promptText
    );
  }

  return results;
}
