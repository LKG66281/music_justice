import {
  isVersionBelowMinimum,
  normalizeSemver,
  sanitizeUpdateUrl,
  type ClientConfigUpdateUrls,
  type VersionGatePayload,
} from '../../shared/versionGate';
import { getPlatformHeaderValue } from './platformDetect';

export interface ClientConfigGateFields {
  minSupportedVersion?: string;
  latestVersion?: string;
  blocking?: boolean;
  updateUrls?: Partial<ClientConfigUpdateUrls> | null;
  message?: string;
}

export interface VersionGateLockState {
  locked: boolean;
  reason: 'launch' | 'http_426' | null;
  currentVersion: string;
  minSupportedVersion: string;
  latestVersion: string;
  platform: string;
  updateUrls: ClientConfigUpdateUrls;
  message: string;
}

const DEFAULT_FALLBACK_VERSION = '1.0.0';

function getBundledFallbackVersion(): string {
  try {
    const envVer =
      typeof import.meta !== 'undefined'
        ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env
            ?.VITE_APP_VERSION
        : undefined;
    const fromEnv = normalizeSemver(envVer);
    if (fromEnv) return fromEnv;
  } catch {
    // ignore
  }
  try {
    const defined = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined;
    const fromDefine = normalizeSemver(defined);
    if (fromDefine) return fromDefine;
  } catch {
    // ignore
  }
  return DEFAULT_FALLBACK_VERSION;
}

let cachedClientVersion: string = getBundledFallbackVersion();

const EMPTY_UPDATE_URLS: ClientConfigUpdateUrls = {
  androidApk: null,
  androidStore: null,
  iosStore: null,
  desktop: null,
};

let gateState: VersionGateLockState = {
  locked: false,
  reason: null,
  currentVersion: cachedClientVersion,
  minSupportedVersion: cachedClientVersion,
  latestVersion: cachedClientVersion,
  platform: typeof window !== 'undefined' ? getPlatformHeaderValue() : 'web',
  updateUrls: { ...EMPTY_UPDATE_URLS },
  message: '',
};

const listeners = new Set<(state: VersionGateLockState) => void>();

function notifyListeners(): void {
  const snapshot = getVersionGateState();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore subscriber errors
    }
  }
}

function sanitizeUpdateUrls(raw?: Partial<ClientConfigUpdateUrls> | null): ClientConfigUpdateUrls {
  return {
    androidApk: sanitizeUpdateUrl(raw?.androidApk),
    androidStore: sanitizeUpdateUrl(raw?.androidStore),
    iosStore: sanitizeUpdateUrl(raw?.iosStore),
    desktop: sanitizeUpdateUrl(raw?.desktop),
  };
}

export function getClientAppVersion(): string {
  return cachedClientVersion;
}

export function setClientAppVersionForTest(version: string): string {
  const norm = normalizeSemver(version) || DEFAULT_FALLBACK_VERSION;
  cachedClientVersion = norm;
  gateState = { ...gateState, currentVersion: norm };
  return norm;
}

export async function hydrateNativeAppVersion(): Promise<string> {
  if (typeof window === 'undefined') return cachedClientVersion;

  const win = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        App?: {
          getInfo?: () => Promise<{ version?: string; build?: string }>;
        };
      };
    };
    __TAURI_INTERNALS__?: {
      invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
    };
  };

  try {
    const capApp = win.Capacitor?.Plugins?.App;
    if (capApp?.getInfo) {
      const info = await capApp.getInfo();
      const norm = normalizeSemver(info?.version);
      if (norm) {
        cachedClientVersion = norm;
        gateState = { ...gateState, currentVersion: norm };
        return norm;
      }
    }
  } catch {
    // ignore native plugin query errors
  }

  try {
    const tauriInvoke = win.__TAURI_INTERNALS__?.invoke;
    if (typeof tauriInvoke === 'function') {
      const tauriVer = await tauriInvoke<string>('plugin:app|version');
      const norm = normalizeSemver(tauriVer);
      if (norm) {
        cachedClientVersion = norm;
        gateState = { ...gateState, currentVersion: norm };
        return norm;
      }
    }
  } catch {
    // ignore Tauri plugin query errors
  }

  return cachedClientVersion;
}

export function getVersionGateState(): VersionGateLockState {
  return {
    ...gateState,
    updateUrls: { ...gateState.updateUrls },
  };
}

export function subscribeVersionGate(
  listener: (state: VersionGateLockState) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function triggerVersionGateLock(
  payload: Partial<VersionGatePayload> & {
    reason?: 'launch' | 'http_426';
  },
): VersionGateLockState {
  const currentVersion = normalizeSemver(payload.currentVersion) || getClientAppVersion();
  const minSupportedVersion =
    normalizeSemver(payload.minSupportedVersion) || gateState.minSupportedVersion || currentVersion;
  const latestVersion =
    normalizeSemver(payload.latestVersion) || minSupportedVersion;
  const platform =
    (payload.platform && String(payload.platform).trim()) ||
    (typeof window !== 'undefined' ? getPlatformHeaderValue() : gateState.platform);
  const updateUrls = sanitizeUpdateUrls(payload.updateUrls ?? gateState.updateUrls);
  const message =
    String(payload.message || '').trim() ||
    `App version v${currentVersion} is no longer supported. Update to v${minSupportedVersion} or newer to continue.`;

  gateState = {
    locked: true,
    reason: payload.reason ?? 'http_426',
    currentVersion,
    minSupportedVersion,
    latestVersion,
    platform,
    updateUrls,
    message,
  };

  clearClientSessionState();
  notifyListeners();
  return getVersionGateState();
}

export function evaluateClientConfigGate(
  cfg: ClientConfigGateFields | null | undefined,
  explicitVersion?: string,
): VersionGateLockState {
  if (!cfg) return getVersionGateState();

  const currentVersion = normalizeSemver(explicitVersion) || getClientAppVersion();
  const minSupportedVersion =
    normalizeSemver(cfg.minSupportedVersion) || currentVersion;
  const latestVersion =
    normalizeSemver(cfg.latestVersion) || minSupportedVersion;
  const updateUrls = sanitizeUpdateUrls(cfg.updateUrls);
  const platform = typeof window !== 'undefined' ? getPlatformHeaderValue() : gateState.platform;
  const belowMin = isVersionBelowMinimum(currentVersion, minSupportedVersion);
  const mustLock = Boolean(cfg.blocking) || belowMin;

  if (mustLock) {
    return triggerVersionGateLock({
      reason: 'launch',
      currentVersion,
      minSupportedVersion,
      latestVersion,
      platform,
      updateUrls,
      message:
        cfg.message ||
        (belowMin
          ? `Your app version v${currentVersion} is below the required minimum v${minSupportedVersion}.`
          : `An update to v${latestVersion} is required to continue using JUSTICE x KOVA.`),
    });
  }

  const wasLocked = gateState.locked;
  gateState = {
    locked: false,
    reason: null,
    currentVersion,
    minSupportedVersion,
    latestVersion,
    platform,
    updateUrls,
    message: '',
  };
  if (wasLocked) {
    notifyListeners();
  }
  return getVersionGateState();
}

export function resetVersionGateForTest(): void {
  cachedClientVersion = getBundledFallbackVersion();
  gateState = {
    locked: false,
    reason: null,
    currentVersion: cachedClientVersion,
    minSupportedVersion: cachedClientVersion,
    latestVersion: cachedClientVersion,
    platform: 'web',
    updateUrls: { ...EMPTY_UPDATE_URLS },
    message: '',
  };
  notifyListeners();
}

const PRESERVED_LOCAL_KEYS = new Set(['justice_api_base_url']);

export function clearClientSessionState(): void {
  if (typeof window === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || PRESERVED_LOCAL_KEYS.has(key)) continue;
      if (
        key === 'justice_local_studio_uid_v1' ||
        key.startsWith('justice_chat_seen_') ||
        key.startsWith('sona_')
      ) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore storage access errors
  }

  try {
    window.sessionStorage?.clear();
  } catch {
    // ignore sessionStorage errors
  }
}
