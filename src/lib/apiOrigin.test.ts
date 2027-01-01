import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getApiBaseUrl,
  installApiOriginFetchBridge,
  isCapacitorNativeOrigin,
  normalizeApiBaseUrl,
  resolveApiUrl,
} from './apiOrigin.ts';

test('normalizeApiBaseUrl accepts http/https origins and rejects invalid schemes', () => {
  assert.equal(normalizeApiBaseUrl('https://my-api.onrender.com/'), 'https://my-api.onrender.com');
  assert.equal(normalizeApiBaseUrl('http://localhost:3000/api/foo'), 'http://localhost:3000');
  assert.equal(normalizeApiBaseUrl('javascript:alert(1)'), '');
  assert.equal(normalizeApiBaseUrl('not-a-url'), '');
  assert.equal(normalizeApiBaseUrl(''), '');
});

test('isCapacitorNativeOrigin detects capacitor scheme and explicit native flag', () => {
  assert.equal(isCapacitorNativeOrigin({ origin: 'capacitor://localhost' }), true);
  assert.equal(isCapacitorNativeOrigin({ isCapacitorNative: true, origin: 'https://localhost' }), true);
  assert.equal(isCapacitorNativeOrigin({ isCapacitorNative: false, origin: 'https://app.example.com' }), false);
});

test('resolveApiUrl rewrites /api/* paths on Capacitor native origin and leaves non-API paths alone', () => {
  const nativeSignals = {
    isCapacitorNative: true,
    origin: 'https://localhost',
    configuredBaseUrl: 'https://music.example.com/',
  };
  assert.equal(getApiBaseUrl(nativeSignals), 'https://music.example.com');
  assert.equal(
    resolveApiUrl('/api/full-audio?title=test', nativeSignals),
    'https://music.example.com/api/full-audio?title=test',
  );
  assert.equal(resolveApiUrl('https://cdn.example.com/a.mp3', nativeSignals), 'https://cdn.example.com/a.mp3');

  const sameOriginSignals = {
    isCapacitorNative: false,
    origin: 'https://music.example.com',
    configuredBaseUrl: 'https://music.example.com',
  };
  assert.equal(resolveApiUrl('/api/health', sameOriginSignals), '/api/health');
});

test('installApiOriginFetchBridge never throws when window.fetch is getter-only', () => {
  const getterOnlyWin = { location: { origin: 'https://localhost' } } as {
    fetch?: typeof fetch;
    location?: { origin?: string };
  };
  Object.defineProperty(getterOnlyWin, 'fetch', {
    get: () => fetch,
    configurable: false,
  });
  assert.doesNotThrow(() => installApiOriginFetchBridge(getterOnlyWin));
});
