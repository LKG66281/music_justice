import { ExternalLink, GripHorizontal, ListMusic, LogOut, Maximize2, Radio, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../context/PlayerContext';
import { useRooms } from '../context/RoomsContext';

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const MINIMIZED_BOX_W = 200;
const MINIMIZED_BAR_H = 24;
const MINIMIZED_BOX_H = 200 + MINIMIZED_BAR_H;
const POS_STORAGE_KEY = 'justice_yt_box_pos_v1';

function clampBoxPosition(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y };
  const margin = 8;
  const maxX = Math.max(margin, window.innerWidth - MINIMIZED_BOX_W - margin);
  const maxY = Math.max(margin, window.innerHeight - MINIMIZED_BOX_H - margin);
  return {
    x: Math.round(Math.max(margin, Math.min(maxX, x))),
    y: Math.round(Math.max(margin, Math.min(maxY, y))),
  };
}

function getInitialBoxPosition(): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: 12, y: 120 };
  try {
    const raw = window.localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
        return clampBoxPosition(parsed.x, parsed.y);
      }
    }
  } catch {
    // Ignore storage issues
  }
  const isDesktop = window.innerWidth >= 768;
  if (isDesktop) {
    return clampBoxPosition(window.innerWidth - MINIMIZED_BOX_W - 20, window.innerHeight - MINIMIZED_BOX_H - 80);
  }
  return clampBoxPosition(12, window.innerHeight - MINIMIZED_BOX_H - 128);
}

/**
 * Single persistent official YouTube embedded player.
 * Mounted once at app-shell level ONLY while a YouTube track is active.
 * Never unmounts or hides the iframe when switching screens, expanding FullPlayer,
 * or opening Queue/Sound tabs.
 *
 * YouTube API & Embed Policy Compliance:
 * - Minimum visible viewport strictly >= 200x200px in every layout mode:
 *   - Expanded FullPlayer (Player tab): 300x200 (responsive max 300px, min 200x200)
 *   - Expanded FullPlayer (Queue / Sound tabs): 200x200 compact top dock above scrollable panel
 *   - Minimized floating box: compact 24px top grip bar + 200x200 unobstructed iframe, draggable anywhere on screen
 */
export function PersistentYouTubeStage() {
  const {
    currentTrack,
    isFullPlayerOpen,
    playerPanel,
    playerError,
    broadcastLock,
    setFullPlayerOpen,
    setPlayerPanel,
    closeEmbedTrack,
    attachYouTubeIframe,
  } = usePlayer();
  const { activeRoomSession, leaveRoom } = useRooms();

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const attachedIframeRef = useRef<HTMLIFrameElement | null>(null);
  const videoId = currentTrack?.availability === 'embed_only' ? currentTrack.providerTrackId : null;

  const [boxPos, setBoxPos] = useState<{ x: number; y: number }>(() => getInitialBoxPosition());
  const [dragging, setDragging] = useState(false);
  const [pointerHeld, setPointerHeld] = useState(false);

  const posRef = useRef(boxPos);
  posRef.current = boxPos;

  const dragRef = useRef<{
    active: boolean;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  }>({
    active: false,
    startClientX: 0,
    startClientY: 0,
    originX: boxPos.x,
    originY: boxPos.y,
    moved: false,
  });

  useEffect(() => {
    const onResize = () => {
      setBoxPos((prev) => clampBoxPosition(prev.x, prev.y));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!videoId || !VIDEO_ID_RE.test(videoId)) {
      if (attachedIframeRef.current !== null) {
        attachedIframeRef.current = null;
        attachYouTubeIframe(null);
      }
      return;
    }
    const el = iframeRef.current;
    if (el && attachedIframeRef.current !== el) {
      attachedIframeRef.current = el;
      attachYouTubeIframe(el);
    }
    return () => {
      if (attachedIframeRef.current !== null) {
        attachedIframeRef.current = null;
        attachYouTubeIframe(null);
      }
    };
  }, [videoId, attachYouTubeIframe]);

  if (!videoId || !VIDEO_ID_RE.test(videoId)) {
    return null;
  }

  const isSyncedBroadcast = Boolean(broadcastLock && activeRoomSession);
  const showExpandedNow = isFullPlayerOpen && playerPanel === 'now';
  const embedSrc = `https://www.youtube.com/embed/${videoId}?enablejsapi=1&autoplay=1&playsinline=1&rel=0&controls=1`;
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const handleDragPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isFullPlayerOpen) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    dragRef.current = {
      active: true,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: posRef.current.x,
      originY: posRef.current.y,
      moved: false,
    };
    setPointerHeld(true);
    setDragging(false);
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startClientX;
    const dy = e.clientY - dragRef.current.startClientY;
    if (!dragRef.current.moved && Math.hypot(dx, dy) > 4) {
      dragRef.current.moved = true;
      setDragging(true);
    }
    const next = clampBoxPosition(dragRef.current.originX + dx, dragRef.current.originY + dy);
    posRef.current = next;
    setBoxPos(next);
  };

  const handleDragPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    setPointerHeld(false);
    setDragging(false);

    if (wasMoved) {
      try {
        window.localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(posRef.current));
      } catch {
        // Ignore
      }
    } else if ((e.target as HTMLElement).closest('[data-expand-trigger="true"]')) {
      setPlayerPanel('now');
      setFullPlayerOpen(true);
    }
  };

  // Use flex-col-reverse when minimized so child[0] (the iframe wrapper) stays at DOM index 0 forever (never remounts!)
  const containerClass = showExpandedNow
    ? 'fixed left-1/2 top-[60px] z-[60] flex w-[min(calc(100vw-32px),300px)] min-w-[200px] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#09090C] shadow-2xl shadow-black/80 transition-all duration-200'
    : isFullPlayerOpen
    ? // Queue / Sound tab: strictly 200x200 compact top dock pinned below FullPlayer header so queue controls never overlap
      'fixed left-1/2 top-[60px] z-[60] flex w-[200px] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-white/[0.1] bg-[#09090C] shadow-2xl shadow-black/80 transition-all duration-200'
    : // Minimized floating box: 200px wide, draggable anywhere on screen via top grip bar
      `fixed z-40 flex w-[200px] flex-col-reverse overflow-hidden rounded-xl border bg-[#121217] ${
        dragging
          ? 'border-[var(--accent-color)]/80 ring-2 ring-[#E34855]/40 shadow-[0_20px_50px_rgba(0,0,0,0.9)] transition-none'
          : 'border-white/[0.14] shadow-2xl shadow-black/85 transition-shadow duration-200'
      }`;

  const containerStyle = !isFullPlayerOpen
    ? { left: `${boxPos.x}px`, top: `${boxPos.y}px` }
    : undefined;

  const iframeBoxClass = showExpandedNow
    ? 'relative h-[200px] w-full shrink-0 bg-[#09090C]'
    : 'relative h-[200px] w-[200px] shrink-0 bg-[#09090C]';

  return (
    <div className={containerClass} style={containerStyle}>
      {/* Child 0 (constant DOM position): strictly >= 200x200 unobstructed YouTube viewport */}
      <div className={iframeBoxClass}>
        {playerError ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#121217] px-3 text-center">
            {currentTrack?.artworkUrl && (
              <img
                src={currentTrack.artworkUrl}
                alt={currentTrack.title}
                className="h-12 w-12 rounded-lg border border-white/[0.08] object-cover opacity-85"
              />
            )}
            <p className="line-clamp-3 text-[11px] leading-snug text-[#F4F1F2]">{playerError}</p>
            <a
              href={watchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-[#E34855] px-2.5 py-1 text-[11px] font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90"
            >
              Open on YouTube
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        ) : (
          <iframe
            key={videoId}
            ref={iframeRef}
            src={embedSrc}
            title={currentTrack?.title ?? 'YouTube Music player'}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={() => {
              const el = iframeRef.current;
              if (el && attachedIframeRef.current !== el) {
                attachedIframeRef.current = el;
                attachYouTubeIframe(el);
              }
            }}
            className={`h-full w-full border-0 bg-[#09090C] ${
              isSyncedBroadcast || pointerHeld ? 'pointer-events-none' : ''
            }`}
          />
        )}

        {isSyncedBroadcast && !playerError && isFullPlayerOpen && (
          <div className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-[#09090C]/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
            <Radio className="h-2.5 w-2.5 text-emerald-400" aria-hidden="true" />
            LIVE SYNC
          </div>
        )}
      </div>

      {/* Minimized-only compact 24px draggable handle bar above video (hold & drag anywhere on screen) */}
      {!isFullPlayerOpen && (
        <div
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={handleDragPointerUp}
          onPointerCancel={handleDragPointerUp}
          title="Drag to move video anywhere · Tap title to expand"
          className="flex h-6 w-full shrink-0 touch-none select-none cursor-grab items-center justify-between gap-1 border-b border-white/[0.08] bg-[#121217] px-1.5 active:cursor-grabbing"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-[#E34855]" aria-hidden="true" />
            <span
              data-expand-trigger="true"
              className="min-w-0 flex-1 truncate text-[11px] font-medium leading-none text-[#F4F1F2] hover:text-[#E34855]"
            >
              {isSyncedBroadcast ? 'Live Sync · ' : ''}
              {currentTrack?.title ?? 'YouTube Music'}
            </span>
          </div>

          <div
            className="flex shrink-0 items-center gap-0.5"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setPlayerPanel('queue');
                setFullPlayerOpen(true);
              }}
              aria-label="Open queue"
              title="Open queue"
              className="flex h-5 w-5 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
            >
              <ListMusic className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPlayerPanel('now');
                setFullPlayerOpen(true);
              }}
              aria-label="Expand music player"
              title="Expand player"
              className="flex h-5 w-5 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
            >
              <Maximize2 className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
            {isSyncedBroadcast ? (
              <button
                type="button"
                onClick={() => leaveRoom()}
                aria-label="Leave synced room"
                title="Leave listening room"
                className="flex h-5 w-5 items-center justify-center rounded text-[#E34855] transition-colors hover:bg-[#19191F]"
              >
                <LogOut className="h-2.5 w-2.5" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={closeEmbedTrack}
                aria-label="Close video player"
                title="Stop and close video player"
                className="flex h-5 w-5 items-center justify-center rounded text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#E34855]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
