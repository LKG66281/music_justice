import { Heart, ListPlus, Pause, Play, Plus } from 'lucide-react';
import { useState } from 'react';
import { usePlayer } from '../context/PlayerContext';
import { formatDuration } from '../lib/format';
import type { Track } from '../types/music';
import { DynamicText } from './DynamicText';
import { SafeImage } from './SafeImage';

interface TrackRowProps {
  track: Track;
  queueContext?: Track[];
  onRemoved?: () => void;
}

export function TrackRow({ track, queueContext }: TrackRowProps) {
  const {
    currentTrack,
    isPlaying,
    likedIds,
    playlists,
    playTrack,
    togglePlayPause,
    toggleLike,
    addToQueue,
    addTrackToPlaylist,
  } = usePlayer();

  const [showPicker, setShowPicker] = useState(false);
  const [queuedNotice, setQueuedNotice] = useState(false);

  const active = currentTrack?.id === track.id;
  const playable =
    track.availability === 'preview' ||
    track.availability === 'full' ||
    track.availability === 'embed_only' ||
    track.availability === 'local_synth_demo';
  const liked = likedIds.includes(track.id);

  const handlePrimary = () => {
    if (!playable) return;
    if (active && track.availability !== 'embed_only') {
      togglePlayPause();
    } else {
      playTrack(track, queueContext);
    }
  };

  const handleQueue = () => {
    if (!playable) return;
    addToQueue(track);
    setQueuedNotice(true);
    window.setTimeout(() => setQueuedNotice(false), 1200);
  };

  return (
    <div className="relative max-w-full overflow-hidden px-3 py-2 transition-colors hover:bg-[#121217]/80 sm:px-4">
      <div className="flex min-w-0 items-center justify-between gap-2 sm:gap-3">
        <button
          type="button"
          onClick={handlePrimary}
          disabled={!playable}
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-not-allowed disabled:opacity-50 sm:gap-3.5"
        >
          <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-white/[0.08]">
            <SafeImage
              src={track.artworkUrl}
              alt={track.title}
              accentColor={track.accentColor}
              className="h-full w-full"
            />
            {playable && (
              <div
                className={`absolute inset-0 flex items-center justify-center bg-[#09090C]/70 transition-opacity ${
                  active ? 'opacity-100' : 'opacity-0 hover:opacity-100'
                }`}
              >
                {active && isPlaying ? (
                  <Pause className="h-4 w-4 fill-[var(--accent-color)] text-[#E34855]" aria-hidden="true" />
                ) : (
                  <Play className="ml-0.5 h-4 w-4 fill-[#F4F1F2] text-[#F4F1F2]" aria-hidden="true" />
                )}
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1 overflow-hidden">
            <p className={`truncate text-sm font-medium ${active ? 'text-[#E34855]' : 'text-[#F4F1F2]'}`}>
              <DynamicText text={track.title} animKey={track.id} />
            </p>
            <p className="truncate text-xs text-[#A1A1AA]">
              <DynamicText
                text={`${track.artist}${track.album ? ` · ${track.album}` : track.genre ? ` · ${track.genre}` : ''}${track.releaseYear ? ` · ${track.releaseYear}` : ''}`}
                animKey={`${track.id}:meta`}
              />
            </p>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {playable && (
            <>
              <button
                type="button"
                onClick={handleQueue}
                title={queuedNotice ? 'Added to queue' : 'Add to queue'}
                aria-label={`Add ${track.title} to queue`}
                className="hidden h-10 w-10 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2] sm:flex"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>

              {playlists.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowPicker((prev) => !prev)}
                  title="Add to playlist"
                  aria-label={`Add ${track.title} to playlist`}
                  className="hidden h-10 w-10 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2] sm:flex"
                >
                  <ListPlus className="h-4 w-4" aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleLike(track)}
                aria-label={liked ? `Remove ${track.title} from favourites` : `Save ${track.title} to favourites`}
                className={`flex h-11 w-11 items-center justify-center rounded-lg transition-colors ${
                  liked ? 'text-[#E34855]' : 'text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                }`}
              >
                <Heart className={`h-4 w-4 ${liked ? 'fill-current' : ''}`} aria-hidden="true" />
              </button>
            </>
          )}

          <span
            className={`ml-0.5 w-11 text-right font-mono text-xs tabular-nums ${
              track.isLive ? 'font-medium text-[#E34855]' : 'text-[#A1A1AA]'
            }`}
          >
            {!playable ? '—' : track.isLive ? 'LIVE' : track.durationSec > 0 ? formatDuration(track.durationSec) : 'Full'}
          </span>
        </div>
      </div>

      {showPicker && playlists.length > 0 && (
        <div className="mt-2 ml-14 rounded-xl border border-white/[0.08] bg-[#19191F] p-2">
          <p className="px-2.5 py-1 text-[11px] font-medium text-[#A1A1AA]">Add to playlist</p>
          {playlists.map((pl) => {
            const exists = pl.trackIds.includes(track.id);
            return (
              <button
                key={pl.id}
                type="button"
                onClick={() => {
                  if (!exists) addTrackToPlaylist(pl.id, track);
                  setShowPicker(false);
                }}
                className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-[#F4F1F2] transition-colors hover:bg-white/[0.06]"
              >
                <span className="truncate">{pl.title}</span>
                <span className={`ml-2 shrink-0 ${exists ? 'text-[#E34855]' : 'text-[#A1A1AA]'}`}>
                  {exists ? 'Added' : 'Add'}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
