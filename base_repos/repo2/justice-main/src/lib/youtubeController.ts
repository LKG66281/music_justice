const ALLOWED_ORIGINS = new Set(['https://www.youtube.com', 'https://www.youtube-nocookie.com']);

export type YouTubePlaybackState = 'playing' | 'paused' | 'ended' | 'buffering';

interface YouTubeCallbacks {
  onStateChange: (state: YouTubePlaybackState) => void;
  onTimeUpdate: (positionSec: number, durationSec: number) => void;
  onBufferUpdate?: (bufferedPercent: number, isBuffering: boolean) => void;
  onError: (message: string) => void;
}

const YT_PREBUFFER_TARGET = 0.08; // wait briefly until ~8% is fetched before auto-starting (if slow, start after timeout)
const YT_PREBUFFER_MAX_MS = 4000;

/**
 * Lightweight, rock-solid official YouTube IFrame postMessage controller.
 * Reports real `videoLoadedFraction` (0-100%) and buffering state directly from
 * YouTube's official `infoDelivery` messages so users see a live fetching bar.
 */
export class YouTubePlayerController {
  private iframe: HTMLIFrameElement | null = null;
  private callbacks: YouTubeCallbacks;
  private messageListener: ((event: MessageEvent) => void) | null = null;
  private subscribeTimer: number | null = null;
  private prebufferTimer: number | null = null;
  private lastDuration = 0;
  private lastCurrentTime = 0;
  private lastLoadedFraction = 0;
  private isBuffering = false;
  private awaitingInitialStart = false;
  private pendingVolume = 0.72;
  private pendingMuted = false;
  private pendingSeekSec: number | null = null;
  private endedEmitted = false;

  constructor(callbacks: YouTubeCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined') {
      this.messageListener = (event: MessageEvent) => this.handleMessage(event);
      window.addEventListener('message', this.messageListener);
    }
  }

  setPendingSeek(sec: number | null): void {
    this.pendingSeekSec =
      sec !== null && Number.isFinite(sec) && sec > 0.5 ? sec : null;
  }

  attachIframe(el: HTMLIFrameElement | null): void {
    this.iframe = el;
    this.lastDuration = 0;
    this.lastCurrentTime = 0;
    this.lastLoadedFraction = 0;
    this.isBuffering = Boolean(el);
    this.awaitingInitialStart = Boolean(el);
    this.endedEmitted = false;
    this.stopSubscribeLoop();
    this.clearPrebufferTimer();
    if (!el) return;

    this.callbacks.onBufferUpdate?.(0, true);

    const sendListening = () => {
      this.postRaw({ event: 'listening' });
      this.setVolume(this.pendingVolume);
      this.setMuted(this.pendingMuted);
    };
    sendListening();
    let attempts = 0;
    this.subscribeTimer = window.setInterval(() => {
      attempts += 1;
      if (!this.iframe || attempts > 12) {
        this.stopSubscribeLoop();
        return;
      }
      sendListening();
    }, 500);
  }

  private stopSubscribeLoop(): void {
    if (this.subscribeTimer !== null) {
      window.clearInterval(this.subscribeTimer);
      this.subscribeTimer = null;
    }
  }

  private clearPrebufferTimer(): void {
    if (this.prebufferTimer !== null) {
      window.clearTimeout(this.prebufferTimer);
      this.prebufferTimer = null;
    }
  }

  private postRaw(payload: Record<string, unknown>): void {
    const win = this.iframe?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(JSON.stringify(payload), 'https://www.youtube.com');
    } catch {
      // Ignore cross-origin transient failures while loading
    }
  }

  private sendCommand(func: string, args: unknown[] = []): void {
    this.postRaw({ event: 'command', func, args });
  }

  private handleMessage(event: MessageEvent): void {
    if (!this.iframe || !ALLOWED_ORIGINS.has(event.origin)) return;
    if (this.iframe.contentWindow && event.source !== this.iframe.contentWindow) return;

    let data: {
      event?: string;
      info?: {
        playerState?: number;
        currentTime?: number;
        duration?: number;
        videoLoadedFraction?: number;
      } | number;
    };

    if (typeof event.data === 'string') {
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
    } else if (event.data && typeof event.data === 'object') {
      data = event.data;
    } else {
      return;
    }

    if (data.event === 'onReady') {
      this.stopSubscribeLoop();
      this.setVolume(this.pendingVolume);
      this.setMuted(this.pendingMuted);
      if (this.pendingSeekSec !== null && this.pendingSeekSec > 0.5) {
        this.seek(this.pendingSeekSec);
      }
      // Kick off loading and let a quick initial buffer chunk build before smooth playback
      this.play();
      this.awaitingInitialStart = true;
      this.isBuffering = true;
      this.callbacks.onBufferUpdate?.(Math.round(this.lastLoadedFraction * 100), true);
      this.clearPrebufferTimer();
      this.prebufferTimer = window.setTimeout(() => {
        if (this.awaitingInitialStart) {
          this.awaitingInitialStart = false;
          if (this.pendingSeekSec !== null && this.pendingSeekSec > 0.5) {
            this.seek(this.pendingSeekSec);
          }
          this.play();
        }
      }, YT_PREBUFFER_MAX_MS);
      return;
    }

    if (data.event === 'onStateChange' && typeof data.info === 'number') {
      this.emitState(data.info);
      return;
    }

    if (data.event === 'onError' && typeof data.info === 'number') {
      this.clearPrebufferTimer();
      this.isBuffering = false;
      this.callbacks.onBufferUpdate?.(0, false);
      const code = data.info;
      const msg =
        code === 101 || code === 150
          ? 'The video owner disabled embedded playback for this song. Try another version from Search.'
          : code === 100
          ? 'This YouTube video is unavailable or was removed.'
          : 'YouTube playback could not start for this video.';
      this.callbacks.onError(msg);
      return;
    }

    if (data.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
      if (typeof data.info.playerState === 'number') {
        this.emitState(data.info.playerState);
      }
      if (
        typeof data.info.videoLoadedFraction === 'number' &&
        Number.isFinite(data.info.videoLoadedFraction)
      ) {
        this.lastLoadedFraction = Math.max(0, Math.min(1, data.info.videoLoadedFraction));
        this.callbacks.onBufferUpdate?.(Math.round(this.lastLoadedFraction * 100), this.isBuffering);
        if (this.awaitingInitialStart && this.lastLoadedFraction >= YT_PREBUFFER_TARGET) {
          this.awaitingInitialStart = false;
          this.clearPrebufferTimer();
          this.play();
        }
      }
      if (typeof data.info.duration === 'number' && Number.isFinite(data.info.duration) && data.info.duration > 0) {
        this.lastDuration = data.info.duration;
      }
      if (typeof data.info.currentTime === 'number' && Number.isFinite(data.info.currentTime) && data.info.currentTime >= 0) {
        this.lastCurrentTime = data.info.currentTime;
        this.callbacks.onTimeUpdate(data.info.currentTime, this.lastDuration);
      }
    }
  }

  private emitState(playerState: number): void {
    // Official YT.PlayerState codes: 0=ENDED, 1=PLAYING, 2=PAUSED, 3=BUFFERING
    if (playerState === 1) {
      this.endedEmitted = false;
      this.isBuffering = false;
      this.awaitingInitialStart = false;
      this.clearPrebufferTimer();
      if (this.pendingSeekSec !== null && this.pendingSeekSec > 0.5) {
        const target = this.pendingSeekSec;
        this.pendingSeekSec = null;
        if (Math.abs(this.lastCurrentTime - target) > 2.5) {
          this.seek(target);
        }
      }
      this.callbacks.onBufferUpdate?.(Math.round(this.lastLoadedFraction * 100), false);
      this.callbacks.onStateChange('playing');
    } else if (playerState === 2) {
      this.isBuffering = false;
      this.callbacks.onBufferUpdate?.(Math.round(this.lastLoadedFraction * 100), false);
      this.callbacks.onStateChange('paused');
    } else if (playerState === 3) {
      this.isBuffering = true;
      this.callbacks.onBufferUpdate?.(Math.round(this.lastLoadedFraction * 100), true);
      this.callbacks.onStateChange('buffering');
    } else if (playerState === 0) {
      if (this.endedEmitted) return;
      this.endedEmitted = true;
      this.isBuffering = false;
      this.clearPrebufferTimer();
      this.callbacks.onBufferUpdate?.(100, false);
      this.callbacks.onStateChange('ended');
    }
  }

  play(): void {
    this.sendCommand('playVideo');
  }

  pause(): void {
    this.awaitingInitialStart = false;
    this.clearPrebufferTimer();
    this.sendCommand('pauseVideo');
  }

  stop(): void {
    this.awaitingInitialStart = false;
    this.clearPrebufferTimer();
    this.stopSubscribeLoop();
    this.isBuffering = false;
    this.lastLoadedFraction = 0;
    this.lastCurrentTime = 0;
    this.pendingSeekSec = null;
    this.sendCommand('stopVideo');
  }

  seek(sec: number): void {
    if (!this.iframe) {
      this.setPendingSeek(sec);
      return;
    }
    this.sendCommand('seekTo', [Math.max(0, sec), true]);
  }

  setVolume(vol01: number): void {
    this.pendingVolume = Math.max(0, Math.min(1, vol01));
    this.sendCommand('setVolume', [Math.round(this.pendingVolume * 100)]);
  }

  setMuted(muted: boolean): void {
    this.pendingMuted = muted;
    this.sendCommand(muted ? 'mute' : 'unMute');
  }

  dispose(): void {
    this.stopSubscribeLoop();
    this.clearPrebufferTimer();
    if (this.messageListener && typeof window !== 'undefined') {
      window.removeEventListener('message', this.messageListener);
      this.messageListener = null;
    }
    this.iframe = null;
  }
}
