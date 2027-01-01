import {
  ChevronDown,
  ChevronUp,
  Clock,
  GripVertical,
  Heart,
  ListMusic,
  ListPlus,
  Loader2,
  LogOut,
  Music2,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import { useRooms } from '../context/RoomsContext';
import { formatDuration } from '../lib/format';
import { AudioVisualizer } from './AudioVisualizer';
import { SafeImage } from './SafeImage';

export function FullPlayer() {
  const { user } = useAuth();
  const {
    isFullPlayerOpen,
    setFullPlayerOpen,
    setActiveScreen,
    playerPanel: panel,
    setPlayerPanel: setPanel,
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
    sleepTimerSecLeft,
    broadcastLock,
    likedIds,
    playlists,
    togglePlayPause,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    playTrack,
    removeFromQueue,
    reorderQueue,
    clearQueue,
    addTrackToPlaylist,
    createPlaylist,
  } = usePlayer();
  const {
    activeRoomSession,
    activeGroupRoomDoc,
    activeLiveRoomDoc,
    leaveRoom,
    skipRoomNext,
    requestSocialTab,
  } = useRooms();

  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const queueContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingIndexRef = useRef<number | null>(null);

  if (!isFullPlayerOpen || !currentTrack) return null;

  const isSyncedRoom = Boolean(broadcastLock && activeRoomSession);
  const canSkipSyncedRoom = Boolean(
    user &&
      activeRoomSession?.kind === 'live' &&
      activeLiveRoomDoc?.hostId === user.uid
  );
  const roomName =
    activeRoomSession?.kind === 'group'
      ? activeGroupRoomDoc?.name ?? 'Music Room'
      : activeLiveRoomDoc?.title ?? 'Live Room';
  const roomQueueItems =
    activeRoomSession?.kind === 'group'
      ? activeGroupRoomDoc?.queue ?? []
      : activeLiveRoomDoc?.queue ?? [];
  const roomQueueLen = roomQueueItems.length;

  const handleQueuePointerDown = (index: number, e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    draggingIndexRef.current = index;
    setDraggingIndex(index);
  };

  const handleQueuePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const activeIdx = draggingIndexRef.current;
    const container = queueContainerRef.current;
    if (activeIdx === null || !container) return;

    const children = Array.from(container.children) as HTMLElement[];
    for (let i = 0; i < children.length; i++) {
      if (i === activeIdx) continue;
      const rect = children[i].getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if ((i < activeIdx && e.clientY < midY) || (i > activeIdx && e.clientY > midY)) {
        reorderQueue(activeIdx, i);
        draggingIndexRef.current = i;
        setDraggingIndex(i);
        break;
      }
    }
  };

  const handleQueuePointerUp = (e: React.PointerEvent<HTMLElement>) => {
    if (draggingIndexRef.current !== null) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // Already released
      }
    }
    draggingIndexRef.current = null;
    setDraggingIndex(null);
  };

  const liked = likedIds.includes(currentTrack.id);

  const handleCreateAndAdd = () => {
    const title = newPlaylistName.trim();
    if (!title) return;
    const pl = createPlaylist(title, 'Created from player');
    addTrackToPlaylist(pl.id, currentTrack);
    setNewPlaylistName('');
    setShowPlaylistPicker(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex max-w-full flex-col overflow-hidden bg-[#09090C]"
      role="dialog"
      aria-modal="true"
      aria-label="Full-screen audio player"
    >
      {/* Restrained ambient artwork tint */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-15"
        style={{
          backgroundImage: `radial-gradient(circle at 50% 20%, ${currentTrack.accentColor ?? 'var(--accent-color)'}, transparent 58%)`,
        }}
      />

      <div className="relative z-10 mx-auto flex min-h-0 w-full min-w-0 max-w-5xl flex-1 flex-col overflow-hidden">
        {/* Top pinned controls (fixed h-14 = 56px so PersistentYouTubeStage always docks cleanly at top-[68px]) */}
        <div className="flex h-14 min-w-0 max-w-full shrink-0 items-center justify-between gap-1.5 border-b border-white/[0.06] px-2.5 sm:gap-2 sm:px-8">
          <button
            type="button"
            onClick={() => setFullPlayerOpen(false)}
            aria-label="Minimize full-screen player"
            className="flex h-11 w-10 shrink-0 items-center justify-center rounded-lg text-[#F4F1F2] transition-colors hover:bg-[#19191F] sm:w-11"
          >
            <ChevronDown className="h-6 w-6" aria-hidden="true" />
          </button>

          <div className="hud-panel-sm flex min-w-0 shrink items-center gap-0.5 overflow-hidden border-2 border-[#2C2C36] bg-[#16161C] p-1 sm:gap-1">
            {(
              [
                { id: 'now', label: 'Player' },
                { id: 'queue', label: isSyncedRoom ? `Room (${roomQueueLen})` : `Queue (${queue.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPanel(tab.id)}
                className={`hud-btn min-h-[34px] px-2.5 py-1.5 font-display text-[11px] font-medium transition-colors whitespace-nowrap sm:px-3 sm:text-xs ${
                  panel === tab.id
                    ? 'bg-[#FF2A3B] text-[#0F0F12]'
                    : 'text-[#A1A1B5] hover:text-[#E6E6EE]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowPlaylistPicker((prev) => !prev)}
            aria-label="Add to playlist"
            className="flex h-11 w-10 shrink-0 items-center justify-center rounded-lg text-[#E6E6EE] transition-colors hover:bg-[#16161C] sm:w-11"
          >
            <ListPlus className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Add-to-playlist popover (floating overlay so it never shifts the YouTube dock) */}
        {showPlaylistPicker && (
          <div className="hud-panel fixed right-4 top-[62px] z-[70] w-[min(calc(100vw-32px),360px)] border-2 border-[#2C2C36] bg-[#16161C] p-4 shadow-2xl shadow-black/80 sm:right-8">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#E6E6EE]">Add to playlist</h3>
              <button
                type="button"
                onClick={() => setShowPlaylistPicker(false)}
                aria-label="Close playlist picker"
                className="-mr-2 -my-2 flex h-11 w-11 items-center justify-center text-[#A1A1B5] hover:bg-white/[0.06] hover:text-[#E6E6EE]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="New playlist name"
                className="min-h-[44px] min-w-0 flex-1 border-2 border-[#2C2C36] bg-[#0F0F12] px-3 py-2 text-sm text-[#E6E6EE] placeholder:text-[#7E7E90] focus:border-[#FF2A3B] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCreateAndAdd}
                className="hud-btn min-h-[44px] bg-[#FF2A3B] px-3.5 py-2 font-display text-xs font-semibold text-[#0F0F12] transition-colors hover:bg-[#FF5533] whitespace-nowrap"
              >
                Create & Add
              </button>
            </div>
            {playlists.length > 0 && (
              <div className="mt-3 max-h-40 space-y-1 overflow-y-auto">
                {playlists.map((pl) => {
                  const alreadyIn = pl.trackIds.includes(currentTrack.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => {
                        if (!alreadyIn) addTrackToPlaylist(pl.id, currentTrack);
                        setShowPlaylistPicker(false);
                      }}
                      className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm text-[#F4F1F2] hover:bg-white/[0.06]"
                    >
                      <span className="truncate">{pl.title}</span>
                      <span className={`text-xs ${alreadyIn ? 'text-[#E34855]' : 'text-[#A1A1AA]'}`}>
                        {alreadyIn ? 'Added' : 'Add'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Pinned official YouTube Music embed slot (top 56px + 4px = 60px; strictly >= 200x200px, zero scroll overlap across Player and Queue) */}
        {currentTrack.availability === 'embed_only' && (
          <div className="shrink-0 border-b border-white/[0.08] bg-[#09090C]/95 px-4 pb-2 pt-1">
            <div
              className={`mx-auto h-[200px] rounded-xl bg-transparent transition-[width] duration-200 ${
                panel === 'now' ? 'w-[min(calc(100vw-32px),300px)] min-w-[200px]' : 'w-[200px]'
              }`}
              aria-hidden="true"
            />
          </div>
        )}

        {/* Dedicated scrollable panel body cleanly below pinned YouTube slot */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-4 py-4 pb-safe sm:px-8 sm:py-6">

        {/* Main view */}
        {panel === 'now' && (
          currentTrack.availability === 'embed_only' ? (
            <div className="mx-auto flex w-full min-w-0 max-w-[620px] flex-1 flex-col justify-start gap-4 pb-6">
              {/* Compact Audio-focused Track Card: Album Art + Track Metadata */}
              <div className="flex min-w-0 items-center gap-3 overflow-hidden rounded-xl border border-white/[0.08] bg-[#121217]/90 p-3 sm:gap-4 sm:p-4">
                <SafeImage
                  src={currentTrack.artworkUrl}
                  alt={currentTrack.title}
                  accentColor={currentTrack.accentColor}
                  className="aspect-square h-16 w-16 shrink-0 rounded-lg border border-white/[0.08] shadow-lg shadow-black/60 sm:h-20 sm:w-20"
                />
                <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <p className={`truncate text-[11px] font-medium ${isSyncedRoom ? 'text-emerald-300' : 'text-[#E34855]'}`}>
                      {isSyncedRoom
                        ? `Live Sync · ${roomName} · Cannot pause`
                        : 'YouTube Music · Official embedded stream'}
                    </p>
                    <h2 className="mt-0.5 line-clamp-1 font-display text-base font-bold text-[#F4F1F2] sm:text-xl">
                      {currentTrack.title}
                    </h2>
                    <p className="truncate text-xs text-[#A1A1AA] sm:text-sm">{currentTrack.artist}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleLike(currentTrack)}
                    aria-label={liked ? 'Remove from favourites' : 'Save to favourites'}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors ${
                      liked ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                    }`}
                  >
                    <Heart className={`h-5 w-5 ${liked ? 'fill-current' : ''}`} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="w-full space-y-4">

                {/* Live synced seek + fetching/buffer progress bar */}
                <div className="space-y-2">
                  <div className="relative flex h-5 items-center">
                    <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
                      {/* Fetched / buffered bar */}
                      <div
                        className={`absolute inset-y-0 left-0 rounded-full bg-white/25 transition-[width] duration-300 ${
                          isBuffering ? 'animate-pulse' : ''
                        }`}
                        style={{ width: `${Math.max(isBuffering ? 6 : 0, Math.min(100, bufferedPercent))}%` }}
                      />
                      {/* Played bar */}
                      <div
                        className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-150 ${
                          isSyncedRoom ? 'bg-emerald-400' : 'bg-[#E34855]'
                        }`}
                        style={{
                          width: `${durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0}%`,
                        }}
                      />
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, durationSec)}
                      step={0.5}
                      disabled={isSyncedRoom}
                      value={Math.min(positionSec, Math.max(1, durationSec))}
                      onChange={(e) => seek(Number(e.target.value))}
                      aria-label="Seek position"
                      className={`sona-slider sona-slider-overlay absolute inset-0 w-full ${
                        isSyncedRoom ? 'pointer-events-none cursor-default opacity-80' : ''
                      }`}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-xs text-[#A1A1AA] tabular-nums">
                    <span>{formatDuration(positionSec)}</span>
                    <span
                      className={`inline-flex items-center gap-1.5 text-[11px] font-sans ${
                        isBuffering
                          ? 'font-medium text-[#E34855]'
                          : isSyncedRoom
                          ? 'text-emerald-300'
                          : 'text-[#A1A1AA]'
                      }`}
                    >
                      {isBuffering && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      {isSyncedRoom
                        ? isBuffering
                          ? 'Syncing broadcast…'
                          : 'Locked to room server clock'
                        : isBuffering
                        ? `Buffering… ${bufferedPercent}% fetched`
                        : bufferedPercent >= 99
                        ? 'Fetched 100%'
                        : bufferedPercent > 0
                        ? `Fetched ${bufferedPercent}%`
                        : 'Fetching…'}
                    </span>
                    <span>{formatDuration(durationSec)}</span>
                  </div>
                </div>

                {/* Real transport controls */}
                {isSyncedRoom && activeRoomSession ? (
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <div className="inline-flex h-11 items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-4 text-xs font-semibold text-emerald-300">
                      <Radio className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                      <span>Broadcasting Live</span>
                    </div>
                    {canSkipSyncedRoom && (
                      <button
                        type="button"
                        onClick={() => skipRoomNext(activeRoomSession).catch(() => undefined)}
                        disabled={roomQueueLen === 0 && !currentTrack}
                        className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/[0.12] bg-[#121217] px-4 text-xs font-semibold text-[#F4F1F2] transition-colors hover:border-[#E34855]/50 disabled:opacity-40"
                      >
                        <SkipForward className="h-4 w-4 text-[#E34855]" aria-hidden="true" />
                        <span>Next in Room</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => leaveRoom()}
                      className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#E34855] px-4 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>Leave Room</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 sm:justify-center sm:gap-6">
                    <button
                      type="button"
                      onClick={toggleShuffle}
                      aria-label="Toggle shuffle"
                      aria-pressed={shuffle}
                      className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                        shuffle ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                      }`}
                    >
                      <Shuffle className="h-5 w-5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={prevTrack}
                      aria-label="Previous track"
                      className="flex h-12 w-12 items-center justify-center rounded-lg text-[#F4F1F2] transition-colors hover:bg-[#19191F]"
                    >
                      <SkipBack className="h-6 w-6 fill-current" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={togglePlayPause}
                      aria-label={isBuffering ? 'Buffering' : isPlaying ? 'Pause' : 'Play'}
                      className="flex h-14 w-14 items-center justify-center rounded-full bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90"
                    >
                      {isBuffering && isPlaying ? (
                        <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                      ) : isPlaying ? (
                        <Pause className="h-6 w-6 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="ml-0.5 h-6 w-6 fill-current" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={nextTrack}
                      aria-label="Next track"
                      className="flex h-12 w-12 items-center justify-center rounded-lg text-[#F4F1F2] transition-colors hover:bg-[#19191F]"
                    >
                      <SkipForward className="h-6 w-6 fill-current" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={cycleRepeat}
                      aria-label={`Repeat mode: ${repeat}`}
                      className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                        repeat !== 'off' ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                      }`}
                    >
                      {repeat === 'one' ? (
                        <Repeat1 className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <Repeat className="h-5 w-5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                )}

                {/* Volume row */}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={isMuted ? 'Unmute' : 'Mute'}
                    className="flex h-11 w-11 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="h-4.5 w-4.5" aria-hidden="true" />
                    ) : (
                      <Volume2 className="h-4.5 w-4.5" aria-hidden="true" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    aria-label="Volume"
                    className="sona-slider flex-1"
                  />
                  <span className="w-10 text-right font-mono text-xs text-[#A1A1AA] tabular-nums">
                    {Math.round((isMuted ? 0 : volume) * 100)}%
                  </span>
                </div>
              </div>
            </div>
          ) : (
          <div className="my-auto grid w-full min-w-0 flex-1 items-center gap-8 py-6 lg:grid-cols-[1fr_1.05fr] lg:gap-12">
            <div className="mx-auto w-full min-w-0 max-w-sm">
              <SafeImage
                src={currentTrack.artworkUrl}
                alt={currentTrack.title}
                accentColor={currentTrack.accentColor}
                className="aspect-square w-full rounded-xl border border-white/[0.08] shadow-2xl shadow-black/70"
              />
            </div>

            <div className="flex min-w-0 flex-col justify-center">
              <p className={`truncate text-xs ${isSyncedRoom ? 'text-emerald-300' : 'text-[#A1A1AA]'}`}>
                {isSyncedRoom
                  ? `Live Sync · ${roomName}`
                  : currentTrack.isDemoSynth
                  ? 'Ambient soundscape'
                  : currentTrack.providerId === 'local_file'
                  ? 'Local audio file'
                  : currentTrack.isLive
                  ? `Live radio · ${currentTrack.genre || 'Music'}`
                  : currentTrack.album || currentTrack.genre || 'Now playing'}
              </p>

              <div className="mt-2 flex min-w-0 items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate font-display text-2xl font-bold tracking-tight text-[#F4F1F2] sm:text-3xl">
                    {currentTrack.title}
                  </h2>
                  <p className="mt-1 truncate text-base text-[#A1A1AA]">{currentTrack.artist}</p>
                </div>
                <button
                  type="button"
                  onClick={() => toggleLike(currentTrack)}
                  aria-label={liked ? 'Remove from favourites' : 'Save to favourites'}
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors ${
                    liked ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                  }`}
                >
                  <Heart className={`h-5 w-5 ${liked ? 'fill-current' : ''}`} aria-hidden="true" />
                </button>
              </div>

              {/* Real AnalyserNode Visualizer (local Web Audio only) */}
              {isSyncedRoom ? (
                <div className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-[#F4F1F2]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                    <Radio className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                    SERVER-CLOCKED LIVE BROADCAST
                  </span>
                  <span className="text-[#A1A1AA]">Synced across all listeners · cannot pause locally</span>
                </div>
              ) : currentTrack.isDemoSynth ? (
                <div className="mt-6 rounded-xl border border-white/[0.08] bg-[#121217] px-4 py-3">
                  <AudioVisualizer className="h-14 w-full" bars={40} />
                </div>
              ) : currentTrack.isLive ? (
                <div className="mt-6 flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#121217] px-4 py-3 text-xs text-[#F4F1F2]">
                  <span className="font-semibold text-[#E34855]">LIVE BROADCAST</span>
                  <span className="text-[#A1A1AA]">
                    {currentTrack.bitrateKbps ? `${currentTrack.bitrateKbps} kbps · ` : ''}Continuous stream
                  </span>
                </div>
              ) : (
                <p className="mt-6 rounded-xl border border-white/[0.08] bg-[#121217] px-4 py-3 text-xs leading-relaxed text-[#A1A1AA]">
                  Playing full-length audio natively with seek, speed, queue, and sleep timer support.
                </p>
              )}

              {/* Seek + live fetching/buffer bar (disabled cleanly on live radio or synced rooms) */}
              {currentTrack.isLive ? (
                <div className="mt-6 flex items-center justify-between font-mono text-xs text-[#A1A1AA] tabular-nums">
                  <span>Elapsed: {formatDuration(positionSec)}</span>
                  <span>
                    {isBuffering ? 'Buffering stream…' : 'Live stream'}
                  </span>
                </div>
              ) : (
                <div className="mt-6 space-y-2">
                  <div className="relative flex h-5 items-center">
                    <div className="pointer-events-none relative h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
                      {/* Fetched / buffered bar */}
                      <div
                        className={`absolute inset-y-0 left-0 rounded-full bg-white/25 transition-[width] duration-300 ${
                          isBuffering ? 'animate-pulse' : ''
                        }`}
                        style={{ width: `${Math.max(isBuffering ? 6 : 0, Math.min(100, bufferedPercent))}%` }}
                      />
                      {/* Played bar */}
                      <div
                        className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-150 ${
                          isSyncedRoom ? 'bg-emerald-400' : 'bg-[#E34855]'
                        }`}
                        style={{
                          width: `${durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0}%`,
                        }}
                      />
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, durationSec)}
                      step={0.5}
                      disabled={isSyncedRoom}
                      value={Math.min(positionSec, Math.max(1, durationSec))}
                      onChange={(e) => seek(Number(e.target.value))}
                      aria-label="Seek position"
                      className={`sona-slider sona-slider-overlay absolute inset-0 w-full ${
                        isSyncedRoom ? 'pointer-events-none cursor-default opacity-80' : ''
                      }`}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-xs text-[#A1A1AA] tabular-nums">
                    <span>{formatDuration(positionSec)}</span>
                    {!currentTrack.isDemoSynth && (
                      <span
                        className={`inline-flex items-center gap-1.5 text-[11px] font-sans ${
                          isBuffering
                            ? 'font-medium text-[#E34855]'
                            : isSyncedRoom
                            ? 'text-emerald-300'
                            : 'text-[#A1A1AA]'
                        }`}
                      >
                        {isBuffering && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                        {isSyncedRoom
                          ? isBuffering
                            ? 'Syncing broadcast…'
                            : 'Locked to room server clock'
                          : isBuffering
                          ? `Buffering… ${bufferedPercent}% fetched`
                          : bufferedPercent >= 99
                          ? 'Fetched 100%'
                          : bufferedPercent > 0
                          ? `Fetched ${bufferedPercent}%`
                          : 'Fetching…'}
                      </span>
                    )}
                    <span>{formatDuration(durationSec)}</span>
                  </div>
                </div>
              )}

              {/* Primary transport */}
              {isSyncedRoom && activeRoomSession ? (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <div className="inline-flex h-12 items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-4 text-xs font-semibold text-emerald-300">
                    <Radio className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                    <span>Broadcasting Live</span>
                  </div>
                  {canSkipSyncedRoom && (
                    <button
                      type="button"
                      onClick={() => skipRoomNext(activeRoomSession).catch(() => undefined)}
                      disabled={roomQueueLen === 0 && !currentTrack}
                      className="inline-flex h-12 items-center gap-2 rounded-xl border border-white/[0.12] bg-[#121217] px-4 text-xs font-semibold text-[#F4F1F2] transition-colors hover:border-[#E34855]/50 disabled:opacity-40"
                    >
                      <SkipForward className="h-4 w-4 text-[#E34855]" aria-hidden="true" />
                      <span>Next in Room</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => leaveRoom()}
                    className="inline-flex h-12 items-center gap-2 rounded-xl bg-[#E34855] px-5 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>Leave Room</span>
                  </button>
                </div>
              ) : (
                <div className="mt-5 flex items-center justify-between gap-2 sm:justify-center sm:gap-6">
                  <button
                    type="button"
                    onClick={toggleShuffle}
                    aria-label="Toggle shuffle"
                    aria-pressed={shuffle}
                    className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                      shuffle ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                    }`}
                  >
                    <Shuffle className="h-5 w-5" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={prevTrack}
                    aria-label="Previous track"
                    className="flex h-12 w-12 items-center justify-center rounded-lg text-[#F4F1F2] transition-colors hover:bg-[#19191F]"
                  >
                    <SkipBack className="h-6 w-6 fill-current" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={togglePlayPause}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="flex h-16 w-16 items-center justify-center rounded-full bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90"
                  >
                    {isPlaying ? (
                      <Pause className="h-7 w-7 fill-current" aria-hidden="true" />
                    ) : (
                      <Play className="ml-0.5 h-7 w-7 fill-current" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={nextTrack}
                    aria-label="Next track"
                    className="flex h-12 w-12 items-center justify-center rounded-lg text-[#F4F1F2] transition-colors hover:bg-[#19191F]"
                  >
                    <SkipForward className="h-6 w-6 fill-current" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={cycleRepeat}
                    aria-label={`Repeat mode: ${repeat}`}
                    className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                      repeat !== 'off' ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                    }`}
                  >
                    {repeat === 'one' ? (
                      <Repeat1 className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <Repeat className="h-5 w-5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}

              {/* Volume row */}
              <div className="mt-6 flex items-center gap-3">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                  className="flex h-11 w-11 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]"
                >
                  {isMuted || volume === 0 ? (
                    <VolumeX className="h-4.5 w-4.5" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-4.5 w-4.5" aria-hidden="true" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  aria-label="Volume"
                  className="sona-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-xs text-[#A1A1AA] tabular-nums">
                  {Math.round((isMuted ? 0 : volume) * 100)}%
                </span>
              </div>

              {sleepTimerSecLeft !== null && (
                <p className="mt-4 flex items-center gap-2 text-xs text-[#A1A1AA]">
                  <Clock className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
                  Sleep timer pauses playback in {formatDuration(sleepTimerSecLeft)}
                </p>
              )}
            </div>
          </div>
          )
        )}

        {panel === 'queue' && (
          <div className="mx-auto mt-1 w-full max-w-2xl flex-1 pb-10">
            {isSyncedRoom ? (
              <div>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Radio className="h-4.5 w-4.5 text-emerald-400" aria-hidden="true" />
                    <h3 className="font-display text-base font-semibold text-[#F4F1F2]">
                      {roomName} · Up Next ({roomQueueItems.length})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      requestSocialTab(activeRoomSession?.kind === 'live' ? 'live' : 'groups');
                      setActiveScreen('social');
                      setFullPlayerOpen(false);
                    }}
                    className="min-h-[36px] rounded-lg border border-white/[0.1] bg-[#19191F] px-3 py-1.5 text-xs font-medium text-[#F4F1F2] hover:border-[#E34855]/50"
                  >
                    Manage in Social
                  </button>
                </div>

                {roomQueueItems.length === 0 ? (
                  <p className="rounded-xl border border-white/[0.08] bg-[#121217] py-10 text-center text-sm text-[#A1A1AA]">
                    Room queue is empty. Add songs inside Social &amp; Groups or ask Justice AI.
                  </p>
                ) : (
                  <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#121217]">
                    {roomQueueItems.map((item, idx) => (
                      <div key={`${item.id}_${idx}`} className="flex items-center gap-3 px-4 py-3">
                        <span className="w-5 text-center font-mono text-xs text-[#71717A] tabular-nums">
                          {idx + 1}
                        </span>
                        {item.artworkUrl ? (
                          <SafeImage
                            src={item.artworkUrl}
                            alt={item.title}
                            className="h-10 w-10 shrink-0 rounded-lg border border-white/[0.08]"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#19191F] text-[#E34855]">
                            <Music2 className="h-4 w-4" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[#F4F1F2]">{item.title}</p>
                          <p className="truncate text-xs text-[#A1A1AA]">
                            {item.artist} · {item.isLive ? 'LIVE' : formatDuration(item.durationSec)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
            <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ListMusic className="h-4.5 w-4.5 text-[#E34855]" aria-hidden="true" />
                <h3 className="font-display text-base font-semibold text-[#F4F1F2]">Playback Queue</h3>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[11px] text-[#71717A]">Hold & drag handle to reorder</span>
                {queue.length > 1 && (
                  <button
                    type="button"
                    onClick={clearQueue}
                    className="min-h-[36px] text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
                  >
                    Clear upcoming
                  </button>
                )}
              </div>
            </div>

            {queue.length === 0 ? (
              <p className="py-12 text-center text-sm text-[#A1A1AA]">Your queue is empty.</p>
            ) : (
              <div
                ref={queueContainerRef}
                className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#121217]"
              >
                {queue.map((track, idx) => {
                  const active = track.id === currentTrack.id;
                  const isDragging = draggingIndex === idx;
                  return (
                    <div
                      key={track.id}
                      className={`flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden px-2.5 py-2.5 transition-colors sm:gap-2 sm:px-4 ${
                        isDragging ? 'relative z-10 rounded-lg bg-[#19191F] ring-1 ring-[#E34855]/60' : ''
                      }`}
                    >
                      <button
                        type="button"
                        onPointerDown={(e) => handleQueuePointerDown(idx, e)}
                        onPointerMove={handleQueuePointerMove}
                        onPointerUp={handleQueuePointerUp}
                        onPointerCancel={handleQueuePointerUp}
                        aria-label={`Drag to reorder ${track.title}`}
                        className="flex h-11 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-[#71717A] hover:bg-[#19191F] hover:text-[#F4F1F2] active:cursor-grabbing sm:w-8"
                      >
                        <GripVertical className="h-4 w-4" aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        onClick={() => playTrack(track)}
                        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 overflow-hidden text-left sm:gap-3"
                      >
                        <SafeImage
                          src={track.artworkUrl}
                          alt={track.title}
                          accentColor={track.accentColor}
                          className="h-10 w-10 shrink-0 rounded-lg border border-white/[0.08]"
                        />
                        <div className="min-w-0 flex-1 overflow-hidden">
                          <p className={`truncate text-sm font-medium ${active ? 'text-[#E34855]' : 'text-[#F4F1F2]'}`}>
                            {track.title}
                          </p>
                          <p className="truncate text-xs text-[#A1A1AA]">
                            {track.artist} · {track.isLive ? 'LIVE' : formatDuration(track.durationSec)}
                          </p>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => reorderQueue(idx, idx - 1)}
                          aria-label={`Move ${track.title} up`}
                          className="flex h-9 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2] disabled:opacity-25"
                        >
                          <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === queue.length - 1}
                          onClick={() => reorderQueue(idx, idx + 1)}
                          aria-label={`Move ${track.title} down`}
                          className="flex h-9 w-8 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2] disabled:opacity-25"
                        >
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        {!active && (
                          <button
                            type="button"
                            onClick={() => removeFromQueue(track.id)}
                            aria-label={`Remove ${track.title} from queue`}
                            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#E34855]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            </>
            )}
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
