export type AppRuntime =
  | 'native_android'
  | 'native_ios'
  | 'desktop_tauri'
  | 'desktop_electron'
  | 'pwa_standalone'
  | 'browser';

export type DeviceOS = 'android' | 'ios' | 'macos' | 'windows' | 'linux' | 'other';

export interface PlatformDetectionSignals {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  isCapacitorNative?: boolean;
  capacitorPlatform?: string;
  hasAndroidBridge?: boolean;
  isTauri?: boolean;
  isElectron?: boolean;
  isStandalonePwa?: boolean;
  origin?: string;
}

export interface DetectedPlatform {
  runtime: AppRuntime;
  os: DeviceOS;
  isBrowser: boolean;
  osLabel: string;
  runtimeLabel: string;
}

export interface PlatformDownloadLinks {
  android?: string;
  windows?: string;
  macos?: string;
  ios?: string;
  linux?: string;
}

export interface PlatformDownloadOption {
  id: Exclude<DeviceOS, 'other'>;
  label: string;
  packageLabel: string;
  actionLabel: string;
  description: string;
  url: string | null;
  recommended: boolean;
  isIosGuide: boolean;
}

const OS_LABELS: Record<DeviceOS, string> = {
  android: 'Android',
  ios: 'iPhone / iPad (iOS)',
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  other: 'Browser',
};

const RUNTIME_LABELS: Record<AppRuntime, string> = {
  native_android: 'Android App',
  native_ios: 'iOS App',
  desktop_tauri: 'Desktop App (Tauri)',
  desktop_electron: 'Desktop App',
  pwa_standalone: 'Installed Web App',
  browser: 'Web Browser',
};

export function sanitizeHttpsDownloadUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (!/^https:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function detectDeviceOS(signals: {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}): DeviceOS {
  const ua = String(signals.userAgent || '');
  const plat = String(signals.platform || '');
  const touchPoints = Number(signals.maxTouchPoints || 0);

  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  // iPadOS 13+ reports Macintosh UA with multi-touch support
  if ((/Macintosh|MacIntel/i.test(ua) || /Mac/i.test(plat)) && touchPoints > 1) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows|Win32|Win64/i.test(ua) || /Win/i.test(plat)) return 'windows';
  if (/Macintosh|Mac OS X|MacIntel/i.test(ua) || /Mac/i.test(plat)) return 'macos';
  if (/Linux|X11|CrOS/i.test(ua) || /Linux/i.test(plat)) return 'linux';
  return 'other';
}

export function detectRuntimePlatform(signals?: PlatformDetectionSignals): DetectedPlatform {
  const hasWindow = typeof window !== 'undefined';
  const win = hasWindow
    ? (window as unknown as {
        Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
        KovaAndroidYtDlp?: unknown;
        JusticeAndroidYtDlp?: unknown;
        __TAURI_INTERNALS__?: unknown;
        __TAURI__?: unknown;
        process?: { versions?: { electron?: string } };
      })
    : null;
  const nav = typeof navigator !== 'undefined' ? navigator : null;

  const ua = signals?.userAgent ?? nav?.userAgent ?? '';
  const platform = signals?.platform ?? nav?.platform ?? '';
  const maxTouchPoints = signals?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  const origin = signals?.origin ?? (hasWindow ? window.location.origin : '');

  const os = detectDeviceOS({ userAgent: ua, platform, maxTouchPoints });

  const hasAndroidBridge =
    signals?.hasAndroidBridge ?? Boolean(win?.KovaAndroidYtDlp || win?.JusticeAndroidYtDlp);

  let capacitorNative = signals?.isCapacitorNative ?? false;
  let capacitorPlatform = signals?.capacitorPlatform ?? '';
  if (typeof signals?.isCapacitorNative === 'undefined' && win?.Capacitor) {
    try {
      capacitorNative = Boolean(win.Capacitor.isNativePlatform?.());
      capacitorPlatform = String(win.Capacitor.getPlatform?.() || '');
    } catch {
      capacitorNative = false;
    }
  }

  const isTauri =
    signals?.isTauri ??
    Boolean(win?.__TAURI_INTERNALS__ || win?.__TAURI__ || /^tauri:\/\//i.test(origin) || /^https?:\/\/tauri\.localhost/i.test(origin));

  const isElectron =
    signals?.isElectron ??
    Boolean(win?.process?.versions?.electron || /\bElectron\/\d+/i.test(ua));

  let isStandalonePwa = signals?.isStandalonePwa ?? false;
  if (typeof signals?.isStandalonePwa === 'undefined' && hasWindow) {
    try {
      const mediaStandalone = window.matchMedia?.('(display-mode: standalone)').matches;
      const iosStandalone = Boolean((nav as unknown as { standalone?: boolean } | null)?.standalone);
      isStandalonePwa = Boolean(mediaStandalone || iosStandalone);
    } catch {
      isStandalonePwa = false;
    }
  }

  let runtime: AppRuntime = 'browser';
  if (hasAndroidBridge || (capacitorNative && capacitorPlatform === 'android')) {
    runtime = 'native_android';
  } else if (capacitorNative && capacitorPlatform === 'ios') {
    runtime = 'native_ios';
  } else if (/^capacitor:\/\//i.test(origin)) {
    runtime = os === 'ios' ? 'native_ios' : 'native_android';
  } else if (isTauri) {
    runtime = 'desktop_tauri';
  } else if (isElectron) {
    runtime = 'desktop_electron';
  } else if (isStandalonePwa) {
    runtime = 'pwa_standalone';
  }

  return {
    runtime,
    os,
    isBrowser: runtime === 'browser',
    osLabel: OS_LABELS[os],
    runtimeLabel: RUNTIME_LABELS[runtime],
  };
}

export function getPlatformHeaderValue(signals?: PlatformDetectionSignals): string {
  const detected = detectRuntimePlatform(signals);
  if (detected.runtime === 'native_android') return 'android';
  if (detected.runtime === 'native_ios') return 'ios';
  if (detected.runtime === 'desktop_tauri' || detected.runtime === 'desktop_electron') {
    if (detected.os === 'windows') return 'desktop-windows';
    if (detected.os === 'macos') return 'desktop-macos';
    if (detected.os === 'linux') return 'desktop-linux';
    return 'desktop';
  }
  if (detected.os === 'android') return 'web-android';
  if (detected.os === 'ios') return 'web-ios';
  return 'web';
}

export function getEnvDownloadLinks(): PlatformDownloadLinks {
  const env =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}
      : {};
  return {
    android: sanitizeHttpsDownloadUrl(env.VITE_ANDROID_APK_URL) ?? undefined,
    windows: sanitizeHttpsDownloadUrl(env.VITE_WINDOWS_APP_URL) ?? undefined,
    macos: sanitizeHttpsDownloadUrl(env.VITE_MACOS_APP_URL) ?? undefined,
    ios: sanitizeHttpsDownloadUrl(env.VITE_IOS_APP_URL) ?? undefined,
    linux: sanitizeHttpsDownloadUrl(env.VITE_LINUX_APP_URL) ?? undefined,
  };
}

export function buildPlatformDownloadOptions(
  detectedOs: DeviceOS,
  links: PlatformDownloadLinks = {},
): PlatformDownloadOption[] {
  const all: PlatformDownloadOption[] = [
    {
      id: 'android',
      label: 'Android',
      packageLabel: 'APK Installer',
      actionLabel: links.android ? 'Download APK' : 'Android APK Guide',
      description: 'On-device audio extraction, screen-off playback, and zero web cookie limits.',
      url: sanitizeHttpsDownloadUrl(links.android),
      recommended: detectedOs === 'android',
      isIosGuide: false,
    },
    {
      id: 'windows',
      label: 'Windows',
      packageLabel: 'Desktop (.exe)',
      actionLabel: links.windows ? 'Download for Windows' : 'Windows App Info',
      description: 'Full desktop audio player with native engine and no browser cookie setup.',
      url: sanitizeHttpsDownloadUrl(links.windows),
      recommended: detectedOs === 'windows',
      isIosGuide: false,
    },
    {
      id: 'macos',
      label: 'macOS',
      packageLabel: 'Desktop (.dmg)',
      actionLabel: links.macos ? 'Download for Mac' : 'macOS App Info',
      description: 'Native Mac experience with background audio and local streaming support.',
      url: sanitizeHttpsDownloadUrl(links.macos),
      recommended: detectedOs === 'macos',
      isIosGuide: false,
    },
    {
      id: 'ios',
      label: 'iPhone / iPad',
      packageLabel: 'Web App (iOS)',
      actionLabel: links.ios ? 'Get iOS App' : 'Add to Home Screen',
      description: 'iOS blocks APK files — install directly to your Home Screen from Safari.',
      url: sanitizeHttpsDownloadUrl(links.ios),
      recommended: detectedOs === 'ios',
      isIosGuide: !sanitizeHttpsDownloadUrl(links.ios),
    },
    {
      id: 'linux',
      label: 'Linux',
      packageLabel: 'AppImage / Deb',
      actionLabel: links.linux ? 'Download for Linux' : 'Linux App Info',
      description: 'Full desktop playback with direct audio resolution.',
      url: sanitizeHttpsDownloadUrl(links.linux),
      recommended: detectedOs === 'linux',
      isIosGuide: false,
    },
  ];

  // Put the user's detected OS first
  return all.sort((a, b) => Number(b.recommended) - Number(a.recommended));
}
