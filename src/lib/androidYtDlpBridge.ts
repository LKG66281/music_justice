export interface AndroidYtDlpBridge {
  isAvailable?: () => boolean;
  resolveAudioUrl?: (videoId: string, query: string, requestId: string) => void;
  cancelResolve?: (requestId: string) => boolean;
  downloadAudioToCache?: (videoId: string, query: string, trackId: string, requestId: string) => void;
  hasCachedAudio?: (trackId: string) => boolean;
  deleteCachedAudio?: (trackId: string) => boolean;
  getCachedAudioBase64?: (trackId: string) => string;
}

export interface YtDlpHealthState {
  failureCount: number;
  cooldownUntilMs: number;
  lastErrorReason: string | null;
  remoteEnabled: boolean;
}

export interface YtDlpHealthTracker {
  canAttempt: (nowMs?: number) => boolean;
  recordSuccess: () => void;
  recordFailure: (reason?: string, nowMs?: number) => void;
  setRemoteEnabled: (enabled: boolean) => void;
  getState: () => YtDlpHealthState;
  reset: () => void;
}

export const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2;

export function createYtDlpHealthTracker(options?: {
  cooldownMs?: number;
  maxConsecutiveFailures?: number;
}): YtDlpHealthTracker {
  const cooldownMs = options?.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const maxFailures = options?.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;

  let failureCount = 0;
  let cooldownUntilMs = 0;
  let lastErrorReason: string | null = null;
  let remoteEnabled = true;

  return {
    canAttempt(nowMs = Date.now()): boolean {
      if (!remoteEnabled) return false;
      if (cooldownUntilMs > nowMs) return false;
      return true;
    },
    recordSuccess(): void {
      failureCount = 0;
      cooldownUntilMs = 0;
      lastErrorReason = null;
    },
    recordFailure(reason = 'resolve_failed', nowMs = Date.now()): void {
      failureCount += 1;
      lastErrorReason = reason;
      const isSignatureOrBotFailure = /signature|cipher|nsig|bot|forbidden|403|token|unavailable/i.test(reason);
      if (isSignatureOrBotFailure || failureCount >= maxFailures) {
        cooldownUntilMs = nowMs + cooldownMs;
      }
    },
    setRemoteEnabled(enabled: boolean): void {
      remoteEnabled = Boolean(enabled);
    },
    getState(): YtDlpHealthState {
      return { failureCount, cooldownUntilMs, lastErrorReason, remoteEnabled };
    },
    reset(): void {
      failureCount = 0;
      cooldownUntilMs = 0;
      lastErrorReason = null;
      remoteEnabled = true;
    },
  };
}

const sharedHealthTracker = createYtDlpHealthTracker();

export function canUseOnDeviceYtDlp(nowMs?: number): boolean {
  return sharedHealthTracker.canAttempt(nowMs);
}

export function recordOnDeviceYtDlpSuccess(): void {
  sharedHealthTracker.recordSuccess();
}

export function recordOnDeviceYtDlpFailure(reason?: string, nowMs?: number): void {
  sharedHealthTracker.recordFailure(reason, nowMs);
}

export function setRemoteExtractorEnabled(enabled: boolean): void {
  sharedHealthTracker.setRemoteEnabled(enabled);
}

export function getOnDeviceYtDlpHealthState(): YtDlpHealthState {
  return sharedHealthTracker.getState();
}

export function stripTrackTitleNoise(title: string): string {
  const original = (title || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';
  let cleaned = original
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(
      /\((?:(?:feat|ft)(?:\.|\b)|(?:with|from|official|remastered|deluxe|original motion picture)\b)[^)]*\)/gi,
      ' ',
    )
    .replace(/\s[-–—]\s(?:from\b.*|original\s+motion\s+picture\b.*|soundtrack\b.*|theme\s+from\b.*)$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  cleaned = cleaned
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, '')
    .replace(/^(["'“”‘’])(.*)\1$/, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || original;
}

export function getAndroidYtDlpBridge(): AndroidYtDlpBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    KovaAndroidYtDlp?: AndroidYtDlpBridge;
    JusticeAndroidYtDlp?: AndroidYtDlpBridge;
  };
  return win.KovaAndroidYtDlp || win.JusticeAndroidYtDlp || null;
}

export function isAndroidYtDlpAvailable(): boolean {
  try {
    return Boolean(getAndroidYtDlpBridge()?.isAvailable?.());
  } catch {
    return false;
  }
}

export function isValidHttpsStreamUrl(raw: string): boolean {
  if (!raw || !/^https:\/\/[^/?#\\\s]/i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function encodeAndroidYtDlpQuery(params: {
  query: string;
  title?: string;
  artist?: string;
  durationSec?: number;
}): string {
  const rawTitle = (params.title || '').trim();
  const cleanTitle = stripTrackTitleNoise(rawTitle);
  const cleanArtist = (params.artist || '').trim();
  const rawQuery = (params.query || '').trim();
  const cleanedQuery =
    rawTitle && cleanTitle && rawTitle !== cleanTitle && rawQuery.includes(rawTitle)
      ? rawQuery.replace(rawTitle, cleanTitle).replace(/\s+/g, ' ').trim()
      : stripTrackTitleNoise(rawQuery);
  if (!cleanTitle && !cleanArtist) return cleanedQuery || rawQuery;
  const durationSec =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
      ? Math.max(0, Math.round(params.durationSec))
      : 0;
  return `kova_q::${JSON.stringify({
    q: cleanedQuery || rawQuery,
    title: cleanTitle,
    artist: cleanArtist,
    durationSec,
    t: cleanTitle,
    a: cleanArtist,
    d: durationSec,
  })}`;
}

export function cancelAndroidYtDlpResolve(requestId?: string): boolean {
  const bridge = getAndroidYtDlpBridge();
  if (!bridge?.cancelResolve) return false;
  try {
    return Boolean(bridge.cancelResolve((requestId || '').trim()));
  } catch {
    return false;
  }
}

export function resolveAndroidYtDlpAudioUrl(params: {
  videoId?: string | null;
  query: string;
  title?: string;
  artist?: string;
  durationSec?: number;
  timeoutMs?: number;
  requestId?: string;
}): Promise<{ url: string | null; error?: string }> {
  const bridge = getAndroidYtDlpBridge();
  if (!bridge?.resolveAudioUrl) {
    return Promise.resolve({ url: null, error: 'bridge_unavailable' });
  }
  if (!canUseOnDeviceYtDlp()) {
    return Promise.resolve({ url: null, error: 'cooldown_or_disabled' });
  }

  const providedRequestId = (params.requestId || '').trim();
  const requestId =
    providedRequestId || `ytres_wv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = params.timeoutMs ?? 25_000;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { url: string | null; error?: string }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('kova-android-ytdlp-result', handler as EventListener);
      resolve(result);
    };

    const handler = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ requestId?: string; url?: string; ok?: boolean; error?: string }>
      ).detail;
      if (!detail || detail.requestId !== requestId) return;
      const clean = (detail.url || '').trim();
      if (detail.ok && isValidHttpsStreamUrl(clean)) {
        finish({ url: clean });
      } else {
        finish({ url: null, error: detail.error || 'resolve_failed' });
      }
    };

    const timer = window.setTimeout(() => {
      cancelAndroidYtDlpResolve(requestId);
      finish({ url: null, error: 'timeout' });
    }, timeoutMs);

    window.addEventListener('kova-android-ytdlp-result', handler as EventListener);
    try {
      bridge.resolveAudioUrl?.(
        (params.videoId || '').trim(),
        encodeAndroidYtDlpQuery(params),
        requestId,
      );
    } catch (err) {
      finish({ url: null, error: err instanceof Error ? err.message : 'bridge_throw' });
    }
  });
}
