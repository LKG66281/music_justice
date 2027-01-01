import Hls from 'hls.js';
import type { EqSettings, Track } from '../types/music';

interface EngineCallbacks {
  onTimeUpdate: (positionSec: number, durationSec: number) => void;
  onBufferUpdate?: (bufferedPercent: number, isBuffering: boolean) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}

const INITIAL_PREBUFFER_SEC = 10; // wait for ~10s cushion (or ~14% of song) before initial play
const RESUME_PREBUFFER_SEC = 5; // wait for ~5s cushion after a mid-song stall
const MAX_PREBUFFER_WAIT_MS = 7000; // never trap the listener forever on slow CDNs

/**
 * Modular Web Audio + HTMLAudio playback engine with smart pre-buffering.
 * - Preloads remote streams eagerly (`preload="auto"`), holds playback briefly
 *   until a healthy buffer cushion is fetched so audio stops stuttering every 1-2s,
 *   and reports real `bufferedPercent` (0-100) + `isBuffering` to the UI.
 */
export class SonaAudioEngine {
  private ctx: AudioContext | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private audioEl: HTMLAudioElement | null = null;
  private hls: Hls | null = null;
  private hlsActive = false;
  private loadSeq = 0;
  private synthNodes: OscillatorNode[] = [];
  private synthGain: GainNode | null = null;
  private synthLfo: OscillatorNode | null = null;
  private synthTimer: number | null = null;
  private synthStartCtxTime = 0;
  private synthOffsetSec = 0;

  private currentTrack: Track | null = null;
  private isPlaying = false;
  private wantPlay = false;
  private isBuffering = false;
  private bufferedPercent = 0;
  private waitingForCushion = false;
  private cushionTargetSec = INITIAL_PREBUFFER_SEC;
  private cushionTimer: number | null = null;
  private cushionPoll: number | null = null;
  private pendingSeekSec: number | null = null;

  private volume = 0.72;
  private playbackRate = 1;
  private eq: EqSettings = { preset: 'flat', bassDb: 0, midDb: 0, trebleDb: 0 };
  private callbacks: EngineCallbacks;

  constructor(callbacks: EngineCallbacks) {
    this.callbacks = callbacks;
  }

  supportsDirectAudioEffects(): boolean {
    return Boolean(this.currentTrack?.isDemoSynth);
  }

  private destroyHls(): void {
    if (this.hls) {
      try {
        this.hls.destroy();
      } catch {
        // ignore
      }
      this.hls = null;
    }
    this.hlsActive = false;
  }

  private isHlsUrl(url?: string | null): boolean {
    if (!url) return false;
    if (/\.m3u8(\?|$)/i.test(url)) return true;
    try {
      const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
      const inner = parsed.searchParams.get('url');
      if (inner && /\.m3u8(\?|$)/i.test(inner)) return true;
    } catch {
      // ignore
    }
    return false;
  }

  /**
   * Call synchronously inside a click/tap handler before async stream resolution
   * so browsers retain autoplay permission on the shared <audio> element.
   */
  unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      const el = this.ensureAudioElement();
      if (el.paused && !el.src) {
        // Silent 1-sample WAV unlocks HTMLAudioElement without audible blip
        el.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        el.volume = 0;
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (!this.wantPlay && el.src.startsWith('data:audio/wav')) {
              el.pause();
            }
          }).catch(() => undefined);
        }
      }
    } catch {
      // ignore
    }
  }

  private clearCushionTimers(): void {
    if (this.cushionTimer !== null) {
      window.clearTimeout(this.cushionTimer);
      this.cushionTimer = null;
    }
    if (this.cushionPoll !== null) {
      window.clearInterval(this.cushionPoll);
      this.cushionPoll = null;
    }
    this.waitingForCushion = false;
  }

  private computeBufferStats(): { pct: number; aheadSec: number; duration: number } {
    const el = this.audioEl;
    if (!el || !this.currentTrack) return { pct: 0, aheadSec: 0, duration: 0 };
    if (this.currentTrack.isDemoSynth) return { pct: 100, aheadSec: 999, duration: this.currentTrack.durationSec };

    const duration =
      !this.currentTrack.isLive && Number.isFinite(el.duration) && el.duration > 0
        ? el.duration
        : this.currentTrack.durationSec;

    const currentTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    let maxEnd = 0;
    let currentRangeEnd = 0;
    try {
      const ranges = el.buffered;
      for (let i = 0; i < ranges.length; i += 1) {
        const start = ranges.start(i);
        const end = ranges.end(i);
        if (end > maxEnd) maxEnd = end;
        if (currentTime >= start - 0.5 && currentTime <= end + 0.5) {
          currentRangeEnd = Math.max(currentRangeEnd, end);
        }
      }
    } catch {
      return { pct: this.bufferedPercent, aheadSec: 0, duration };
    }

    const aheadSec = Math.max(0, (currentRangeEnd || maxEnd) - currentTime);
    if (this.currentTrack.isLive) {
      const livePct = el.readyState >= 3 ? 100 : el.readyState === 2 ? 60 : el.readyState === 1 ? 25 : 5;
      return { pct: livePct, aheadSec, duration: 0 };
    }

    const pct = duration > 0 ? Math.max(0, Math.min(100, (maxEnd / duration) * 100)) : 0;
    return { pct, aheadSec, duration };
  }

  private emitBuffer(isBufferingOverride?: boolean): void {
    const { pct } = this.computeBufferStats();
    this.bufferedPercent = pct;
    if (typeof isBufferingOverride === 'boolean') {
      this.isBuffering = isBufferingOverride;
    }
    this.callbacks.onBufferUpdate?.(Math.round(this.bufferedPercent), this.isBuffering);
  }

  private applyPendingSeek(el: HTMLAudioElement): void {
    if (
      this.pendingSeekSec === null ||
      !this.currentTrack ||
      this.currentTrack.isLive ||
      this.currentTrack.isDemoSynth
    ) {
      return;
    }
    const dur =
      Number.isFinite(el.duration) && el.duration > 0
        ? el.duration
        : this.currentTrack.durationSec;
    const safeTarget =
      dur > 1
        ? Math.max(0, Math.min(this.pendingSeekSec, dur - 0.5))
        : Math.max(0, this.pendingSeekSec);

    if (safeTarget <= 0) {
      this.pendingSeekSec = null;
      return;
    }
    if (el.readyState < 1) return;

    try {
      el.currentTime = safeTarget;
      this.pendingSeekSec = null;
      if (dur > 0) {
        this.callbacks.onTimeUpdate(safeTarget, dur);
      }
    } catch {
      // Retry when metadata/canplay is ready
    }
  }

  private startPlaybackNow(expectedSeq?: number): void {
    const el = this.audioEl;
    if (!el || !this.wantPlay || !this.currentTrack || this.currentTrack.isDemoSynth) return;
    if (typeof expectedSeq === 'number' && expectedSeq !== this.loadSeq) return;
    this.clearCushionTimers();
    this.applyPendingSeek(el);
    el.volume = this.volume;

    el.play()
      .then(() => {
        if (typeof expectedSeq === 'number' && expectedSeq !== this.loadSeq) return;
        this.isPlaying = true;
        this.emitBuffer(false);
      })
      .catch((err: unknown) => {
        if (typeof expectedSeq === 'number' && expectedSeq !== this.loadSeq) return;
        const errName = (err as { name?: string } | null)?.name || '';
        // Ignore harmless interruptions when the user switches tracks quickly
        if (errName === 'AbortError') return;
        this.isPlaying = false;
        this.wantPlay = false;
        this.emitBuffer(false);
        if (errName === 'NotAllowedError') {
          this.callbacks.onError('Tap Play once to enable audio in this browser.');
        } else {
          this.callbacks.onError('This audio stream could not be played right now.');
        }
      });
  }

  private waitForBufferCushion(targetSec: number): void {
    const el = this.audioEl;
    if (!el || !this.currentTrack || this.currentTrack.isDemoSynth) return;

    this.clearCushionTimers();
    this.waitingForCushion = true;
    this.cushionTargetSec = targetSec;
    this.emitBuffer(true);

    const check = () => {
      if (!this.wantPlay || !this.audioEl || !this.waitingForCushion) {
        this.clearCushionTimers();
        return;
      }

      const { pct, aheadSec, duration } = this.computeBufferStats();
      this.bufferedPercent = pct;
      this.callbacks.onBufferUpdate?.(Math.round(pct), true);

      if (this.currentTrack?.isLive) {
        if (this.audioEl.readyState >= 3) {
          this.startPlaybackNow();
        }
        return;
      }

      const required = duration > 0 ? Math.min(this.cushionTargetSec, Math.max(2.5, duration * 0.14)) : this.cushionTargetSec;
      const nearEnd = duration > 0 && this.audioEl.currentTime + aheadSec >= duration - 0.8;
      if (aheadSec >= required || this.audioEl.readyState >= 4 || pct >= 98 || nearEnd) {
        this.startPlaybackNow();
      }
    };

    check();
    if (this.waitingForCushion) {
      this.cushionPoll = window.setInterval(check, 260);
      this.cushionTimer = window.setTimeout(() => {
        if (this.waitingForCushion && this.wantPlay) {
          this.startPlaybackNow();
        }
      }, MAX_PREBUFFER_WAIT_MS);
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      this.bassFilter = this.ctx.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 180;

      this.midFilter = this.ctx.createBiquadFilter();
      this.midFilter.type = 'peaking';
      this.midFilter.frequency.value = 1100;
      this.midFilter.Q.value = 0.9;

      this.trebleFilter = this.ctx.createBiquadFilter();
      this.trebleFilter.type = 'highshelf';
      this.trebleFilter.frequency.value = 3800;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.82;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.bassFilter.connect(this.midFilter);
      this.midFilter.connect(this.trebleFilter);
      this.trebleFilter.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.applyEq(this.eq);
    }
    return this.ctx;
  }

  private stopSynth(): void {
    if (this.synthTimer !== null) {
      window.clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    for (const osc of this.synthNodes) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.synthNodes = [];
    if (this.synthLfo) {
      try {
        this.synthLfo.stop();
        this.synthLfo.disconnect();
      } catch {
        // Already stopped
      }
      this.synthLfo = null;
    }
    if (this.synthGain) {
      try {
        this.synthGain.disconnect();
      } catch {
        // Already disconnected
      }
      this.synthGain = null;
    }
  }

  private startSynth(track: Track, startAtSec: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.bassFilter) {
      this.callbacks.onError('Web Audio API is not supported in this browser.');
      return;
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => undefined);
    }

    this.stopSynth();
    this.clearCushionTimers();

    const baseFreq = (track.synthFrequency ?? 174.61) * Math.max(0.5, Math.min(2, this.playbackRate));
    const ratios = [1, 1.25, 1.5, 1.875, 2.25];
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0.001, ctx.currentTime);
    bus.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.35);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 920;
    lowpass.Q.value = 0.7;

    const lfo = ctx.createOscillator();
    const lfoDepth = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = 0.14 * this.playbackRate;
    lfoDepth.gain.value = 340;
    lfo.connect(lfoDepth);
    lfoDepth.connect(lowpass.frequency);
    lfo.start();
    this.synthLfo = lfo;

    ratios.forEach((ratio, idx) => {
      const osc = ctx.createOscillator();
      const oscGain = ctx.createGain();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.value = baseFreq * ratio;
      osc.detune.value = (idx - 2) * 3.5;
      oscGain.gain.value = 0.24 / (idx + 1);
      osc.connect(oscGain);
      oscGain.connect(lowpass);
      osc.start();
      this.synthNodes.push(osc);
    });

    lowpass.connect(bus);
    bus.connect(this.bassFilter);
    this.synthGain = bus;

    this.synthOffsetSec = Math.max(0, Math.min(startAtSec, track.durationSec));
    this.synthStartCtxTime = ctx.currentTime;
    this.isPlaying = true;
    this.wantPlay = true;
    this.bufferedPercent = 100;
    this.isBuffering = false;
    this.callbacks.onBufferUpdate?.(100, false);

    this.synthTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.ctx || !this.currentTrack) return;
      const elapsed = (this.ctx.currentTime - this.synthStartCtxTime) * this.playbackRate;
      const pos = this.synthOffsetSec + elapsed;
      if (pos >= this.currentTrack.durationSec) {
        this.callbacks.onTimeUpdate(this.currentTrack.durationSec, this.currentTrack.durationSec);
        this.stopSynth();
        this.isPlaying = false;
        this.wantPlay = false;
        this.callbacks.onEnded();
        return;
      }
      this.callbacks.onTimeUpdate(pos, this.currentTrack.durationSec);
    }, 150);
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (!this.audioEl) {
      this.audioEl = new Audio();
      // Eagerly download ahead for smooth stutter-free listening
      // (Never set crossOrigin="anonymous" so external CDNs without CORS headers keep playing.)
      this.audioEl.preload = 'auto';

      this.audioEl.addEventListener('timeupdate', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth) return;
        const dur = this.currentTrack.isLive
          ? 0
          : Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0
          ? this.audioEl.duration
          : this.currentTrack.durationSec;
        this.callbacks.onTimeUpdate(this.audioEl.currentTime, dur);
        this.emitBuffer();
      });

      this.audioEl.addEventListener('progress', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth) return;
        this.emitBuffer();
      });

      this.audioEl.addEventListener('loadedmetadata', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth || this.currentTrack.isLive) return;
        this.applyPendingSeek(this.audioEl);
        if (Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0) {
          this.callbacks.onTimeUpdate(this.audioEl.currentTime, this.audioEl.duration);
        }
        this.emitBuffer();
      });

      this.audioEl.addEventListener('waiting', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth || !this.wantPlay) return;
        this.emitBuffer(true);
      });

      this.audioEl.addEventListener('playing', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth) return;
        this.isPlaying = true;
        this.emitBuffer(false);
      });

      this.audioEl.addEventListener('canplay', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth) return;
        this.applyPendingSeek(this.audioEl);
        this.emitBuffer();
      });

      this.audioEl.addEventListener('canplaythrough', () => {
        if (!this.audioEl || !this.currentTrack || this.currentTrack.isDemoSynth) return;
        this.applyPendingSeek(this.audioEl);
        if (this.waitingForCushion && this.wantPlay) {
          this.startPlaybackNow();
        } else {
          this.emitBuffer(false);
        }
      });

      this.audioEl.addEventListener('ended', () => {
        this.clearCushionTimers();
        this.isPlaying = false;
        this.wantPlay = false;
        this.emitBuffer(false);
        this.callbacks.onEnded();
      });

      this.audioEl.addEventListener('error', () => {
        if (!this.currentTrack || this.currentTrack.isDemoSynth) return;
        if (this.audioEl?.src?.startsWith('data:audio/wav')) return;
        // When hls.js is active it owns error recovery & fatal reporting
        if (this.hlsActive) return;
        if (!this.wantPlay) return;
        this.clearCushionTimers();
        this.isPlaying = false;
        this.wantPlay = false;
        this.emitBuffer(false);
        this.callbacks.onError('This audio stream could not be loaded or is temporarily offline.');
      });
    }
    return this.audioEl;
  }

  loadAndPlay(track: Track, startAtSec = 0): void {
    this.loadSeq += 1;
    const seq = this.loadSeq;
    this.stopSynth();
    this.clearCushionTimers();
    this.destroyHls();
    if (this.audioEl) {
      this.audioEl.pause();
    }

    this.currentTrack = track;
    this.wantPlay = true;
    this.pendingSeekSec =
      !track.isLive && !track.isDemoSynth && Number.isFinite(startAtSec) && startAtSec > 0.5
        ? startAtSec
        : null;

    if (track.isDemoSynth) {
      this.startSynth(track, startAtSec);
      return;
    }

    if (!track.streamUrl || track.availability === 'unavailable' || track.availability === 'region_restricted') {
      this.pendingSeekSec = null;
      this.isPlaying = false;
      this.wantPlay = false;
      this.emitBuffer(false);
      this.callbacks.onError('No playable stream is available for this track.');
      return;
    }

    this.bufferedPercent = 0;
    this.isBuffering = true;
    this.callbacks.onBufferUpdate?.(0, true);

    const audio = this.ensureAudioElement();
    audio.preload = 'auto';
    audio.playbackRate = track.isLive ? 1 : this.playbackRate;
    audio.volume = this.volume;

    const isHls = this.isHlsUrl(track.streamUrl);
    if (isHls && Hls.isSupported()) {
      audio.removeAttribute('src');
      audio.load();
      this.hlsActive = true;
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 20,
        maxMaxBufferLength: 40,
      });
      this.hls = hls;
      let recoveredMedia = false;
      let recoveredNetwork = false;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (seq !== this.loadSeq || !this.wantPlay) return;
        this.applyPendingSeek(audio);
        this.startPlaybackNow(seq);
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (seq !== this.loadSeq || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !recoveredNetwork) {
          recoveredNetwork = true;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
          recoveredMedia = true;
          hls.recoverMediaError();
          return;
        }
        this.destroyHls();
        this.isPlaying = false;
        this.wantPlay = false;
        this.emitBuffer(false);
        this.callbacks.onError('This audio stream could not be loaded or is temporarily offline.');
      });

      hls.loadSource(track.streamUrl);
      hls.attachMedia(audio);
      return;
    }

    audio.src = track.streamUrl;
    audio.load();
    // Play right away so browsers preserve user gesture & stream progressively instead of blocking after a 7s timer.
    this.startPlaybackNow(seq);
  }

  pause(): void {
    if (!this.currentTrack) return;
    this.wantPlay = false;
    this.clearCushionTimers();
    if (this.currentTrack.isDemoSynth) {
      if (this.ctx && this.isPlaying) {
        const elapsed = (this.ctx.currentTime - this.synthStartCtxTime) * this.playbackRate;
        this.synthOffsetSec = Math.min(this.synthOffsetSec + elapsed, this.currentTrack.durationSec);
      }
      this.stopSynth();
      this.isPlaying = false;
      return;
    }
    this.audioEl?.pause();
    this.isPlaying = false;
    this.emitBuffer(false);
  }

  resume(): void {
    if (!this.currentTrack) return;
    this.wantPlay = true;
    if (this.currentTrack.isDemoSynth) {
      this.startSynth(this.currentTrack, this.synthOffsetSec);
      return;
    }
    if (this.audioEl) {
      const { aheadSec } = this.computeBufferStats();
      if (!this.currentTrack.isLive && aheadSec < 2 && this.audioEl.readyState < 3) {
        this.waitForBufferCushion(RESUME_PREBUFFER_SEC);
      } else {
        this.startPlaybackNow();
      }
    }
  }

  seek(sec: number): void {
    if (!this.currentTrack || this.currentTrack.isLive) return;
    const maxDur =
      !this.currentTrack.isDemoSynth && this.audioEl && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 0
        ? this.audioEl.duration
        : this.currentTrack.durationSec;
    const clamped = maxDur > 0 ? Math.max(0, Math.min(sec, maxDur)) : Math.max(0, sec);
    if (this.currentTrack.isDemoSynth) {
      this.synthOffsetSec = clamped;
      if (this.isPlaying && this.ctx) {
        this.synthStartCtxTime = this.ctx.currentTime;
      }
      this.callbacks.onTimeUpdate(clamped, this.currentTrack.durationSec);
      return;
    }
    if (this.audioEl) {
      if (this.audioEl.readyState < 1) {
        this.pendingSeekSec = clamped;
        this.callbacks.onTimeUpdate(clamped, maxDur);
        return;
      }
      this.pendingSeekSec = null;
      this.audioEl.currentTime = clamped;
      this.callbacks.onTimeUpdate(clamped, maxDur);
      if (this.wantPlay) {
        const { aheadSec } = this.computeBufferStats();
        if (aheadSec < 2.5 && this.audioEl.readyState < 3) {
          this.audioEl.pause();
          this.waitForBufferCushion(RESUME_PREBUFFER_SEC);
        }
      } else {
        this.emitBuffer();
      }
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
    if (this.audioEl) {
      this.audioEl.volume = this.volume;
    }
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = Math.max(0.5, Math.min(2, rate));
    if (this.audioEl && !this.currentTrack?.isLive) {
      this.audioEl.playbackRate = this.playbackRate;
    }
    if (this.currentTrack?.isDemoSynth && this.isPlaying) {
      if (this.ctx) {
        const elapsed = (this.ctx.currentTime - this.synthStartCtxTime) * this.playbackRate;
        this.synthOffsetSec = Math.min(this.synthOffsetSec + elapsed, this.currentTrack.durationSec);
      }
      this.startSynth(this.currentTrack, this.synthOffsetSec);
    }
  }

  applyEq(eq: EqSettings): void {
    this.eq = eq;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.bassFilter?.gain.setTargetAtTime(eq.bassDb, now, 0.04);
    this.midFilter?.gain.setTargetAtTime(eq.midDb, now, 0.04);
    this.trebleFilter?.gain.setTargetAtTime(eq.trebleDb, now, 0.04);
  }

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.isPlaying || !this.currentTrack?.isDemoSynth) return false;
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  dispose(): void {
    this.loadSeq += 1;
    this.wantPlay = false;
    this.clearCushionTimers();
    this.destroyHls();
    this.stopSynth();
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.src = '';
    }
    if (this.ctx) {
      this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }
}
