// Browser Web Speech API helpers for Justice custom wake words (max 5, English + Hinglish) and voice commands.

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      length: number;
      [index: number]: {
        transcript: string;
        confidence: number;
      };
    };
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives?: number;
  onstart: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onaudioend?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export type WakeLanguageCode = 'en-IN' | 'en-US';

export interface WakeWordConfig {
  words: string[];
  lang: WakeLanguageCode;
}

export const MAX_WAKE_WORDS = 5;
export const DEFAULT_WAKE_WORDS = ['hey justice', 'justice'];
export const DEFAULT_WAKE_LANG: WakeLanguageCode = 'en-IN';
export const WAKE_CONFIG_STORAGE_KEY = 'justice_wake_config_v1';
export const WAKE_CONFIG_EVENT = 'justice-wake-config-changed';

export const WAKE_LANGUAGE_OPTIONS: Array<{ id: WakeLanguageCode; label: string; hint: string }> = [
  { id: 'en-IN', label: 'English + Hinglish', hint: 'Best for English, “bhai”, and Hindi song titles' },
  { id: 'en-US', label: 'English (US)', hint: 'Standard US English recognition' },
];

export function sanitizeWakePhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

export function loadWakeWordConfig(): WakeWordConfig {
  if (typeof window === 'undefined') {
    return { words: [...DEFAULT_WAKE_WORDS], lang: DEFAULT_WAKE_LANG };
  }
  try {
    const raw = localStorage.getItem(WAKE_CONFIG_STORAGE_KEY);
    if (!raw) return { words: [...DEFAULT_WAKE_WORDS], lang: DEFAULT_WAKE_LANG };
    const parsed = JSON.parse(raw) as Partial<WakeWordConfig>;
    const cleaned = Array.isArray(parsed.words)
      ? Array.from(
          new Set(
            parsed.words
              .map((w) => sanitizeWakePhrase(String(w)))
              .filter((w) => w.length >= 2)
          )
        ).slice(0, MAX_WAKE_WORDS)
      : [...DEFAULT_WAKE_WORDS];
    const lang: WakeLanguageCode = parsed.lang === 'en-US' ? 'en-US' : 'en-IN';
    return {
      words: cleaned.length > 0 ? cleaned : [...DEFAULT_WAKE_WORDS],
      lang,
    };
  } catch {
    return { words: [...DEFAULT_WAKE_WORDS], lang: DEFAULT_WAKE_LANG };
  }
}

export function saveWakeWordConfig(config: WakeWordConfig): WakeWordConfig {
  const cleaned = Array.from(
    new Set(
      config.words
        .map((w) => sanitizeWakePhrase(w))
        .filter((w) => w.length >= 2)
    )
  ).slice(0, MAX_WAKE_WORDS);
  const next: WakeWordConfig = {
    words: cleaned.length > 0 ? cleaned : [...DEFAULT_WAKE_WORDS],
    lang: config.lang === 'en-US' ? 'en-US' : 'en-IN',
  };
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(WAKE_CONFIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota
    }
    window.dispatchEvent(new CustomEvent(WAKE_CONFIG_EVENT, { detail: next }));
  }
  return next;
}

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return Boolean(getSpeechRecognitionCtor());
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expandPhraseVariants(phrase: string): string[] {
  const clean = sanitizeWakePhrase(phrase);
  if (!clean) return [];
  const variants = new Set<string>([clean]);

  // Forgiving STT variants for Justice and common Hinglish words
  if (/\bjustice\b/.test(clean)) {
    variants.add(clean.replace(/\bjustice\b/g, 'just us'));
    variants.add(clean.replace(/\bjustice\b/g, 'just is'));
    variants.add(clean.replace(/\bjustice\b/g, 'just it'));
    variants.add(clean.replace(/\bjustice\b/g, 'justit'));
  }
  if (/\bbhai\b/.test(clean)) {
    variants.add(clean.replace(/\bbhai\b/g, 'bhaai'));
    variants.add(clean.replace(/\bbhai\b/g, 'bhay'));
    variants.add(clean.replace(/\bbhai\b/g, 'bhai'));
  }
  if (/\bsuno\b/.test(clean)) {
    variants.add(clean.replace(/\bsuno\b/g, 'sunno'));
  }
  if (/\bhey\b/.test(clean)) {
    variants.add(clean.replace(/\bhey\b/g, 'hay'));
  }
  return Array.from(variants);
}

/**
 * Matches any of the listener's custom wake words (up to 5, English & Hinglish).
 * Returns matched flag, which phrase matched, and any command spoken right after it.
 */
export function detectWakeWord(
  transcript: string,
  customWords?: string[]
): { matched: boolean; matchedWord: string; commandAfter: string } {
  const normalized = transcript.trim();
  if (!normalized) return { matched: false, matchedWord: '', commandAfter: '' };

  const phrases = (customWords && customWords.length > 0 ? customWords : DEFAULT_WAKE_WORDS)
    .slice(0, MAX_WAKE_WORDS)
    .filter((w) => w.trim().length >= 2);

  // Check longer multi-word phrases first so "hey bhai" wins over "bhai"
  const sorted = [...phrases].sort((a, b) => b.length - a.length);

  for (const phrase of sorted) {
    const variants = expandPhraseVariants(phrase);
    for (const variant of variants) {
      const pattern = variant
        .split(' ')
        .map((part) => escapeRegex(part))
        .join('\\s*');
      const regex = new RegExp(`(?:^|[\\s,.;!?])${pattern}(?:[\\s,.;!?]+|$)`, 'i');
      const match = regex.exec(normalized);
      if (match) {
        const after = normalized.slice(match.index + match[0].length).trim();
        return { matched: true, matchedWord: phrase, commandAfter: after };
      }
    }
  }

  return { matched: false, matchedWord: '', commandAfter: '' };
}

/**
 * Plays a gentle, short Web Audio chime for wake / send / cancel feedback.
 */
let chimeCtx: AudioContext | null = null;

function getChimeContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!chimeCtx) chimeCtx = new Ctor();
    if (chimeCtx.state === 'suspended') {
      chimeCtx.resume().catch(() => undefined);
    }
    return chimeCtx;
  } catch {
    return null;
  }
}

export function playVoiceChime(kind: 'wake' | 'send' | 'cancel'): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const playTone = (freq: number, start: number, dur: number, peak = 0.08) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  };

  try {
    if (kind === 'wake') {
      playTone(523.25, now, 0.14, 0.09);
      playTone(783.99, now + 0.09, 0.22, 0.09);
    } else if (kind === 'send') {
      playTone(659.25, now, 0.12, 0.07);
      playTone(987.77, now + 0.07, 0.18, 0.06);
    } else {
      playTone(392.0, now, 0.16, 0.05);
      playTone(293.66, now + 0.08, 0.18, 0.04);
    }
  } catch {
    // Ignore audio errors
  }
}

/**
 * Punchy, clearly audible multi-layered bounce sound when the robot hits walls or floor.
 */
export function playBounceSound(intensity = 0.6): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const k = Math.max(0.28, Math.min(1.2, intensity));
  const now = ctx.currentTime;
  try {
    // Main resonant boing sweep
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 180 + (1 - Math.min(1, k)) * 85;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.85, now + 0.055);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.88, now + 0.17);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.min(0.32, 0.24 * k), now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);

    // Sub-bass impact thump
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(118, now);
    thump.frequency.exponentialRampToValueAtTime(44, now + 0.1);
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.exponentialRampToValueAtTime(Math.min(0.28, 0.2 * k), now + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    thump.connect(thumpGain);
    thumpGain.connect(ctx.destination);
    thump.start(now);
    thump.stop(now + 0.12);
  } catch {
    // Ignore audio errors
  }
}

/**
 * Rising chirp when the robot is tossed upward quickly.
 */
export function playThrowSound(): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.13);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  } catch {
    // Ignore audio errors
  }
}

/**
 * Crackling electric lightning bolt sound when switching Normal <-> Dynamic mode.
 */
export function playLightningSound(): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1180, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.15);
    osc.frequency.exponentialRampToValueAtTime(85, now + 0.34);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.38);
  } catch {
    // Ignore audio errors
  }
}

/**
 * Deep roar + whoosh for T-Rex / Crimson Dragon fireball attacks.
 */
export function playFireballSound(): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(72, now + 0.28);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.14, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);
  } catch {
    // Ignore audio errors
  }
}

/**
 * Sci-fi resonant warp sweep when opening/exiting a portal.
 */
export function playPortalSound(): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(720, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.26);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.13, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  } catch {
    // Ignore audio errors
  }
}

/**
 * Sharp metallic katana slash chime during boss duel.
 */
export function playSlashSound(): void {
  const ctx = getChimeContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1450, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.11);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.15, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  } catch {
    // Ignore audio errors
  }
}

export const TTS_VOICE_STORAGE_KEY = 'justice_tts_voice_uri_v1';

export function loadSelectedTtsVoiceUri(): string {
  try {
    return localStorage.getItem(TTS_VOICE_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveSelectedTtsVoiceUri(voiceUri: string): void {
  try {
    if (voiceUri) {
      localStorage.setItem(TTS_VOICE_STORAGE_KEY, voiceUri);
    } else {
      localStorage.removeItem(TTS_VOICE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota issues
  }
}

function scoreLocalVoice(voice: SpeechSynthesisVoice): number {
  let score = 0;
  if (voice.localService) score += 45;
  if (/^en[-_](IN|US|GB|AU)/i.test(voice.lang)) score += 35;
  else if (/^en/i.test(voice.lang)) score += 25;
  else if (/^hi[-_]IN/i.test(voice.lang)) score += 22;

  if (/Natural|Neural|Premium|Enhanced/i.test(voice.name)) score += 24;
  if (/Samantha|Karen|Daniel|Rishi|Veena|Moira|Tessa|Serena|Alex|Ava|Zira|David|Mark|Aria|Jenny|Guy|Google/i.test(voice.name)) {
    score += 18;
  }
  if (/eSpeak|compact/i.test(voice.name)) score -= 25;
  if (voice.default) score += 6;
  return score;
}

export function getAvailableLocalVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return [];
  try {
    const raw = window.speechSynthesis.getVoices();
    const localOnly = raw.filter((v) => v.localService);
    const pool = localOnly.length > 0 ? localOnly : raw;

    // Prefer English & Hindi voices first; fall back to full pool if device has fewer than 2
    const focused = pool.filter((v) => /^(en|hi)/i.test(v.lang));
    const list = focused.length > 0 ? focused : pool;

    const seen = new Set<string>();
    const deduped = list.filter((v) => {
      const key = v.voiceURI || `${v.name}|${v.lang}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return deduped.sort((a, b) => scoreLocalVoice(b) - scoreLocalVoice(a)).slice(0, 24);
  } catch {
    return [];
  }
}

export function getDefaultPreferredVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const sorted = [...voices].sort((a, b) => scoreLocalVoice(b) - scoreLocalVoice(a));
  return sorted[0] ?? null;
}

export function stopSpeaking(): void {
  activeSequenceToken += 1;
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export function speakReply(text: string, onStart?: () => void, onEnd?: () => void): void {
  speakSequence([text], onStart, onEnd);
}

let activeSequenceToken = 0;

/**
 * Speaks multiple short phrases sequentially without calling cancel() between items,
 * so multi-option prompts (like playlist lists) never overlap or cut off early.
 */
export function speakSequence(parts: string[], onStart?: () => void, onEnd?: () => void): void {
  const cleaned = parts
    .map((p) => p.replace(/[*_`#>\[\]]+/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (!isSpeechSynthesisSupported() || cleaned.length === 0) {
    onEnd?.();
    return;
  }

  const token = ++activeSequenceToken;
  let settled = false;
  let startedNotified = false;
  let safetyTimer: number | null = null;

  const clearSafetyTimer = () => {
    if (safetyTimer !== null) {
      window.clearTimeout(safetyTimer);
      safetyTimer = null;
    }
  };

  const finish = () => {
    if (settled) return;
    settled = true;
    clearSafetyTimer();
    onEnd?.();
  };

  const totalChars = cleaned.reduce((acc, s) => acc + s.length, 0);
  const maxTotalMs = Math.max(6000, Math.min(28000, totalChars * 95 + 3200));
  safetyTimer = window.setTimeout(() => {
    if (settled || token !== activeSequenceToken) {
      clearSafetyTimer();
      return;
    }
    stopSpeaking();
    finish();
  }, maxTotalMs);

  const pickVoice = () => {
    const allVoices = window.speechSynthesis.getVoices();
    const savedUri = loadSelectedTtsVoiceUri();
    return (
      (savedUri ? allVoices.find((v) => v.voiceURI === savedUri) : undefined) ||
      getDefaultPreferredVoice(getAvailableLocalVoices()) ||
      allVoices.find((v) => /^en/i.test(v.lang))
    );
  };

  try {
    window.speechSynthesis.cancel();
    const voice = pickVoice();

    const speakChunkAt = (index: number) => {
      if (settled || token !== activeSequenceToken) {
        clearSafetyTimer();
        settled = true;
        return;
      }
      if (index >= cleaned.length) {
        finish();
        return;
      }

      const chunk = cleaned[index].slice(0, 320);
      let chunkSettled = false;
      const chunkTimeoutMs = Math.max(3500, Math.min(12000, chunk.length * 95 + 2200));
      let chunkTimer: number | null = null;

      const advance = () => {
        if (chunkSettled) return;
        chunkSettled = true;
        if (chunkTimer !== null) {
          window.clearTimeout(chunkTimer);
          chunkTimer = null;
        }
        if (settled || token !== activeSequenceToken) {
          clearSafetyTimer();
          settled = true;
          return;
        }
        speakChunkAt(index + 1);
      };

      chunkTimer = window.setTimeout(advance, chunkTimeoutMs);

      try {
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.rate = 1.04;
        utterance.pitch = 1.02;
        utterance.volume = 0.92;
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.onstart = () => {
          if (!settled && token === activeSequenceToken && !startedNotified) {
            startedNotified = true;
            onStart?.();
          }
        };
        utterance.onend = advance;
        utterance.onerror = advance;
        window.speechSynthesis.speak(utterance);
      } catch {
        advance();
      }
    };

    speakChunkAt(0);
  } catch {
    if (token === activeSequenceToken) {
      finish();
    } else {
      clearSafetyTimer();
      settled = true;
    }
  }
}

/**
 * Speaks a short confirmation phrase and resolves when finished or after maxWaitMs,
 * so mobile browsers never stall waiting for speechSynthesis onend events.
 */
export function speakPhraseWait(
  text: string,
  options?: { maxWaitMs?: number; onStart?: () => void }
): Promise<void> {
  if (!isSpeechSynthesisSupported()) {
    return Promise.resolve();
  }
  const maxWaitMs = options?.maxWaitMs ?? 1500;
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, maxWaitMs);
    speakReply(text, options?.onStart, finish);
  });
}
