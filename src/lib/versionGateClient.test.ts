import assert from 'node:assert/strict';
import test from 'node:test';
import { apiFetch } from './apiOrigin';
import { triggerNativeUpdate } from './nativeUpdater';
import { getPlatformHeaderValue } from './platformDetect';
import {
  clearClientSessionState,
  evaluateClientConfigGate,
  getVersionGateState,
  hydrateNativeAppVersion,
  resetVersionGateForTest,
  setClientAppVersionForTest,
  subscribeVersionGate,
} from './versionGateClient';

function installMockStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
  return storage;
}

test('getPlatformHeaderValue detects Android, iOS, Tauri Desktop, and Web accurately', () => {
  assert.equal(
    getPlatformHeaderValue({ isCapacitorNative: true, capacitorPlatform: 'android', userAgent: 'Android' }),
    'android',
  );
  assert.equal(
    getPlatformHeaderValue({ isCapacitorNative: true, capacitorPlatform: 'ios', userAgent: 'iPhone' }),
    'ios',
  );
  assert.equal(
    getPlatformHeaderValue({ isTauri: true, userAgent: 'Windows NT 10.0', platform: 'Win32' }),
    'desktop-windows',
  );
  assert.equal(
    getPlatformHeaderValue({ isTauri: true, userAgent: 'Macintosh', platform: 'MacIntel' }),
    'desktop-macos',
  );
  assert.equal(
    getPlatformHeaderValue({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' }),
    'web',
  );
});

test('apiFetch attaches X-App-Version & X-Platform and triggers lock screen on HTTP 426 while preserving justice_api_base_url', async () => {
  const localStorageMock = installMockStorage();
  const sessionStorageMock = installMockStorage();
  localStorageMock.setItem('justice_api_base_url', 'https://api.example.com');
  localStorageMock.setItem('justice_local_studio_uid_v1', 'uid_123');
  localStorageMock.setItem('sona_local_liked_v1', '["track1"]');
  sessionStorageMock.setItem('temp_key', 'temp_val');

  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalFetch = globalThis.fetch;

  (globalThis as { window?: unknown }).window = {
    location: { origin: 'https://app.example.com' },
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Linux; Android 14)',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
    },
  });

  resetVersionGateForTest();
  setClientAppVersionForTest('0.8.0');

  let capturedHeaders: Headers | null = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedHeaders = new Headers(init?.headers);
    return new Response(
      JSON.stringify({
        ok: false,
        code: 'UPGRADE_REQUIRED',
        blocking: true,
        minSupportedVersion: '1.0.0',
        latestVersion: '1.2.0',
        currentVersion: '0.8.0',
        platform: 'web-android',
        updateUrls: {
          androidApk: 'https://cdn.example.com/app-release.apk',
          androidStore: 'https://play.google.com/store/apps/details?id=com.justice.kova',
          iosStore: null,
          desktop: null,
        },
        message: 'Upgrade required.',
      }),
      { status: 426, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  let observedLocked = false;
  const unsub = subscribeVersionGate((s) => {
    observedLocked = s.locked;
  });

  try {
    const res = await apiFetch('/api/catalogue/trending');
    assert.equal(res.status, 426);
    assert.ok(capturedHeaders);
    assert.equal((capturedHeaders as Headers).get('X-App-Version'), '0.8.0');
    assert.equal((capturedHeaders as Headers).get('X-Platform'), 'web-android');
    assert.equal(observedLocked, true);
    assert.equal(getVersionGateState().locked, true);
    assert.equal(getVersionGateState().minSupportedVersion, '1.0.0');
    assert.equal(localStorageMock.getItem('justice_local_studio_uid_v1'), null);
    assert.equal(localStorageMock.getItem('sona_local_liked_v1'), null);
    assert.equal(localStorageMock.getItem('justice_api_base_url'), 'https://api.example.com');
    assert.equal(sessionStorageMock.getItem('temp_key'), null);
  } finally {
    unsub();
    resetVersionGateForTest();
    clearClientSessionState();
    globalThis.fetch = originalFetch;
    if (originalNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDesc);
    }
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('hydrateNativeAppVersion + Tauri nativeUpdater invokes check, download_and_install, and relaunch', async () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const invokedCalls: string[] = [];

  (globalThis as { window?: unknown }).window = {
    location: { origin: 'tauri://localhost' },
    __TAURI_INTERNALS__: {
      transformCallback: () => 42,
      invoke: async (cmd: string) => {
        invokedCalls.push(cmd);
        if (cmd === 'plugin:app|version') return '0.9.0';
        if (cmd === 'plugin:updater|check') {
          return { rid: 7, version: '1.1.0', currentVersion: '0.9.0' };
        }
        return null;
      },
    },
  };

  resetVersionGateForTest();

  try {
    const ver = await hydrateNativeAppVersion();
    assert.equal(ver, '0.9.0');
    const state = evaluateClientConfigGate(
      {
        minSupportedVersion: '1.0.0',
        latestVersion: '1.1.0',
        blocking: true,
        updateUrls: { desktop: 'https://cdn.example.com/Kova-Setup.exe' },
      },
      ver,
    );
    assert.equal(state.locked, true);

    const res = await triggerNativeUpdate(state);
    assert.equal(res.started, true);
    assert.equal(res.channel, 'tauri_updater');
    assert.deepEqual(invokedCalls, [
      'plugin:app|version',
      'plugin:updater|check',
      'plugin:updater|download_and_install',
      'plugin:process|relaunch',
    ]);
  } finally {
    resetVersionGateForTest();
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

test('Android immediate update bridge triggers native Play immediate flow when available', async () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  let immediateCalled = false;

  (globalThis as { window?: unknown }).window = {
    location: { origin: 'https://localhost' },
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
    },
    KovaAndroidUpdate: {
      startImmediateUpdate: async () => {
        immediateCalled = true;
        return true;
      },
    },
  };

  resetVersionGateForTest();
  const state = evaluateClientConfigGate(
    {
      minSupportedVersion: '2.0.0',
      latestVersion: '2.0.0',
      blocking: true,
      updateUrls: {
        androidStore: 'https://play.google.com/store/apps/details?id=com.justice.kova',
      },
    },
    '1.0.0',
  );

  try {
    const res = await triggerNativeUpdate(state);
    assert.equal(immediateCalled, true);
    assert.equal(res.started, true);
    assert.equal(res.channel, 'android_immediate');
  } finally {
    resetVersionGateForTest();
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});
