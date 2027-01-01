import { Heart, ListMusic, Loader2, LogOut, Pause, Play, Radio, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { usePlayer } from '../context/PlayerContext';
import { useRooms } from '../context/RoomsContext';
import { formatDuration } from '../lib/format';
import { SafeImage } from './SafeImage';

const WAVE_BARS = [
  { delay: '0ms', height: '10px' },
  { delay: '140ms', height: '18px' },
  { delay: '280ms', height: '14px' },
  { delay: '90ms', height: '20px' },
  { delay: '220ms', height: '11px' },
];

function MiniWaveform({ playing }: { playing: boolean }) {
  return (
    <span aria-hidden="true" className="hidden items-center gap-[3px] sm:inline-flex">
      {WAVE_BARS.map((bar, idx) => (
        <span
          key={idx}
          style={{
            height: bar.height,
            animationDelay: bar.delay,
          }}
          className={`block w-[2px] ${
            playing
              ? idx % 2 === 0
                ? 'animate-mini-wave bg-[#FF2A3B]'
                : 'animate-mini-wave bg-[#FF5533]'
              : 'scale-y-[0.28] bg-[#2C2C36]'
          }`}
        />
      ))}
    </span>
  );
}

export function MiniPlayer() {
  const { user } = useAuth();
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    bufferedPercent,
    positionSec,
    durationSec,
    volume,
    isMuted,
    broadcastLock,
    likedIds,
    togglePlayPause,
    nextTrack,
    toggleLike,
    toggleMute,
    setVolume,
    setFullPlayerOpen,
    setPlayerPanel,
  } = usePlayer();
  const {
    activeRoomSession,
    activeGroupRoomDoc,
    activeLiveRoomDoc,
    leaveRoom,
    skipRoomNext,
  } = useRooms();

  if (!currentTrack) return null;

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
  const roomQueueLen =
    activeRoomSession?.kind === 'group'
      ? activeGroupRoomDoc?.queue.length ?? 0
      : activeLiveRoomDoc?.queue.length ?? 0;

  const progress = currentTrack.isLive
    ? isPlaying
      ? 100
      : 0
    : durationSec > 0
    ? Math.min(100, (positionSec / durationSec) * 100)
    : 0;
  const liked = likedIds.includes(currentTrack.id);

  return (
    <div className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] left-0 right-0 z-[35] max-w-full overflow-hidden border-t-2 border-[#2C2C36] bg-[#16161C] shadow-[0_-10px_28px_rgba(0,0,0,0.65)] md:bottom-0 md:left-60">
      {/* Dual-layer live fetching + crimson/ember playback progress bar */}
      <div
        className="relative h-[3px] w-full overflow-hidden bg-[#0F0F12]"
        aria-label={`Fetched ${Math.round(bufferedPercent)}%`}
      >
        <div
          className={`absolute inset-y-0 left-0 bg-[#2C2C36] transition-[width] duration-300 ${
            isBuffering ? 'animate-pulse' : ''
          }`}
          style={{ width: `${Math.max(isBuffering ? 8 : 0, Math.min(100, bufferedPercent))}%` }}
        />
        <div
          className={`relative h-full transition-[width] duration-200 ${
            isSyncedRoom ? 'bg-emerald-400' : 'bg-gradient-to-r from-[#FF2A3B] to-[#FF5533]'
          } ${currentTrack.isLive && isPlaying ? 'opacity-85' : ''}`}
          style={{ width: `${progress}%` }}
        />
      </div>

      <div className="flex h-14 min-w-0 max-w-full items-center justify-between gap-2 px-2.5 sm:gap-3 sm:px-5 md:h-16">
        {/* Track summary opens full-screen player */}
        <button
          type="button"
          onClick={() => {
            setPlayerPanel('now');
            setFullPlayerOpen(true);
          }}
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left sm:gap-3"
          aria-label="Open full-screen player"
        >
          <SafeImage
            src={currentTrack.artworkUrl}
            alt={currentTrack.title}
            accentColor={currentTrack.accentColor}
            className="h-9 w-9 shrink-0 border-2 border-[#2C2C36] md:h-10 md:w-10"
          />
          <div className="min-w-0 flex-1 overflow-hidden">
            <p className="truncate text-sm font-semibold text-[#E6E6EE]">{currentTrack.title}</p>
            <p className="truncate font-mono text-[11px] text-[#7E7E90]">
              {isBuffering && !currentTrack.isDemoSynth ? (
                <span className="text-[#FF5533]">
                  Buffering… {bufferedPercent > 0 ? `${bufferedPercent}%` : ''}
                </span>
              ) : isSyncedRoom ? (
                <>
                  {currentTrack.artist} · <span className="text-emerald-300">LIVE · {roomName}</span>
                </>
              ) : (
                <>
                  {currentTrack.artist}
                  {currentTrack.isLive ? ' · LIVE' : ''}
                </>
              )}
            </p>
          </div>
        </button>

        {/* Center/Right pixel-HUD playback controls with flanked mini-waveforms */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <button
            type="button"
            onClick={() => {
              setPlayerPanel('queue');
              setFullPlayerOpen(true);
            }}
            aria-label="Open playback queue"
            title="Queue"
            className="flex h-10 w-9 items-center justify-center border border-transparent text-[#7E7E90] transition-colors hover:border-[#2C2C36] hover:bg-[#0F0F12] hover:text-[#E6E6EE] sm:w-10"
          >
            <ListMusic className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => toggleLike(currentTrack)}
            aria-label={liked ? 'Remove from favourites' : 'Save to favourites'}
            className={`hidden h-10 w-10 items-center justify-center border border-transparent transition-colors sm:flex ${
              liked ? 'text-[#FF2A3B]' : 'text-[#7E7E90] hover:border-[#2C2C36] hover:bg-[#0F0F12] hover:text-[#E6E6EE]'
            }`}
          >
            <Heart className={`h-4 w-4 ${liked ? 'fill-current' : ''}`} aria-hidden="true" />
          </button>

          {isSyncedRoom && (
            <span className="hidden items-center gap-1 border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300 sm:inline-flex">
              <Radio className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              LIVE
            </span>
          )}

          <span
            className={`hidden font-mono text-[11px] tabular-nums lg:inline ${
              currentTrack.isLive ? 'font-semibold text-[#FF2A3B]' : 'text-[#7E7E90]'
            }`}
          >
            {currentTrack.isLive
              ? 'LIVE'
              : `${formatDuration(positionSec)} / ${formatDuration(durationSec)}`}
          </span>

          <div className="flex items-center gap-2">
            <MiniWaveform playing={isPlaying && !isBuffering} />

            {isSyncedRoom ? (
              <button
                type="button"
                onClick={() => leaveRoom()}
                aria-label="Leave synced room"
                title="Leave listening room"
                className="hud-btn flex h-10 items-center gap-1 border-2 border-[#2C2C36] bg-[#0F0F12] px-2.5 text-xs font-semibold text-[#E6E6EE] transition-colors hover:border-[#FF2A3B] hover:text-[#FF2A3B] sm:px-3"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0 text-[#FF2A3B]" aria-hidden="true" />
                <span>Leave</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={togglePlayPause}
                aria-label={isBuffering ? 'Buffering' : isPlaying ? 'Pause' : 'Play'}
                className="hud-btn flex h-10 w-10 items-center justify-center bg-[#FF2A3B] text-[#0F0F12] shadow-[0_0_16px_rgba(255,42,59,0.35)] transition-colors hover:bg-[#FF5533]"
              >
                {isBuffering && isPlaying ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : isPlaying ? (
                  <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                ) : (
                  <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
                )}
              </button>
            )}

            <MiniWaveform playing={isPlaying && !isBuffering} />
          </div>

          {(!isSyncedRoom || canSkipSyncedRoom) && (
            <button
              type="button"
              onClick={() => {
                if (isSyncedRoom && activeRoomSession) {
                  skipRoomNext(activeRoomSession).catch(() => undefined);
                } else {
                  nextTrack();
                }
              }}
              disabled={isSyncedRoom && roomQueueLen === 0 && !currentTrack}
              aria-label={isSyncedRoom ? 'Next song in room' : 'Next track'}
              title={isSyncedRoom ? 'Skip to next song in room' : 'Next track'}
              className="flex h-10 w-9 items-center justify-center border border-transparent text-[#E6E6EE] transition-colors hover:border-[#2C2C36] hover:bg-[#0F0F12] hover:text-[#FF2A3B] disabled:opacity-40 sm:w-10"
            >
              <SkipForward className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <div className="ml-1 hidden items-center gap-2 lg:flex">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              className="flex h-9 w-9 items-center justify-center text-[#7E7E90] transition-colors hover:bg-[#0F0F12] hover:text-[#E6E6EE]"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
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
              className="sona-slider w-20"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
