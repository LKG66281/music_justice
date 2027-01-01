import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPlatformDownloadOptions,
  detectDeviceOS,
  detectRuntimePlatform,
  sanitizeHttpsDownloadUrl,
} from './platformDetect.ts';

test('detectDeviceOS identifies Android, iOS, iPadOS, Windows, macOS, and Linux', () => {
  assert.equal(detectDeviceOS({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)' }), 'android');
  assert.equal(detectDeviceOS({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)' }), 'ios');
  assert.equal(
    detectDeviceOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }),
    'ios',
  );
  assert.equal(detectDeviceOS({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'windows');
  assert.equal(
    detectDeviceOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', maxTouchPoints: 0 }),
    'macos',
  );
  assert.equal(detectDeviceOS({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), 'linux');
});

test('detectRuntimePlatform distinguishes browser from native Android, Electron, and standalone PWA', () => {
  const browser = detectRuntimePlatform({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126.0',
    hasAndroidBridge: false,
    isCapacitorNative: false,
    isElectron: false,
    isStandalonePwa: false,
    origin: 'https://music.example.com',
  });
  assert.equal(browser.isBrowser, true);
  assert.equal(browser.runtime, 'browser');
  assert.equal(browser.os, 'android');

  const nativeAndroid = detectRuntimePlatform({
    userAgent: 'Mozilla/5.0 (Linux; Android 14)',
    hasAndroidBridge: true,
    origin: 'https://localhost',
  });
  assert.equal(nativeAndroid.isBrowser, false);
  assert.equal(nativeAndroid.runtime, 'native_android');

  const electron = detectRuntimePlatform({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0) Electron/30.0',
    isElectron: true,
  });
  assert.equal(electron.isBrowser, false);
  assert.equal(electron.runtime, 'desktop_electron');

  const pwa = detectRuntimePlatform({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)',
    isStandalonePwa: true,
  });
  assert.equal(pwa.isBrowser, false);
  assert.equal(pwa.runtime, 'pwa_standalone');
});

test('buildPlatformDownloadOptions puts detected OS first and sanitizes https URLs', () => {
  assert.equal(sanitizeHttpsDownloadUrl('http://insecure.example.com/app.apk'), null);
  assert.equal(sanitizeHttpsDownloadUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHttpsDownloadUrl('https://github.com/u/r/releases/app.apk'), 'https://github.com/u/r/releases/app.apk');

  const winOptions = buildPlatformDownloadOptions('windows', {
    android: 'https://cdn.example.com/justice.apk',
    windows: 'https://cdn.example.com/justice.exe',
  });
  assert.equal(winOptions[0].id, 'windows');
  assert.equal(winOptions[0].recommended, true);
  assert.equal(winOptions[0].url, 'https://cdn.example.com/justice.exe');

  const iosOptions = buildPlatformDownloadOptions('ios', {});
  assert.equal(iosOptions[0].id, 'ios');
  assert.equal(iosOptions[0].isIosGuide, true);
});
