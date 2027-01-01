import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { fetchTrackById, searchCatalogue } from '../lib/api';
import { apiFetch, resolveApiUrl } from '../lib/apiOrigin';
import {
  evaluateClientConfigGate,
  getVersionGateState,
  hydrateNativeAppVersion,
  subscribeVersionGate,
  type ClientConfigGateFields,
} from '../lib/versionGateClient';
import {
  canUseOnDeviceYtDlp,
  isAndroidYtDlpAvailable,
  recordOnDeviceYtDlpFailure,
  recordOnDeviceYtDlpSuccess,
  resolveAndroidYtDlpAudioUrl,
  setRemoteExtractorEnabled,
} from '../lib/androidYtDlpBridge';
import { SonaAudioEngine } from '../lib/audioEngine';
import {
  buildMissingDefaultPlaylists,
  findSongInUserPlaylists,
  hasDefaultPlaylistsSeeded,
  markDefaultPlaylistsSeeded,
} from '../lib/defaultPlaylists';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../lib/firebase';
import { AUDIO_ENGINE_DEMO_TRACKS, EQ_PRESETS } from '../lib/mediaAssets';
import { trackAnalyticsEvent } from '../lib/analytics';
import {
  applyTasteSignal,
  createEmptyTasteProfile,
  inferTasteCategories,
  loadLocalTasteProfile,
  normalizeTasteProfile,
  saveLocalTasteProfile,
  type TasteProfileData,
} from '../lib/tasteProfile';
import { cacheYouTubeTracks, getCachedYouTubeTrack } from '../lib/youtubeMusicCache';
import { YouTubePlayerController } from '../lib/youtubeController';
import type { EqPresetId, EqSettings, Playlist, RepeatMode, Track } from '../types/music';
import type { ListeningEvent, ListeningEventType } from '../types/recommendations';
import { useAuth } from './AuthContext';

export type AppScreen = 'home' | 'search' | 'discover' | 'assistant' | 'library' | 'social' | 'profile' | 'about' | 'admin';
export type PlayerPanelTab = 'now' | 'queue';

function isHistoryEventType(eventType: ListeningEventType): boolean {
  return eventType === 'search_performed' || eventType === 'playlist_added';
}

export interface CatalogPlaylistSourceBadge {
  id: string;
  name: string;
  reason: string;
  origin: 'catalog' | 'seed_auto_queue';
}

interface PlayerContextValue {
  activeScreen: AppScreen;
  setActiveScreen: (screen: AppScreen) => void;
  searchSeedQuery: string;
  setSearchSeedQuery: (q: string) => void;
  focusedPlaylistId: string | null;
  setFocusedPlaylistId: (id: string | null) => void;
  activeCatalogPlaylistSource: CatalogPlaylistSourceBadge | null;
  setActiveCatalogPlaylistSource: (source: CatalogPlaylistSourceBadge | null) => void;

  // Player state
  currentTrack: Track | null;
  queue: Track[];
  isPlaying: boolean;
  isBuffering: boolean;
  bufferedPercent: number;
  positionSec: number;
  durationSec: number;
  volume: number;
  isMuted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  playbackRate: number;
  eq: EqSettings;
  sleepTimerSecLeft: number | null;
  isFullPlayerOpen: boolean;
  setFullPlayerOpen: (open: boolean) => void;
  playerPanel: PlayerPanelTab;
  setPlayerPanel: (panel: PlayerPanelTab) => void;
  attachYouTubeIframe: (el: HTMLIFrameElement | null) => void;
  playerError: string | null;
  clearPlayerError: () => void;
  trackEndedNonce: number;
  dynamicMode: boolean;
  toggleDynamicMode: () => void;
  robotMode: 'normal' | 'dynamic';
  setRobotMode: (mode: 'normal' | 'dynamic') => void;

  // Library & synced state (Firestore when signed in, localStorage when guest)
  isCloudSynced: boolean;
  likedIds: string[];
  playlists: Playlist[];
  localFiles: Track[];
  addLocalFiles: (tracks: Track[]) => void;
  recentEvents: ListeningEvent[];
  tasteProfile: TasteProfileData;
  trackCache: Record<string, Track>;
  rememberTrack: (track: Track) => void;

  // Actions
  broadcastLock: boolean;
  setBroadcastLock: (locked: boolean) => void;
  setBeforePersonalPlayHandler: (handler: (() => void) | null) => void;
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
  closeEmbedTrack: () => void;
  pausePlayback: (force?: boolean) => void;
  resumePlayback: () => void;
  togglePlayPause: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  setExternalTrackEndHandler: (handler: ((endedTrack: Track) => void) | null) => void;
  setBeforeAutoAdvanceHandler: (handler: (() => Promise<void> | void) | null) => void;
  seek: (sec: number) => void;
  syncSeek: (sec: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setPlaybackRate: (rate: number) => void;
  setEqPreset: (preset: EqPresetId) => void;
  updateEqBand: (band: 'bassDb' | 'midDb' | 'trebleDb', value: number) => void;
  setSleepTimer: (minutes: number | null) => void;

  addToQueue: (track: Track) => void;
  removeFromQueue: (trackId: string) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  toggleLike: (track: Track) => void;
  removeLikedById: (trackId: string) => void;
  createPlaylist: (title: string, description: string, source?: Playlist['source']) => Playlist;
  renamePlaylist: (playlistId: string, newTitle: string, newDescription?: string) => void;
  deletePlaylist: (playlistId: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  reorderPlaylistTracks: (playlistId: string, nextTrackIds: string[]) => void;
  mergePlaylists: (sourceIds: string[], targetTitle: string, deleteSources?: boolean) => Playlist | null;
  recordEvent: (
    event: Omit<ListeningEvent, 'id' | 'userId' | 'timestamp'>,
    tasteHint?: { title?: string; isLive?: boolean; playlistTitle?: string }
  ) => void;
  clearListeningEvents: () => void;
  resetTasteProfile: () => void;
  getFrequencyData: (target: Uint8Array<ArrayBuffer>) => boolean;

  accentColor: string;
  demoTracks: Track[];
}

const STORAGE_KEYS = {
  liked: 'sona_local_liked_v1',
  playlists: 'sona_local_playlists_v1',
  events: 'sona_local_events_v1',
  trackCache: 'sona_track_meta_cache_v1',
  dynamicMode: 'justice_dynamic_mode_v1',
  robotMode: 'justice_robot_mode_v1',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const { user, authReady, eqPresetPref, updatePreferences } = useAuth();
  const uid = isFirebaseConfigured ? (user?.uid ?? null) : null;
  const isCloudSynced = Boolean(uid);

  const [activeScreen, setActiveScreen] = useState<AppScreen>('home');
  const [searchSeedQuery, setSearchSeedQuery] = useState('');
  const [focusedPlaylistId, setFocusedPlaylistId] = useState<string | null>(null);
  const [activeCatalogPlaylistSource, setActiveCatalogPlaylistSource] =
    useState<CatalogPlaylistSourceBadge | null>(null);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [volume, setVolumeState] = useState(0.72);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [eq, setEq] = useState<EqSettings>({ preset: 'flat', bassDb: 0, midDb: 0, trebleDb: 0 });
  const [sleepTimerSecLeft, setSleepTimerSecLeft] = useState<number | null>(null);
  const [isFullPlayerOpen, setFullPlayerOpen] = useState(false);
  const [playerPanel, setPlayerPanel] = useState<PlayerPanelTab>('now');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [broadcastLock, setBroadcastLockState] = useState(false);
  const [trackEndedNonce, setTrackEndedNonce] = useState(0);
  const [robotMode, setRobotModeState] = useState<'normal' | 'dynamic'>(() => {
    const saved = readStorage<string>(STORAGE_KEYS.robotMode, '');
    if (saved === 'normal' || saved === 'dynamic') return saved;
    return readStorage<boolean>(STORAGE_KEYS.dynamicMode, true) ? 'dynamic' : 'normal';
  });
  const dynamicMode = robotMode === 'dynamic';

  const [likedIds, setLikedIds] = useState<string[]>(() => readStorage<string[]>(STORAGE_KEYS.liked, []));
  const [playlists, setPlaylists] = useState<Playlist[]>(() => readStorage<Playlist[]>(STORAGE_KEYS.playlists, []));
  const [localFiles, setLocalFiles] = useState<Track[]>([]);
  const [recentEvents, setRecentEvents] = useState<ListeningEvent[]>(() =>
    readStorage<ListeningEvent[]>(STORAGE_KEYS.events, []).filter((evt) =>
      isHistoryEventType(evt.eventType)
    )
  );
  const [tasteProfile, setTasteProfile] = useState<TasteProfileData>(() => loadLocalTasteProfile());
  const [trackCache, setTrackCache] = useState<Record<string, Track>>(() =>
    readStorage<Record<string, Track>>(STORAGE_KEYS.trackCache, {})
  );
  const tasteSaveTimerRef = useRef<number | null>(null);
  const pendingTasteRef = useRef<TasteProfileData | null>(null);
  const fallbackVideoIdMapRef = useRef<Map<string, string>>(new Map());
  const androidYtDlpTrackIdsRef = useRef<Set<string>>(new Set());
  const ytdlpAvailableRef = useRef<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    const stopAndClearOnLock = () => {
      autoAdvanceSeqRef.current += 1;
      engineRef.current?.pause();
      ytRef.current?.stop();
      setIsPlaying(false);
      setIsBuffering(false);
      setBufferedPercent(0);
      setPositionSec(0);
      setDurationSec(0);
      setCurrentTrack(null);
      setQueue([]);
      setActiveCatalogPlaylistSource(null);
      setFullPlayerOpen(false);
      setPlayerError(null);
      setSleepTimerSecLeft(null);
      setLikedIds([]);
      setPlaylists([]);
      setRecentEvents([]);
      setLocalFiles([]);
      setTrackCache({});
    };

    if (getVersionGateState().locked) {
      stopAndClearOnLock();
    }

    const unsubGate = subscribeVersionGate((state) => {
      if (state.locked) {
        stopAndClearOnLock();
      }
    });

    (async () => {
      const resolvedVersion = await hydrateNativeAppVersion();
      if (cancelled) return;
      try {
        const r = await apiFetch('/api/client-config', { cache: 'no-store' });
        const cfg = (r.ok ? await r.json().catch(() => null) : null) as
          | (ClientConfigGateFields & {
              ytdlpAvailable?: boolean;
              allowOnDeviceExtractor?: boolean;
            })
          | null;
        if (cancelled) return;
        if (cfg) {
          ytdlpAvailableRef.current = Boolean(cfg.ytdlpAvailable);
          if (typeof cfg.allowOnDeviceExtractor === 'boolean') {
            setRemoteExtractorEnabled(cfg.allowOnDeviceExtractor);
          }
          evaluateClientConfigGate(cfg, resolvedVersion);
          return;
        }
        const infoRes = await apiFetch('/api/ytdlp-audio?mode=info');
        const info = (infoRes.ok ? await infoRes.json().catch(() => null) : null) as {
          ytdlpAvailable?: boolean;
        } | null;
        if (!cancelled) {
          ytdlpAvailableRef.current = Boolean(info?.ytdlpAvailable);
        }
      } catch {
        if (!cancelled) {
          ytdlpAvailableRef.current = false;
        }
      }
    })();

    return () => {
      cancelled = true;
      unsubGate();
    };
  }, []);

  const addLocalFiles = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    setLocalFiles((prev) => [...tracks, ...prev]);
  }, []);

  const setRobotMode = useCallback((mode: 'normal' | 'dynamic') => {
    setRobotModeState(mode);
    try {
      localStorage.setItem(STORAGE_KEYS.robotMode, JSON.stringify(mode));
      localStorage.setItem(STORAGE_KEYS.dynamicMode, JSON.stringify(mode === 'dynamic'));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleDynamicMode = useCallback(() => {
    setRobotModeState((prev) => {
      const next: 'normal' | 'dynamic' = prev === 'dynamic' ? 'normal' : 'dynamic';
      try {
        localStorage.setItem(STORAGE_KEYS.robotMode, JSON.stringify(next));
        localStorage.setItem(STORAGE_KEYS.dynamicMode, JSON.stringify(next === 'dynamic'));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const rememberTrack = useCallback((track: Track) => {
    if (track.providerId === 'youtube') {
      cacheYouTubeTracks([track]);
    }
    setTrackCache((prev) => {
      if (
        prev[track.id]?.streamUrl === track.streamUrl &&
        prev[track.id]?.title === track.title &&
        prev[track.id]?.artworkUrl === track.artworkUrl &&
        prev[track.id]?.durationSec === track.durationSec
      ) {
        return prev;
      }
      const next = { ...prev, [track.id]: track };
      const keys = Object.keys(next);
      if (keys.length > 200) {
        delete next[keys[0]];
      }
      try {
        localStorage.setItem(STORAGE_KEYS.trackCache, JSON.stringify(next));
      } catch {
        // Ignore quota
      }
      return next;
    });
  }, []);

  const engineRef = useRef<SonaAudioEngine | null>(null);
  const ytRef = useRef<YouTubePlayerController | null>(null);
  const broadcastLockRef = useRef(false);
  const beforePersonalPlayHandlerRef = useRef<(() => void) | null>(null);
  const externalTrackEndHandlerRef = useRef<((endedTrack: Track) => void) | null>(null);
  const beforeAutoAdvanceHandlerRef = useRef<(() => Promise<void> | void) | null>(null);
  const autoAdvanceSeqRef = useRef(0);
  const lastRoomEndRef = useRef<{ trackId: string; atMs: number } | null>(null);
  const stateRef = useRef({
    currentTrack,
    queue,
    shuffle,
    repeat,
    positionSec,
    uid,
    playlists,
    trackCache,
    recentEvents,
  });
  stateRef.current = {
    currentTrack,
    queue,
    shuffle,
    repeat,
    positionSec,
    uid,
    playlists,
    trackCache,
    recentEvents,
  };

  // Load persisted EQ preset from Firestore preferences when signed in
  useEffect(() => {
    if (!uid) return;
    const presetValues = EQ_PRESETS[eqPresetPref] ?? EQ_PRESETS.flat;
    const nextEq: EqSettings = {
      preset: eqPresetPref,
      bassDb: presetValues.bassDb,
      midDb: presetValues.midDb,
      trebleDb: presetValues.trebleDb,
    };
    setEq(nextEq);
    engineRef.current?.applyEq(nextEq);
  }, [uid, eqPresetPref]);

  // Load cloud library once per sign-in, and seed default playlists once per account or guest session
  useEffect(() => {
    if (!authReady) return;

    const populateSeededPlaylistTracks = async (
      seeded: Array<{ playlist: Playlist; seedQuery: string }>,
      activeUid: string | null,
      isCancelled: () => boolean
    ) => {
      if (seeded.length === 0) return;
      for (let i = 0; i < seeded.length; i += 2) {
        if (isCancelled()) return;
        const batch = seeded.slice(i, i + 2);
        await Promise.allSettled(
          batch.map(async ({ playlist, seedQuery }) => {
            try {
              const { status, data } = await searchCatalogue<Track>(seedQuery, 'tracks', 8, {
                provider: 'all',
                reason: 'playlist_seed',
                allowYoutubeFallback: false,
              });
              if (isCancelled() || status >= 400) return;
              const playable = (data.items ?? []).filter(
                (t) =>
                  !t.isLive &&
                  !t.isDemoSynth &&
                  (t.availability === 'full' || t.availability === 'embed_only' || t.availability === 'preview')
              );
              const picked = playable.slice(0, 5);
              if (picked.length === 0) return;

              picked.forEach(rememberTrack);
              const nextIds = picked.map((t) => t.id);

              setPlaylists((prev) =>
                prev.map((p) =>
                  p.id === playlist.id && p.trackIds.length === 0
                    ? { ...p, trackIds: nextIds, updatedAt: new Date().toISOString() }
                    : p
                )
              );

              if (activeUid) {
                await updateDoc(doc(db, 'users', activeUid, 'playlists', playlist.id), {
                  trackIds: nextIds,
                  updatedAt: serverTimestamp(),
                }).catch(() => undefined);
              }
            } catch {
              // Keep empty playlist ready if search provider is offline
            }
          })
        );
      }
    };

    if (!uid) {
      setLikedIds(readStorage<string[]>(STORAGE_KEYS.liked, []));
      const localPlaylists = readStorage<Playlist[]>(STORAGE_KEYS.playlists, []);
      if (!hasDefaultPlaylistsSeeded(null)) {
        markDefaultPlaylistsSeeded(null);
        const missing = buildMissingDefaultPlaylists(localPlaylists, 'local_preview');
        if (missing.length > 0) {
          const combined = [...localPlaylists, ...missing.map((m) => m.playlist)];
          setPlaylists(combined);
          let cancelledGuest = false;
          populateSeededPlaylistTracks(missing, null, () => cancelledGuest).catch(() => undefined);
          setRecentEvents(
            readStorage<ListeningEvent[]>(STORAGE_KEYS.events, []).filter((evt) =>
              isHistoryEventType(evt.eventType)
            )
          );
          setTasteProfile(loadLocalTasteProfile());
          return () => {
            cancelledGuest = true;
          };
        }
      }
      setPlaylists(localPlaylists);
      setRecentEvents(
        readStorage<ListeningEvent[]>(STORAGE_KEYS.events, []).filter((evt) =>
          isHistoryEventType(evt.eventType)
        )
      );
      setTasteProfile(loadLocalTasteProfile());
      return;
    }

    let cancelled = false;
    const loadCloudData = async () => {
      try {
        const [plSnap, likedSnap, evtSnap, tasteSnap] = await Promise.all([
          getDocs(
            query(
              collection(db, 'users', uid, 'playlists'),
              where('ownerId', '==', uid),
              orderBy('updatedAt', 'desc'),
              limit(50)
            )
          ),
          getDocs(
            query(
              collection(db, 'users', uid, 'likedTracks'),
              where('userId', '==', uid),
              limit(100)
            )
          ),
          getDocs(
            query(
              collection(db, 'users', uid, 'listeningEvents'),
              where('userId', '==', uid),
              orderBy('timestamp', 'desc'),
              limit(60)
            )
          ),
          getDoc(doc(db, 'tasteProfiles', uid)).catch(() => null),
        ]);

        if (cancelled) return;

        if (tasteSnap && tasteSnap.exists()) {
          setTasteProfile(normalizeTasteProfile(tasteSnap.data()));
        } else {
          setTasteProfile(createEmptyTasteProfile());
        }

        const loadedPlaylists: Playlist[] = plSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: data.id,
            ownerId: data.ownerId,
            title: data.title,
            description: data.description ?? '',
            isPublic: Boolean(data.isPublic),
            source: (data.source as Playlist['source']) ?? 'user',
            trackIds: Array.isArray(data.trackIds) ? data.trackIds : [],
            createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
            updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
          };
        });

        let finalPlaylists = loadedPlaylists;
        if (!hasDefaultPlaylistsSeeded(uid)) {
          markDefaultPlaylistsSeeded(uid);
          const missing = buildMissingDefaultPlaylists(loadedPlaylists, uid);
          if (missing.length > 0) {
            const batch = writeBatch(db);
            missing.forEach(({ playlist }) => {
              batch.set(doc(db, 'users', uid, 'playlists', playlist.id), {
                id: playlist.id,
                ownerId: uid,
                title: playlist.title,
                description: playlist.description,
                isPublic: false,
                source: 'user',
                trackIds: [],
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            });
            await batch.commit().catch(() => undefined);
            if (cancelled) return;
            finalPlaylists = [...loadedPlaylists, ...missing.map((m) => m.playlist)];
            populateSeededPlaylistTracks(missing, uid, () => cancelled).catch(() => undefined);
          }
        }

        setPlaylists(finalPlaylists);

        const likedTrackDocs = likedSnap.docs.map((d) => d.data());
        const nextLikedIds = likedTrackDocs.map((d) => String(d.trackId));
        setLikedIds(nextLikedIds);

        // Hydrate any liked or playlist tracks missing from local trackCache
        const cachedNow = readStorage<Record<string, Track>>(STORAGE_KEYS.trackCache, {});
        const demoIdSet = new Set(AUDIO_ENGINE_DEMO_TRACKS.map((t) => t.id));
        const toHydrate: Array<{ fullId: string; providerId: string; providerTrackId: string }> = [];
        const queuedHydrateIds = new Set<string>();

        const queueHydrateId = (fullId: string, rawProvider = '', explicitProviderTrackId = '') => {
          if (!fullId || cachedNow[fullId] || demoIdSet.has(fullId) || queuedHydrateIds.has(fullId)) return;
          if (rawProvider === 'local_file' || rawProvider === 'local' || rawProvider === 'demo') return;
          const prefixMatch = fullId.match(/^(youtube|yt|audius|jamendo|archive|radio|itunes)_(.+)$/);
          const providerId =
            rawProvider || (prefixMatch ? (prefixMatch[1] === 'yt' ? 'youtube' : prefixMatch[1]) : '');
          const providerTrackId = explicitProviderTrackId || (prefixMatch ? prefixMatch[2] : fullId);
          if (!providerId || !providerTrackId) return;

          if (providerId === 'youtube') {
            const ytCached = getCachedYouTubeTrack(providerTrackId);
            if (ytCached) {
              rememberTrack(ytCached);
              return;
            }
          }
          queuedHydrateIds.add(fullId);
          toHydrate.push({ fullId, providerId, providerTrackId });
        };

        for (const d of likedTrackDocs) {
          const fullId = String(d.trackId ?? '');
          if (!fullId || cachedNow[fullId] || demoIdSet.has(fullId)) continue;
          const rawProvider = String(d.providerId ?? '').trim();
          const explicitProviderTrackId = typeof d.providerTrackId === 'string' ? d.providerTrackId.trim() : '';

          if (rawProvider === 'youtube') {
            const ytId = explicitProviderTrackId || fullId.replace(/^(youtube|yt)_/, '');
            const ytCached = getCachedYouTubeTrack(ytId);
            if (ytCached) {
              rememberTrack(ytCached);
              continue;
            }
            if (
              typeof d.title === 'string' &&
              typeof d.artist === 'string' &&
              (typeof d.artworkUrl === 'string' || typeof d.durationSec === 'number')
            ) {
              rememberTrack({
                id: fullId,
                providerId: 'youtube',
                providerTrackId: ytId,
                title: d.title,
                artist: d.artist,
                album: 'YouTube Music',
                artworkUrl: typeof d.artworkUrl === 'string' && d.artworkUrl ? d.artworkUrl : undefined,
                durationSec: typeof d.durationSec === 'number' ? d.durationSec : 0,
                genre: typeof d.genre === 'string' && d.genre ? d.genre : 'Music',
                mood: typeof d.mood === 'string' && d.mood ? d.mood : undefined,
                availability: 'embed_only',
                streamUrl: `https://www.youtube.com/embed/${ytId}`,
                licenseInfo: 'Official embedded YouTube Music player',
                attribution: 'Music via YouTube',
                isDemoSynth: false,
              });
              continue;
            }
          }

          queueHydrateId(fullId, rawProvider, explicitProviderTrackId);
        }

        for (const pl of finalPlaylists) {
          for (const tid of pl.trackIds) {
            queueHydrateId(tid);
          }
        }

        if (toHydrate.length > 0) {
          Promise.allSettled(
            toHydrate.slice(0, 24).map((item) => fetchTrackById(item.providerId, item.providerTrackId))
          )
            .then((settled) => {
              if (cancelled) return;
              settled.forEach((res) => {
                if (res.status === 'fulfilled' && res.value) {
                  rememberTrack(res.value);
                }
              });
            })
            .catch(() => undefined);
        }

        setRecentEvents(
          evtSnap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: data.id,
                userId: data.userId,
                providerId: data.providerId,
                trackId: data.trackId,
                eventType: data.eventType,
                progressSec: data.progressSec,
                durationSec: data.durationSec,
                genre: data.genre,
                artist: data.artist,
                mood: data.mood,
                query: data.query,
                playlistTitle: data.playlistTitle,
                trackTitle: data.trackTitle,
                timestamp: data.timestamp?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
              } as ListeningEvent;
            })
            .filter((evt) => isHistoryEventType(evt.eventType))
        );
      } catch (error) {
        if (!cancelled) {
          handleFirestoreError(error, OperationType.LIST, `users/${uid}`);
        }
      }
    };

    loadCloudData().catch(() => {
      if (!cancelled) {
        setPlayerError('Could not load your synced library from Firestore.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [authReady, uid, rememberTrack]);

  // Persist guest mode changes locally
  useEffect(() => {
    if (uid) return;
    try {
      localStorage.setItem(STORAGE_KEYS.liked, JSON.stringify(likedIds));
    } catch {
      // Ignore storage quota errors
    }
  }, [likedIds, uid]);

  useEffect(() => {
    if (uid) return;
    try {
      localStorage.setItem(STORAGE_KEYS.playlists, JSON.stringify(playlists));
    } catch {
      // Ignore storage quota errors
    }
  }, [playlists, uid]);

  useEffect(() => {
    if (uid) return;
    try {
      localStorage.setItem(STORAGE_KEYS.events, JSON.stringify(recentEvents.slice(0, 120)));
    } catch {
      // Ignore storage quota errors
    }
  }, [recentEvents, uid]);

  useEffect(() => {
    if (uid) return;
    saveLocalTasteProfile(tasteProfile);
  }, [tasteProfile, uid]);

  useEffect(() => {
    return () => {
      if (tasteSaveTimerRef.current !== null) {
        window.clearTimeout(tasteSaveTimerRef.current);
      }
    };
  }, []);

  const scheduleCloudTasteSave = useCallback((activeUid: string, nextProfile: TasteProfileData) => {
    pendingTasteRef.current = nextProfile;
    if (tasteSaveTimerRef.current !== null) {
      window.clearTimeout(tasteSaveTimerRef.current);
    }
    tasteSaveTimerRef.current = window.setTimeout(() => {
      const payload = pendingTasteRef.current;
      tasteSaveTimerRef.current = null;
      if (!payload) return;
      setDoc(doc(db, 'tasteProfiles', activeUid), {
        userId: activeUid,
        scores: payload.scores,
        totalSignals: payload.totalSignals,
        updatedAt: serverTimestamp(),
      }).catch((error) => {
        try {
          handleFirestoreError(error, OperationType.WRITE, `tasteProfiles/${activeUid}`);
        } catch {
          // Logged cleanly
        }
      });
    }, 1500);
  }, []);

  const recordEvent = useCallback(
    (
      event: Omit<ListeningEvent, 'id' | 'userId' | 'timestamp'>,
      tasteHint?: { title?: string; isLive?: boolean; playlistTitle?: string }
    ) => {
      const activeUid = stateRef.current.uid;
      const id = `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      // Emit anonymous playback / mood telemetry for platform analytics
      if (event.eventType === 'track_started' || event.eventType === 'track_replayed') {
        const moods = inferTasteCategories({
          title: tasteHint?.title || event.trackTitle,
          artist: event.artist,
          genre: event.genre,
          mood: event.mood,
          playlistTitle: tasteHint?.playlistTitle || event.playlistTitle,
          providerId: event.providerId,
          isLive: tasteHint?.isLive,
        });
        trackAnalyticsEvent({
          type: 'track_play',
          uid: activeUid,
          trackId: event.trackId,
          title: tasteHint?.title || event.trackTitle || event.trackId,
          artist: event.artist || 'Unknown Artist',
          providerId: event.providerId,
          moods,
          isLive: tasteHint?.isLive,
        });
      }

      // Update weighted mood/category preferences with gentle decay
      setTasteProfile((prev) => {
        const { next, changed } = applyTasteSignal(prev, event.eventType, {
          title: tasteHint?.title,
          isLive: tasteHint?.isLive,
          playlistTitle: tasteHint?.playlistTitle,
          providerId: event.providerId,
          genre: event.genre,
          artist: event.artist,
          mood: event.mood,
          query: event.query,
        });
        if (!changed) return prev;
        if (activeUid) {
          scheduleCloudTasteSave(activeUid, next);
        }
        return next;
      });

      // Library History only stores explicit searches and playlist additions
      if (!isHistoryEventType(event.eventType)) {
        return;
      }

      const entry: ListeningEvent = {
        ...event,
        id,
        userId: activeUid ?? 'local_preview',
        timestamp: new Date().toISOString(),
      };
      setRecentEvents((prev) => [entry, ...prev].slice(0, 120));

      if (activeUid) {
        const docData: Record<string, unknown> = {
          id,
          userId: activeUid,
          providerId: event.providerId.slice(0, 64),
          trackId: event.trackId.slice(0, 160),
          eventType: event.eventType,
          timestamp: serverTimestamp(),
        };
        if (typeof event.progressSec === 'number' && Number.isFinite(event.progressSec)) {
          docData.progressSec = Math.max(0, Math.min(86400, event.progressSec));
        }
        if (typeof event.durationSec === 'number' && Number.isFinite(event.durationSec)) {
          docData.durationSec = Math.max(0, Math.min(86400, event.durationSec));
        }
        if (event.genre) docData.genre = event.genre.slice(0, 60);
        if (event.artist) docData.artist = event.artist.slice(0, 120);
        if (event.mood) docData.mood = event.mood.slice(0, 40);
        if (event.query) docData.query = event.query.slice(0, 160);
        if (event.playlistTitle) docData.playlistTitle = event.playlistTitle.slice(0, 80);
        if (event.trackTitle) docData.trackTitle = event.trackTitle.slice(0, 160);

        setDoc(doc(db, 'users', activeUid, 'listeningEvents', id), docData).catch((error) => {
          try {
            handleFirestoreError(error, OperationType.CREATE, `users/${activeUid}/listeningEvents/${id}`);
          } catch {
            // Already logged cleanly
          }
        });
      }
    },
    [scheduleCloudTasteSave]
  );

  const handleTrackEnd = useCallback(() => {
    const { currentTrack: track, queue: q, shuffle: shuf, repeat: rep } = stateRef.current;
    if (track && externalTrackEndHandlerRef.current) {
      const now = Date.now();
      const prev = lastRoomEndRef.current;
      if (prev && prev.trackId === track.id && now - prev.atMs < 2500) {
        return;
      }
      lastRoomEndRef.current = { trackId: track.id, atMs: now };
      setTrackEndedNonce((n) => n + 1);
      recordEvent(
        {
          providerId: track.providerId,
          trackId: track.id,
          eventType: 'track_completed',
          durationSec: track.durationSec,
          progressSec: track.durationSec,
          genre: track.genre,
          artist: track.artist,
          mood: track.mood,
        },
        { title: track.title, isLive: track.isLive }
      );
      externalTrackEndHandlerRef.current(track);
      return;
    }

    if (track) {
      recordEvent(
        {
          providerId: track.providerId,
          trackId: track.id,
          eventType: 'track_completed',
          durationSec: track.durationSec,
          progressSec: track.durationSec,
          genre: track.genre,
          artist: track.artist,
          mood: track.mood,
        },
        { title: track.title, isLive: track.isLive }
      );
    }

    if (!track || q.length === 0) {
      setIsPlaying(false);
      return;
    }

    const runWithPreArm = (fn: () => void) => {
      const seq = ++autoAdvanceSeqRef.current;
      setTrackEndedNonce((n) => n + 1);
      const preArm = beforeAutoAdvanceHandlerRef.current;
      if (!preArm) {
        fn();
        return;
      }
      Promise.resolve()
        .then(() => preArm())
        .catch(() => undefined)
        .finally(() => {
          if (autoAdvanceSeqRef.current !== seq) return;
          fn();
        });
    };

    if (rep === 'one') {
      runWithPreArm(() => {
        setPositionSec(0);
        if (track.availability === 'embed_only') {
          ytRef.current?.seek(0);
          ytRef.current?.play();
        } else {
          engineRef.current?.loadAndPlay(track, 0);
        }
        recordEvent(
          {
            providerId: track.providerId,
            trackId: track.id,
            eventType: 'track_replayed',
            durationSec: track.durationSec,
            progressSec: 0,
            genre: track.genre,
            artist: track.artist,
            mood: track.mood,
          },
          { title: track.title, isLive: track.isLive }
        );
        setIsPlaying(true);
      });
      return;
    }

    const collectPlaylistLoopIds = () => {
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const pl of stateRef.current.playlists) {
        for (const id of pl.trackIds) {
          if (id && !seen.has(id)) {
            seen.add(id);
            ordered.push(id);
          }
        }
      }
      return ordered;
    };

    const startNext = (next: Track, nextQueue?: Track[]) => {
      runWithPreArm(() => {
        if (nextQueue) {
          setQueue(nextQueue);
        }
        setCurrentTrack(next);
        setPositionSec(0);
        setDurationSec(next.durationSec);
        setBufferedPercent(next.isDemoSynth ? 100 : 0);
        setIsBuffering(!next.isDemoSynth);
        if (next.availability === 'embed_only') {
          engineRef.current?.pause();
        } else {
          ytRef.current?.stop();
          engineRef.current?.loadAndPlay(next, 0);
        }
        setIsPlaying(true);
      });
    };

    const idx = q.findIndex((t) => t.id === track.id);
    if (shuf && q.length > 1) {
      const candidates = q.filter((t) => t.id !== track.id);
      startNext(candidates[Math.floor(Math.random() * candidates.length)]);
      return;
    }

    if (idx >= 0 && idx < q.length - 1) {
      startNext(q[idx + 1]);
      return;
    }

    // Queue ended: automatically continue by looping through all saved playlist(s) with zero prompt!
    const loopIds = collectPlaylistLoopIds();
    if (loopIds.length > 0) {
      const cache = stateRef.current.trackCache;
      const cachedLoop = loopIds.map((id) => cache[id]).filter((t): t is Track => Boolean(t));

      if (cachedLoop.length > 0) {
        const posInLoop = cachedLoop.findIndex((t) => t.id === track.id);
        const nextIdx = posInLoop >= 0 ? (posInLoop + 1) % cachedLoop.length : 0;
        startNext(cachedLoop[nextIdx], cachedLoop);

        // Lazily hydrate any uncached playlist IDs in the background for upcoming loop cycles
        const missingIds = loopIds.filter((id) => !cache[id]).slice(0, 12);
        if (missingIds.length > 0) {
          Promise.allSettled(
            missingIds
              .map((fullId) => {
                const match = fullId.match(/^(youtube|yt|audius|jamendo|archive|radio|itunes)_(.+)$/);
                if (!match) return null;
                return fetchTrackById(match[1] === 'yt' ? 'youtube' : match[1], match[2]);
              })
              .filter((p): p is Promise<Track | null> => Boolean(p))
          ).then((settled) => {
            settled.forEach((res) => {
              if (res.status === 'fulfilled' && res.value) rememberTrack(res.value);
            });
          });
        }
        return;
      }

      // Cold cache: fetch first batch of saved playlist tracks and start looping immediately
      const toFetch = loopIds
        .map((fullId) => {
          const match = fullId.match(/^(youtube|yt|audius|jamendo|archive|radio|itunes)_(.+)$/);
          if (!match) return null;
          return {
            providerId: match[1] === 'yt' ? 'youtube' : match[1],
            providerTrackId: match[2],
          };
        })
        .filter((x): x is { providerId: string; providerTrackId: string } => Boolean(x))
        .slice(0, 12);

      if (toFetch.length > 0) {
        Promise.allSettled(
          toFetch.map((item) => fetchTrackById(item.providerId, item.providerTrackId))
        )
          .then((settled) => {
            const loaded = settled
              .map((res) => (res.status === 'fulfilled' ? res.value : null))
              .filter((t): t is Track => Boolean(t));
            if (loaded.length === 0) {
              setIsPlaying(false);
              return;
            }
            loaded.forEach(rememberTrack);
            startNext(loaded[0], loaded);
          })
          .catch(() => setIsPlaying(false));
        return;
      }
    }

    if (rep === 'all') {
      startNext(q[0]);
      return;
    }

    setIsPlaying(false);
  }, [recordEvent, rememberTrack]);

  useEffect(() => {
    const engine = new SonaAudioEngine({
      onTimeUpdate: (pos, dur) => {
        const active = stateRef.current.currentTrack;
        if (active?.availability === 'embed_only') return;
        if (active && pos >= 1.5 && androidYtDlpTrackIdsRef.current.has(active.id)) {
          recordOnDeviceYtDlpSuccess();
        }
        setPositionSec(pos);
        if (dur > 0) setDurationSec(dur);
      },
      onBufferUpdate: (pct, buffering) => {
        if (stateRef.current.currentTrack?.availability === 'embed_only') return;
        setBufferedPercent(pct);
        setIsBuffering(buffering);
      },
      onEnded: () => {
        if (stateRef.current.currentTrack?.availability === 'embed_only') return;
        handleTrackEnd();
      },
      onError: (msg) => {
        const active = stateRef.current.currentTrack;
        if (active?.availability === 'embed_only') return;
        if (active && androidYtDlpTrackIdsRef.current.has(active.id) && !/tap play once/i.test(msg)) {
          androidYtDlpTrackIdsRef.current.delete(active.id);
          recordOnDeviceYtDlpFailure(msg);
        }
        // If direct/HLS/on-device audio failed (and wasn't just a tap-to-enable prompt), seamlessly switch to YouTube fallback.
        const fallbackYt = active ? fallbackVideoIdMapRef.current.get(active.id) : undefined;
        if (
          active &&
          fallbackYt &&
          !/tap play once/i.test(msg)
        ) {
          fallbackVideoIdMapRef.current.delete(active.id);
          const ytTrack: Track = {
            ...active,
            providerId: 'youtube',
            providerTrackId: fallbackYt,
            availability: 'embed_only',
            streamUrl: `https://www.youtube.com/embed/${fallbackYt}`,
          };
          rememberTrack(ytTrack);
          setPlayerError(null);
          setCurrentTrack(ytTrack);
          setIsBuffering(false);
          setIsPlaying(true);
          ytRef.current?.setPendingSeek(null);
          return;
        }
        setPlayerError(msg);
        setIsPlaying(false);
        setIsBuffering(false);
        trackAnalyticsEvent({ type: 'device_error', uid: stateRef.current.uid, kind: 'audio' });
      },
    });
    engineRef.current = engine;

    const yt = new YouTubePlayerController({
      onStateChange: (state) => {
        if (stateRef.current.currentTrack?.availability !== 'embed_only') return;
        if (state === 'playing') {
          setIsPlaying(true);
          setIsBuffering(false);
        } else if (state === 'buffering') {
          setIsBuffering(true);
        } else if (state === 'paused') {
          setIsPlaying(false);
          setIsBuffering(false);
        } else if (state === 'ended') {
          setIsBuffering(false);
          handleTrackEnd();
        }
      },
      onTimeUpdate: (pos, dur) => {
        if (stateRef.current.currentTrack?.availability !== 'embed_only') return;
        setPositionSec(pos);
        if (dur > 0) setDurationSec(dur);
      },
      onBufferUpdate: (pct, buffering) => {
        if (stateRef.current.currentTrack?.availability !== 'embed_only') return;
        setBufferedPercent(pct);
        setIsBuffering(buffering);
      },
      onError: (msg) => {
        if (stateRef.current.currentTrack?.availability !== 'embed_only') return;
        setPlayerError(msg);
        setIsPlaying(false);
        setIsBuffering(false);
        trackAnalyticsEvent({ type: 'device_error', uid: stateRef.current.uid, kind: 'audio' });
      },
    });
    ytRef.current = yt;

    return () => {
      engine.dispose();
      engineRef.current = null;
      yt.dispose();
      ytRef.current = null;
    };
  }, [handleTrackEnd]);

  useEffect(() => {
    if (!isPlaying || !currentTrack) return;
    const id = window.setInterval(() => {
      trackAnalyticsEvent({
        type: 'listen_time',
        uid: stateRef.current.uid,
        seconds: 15,
      });
    }, 15000);
    return () => window.clearInterval(id);
  }, [isPlaying, currentTrack?.id]);

  const attachYouTubeIframe = useCallback((el: HTMLIFrameElement | null) => {
    ytRef.current?.attachIframe(el);
  }, []);

  useEffect(() => {
    if (sleepTimerSecLeft === null) return;
    if (broadcastLockRef.current) {
      setSleepTimerSecLeft(null);
      return;
    }
    if (sleepTimerSecLeft <= 0) {
      engineRef.current?.pause();
      ytRef.current?.pause();
      setIsPlaying(false);
      setSleepTimerSecLeft(null);
      return;
    }
    const id = window.setInterval(() => {
      setSleepTimerSecLeft((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimerSecLeft]);

  const setBroadcastLock = useCallback((locked: boolean) => {
    broadcastLockRef.current = locked;
    setBroadcastLockState(locked);
    if (locked) {
      setPlaybackRateState(1);
      engineRef.current?.setPlaybackRate(1);
      setSleepTimerSecLeft(null);
    }
  }, []);

  const setBeforePersonalPlayHandler = useCallback((handler: (() => void) | null) => {
    beforePersonalPlayHandlerRef.current = handler;
  }, []);

  const closeEmbedTrack = useCallback(() => {
    if (broadcastLockRef.current) return;
    engineRef.current?.pause();
    ytRef.current?.stop();
    setIsPlaying(false);
    setIsBuffering(false);
    setBufferedPercent(0);
    setCurrentTrack(null);
    setActiveCatalogPlaylistSource(null);
    setFullPlayerOpen(false);
  }, []);

  const playTrack = useCallback(
    (
      track: Track,
      newQueue?: Track[],
      options?: {
        startAtSec?: number;
        fromRoom?: boolean;
        playlistId?: string;
        playlistTitle?: string;
        preserveQueue?: boolean;
      }
    ) => {
      if (getVersionGateState().locked) return;
      if (!options?.fromRoom && broadcastLockRef.current) {
        beforePersonalPlayHandlerRef.current?.();
      }
      autoAdvanceSeqRef.current += 1;

      setPlayerError(null);

      // Playlist-first playback: check user playlists before relying on external/search queues
      let effectiveTrack = track;
      let effectiveQueue = newQueue;
      let matchedPlaylistTitle = options?.playlistTitle;

      if (!options?.fromRoom && !options?.preserveQueue && !track.isLive && !track.isDemoSynth) {
        const playlistHit = findSongInUserPlaylists(
          track,
          stateRef.current.playlists,
          stateRef.current.trackCache,
          stateRef.current.recentEvents,
          options?.playlistId
        );
        if (!options?.playlistId) {
          trackAnalyticsEvent({
            type: 'playlist_lookup',
            uid: stateRef.current.uid,
            hit: Boolean(playlistHit),
          });
        }
        if (playlistHit) {
          effectiveTrack = playlistHit.track;
          effectiveQueue = playlistHit.queue;
          matchedPlaylistTitle = playlistHit.playlist.title;
        }
      }

      rememberTrack(effectiveTrack);
      if (effectiveQueue) {
        effectiveQueue.forEach(rememberTrack);
        setQueue(effectiveQueue);
      } else {
        setQueue((prev) =>
          prev.some((t) => t.id === effectiveTrack.id) ? prev : [...prev, effectiveTrack]
        );
      }

      const rawStart = options?.startAtSec ?? 0;
      const startAtSec =
        !effectiveTrack.isLive && Number.isFinite(rawStart) && rawStart > 0.5 ? rawStart : 0;
      const alreadyLoadedSameTrack = stateRef.current.currentTrack?.id === effectiveTrack.id;

      setCurrentTrack(effectiveTrack);
      setPositionSec(startAtSec);
      setDurationSec(effectiveTrack.durationSec);
      setBufferedPercent(effectiveTrack.isDemoSynth ? 100 : 0);
      setIsBuffering(!effectiveTrack.isDemoSynth);

      if (effectiveTrack.availability === 'embed_only') {
        engineRef.current?.pause();
        ytRef.current?.setPendingSeek(startAtSec > 0.5 ? startAtSec : null);
        if (alreadyLoadedSameTrack && startAtSec > 0.5) {
          ytRef.current?.seek(startAtSec);
          ytRef.current?.play();
        }
        setIsPlaying(true);
      } else if (
        !effectiveTrack.isDemoSynth &&
        !effectiveTrack.isLive &&
        effectiveTrack.providerId !== 'local' &&
        !effectiveTrack.streamUrl
      ) {
        // Unlock shared <audio> element synchronously within the user gesture before async fetch
        engineRef.current?.unlock();
        ytRef.current?.stop();
        engineRef.current?.pause();
        setIsBuffering(true);
        setIsPlaying(true);
        const resolveId = effectiveTrack.id;
        const params = new URLSearchParams({
          title: effectiveTrack.title,
          artist: effectiveTrack.artist,
          duration: String(effectiveTrack.durationSec || 0),
          broad: '1',
        });
        apiFetch(`/api/full-audio?${params.toString()}`)
          .then((r) => r.json())
          .then((data: {
            ok?: boolean;
            proxiedAudioUrl?: string | null;
            directAudioUrl?: string | null;
            directAudioIsHls?: boolean;
            directAudioCandidates?: Array<{
              url?: string;
              proxiedUrl?: string;
              isHls?: boolean;
            }>;
            primaryVideoId?: string | null;
            durationSec?: number | null;
          }) => {
            if (stateRef.current.currentTrack?.id !== resolveId) return;
            if (data?.primaryVideoId) {
              fallbackVideoIdMapRef.current.set(resolveId, data.primaryVideoId);
            } else {
              fallbackVideoIdMapRef.current.delete(resolveId);
            }

            const isM3u8 = (u?: string | null) => Boolean(u && /\.m3u8(\?|$)/i.test(u));
            const nonHlsCandidate = Array.isArray(data?.directAudioCandidates)
              ? data.directAudioCandidates.find((c) => c?.proxiedUrl && !c.isHls && !isM3u8(c.url))
              : undefined;
            // Tier 1 (non-HLS direct) & Tier 2 (HLS via hls.js)
            const rawDirectUrl = nonHlsCandidate?.proxiedUrl || data?.proxiedAudioUrl || null;
            const preferredDirectUrl = rawDirectUrl ? resolveApiUrl(rawDirectUrl) : null;

            const startYouTubeEmbedFallback = (videoId: string) => {
              fallbackVideoIdMapRef.current.delete(resolveId);
              androidYtDlpTrackIdsRef.current.delete(resolveId);
              const ytTrack: Track = {
                ...effectiveTrack,
                providerId: 'youtube',
                providerTrackId: videoId,
                availability: 'embed_only',
                streamUrl: `https://www.youtube.com/embed/${videoId}`,
              };
              rememberTrack(ytTrack);
              setCurrentTrack(ytTrack);
              setIsBuffering(false);
              ytRef.current?.setPendingSeek(startAtSec > 0.5 ? startAtSec : null);
            };

            const startServerYtDlpOrEmbed = (videoId: string) => {
              // Tier 4: Cloud/VPS server-side yt-dlp audio-only (when installed on host)
              if (ytdlpAvailableRef.current === true) {
                const ytParams = new URLSearchParams({
                  videoId,
                  title: effectiveTrack.title,
                  artist: effectiveTrack.artist,
                  duration: String(Math.round(effectiveTrack.durationSec || 0)),
                });
                const audioOnlyTrack: Track = {
                  ...effectiveTrack,
                  streamUrl: resolveApiUrl(`/api/ytdlp-audio?${ytParams.toString()}`),
                  availability: 'full',
                };
                rememberTrack(audioOnlyTrack);
                setCurrentTrack(audioOnlyTrack);
                engineRef.current?.loadAndPlay(audioOnlyTrack, startAtSec);
                return;
              }
              // Tier 5: Official YouTube embedded player fallback (resilient against signature changes)
              startYouTubeEmbedFallback(videoId);
            };

            if (preferredDirectUrl) {
              androidYtDlpTrackIdsRef.current.delete(resolveId);
              const resolved: Track = {
                ...effectiveTrack,
                streamUrl: preferredDirectUrl,
                availability: 'full',
                durationSec: data.durationSec && data.durationSec > 0 ? Math.round(data.durationSec) : effectiveTrack.durationSec,
              };
              rememberTrack(resolved);
              setCurrentTrack(resolved);
              if (resolved.durationSec > 0) setDurationSec(resolved.durationSec);
              engineRef.current?.loadAndPlay(resolved, startAtSec);
            } else if (data?.primaryVideoId) {
              const videoId = data.primaryVideoId;
              // Tier 3: On-device Android yt-dlp bridge (VidMate-style phone-IP extraction)
              // Guarded by self-healing circuit breaker + remote kill switch
              if (isAndroidYtDlpAvailable() && canUseOnDeviceYtDlp()) {
                resolveAndroidYtDlpAudioUrl({
                  videoId,
                  query: `${effectiveTrack.title} ${effectiveTrack.artist}`.trim(),
                  title: effectiveTrack.title,
                  artist: effectiveTrack.artist,
                  durationSec: effectiveTrack.durationSec,
                })
                  .then((res) => {
                    if (stateRef.current.currentTrack?.id !== resolveId) return;
                    if (res.url) {
                      androidYtDlpTrackIdsRef.current.add(resolveId);
                      const nativeTrack: Track = {
                        ...effectiveTrack,
                        streamUrl: res.url,
                        availability: 'full',
                      };
                      rememberTrack(nativeTrack);
                      setCurrentTrack(nativeTrack);
                      engineRef.current?.loadAndPlay(nativeTrack, startAtSec);
                      return;
                    }
                    recordOnDeviceYtDlpFailure(res.error || 'android_resolve_failed');
                    startServerYtDlpOrEmbed(videoId);
                  })
                  .catch(() => {
                    if (stateRef.current.currentTrack?.id !== resolveId) return;
                    recordOnDeviceYtDlpFailure('android_resolve_exception');
                    startServerYtDlpOrEmbed(videoId);
                  });
                return;
              }

              startServerYtDlpOrEmbed(videoId);
            } else {
              setIsBuffering(false);
              setIsPlaying(false);
              setPlayerError('Could not find a playable full stream for this track right now.');
            }
          })
          .catch(() => {
            if (stateRef.current.currentTrack?.id !== resolveId) return;
            setIsBuffering(false);
            setIsPlaying(false);
            setPlayerError('Unable to reach the audio stream resolver.');
          });
      } else {
        ytRef.current?.setPendingSeek(null);
        ytRef.current?.stop();
        engineRef.current?.loadAndPlay(effectiveTrack, startAtSec);
        setIsPlaying(true);
      }

      recordEvent(
        {
          providerId: effectiveTrack.providerId,
          trackId: effectiveTrack.id,
          eventType: alreadyLoadedSameTrack && !options?.fromRoom ? 'track_replayed' : 'track_started',
          durationSec: effectiveTrack.durationSec,
          progressSec: startAtSec,
          genre: effectiveTrack.genre,
          artist: effectiveTrack.artist,
          mood: effectiveTrack.mood,
        },
        {
          title: effectiveTrack.title,
          isLive: effectiveTrack.isLive,
          playlistTitle: matchedPlaylistTitle,
        }
      );
    },
    [recordEvent, rememberTrack]
  );

  const pausePlayback = useCallback((force = false) => {
    if (!force && broadcastLockRef.current) return;
    const track = stateRef.current.currentTrack;
    if (!track) {
      setIsPlaying(false);
      return;
    }
    if (track.availability === 'embed_only') {
      ytRef.current?.pause();
    } else {
      engineRef.current?.pause();
    }
    setIsPlaying(false);
  }, []);

  const resumePlayback = useCallback(() => {
    const track = stateRef.current.currentTrack;
    if (!track) return;
    setPlayerError(null);
    if (track.availability === 'embed_only') {
      ytRef.current?.play();
    } else {
      engineRef.current?.resume();
    }
    setIsPlaying(true);
  }, []);

  const setExternalTrackEndHandler = useCallback(
    (handler: ((endedTrack: Track) => void) | null) => {
      externalTrackEndHandlerRef.current = handler;
    },
    []
  );

  const setBeforeAutoAdvanceHandler = useCallback(
    (handler: (() => Promise<void> | void) | null) => {
      beforeAutoAdvanceHandlerRef.current = handler;
    },
    []
  );

  const togglePlayPause = useCallback(() => {
    if (!currentTrack || broadcastLockRef.current) return;
    setPlayerError(null);
    if (currentTrack.availability === 'embed_only') {
      if (isPlaying) {
        ytRef.current?.pause();
        setIsPlaying(false);
      } else {
        ytRef.current?.play();
        setIsPlaying(true);
      }
      return;
    }
    if (isPlaying) {
      engineRef.current?.pause();
      setIsPlaying(false);
    } else {
      engineRef.current?.resume();
      setIsPlaying(true);
    }
  }, [currentTrack, isPlaying]);

  const nextTrack = useCallback(() => {
    if (broadcastLockRef.current) return;
    const { currentTrack: track, queue: q, shuffle: shuf, positionSec: pos } = stateRef.current;
    if (!track || q.length === 0) return;

    if (pos > 2 && pos < track.durationSec * 0.75) {
      recordEvent(
        {
          providerId: track.providerId,
          trackId: track.id,
          eventType: 'track_skipped',
          progressSec: pos,
          durationSec: track.durationSec,
          genre: track.genre,
          artist: track.artist,
          mood: track.mood,
        },
        { title: track.title, isLive: track.isLive }
      );
    }

    if (shuf && q.length > 1) {
      const others = q.filter((t) => t.id !== track.id);
      playTrack(others[Math.floor(Math.random() * others.length)]);
      return;
    }

    const idx = q.findIndex((t) => t.id === track.id);
    if (idx >= 0 && idx < q.length - 1) {
      playTrack(q[idx + 1]);
      return;
    }

    // If at the end of a single-song queue, jump straight into the user's saved playlist(s) loop!
    const { playlists: pls, trackCache: cache } = stateRef.current;
    const seen = new Set<string>();
    const loopTracks: Track[] = [];
    for (const pl of pls) {
      for (const id of pl.trackIds) {
        if (id && !seen.has(id) && cache[id]) {
          seen.add(id);
          loopTracks.push(cache[id]);
        }
      }
    }
    if (loopTracks.length > 0) {
      const posInLoop = loopTracks.findIndex((t) => t.id === track.id);
      const nextIdx = posInLoop >= 0 ? (posInLoop + 1) % loopTracks.length : 0;
      playTrack(loopTracks[nextIdx], loopTracks);
      return;
    }

    const next = q[(idx + 1) % q.length];
    playTrack(next);
  }, [playTrack, recordEvent]);

  const prevTrack = useCallback(() => {
    if (broadcastLockRef.current) return;
    const { currentTrack: track, queue: q, positionSec: pos } = stateRef.current;
    if (!track) return;
    if (pos > 4 || q.length <= 1) {
      if (track.availability === 'embed_only') {
        ytRef.current?.seek(0);
      } else {
        engineRef.current?.seek(0);
      }
      setPositionSec(0);
      return;
    }
    const idx = q.findIndex((t) => t.id === track.id);
    const prev = q[(idx - 1 + q.length) % q.length];
    playTrack(prev);
  }, [playTrack]);

  const applySeekInternal = useCallback((sec: number) => {
    if (stateRef.current.currentTrack?.availability === 'embed_only') {
      ytRef.current?.seek(sec);
    } else {
      engineRef.current?.seek(sec);
    }
    setPositionSec(sec);
  }, []);

  const seek = useCallback(
    (sec: number) => {
      if (broadcastLockRef.current) return;
      applySeekInternal(sec);
    },
    [applySeekInternal]
  );

  const syncSeek = useCallback(
    (sec: number) => {
      applySeekInternal(sec);
    },
    [applySeekInternal]
  );

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setVolumeState(clamped);
    setIsMuted(clamped === 0);
    engineRef.current?.setVolume(clamped);
    ytRef.current?.setVolume(clamped);
    ytRef.current?.setMuted(clamped === 0);
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      const targetVol = next ? 0 : volume || 0.72;
      engineRef.current?.setVolume(targetVol);
      ytRef.current?.setMuted(next);
      if (!next) ytRef.current?.setVolume(volume || 0.72);
      return next;
    });
  }, [volume]);

  const toggleShuffle = useCallback(() => {
    if (broadcastLockRef.current) return;
    setShuffle((prev) => !prev);
  }, []);

  const cycleRepeat = useCallback(() => {
    if (broadcastLockRef.current) return;
    setRepeat((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    if (broadcastLockRef.current) return;
    setPlaybackRateState(rate);
    engineRef.current?.setPlaybackRate(rate);
  }, []);

  const setEqPreset = useCallback(
    (preset: EqPresetId) => {
      const values = EQ_PRESETS[preset];
      const next: EqSettings = {
        preset,
        bassDb: values.bassDb,
        midDb: values.midDb,
        trebleDb: values.trebleDb,
      };
      setEq(next);
      engineRef.current?.applyEq(next);
      if (stateRef.current.uid) {
        updatePreferences({ eqPreset: preset }).catch(() => undefined);
      }
    },
    [updatePreferences]
  );

  const updateEqBand = useCallback((band: 'bassDb' | 'midDb' | 'trebleDb', value: number) => {
    setEq((prev) => {
      const next: EqSettings = { ...prev, [band]: Math.max(-12, Math.min(12, value)) };
      engineRef.current?.applyEq(next);
      return next;
    });
  }, []);

  const setSleepTimer = useCallback((minutes: number | null) => {
    if (broadcastLockRef.current) return;
    setSleepTimerSecLeft(minutes === null ? null : Math.max(1, minutes) * 60);
  }, []);

  const addToQueue = useCallback((track: Track) => {
    rememberTrack(track);
    setQueue((prev) => (prev.some((t) => t.id === track.id) ? prev : [...prev, track]));
  }, [rememberTrack]);

  const removeFromQueue = useCallback((trackId: string) => {
    setQueue((prev) => prev.filter((t) => t.id !== trackId));
  }, []);

  const reorderQueue = useCallback((fromIndex: number, toIndex: number) => {
    setQueue((prev) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const clearQueue = useCallback(() => {
    setQueue((prev) => (stateRef.current.currentTrack ? [stateRef.current.currentTrack] : prev.slice(0, 0)));
  }, []);

  const toggleLike = useCallback(
    (track: Track) => {
      rememberTrack(track);
      const activeUid = stateRef.current.uid;
      setLikedIds((prev) => {
        const exists = prev.includes(track.id);
        recordEvent(
          {
            providerId: track.providerId,
            trackId: track.id,
            eventType: exists ? 'track_disliked' : 'track_liked',
            genre: track.genre,
            artist: track.artist,
            mood: track.mood,
          },
          { title: track.title, isLive: track.isLive }
        );

        if (activeUid) {
          const ref = doc(db, 'users', activeUid, 'likedTracks', track.id);
          if (exists) {
            deleteDoc(ref).catch((error) => {
              try {
                handleFirestoreError(error, OperationType.DELETE, `users/${activeUid}/likedTracks/${track.id}`);
              } catch {
                // Logged cleanly
              }
            });
          } else {
            const likedPayload: Record<string, unknown> = {
              trackId: track.id,
              providerId: track.providerId.slice(0, 64),
              userId: activeUid,
              title: track.title.slice(0, 160),
              artist: track.artist.slice(0, 120),
              genre: (track.genre ?? '').slice(0, 60),
              mood: (track.mood ?? '').slice(0, 40),
              createdAt: serverTimestamp(),
            };
            if (track.providerTrackId) {
              likedPayload.providerTrackId = track.providerTrackId.slice(0, 160);
            }
            if (track.artworkUrl && track.artworkUrl.length <= 600) {
              likedPayload.artworkUrl = track.artworkUrl;
            }
            if (Number.isFinite(track.durationSec) && track.durationSec >= 0) {
              likedPayload.durationSec = Math.min(86400, Math.round(track.durationSec));
            }
            setDoc(ref, likedPayload).catch((error) => {
              try {
                handleFirestoreError(error, OperationType.CREATE, `users/${activeUid}/likedTracks/${track.id}`);
              } catch {
                // Logged cleanly
              }
            });
          }
        }

        return exists ? prev.filter((id) => id !== track.id) : [track.id, ...prev];
      });
    },
    [recordEvent, rememberTrack]
  );

  const removeLikedById = useCallback((trackId: string) => {
    const activeUid = stateRef.current.uid;
    setLikedIds((prev) => prev.filter((id) => id !== trackId));
    if (activeUid) {
      deleteDoc(doc(db, 'users', activeUid, 'likedTracks', trackId)).catch((error) => {
        try {
          handleFirestoreError(error, OperationType.DELETE, `users/${activeUid}/likedTracks/${trackId}`);
        } catch {
          // Logged cleanly
        }
      });
    }
  }, []);

  const createPlaylist = useCallback(
    (title: string, description: string, source: Playlist['source'] = 'user'): Playlist => {
      const activeUid = stateRef.current.uid;
      const now = new Date().toISOString();
      const id = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const created: Playlist = {
        id,
        title: (title.trim() || 'Untitled Playlist').slice(0, 80),
        description: description.trim().slice(0, 300),
        ownerId: activeUid ?? 'local_preview',
        isPublic: false,
        createdAt: now,
        updatedAt: now,
        trackIds: [],
        source,
      };
      setPlaylists((prev) => [created, ...prev]);

      if (activeUid) {
        setDoc(doc(db, 'users', activeUid, 'playlists', id), {
          id,
          ownerId: activeUid,
          title: created.title,
          description: created.description,
          isPublic: false,
          source,
          trackIds: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((error) => {
          try {
            handleFirestoreError(error, OperationType.CREATE, `users/${activeUid}/playlists/${id}`);
          } catch {
            // Logged cleanly
          }
        });
      }

      return created;
    },
    []
  );

  const deletePlaylist = useCallback((playlistId: string) => {
    const activeUid = stateRef.current.uid;
    setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
    if (activeUid) {
      deleteDoc(doc(db, 'users', activeUid, 'playlists', playlistId)).catch((error) => {
        try {
          handleFirestoreError(error, OperationType.DELETE, `users/${activeUid}/playlists/${playlistId}`);
        } catch {
          // Logged cleanly
        }
      });
    }
  }, []);

  const addTrackToPlaylist = useCallback(
    (playlistId: string, track: Track) => {
      rememberTrack(track);
      const activeUid = stateRef.current.uid;
      const targetPlaylistTitle =
        stateRef.current.playlists.find((p) => p.id === playlistId)?.title || 'Playlist';
      setPlaylists((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId || p.trackIds.includes(track.id) || p.trackIds.length >= 100) return p;
          const nextIds = [...p.trackIds, track.id];
          if (activeUid) {
            updateDoc(doc(db, 'users', activeUid, 'playlists', playlistId), {
              trackIds: nextIds,
              updatedAt: serverTimestamp(),
            }).catch((error) => {
              try {
                handleFirestoreError(error, OperationType.UPDATE, `users/${activeUid}/playlists/${playlistId}`);
              } catch {
                // Logged cleanly
              }
            });
          }
          return { ...p, trackIds: nextIds, updatedAt: new Date().toISOString() };
        })
      );
      recordEvent(
        {
          providerId: track.providerId,
          trackId: track.id,
          eventType: 'playlist_added',
          genre: track.genre,
          artist: track.artist,
          mood: track.mood,
          playlistTitle: targetPlaylistTitle,
          trackTitle: track.title,
        },
        { title: track.title, isLive: track.isLive, playlistTitle: targetPlaylistTitle }
      );
    },
    [recordEvent, rememberTrack]
  );

  const renamePlaylist = useCallback((playlistId: string, newTitle: string, newDescription?: string) => {
    const activeUid = stateRef.current.uid;
    const cleanTitle = (newTitle.trim() || 'Untitled Playlist').slice(0, 80);
    const hasDesc = typeof newDescription === 'string';
    const cleanDesc = hasDesc ? newDescription.trim().slice(0, 300) : undefined;
    setPlaylists((prev) =>
      prev.map((p) => {
        if (p.id !== playlistId) return p;
        const updated = {
          ...p,
          title: cleanTitle,
          ...(hasDesc ? { description: cleanDesc ?? '' } : {}),
          updatedAt: new Date().toISOString(),
        };
        if (activeUid) {
          updateDoc(doc(db, 'users', activeUid, 'playlists', playlistId), {
            title: cleanTitle,
            ...(hasDesc ? { description: cleanDesc ?? '' } : {}),
            updatedAt: serverTimestamp(),
          }).catch((error) => {
            try {
              handleFirestoreError(error, OperationType.UPDATE, `users/${activeUid}/playlists/${playlistId}`);
            } catch {
              // Logged cleanly
            }
          });
        }
        return updated;
      })
    );
  }, []);

  const reorderPlaylistTracks = useCallback((playlistId: string, nextTrackIds: string[]) => {
    const activeUid = stateRef.current.uid;
    const cleanIds = Array.from(new Set(nextTrackIds.filter(Boolean))).slice(0, 100);
    setPlaylists((prev) =>
      prev.map((p) => {
        if (p.id !== playlistId) return p;
        if (activeUid) {
          updateDoc(doc(db, 'users', activeUid, 'playlists', playlistId), {
            trackIds: cleanIds,
            updatedAt: serverTimestamp(),
          }).catch((error) => {
            try {
              handleFirestoreError(error, OperationType.UPDATE, `users/${activeUid}/playlists/${playlistId}`);
            } catch {
              // Logged cleanly
            }
          });
        }
        return { ...p, trackIds: cleanIds, updatedAt: new Date().toISOString() };
      })
    );
  }, []);

  const mergePlaylists = useCallback(
    (sourceIds: string[], targetTitle: string, deleteSources = false): Playlist | null => {
      const uniqueSourceIds = Array.from(new Set(sourceIds));
      if (uniqueSourceIds.length === 0) return null;
      const activeUid = stateRef.current.uid;
      const now = new Date().toISOString();
      const newId = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let createdPlaylist: Playlist | null = null;

      setPlaylists((prev) => {
        const sources = uniqueSourceIds
          .map((sid) => prev.find((p) => p.id === sid))
          .filter((p): p is Playlist => Boolean(p));
        if (sources.length === 0) return prev;

        const mergedTrackIds = Array.from(
          new Set(sources.flatMap((s) => s.trackIds))
        ).slice(0, 100);

        const title = (targetTitle.trim() || `${sources[0].title} Mix`).slice(0, 80);
        const description = `Merged from ${sources.map((s) => s.title).join(', ')}`.slice(0, 300);

        const created: Playlist = {
          id: newId,
          title,
          description,
          ownerId: activeUid ?? 'local_preview',
          isPublic: false,
          createdAt: now,
          updatedAt: now,
          trackIds: mergedTrackIds,
          source: 'ai_draft',
        };
        createdPlaylist = created;

        if (activeUid) {
          setDoc(doc(db, 'users', activeUid, 'playlists', newId), {
            id: newId,
            ownerId: activeUid,
            title: created.title,
            description: created.description,
            isPublic: false,
            source: 'ai_draft',
            trackIds: mergedTrackIds,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch((error) => {
            try {
              handleFirestoreError(error, OperationType.CREATE, `users/${activeUid}/playlists/${newId}`);
            } catch {
              // Logged cleanly
            }
          });

          if (deleteSources) {
            sources.forEach((src) => {
              deleteDoc(doc(db, 'users', activeUid, 'playlists', src.id)).catch((error) => {
                try {
                  handleFirestoreError(error, OperationType.DELETE, `users/${activeUid}/playlists/${src.id}`);
                } catch {
                  // Logged cleanly
                }
              });
            });
          }
        }

        const remaining = deleteSources
          ? prev.filter((p) => !uniqueSourceIds.includes(p.id))
          : prev;
        return [created, ...remaining];
      });

      return createdPlaylist;
    },
    []
  );

  const removeTrackFromPlaylist = useCallback((playlistId: string, trackId: string) => {
    const activeUid = stateRef.current.uid;
    setPlaylists((prev) =>
      prev.map((p) => {
        if (p.id !== playlistId) return p;
        const nextIds = p.trackIds.filter((id) => id !== trackId);
        if (activeUid) {
          updateDoc(doc(db, 'users', activeUid, 'playlists', playlistId), {
            trackIds: nextIds,
            updatedAt: serverTimestamp(),
          }).catch((error) => {
            try {
              handleFirestoreError(error, OperationType.UPDATE, `users/${activeUid}/playlists/${playlistId}`);
            } catch {
              // Logged cleanly
            }
          });
        }
        return { ...p, trackIds: nextIds, updatedAt: new Date().toISOString() };
      })
    );
  }, []);

  const resetTasteProfile = useCallback(() => {
    const activeUid = stateRef.current.uid;
    const empty = createEmptyTasteProfile();
    setTasteProfile(empty);
    if (tasteSaveTimerRef.current !== null) {
      window.clearTimeout(tasteSaveTimerRef.current);
      tasteSaveTimerRef.current = null;
    }
    if (activeUid) {
      setDoc(doc(db, 'tasteProfiles', activeUid), {
        userId: activeUid,
        scores: empty.scores,
        totalSignals: 0,
        updatedAt: serverTimestamp(),
      }).catch((error) => {
        try {
          handleFirestoreError(error, OperationType.WRITE, `tasteProfiles/${activeUid}`);
        } catch {
          // Logged cleanly
        }
      });
    } else {
      saveLocalTasteProfile(empty);
    }
  }, []);

  const clearListeningEvents = useCallback(() => {
    const activeUid = stateRef.current.uid;
    const toDelete = [...recentEvents];
    setRecentEvents([]);
    resetTasteProfile();
    if (activeUid && toDelete.length > 0) {
      const batch = writeBatch(db);
      toDelete.slice(0, 100).forEach((evt) => {
        batch.delete(doc(db, 'users', activeUid, 'listeningEvents', evt.id));
      });
      batch.commit().catch((error) => {
        try {
          handleFirestoreError(error, OperationType.DELETE, `users/${activeUid}/listeningEvents`);
        } catch {
          // Logged cleanly
        }
      });
    }
  }, [recentEvents, resetTasteProfile]);

  const getFrequencyData = useCallback((target: Uint8Array<ArrayBuffer>) => {
    return engineRef.current?.getFrequencyData(target) ?? false;
  }, []);

  const clearPlayerError = useCallback(() => setPlayerError(null), []);
  const accentColor = currentTrack?.accentColor ?? '#e85d3f';

  const value = useMemo<PlayerContextValue>(
    () => ({
      activeScreen,
      setActiveScreen,
      searchSeedQuery,
      setSearchSeedQuery,
      focusedPlaylistId,
      setFocusedPlaylistId,
      activeCatalogPlaylistSource,
      setActiveCatalogPlaylistSource,
      currentTrack,
      queue,
      isPlaying,
      isBuffering,
      bufferedPercent,
      positionSec,
      durationSec,
      volume,
      isMuted,
      shuffle,
      repeat,
      playbackRate,
      eq,
      sleepTimerSecLeft,
      isFullPlayerOpen,
      setFullPlayerOpen,
      playerPanel,
      setPlayerPanel,
      attachYouTubeIframe,
      playerError,
      clearPlayerError,
      trackEndedNonce,
      dynamicMode,
      toggleDynamicMode,
      robotMode,
      setRobotMode,
      isCloudSynced,
      likedIds,
      playlists,
      localFiles,
      addLocalFiles,
      recentEvents,
      tasteProfile,
      trackCache,
      rememberTrack,
      broadcastLock,
      setBroadcastLock,
      setBeforePersonalPlayHandler,
      playTrack,
      closeEmbedTrack,
      pausePlayback,
      resumePlayback,
      togglePlayPause,
      nextTrack,
      prevTrack,
      setExternalTrackEndHandler,
      setBeforeAutoAdvanceHandler,
      seek,
      syncSeek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setPlaybackRate,
      setEqPreset,
      updateEqBand,
      setSleepTimer,
      addToQueue,
      removeFromQueue,
      reorderQueue,
      clearQueue,
      toggleLike,
      removeLikedById,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      reorderPlaylistTracks,
      mergePlaylists,
      recordEvent,
      clearListeningEvents,
      resetTasteProfile,
      getFrequencyData,
      accentColor,
      demoTracks: AUDIO_ENGINE_DEMO_TRACKS,
    }),
    [
      activeScreen,
      searchSeedQuery,
      focusedPlaylistId,
      activeCatalogPlaylistSource,
      currentTrack,
      queue,
      isPlaying,
      isBuffering,
      bufferedPercent,
      positionSec,
      durationSec,
      volume,
      isMuted,
      shuffle,
      repeat,
      playbackRate,
      eq,
      sleepTimerSecLeft,
      isFullPlayerOpen,
      playerPanel,
      attachYouTubeIframe,
      playerError,
      clearPlayerError,
      trackEndedNonce,
      dynamicMode,
      toggleDynamicMode,
      robotMode,
      setRobotMode,
      isCloudSynced,
      likedIds,
      playlists,
      localFiles,
      addLocalFiles,
      recentEvents,
      tasteProfile,
      trackCache,
      rememberTrack,
      broadcastLock,
      setBroadcastLock,
      setBeforePersonalPlayHandler,
      playTrack,
      closeEmbedTrack,
      pausePlayback,
      resumePlayback,
      togglePlayPause,
      nextTrack,
      prevTrack,
      setExternalTrackEndHandler,
      setBeforeAutoAdvanceHandler,
      seek,
      syncSeek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      setPlaybackRate,
      setEqPreset,
      updateEqBand,
      setSleepTimer,
      addToQueue,
      removeFromQueue,
      reorderQueue,
      clearQueue,
      toggleLike,
      removeLikedById,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      reorderPlaylistTracks,
      mergePlaylists,
      recordEvent,
      clearListeningEvents,
      resetTasteProfile,
      getFrequencyData,
      accentColor,
    ]
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside PlayerProvider.');
  return ctx;
}
