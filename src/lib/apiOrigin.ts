import { getPlatformHeaderValue } from './platformDetect';
import { getClientAppVersion, triggerVersionGateLock } from './versionGateClient';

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

function buildVersionedRequestInit(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  if (!headers.has('X-App-Version')) {
    headers.set('X-App-Version', getClientAppVersion());
  }
  if (!headers.has('X-Platform')) {
    headers.set('X-Platform', getPlatformHeaderValue());
  }
  return {
    ...init,
    headers,
  };
}

function isApiTargetInput(input: RequestInfo | URL): string | null {
  if (typeof input === 'string') {
    if (input.startsWith('/api/')) return resolveApiUrl(input);
    const base = getApiBaseUrl();
    if (base && input.startsWith(`${base}/api/`)) return input;
    return null;
  }
  if (typeof window !== 'undefined' && input instanceof URL) {
    if (input.origin === window.location.origin && input.pathname.startsWith('/api/')) {
      return resolveApiUrl(`${input.pathname}${input.search}`);
    }
    const base = getApiBaseUrl();
    if (base && input.origin === base && input.pathname.startsWith('/api/')) {
      return input.toString();
    }
  }
  return null;
}

async function interceptVersionGateResponse(response: Response): Promise<Response> {
  if (response.status === 426) {
    try {
      const payload = await response.clone().json().catch(() => null);
      if (payload && typeof payload === 'object') {
        triggerVersionGateLock({
          ...(payload as Record<string, unknown>),
          reason: 'http_426',
        });
      } else {
        triggerVersionGateLock({ reason: 'http_426' });
      }
    } catch {
      triggerVersionGateLock({ reason: 'http_426' });
    }
  }
  return response;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const resolvedApiUrl = isApiTargetInput(input);
  if (resolvedApiUrl !== null) {
    const response = await fetch(resolvedApiUrl, buildVersionedRequestInit(init));
    return interceptVersionGateResponse(response);
  }
  const response = await fetch(input, init);
  return interceptVersionGateResponse(response);
}

/**
 * Safely parses a JSON API response. If the server (or local APK WebView SPA fallback)
 * returns HTML (`<!doctype html>...`) instead of JSON, throws a clear, human-readable error
 * instead of `Unexpected token '<', "<!doctype "... is not valid JSON`.
 */
export async function parseApiJson<T = unknown>(
  response: Response,
  fallbackMessage = 'Invalid server response',
): Promise<T> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text();
  const trimmed = rawText.trimStart();
  const looksHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');

  if (looksHtml) {
    const missingBase = isCapacitorNativeOrigin() && !getApiBaseUrl();
    if (missingBase) {
      throw new Error(
        'No backend server URL is configured in this APK build. Rebuild with VITE_API_BASE_URL set to your live server URL.',
      );
    }
    throw new Error(
      `${fallbackMessage}: server returned HTML instead of JSON (HTTP ${response.status}). Check your API server URL.`,
    );
  }

  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(`${fallbackMessage} (HTTP ${response.status}).`);
  }
}

let fetchBridgeInstalled = false;

/**
 * Installs a safe window.fetch wrapper only when a remote backend origin is active
 * (e.g. Capacitor Android APK) and the runtime allows redefining window.fetch.
 * Standard web browsers stay completely unaffected and getter-only runtimes never throw.
 */
export function installApiOriginFetchBridge(targetWindow?: {
  fetch?: typeof fetch;
  location?: { origin?: string };
}): void {
  if (fetchBridgeInstalled) return;
  const win = targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
  if (!win || typeof win.fetch !== 'function') return;
  if (!getApiBaseUrl() && !isCapacitorNativeOrigin()) return;

  try {
    const desc = Object.getOwnPropertyDescriptor(win, 'fetch');
    if (desc && desc.configurable === false && desc.writable === false) {
      return;
    }

    const nativeFetch = win.fetch.bind(win);
    const bridgedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      try {
        if (typeof input === 'string' && input.startsWith('/api/')) {
          const rewritten = resolveApiUrl(input);
          const response = await nativeFetch(rewritten, buildVersionedRequestInit(init));
          return interceptVersionGateResponse(response);
        }
        if (
          input instanceof URL &&
          win.location?.origin &&
          input.origin === win.location.origin &&
          input.pathname.startsWith('/api/')
        ) {
          const rewritten = resolveApiUrl(`${input.pathname}${input.search}`);
          const response = await nativeFetch(rewritten, buildVersionedRequestInit(init));
          return interceptVersionGateResponse(response);
        }
      } catch {
        // Fall through to native fetch
      }
      const response = await nativeFetch(input, init);
      return interceptVersionGateResponse(response);
    };

    Object.defineProperty(win, 'fetch', {
      value: bridgedFetch,
      configurable: true,
      writable: true,
    });
    fetchBridgeInstalled = true;
  } catch {
    // Getter-only window.fetch in sandboxed iframes — apiFetch & resolveApiUrl handle routing cleanly
  }
}

