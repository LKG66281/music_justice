const STORAGE_KEY = 'justice_api_base_url';

export interface RuntimeOriginSignals {
  isCapacitorNative?: boolean;
  origin?: string;
  configuredBaseUrl?: string;
}

export function normalizeApiBaseUrl(raw?: string | null): string {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned)) return '';
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function isCapacitorNativeOrigin(signals?: RuntimeOriginSignals): boolean {
  if (signals?.isCapacitorNative) return true;
  const win = typeof window !== 'undefined' ? (window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    KovaAndroidYtDlp?: unknown;
    JusticeAndroidYtDlp?: unknown;
  }) : null;
  if (typeof signals?.isCapacitorNative === 'undefined' && win) {
    try {
      if (typeof win.Capacitor?.isNativePlatform === 'function' && win.Capacitor.isNativePlatform()) {
        return true;
      }
      if (win.KovaAndroidYtDlp || win.JusticeAndroidYtDlp) return true;
    } catch {
      // ignore
    }
  }
  const origin = signals?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  return /^capacitor:\/\//i.test(origin);
}

export function getApiBaseUrl(signals?: RuntimeOriginSignals): string {
  const envConfigured = normalizeApiBaseUrl(
    signals?.configuredBaseUrl ??
      (typeof import.meta !== 'undefined'
        ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL
        : undefined),
  );
  if (envConfigured) {
    return isCapacitorNativeOrigin(signals) || !isSameOrigin(envConfigured, signals)
      ? envConfigured
      : '';
  }
  if (typeof window !== 'undefined' && isCapacitorNativeOrigin(signals)) {
    try {
      const saved = normalizeApiBaseUrl(window.localStorage.getItem(STORAGE_KEY));
      if (saved) return saved;
    } catch {
      // ignore
    }
  }
  return '';
}

function isSameOrigin(targetOrigin: string, signals?: RuntimeOriginSignals): boolean {
  const current = signals?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  return Boolean(current && current === targetOrigin);
}

export function resolveApiUrl(path: string, signals?: RuntimeOriginSignals): string {
  if (!path || !path.startsWith('/api/')) return path;
  const base = getApiBaseUrl(signals);
  return base ? `${base}${path}` : path;
}

export function setRuntimeApiBaseUrl(url: string): string {
  const normalized = normalizeApiBaseUrl(url);
  if (typeof window !== 'undefined') {
    try {
      if (normalized) window.localStorage.setItem(STORAGE_KEY, normalized);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return normalized;
}

let fetchBridgeInstalled = false;

/**
 * Installs a lightweight window.fetch wrapper so relative `/api/*` calls automatically
 * route to the cloud Node.js/Express backend when running inside the Capacitor Android APK.
 * Standard web browsers stay completely unaffected (same-origin).
 */
export function installApiOriginFetchBridge(): void {
  if (fetchBridgeInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchBridgeInstalled = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    try {
      if (typeof input === 'string' && input.startsWith('/api/')) {
        const rewritten = resolveApiUrl(input);
        if (rewritten !== input) return nativeFetch(rewritten, init);
      } else if (input instanceof URL && input.origin === window.location.origin && input.pathname.startsWith('/api/')) {
        const rewritten = resolveApiUrl(`${input.pathname}${input.search}`);
        if (rewritten !== `${input.pathname}${input.search}`) return nativeFetch(rewritten, init);
      }
    } catch {
      // Fall through to native fetch
    }
    return nativeFetch(input, init);
  };
}
