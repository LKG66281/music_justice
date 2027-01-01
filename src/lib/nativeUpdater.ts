import { sanitizeUpdateUrl, type ClientConfigUpdateUrls } from '../../shared/versionGate';
import { detectRuntimePlatform, type DetectedPlatform } from './platformDetect';
import type { VersionGateLockState } from './versionGateClient';

export interface NativeUpdateResult {
  started: boolean;
  channel: 'android_immediate' | 'store_link' | 'tauri_updater' | 'desktop_link' | 'none';
  message: string;
}

export interface UpdaterProgress {
  phase: 'checking' | 'downloading' | 'installing' | 'restarting' | 'opened' | 'error';
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  message: string;
}

interface TauriUpdateEvent {
  event: 'Started' | 'Progress' | 'Finished';
  data?: {
    contentLength?: number;
    chunkLength?: number;
  };
}

interface TauriUpdateResource {
  rid?: number;
  version?: string;
  currentVersion?: string;
  body?: string;
}

interface TauriInternalsBridge {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (callback: (payload: TauriUpdateEvent) => void, once?: boolean) => number;
}

interface NativeUpdateWindow {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      Browser?: { open?: (opts: { url: string }) => Promise<void> };
      AppLauncher?: { openUrl?: (opts: { url: string }) => Promise<void> };
      AppUpdate?: {
        getAppUpdateInfo?: () => Promise<{ updateAvailability?: number; immediateUpdateAllowed?: boolean }>;
        performImmediateUpdate?: () => Promise<void>;
      };
    };
  };
  KovaAndroidUpdate?: {
    startImmediateUpdate?: () => boolean | Promise<boolean>;
    openUpdateUrl?: (url: string) => boolean | void;
  };
  __TAURI_INTERNALS__?: TauriInternalsBridge;
  __TAURI__?: {
    updater?: {
      check?: () => Promise<{
        rid?: number;
        version?: string;
        downloadAndInstall?: (cb?: (ev: TauriUpdateEvent) => void) => Promise<void>;
      } | null>;
    };
  };
}

export function resolveUpdateTargetUrl(
  updateUrls: ClientConfigUpdateUrls,
  detected: DetectedPlatform = detectRuntimePlatform(),
): string | null {
  if (detected.runtime === 'native_android' || detected.os === 'android') {
    return sanitizeUpdateUrl(updateUrls.androidStore) || sanitizeUpdateUrl(updateUrls.androidApk);
  }
  if (detected.runtime === 'native_ios' || detected.os === 'ios') {
    return sanitizeUpdateUrl(updateUrls.iosStore);
  }
  if (
    detected.runtime === 'desktop_tauri' ||
    detected.runtime === 'desktop_electron' ||
    detected.os === 'windows' ||
    detected.os === 'macos' ||
    detected.os === 'linux'
  ) {
    return sanitizeUpdateUrl(updateUrls.desktop);
  }
  return (
    sanitizeUpdateUrl(updateUrls.desktop) ||
    sanitizeUpdateUrl(updateUrls.androidStore) ||
    sanitizeUpdateUrl(updateUrls.androidApk) ||
    sanitizeUpdateUrl(updateUrls.iosStore)
  );
}

async function openExternalUrlSafely(url: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const safeUrl = sanitizeUpdateUrl(url);
  if (!safeUrl) return false;

  const win = window as unknown as NativeUpdateWindow;

  if (win.KovaAndroidUpdate?.openUpdateUrl) {
    try {
      const handled = win.KovaAndroidUpdate.openUpdateUrl(safeUrl);
      if (handled !== false) return true;
    } catch {
      // fall through
    }
  }

  try {
    if (win.Capacitor?.Plugins?.Browser?.open) {
      await win.Capacitor.Plugins.Browser.open({ url: safeUrl });
      return true;
    }
  } catch {
    // fall through
  }

  try {
    if (win.Capacitor?.Plugins?.AppLauncher?.openUrl) {
      await win.Capacitor.Plugins.AppLauncher.openUrl({ url: safeUrl });
      return true;
    }
  } catch {
    // fall through
  }

  try {
    if (win.__TAURI_INTERNALS__?.invoke) {
      await win.__TAURI_INTERNALS__.invoke('plugin:opener|open_url', { url: safeUrl });
      return true;
    }
  } catch {
    // fall through
  }

  try {
    const anchor = document.createElement('a');
    anchor.href = safeUrl;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } catch {
    return false;
  }
}

async function runAndroidUpdate(
  lockState: VersionGateLockState,
  onProgress?: (progress: UpdaterProgress) => void,
): Promise<NativeUpdateResult> {
  const win = typeof window !== 'undefined' ? (window as unknown as NativeUpdateWindow) : null;

  // 1. Custom Android WebView Play Core immediate update bridge if bundled in native shell
  if (win?.KovaAndroidUpdate?.startImmediateUpdate) {
    try {
      const started = await win.KovaAndroidUpdate.startImmediateUpdate();
      if (started) {
        onProgress?.({
          phase: 'installing',
          downloadedBytes: 0,
          totalBytes: null,
          percent: null,
          message: 'Google Play immediate update flow started.',
        });
        return {
          started: true,
          channel: 'android_immediate',
          message: 'Google Play immediate update started. Keep the app open until restart.',
        };
      }
    } catch {
      // Fall back to Capacitor AppUpdate plugin or store/APK URL
    }
  }

  // 2. Capacitor AppUpdate plugin (Play In-App Immediate Update)
  const capUpdate = win?.Capacitor?.Plugins?.AppUpdate;
  if (capUpdate?.performImmediateUpdate) {
    try {
      let allowed = true;
      if (capUpdate.getAppUpdateInfo) {
        const info = await capUpdate.getAppUpdateInfo();
        // Play Core UpdateAvailability.UPDATE_AVAILABLE === 2
        allowed = info?.updateAvailability === 2 && info?.immediateUpdateAllowed !== false;
      }
      if (allowed) {
        await capUpdate.performImmediateUpdate();
        onProgress?.({
          phase: 'installing',
          downloadedBytes: 0,
          totalBytes: null,
          percent: null,
          message: 'Immediate Play Store update flow started.',
        });
        return {
          started: true,
          channel: 'android_immediate',
          message: 'Play Store immediate update started.',
        };
      }
    } catch {
      // Fall back to store/APK URL redirect
    }
  }

  const targetUrl =
    sanitizeUpdateUrl(lockState.updateUrls.androidStore) ||
    sanitizeUpdateUrl(lockState.updateUrls.androidApk);

  if (targetUrl) {
    const opened = await openExternalUrlSafely(targetUrl);
    if (opened) {
      onProgress?.({
        phase: 'opened',
        downloadedBytes: 0,
        totalBytes: null,
        percent: null,
        message: 'Opened Android update package / store link. Install the new version and relaunch.',
      });
      return {
        started: true,
        channel: 'store_link',
        message: 'Opened Android update link. Install the new APK or store update and reopen the app.',
      };
    }
  }

  return {
    started: false,
    channel: 'none',
    message: 'No Android update URL is configured on the server yet.',
  };
}

async function runTauriUpdate(
  lockState: VersionGateLockState,
  onProgress?: (progress: UpdaterProgress) => void,
): Promise<NativeUpdateResult> {
  const win = typeof window !== 'undefined' ? (window as unknown as NativeUpdateWindow) : null;
  const internals = win?.__TAURI_INTERNALS__;

  onProgress?.({
    phase: 'checking',
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    message: 'Checking desktop update feed...',
  });

  if (internals?.invoke) {
    try {
      const update = await internals.invoke<TauriUpdateResource | null>('plugin:updater|check');
      if (update && typeof update.rid === 'number') {
        let downloadedBytes = 0;
        let totalBytes: number | null = null;

        const handleEvent = (ev: TauriUpdateEvent) => {
          if (ev.event === 'Started') {
            totalBytes =
              typeof ev.data?.contentLength === 'number' && ev.data.contentLength > 0
                ? ev.data.contentLength
                : null;
            onProgress?.({
              phase: 'downloading',
              downloadedBytes: 0,
              totalBytes,
              percent: 0,
              message: `Downloading desktop update v${update.version || lockState.latestVersion}...`,
            });
          } else if (ev.event === 'Progress') {
            downloadedBytes += Number(ev.data?.chunkLength || 0);
            const percent =
              totalBytes && totalBytes > 0
                ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
                : null;
            onProgress?.({
              phase: 'downloading',
              downloadedBytes,
              totalBytes,
              percent,
              message:
                percent !== null
                  ? `Downloading desktop update (${percent}%)...`
                  : 'Downloading desktop update...',
            });
          } else if (ev.event === 'Finished') {
            onProgress?.({
              phase: 'installing',
              downloadedBytes,
              totalBytes,
              percent: 100,
              message: 'Installing update and preparing restart...',
            });
          }
        };

        const args: Record<string, unknown> = { rid: update.rid };
        if (typeof internals.transformCallback === 'function') {
          const callbackId = internals.transformCallback(handleEvent, false);
          args.onEvent = `__CHANNEL__:${callbackId}`;
        }

        await internals.invoke('plugin:updater|download_and_install', args);

        onProgress?.({
          phase: 'restarting',
          downloadedBytes,
          totalBytes,
          percent: 100,
          message: 'Update installed. Relaunching desktop app...',
        });

        try {
          await internals.invoke('plugin:process|relaunch');
        } catch {
          // Lock screen remains active if user needs to relaunch manually
        }

        return {
          started: true,
          channel: 'tauri_updater',
          message: 'Desktop update downloaded and installed. App will remain locked until restarted.',
        };
      }
    } catch {
      // Fall back to external desktop download link if updater endpoint isn't reached
    }
  }

  const desktopUrl = sanitizeUpdateUrl(lockState.updateUrls.desktop);
  if (desktopUrl) {
    const opened = await openExternalUrlSafely(desktopUrl);
    if (opened) {
      onProgress?.({
        phase: 'opened',
        downloadedBytes: 0,
        totalBytes: null,
        percent: null,
        message: 'Opened desktop installer download. Install and relaunch to unlock.',
      });
      return {
        started: true,
        channel: 'desktop_link',
        message: 'Opened desktop installer download. Relaunch the updated binary to unlock.',
      };
    }
  }

  return {
    started: false,
    channel: 'none',
    message: 'Unable to reach desktop updater or download link.',
  };
}

export async function triggerNativeUpdate(
  lockState: VersionGateLockState,
  onProgress?: (progress: UpdaterProgress) => void,
): Promise<NativeUpdateResult> {
  const detected = detectRuntimePlatform();

  if (detected.runtime === 'native_android' || detected.os === 'android') {
    return runAndroidUpdate(lockState, onProgress);
  }

  if (detected.runtime === 'native_ios' || detected.os === 'ios') {
    const iosUrl = sanitizeUpdateUrl(lockState.updateUrls.iosStore);
    if (iosUrl) {
      const opened = await openExternalUrlSafely(iosUrl);
      if (opened) {
        onProgress?.({
          phase: 'opened',
          downloadedBytes: 0,
          totalBytes: null,
          percent: null,
          message: 'Opened App Store update page. Complete the update and reopen the app.',
        });
        return {
          started: true,
          channel: 'store_link',
          message: 'Opened iOS App Store page. Update and reopen the app to continue.',
        };
      }
    }
    return {
      started: false,
      channel: 'none',
      message: 'No iOS App Store update URL is configured on the server.',
    };
  }

  if (
    detected.runtime === 'desktop_tauri' ||
    detected.runtime === 'desktop_electron' ||
    detected.os === 'windows' ||
    detected.os === 'macos' ||
    detected.os === 'linux'
  ) {
    return runTauriUpdate(lockState, onProgress);
  }

  const fallbackUrl = resolveUpdateTargetUrl(lockState.updateUrls, detected);
  if (fallbackUrl) {
    const opened = await openExternalUrlSafely(fallbackUrl);
    if (opened) {
      onProgress?.({
        phase: 'opened',
        downloadedBytes: 0,
        totalBytes: null,
        percent: null,
        message: 'Update link opened. Install the latest build and reload.',
      });
      return {
        started: true,
        channel: 'store_link',
        message: 'Opened update download link.',
      };
    }
  }

  return {
    started: false,
    channel: 'none',
    message: 'Reload the latest web bundle or configure an update URL on the server.',
  };
}
