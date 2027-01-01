import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildYouTubeLiveStatusSummary,
  getYtDlpControlSnapshot,
  isOnDeviceYtDlpAllowed,
  isServerYtDlpAllowedByAdmin,
  recordYouTubeWaterfallEvent,
  resetAdminControlStoreForTests,
  updateAdminRuntimeSettings,
} from './adminControlStore.ts';
import { getSupabaseCatalogAnalytics } from './supabaseCatalog.ts';

process.env.ADMIN_CONTROL_STATE_PATH = path.join(os.tmpdir(), `kova-admin-test-${process.pid}.json`);

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    prev[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  const restore = () => {
    for (const key of Object.keys(vars)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<void>).then === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return Promise.resolve();
  } catch (err) {
    restore();
    throw err;
  }
}

test('admin yt-dlp kill switch toggles on-device and server modes properly', async () => {
  await withEnv({ DISABLE_ON_DEVICE_YTDLP: undefined, ENABLE_SERVER_YTDLP: '1' }, () => {
    resetAdminControlStoreForTests();
    assert.equal(isOnDeviceYtDlpAllowed(), true);
    assert.equal(isServerYtDlpAllowedByAdmin(), true);

    updateAdminRuntimeSettings({ allowOnDeviceYtDlp: false, allowServerYtDlp: false }, 'lkg');
    assert.equal(isOnDeviceYtDlpAllowed(), false);
    assert.equal(isServerYtDlpAllowedByAdmin(), false);

    const snap = getYtDlpControlSnapshot();
    assert.equal(snap.effectiveOnDeviceYtDlp, false);
    assert.equal(snap.effectiveServerYtDlp, false);
    assert.equal(snap.updatedBy, 'lkg');
  });

  await withEnv({ ENABLE_SERVER_YTDLP: undefined }, () => {
    resetAdminControlStoreForTests();
    updateAdminRuntimeSettings({ allowServerYtDlp: true }, 'admin');
    // Env guard still keeps server yt-dlp disabled on web
    assert.equal(isServerYtDlpAllowedByAdmin(), false);
  });
});

test('YouTube telemetry accurately distinguishes API active vs cache vs scraper fallback and tracks saves', () => {
  resetAdminControlStoreForTests();

  recordYouTubeWaterfallEvent({
    kind: 'search',
    query: 'believer',
    source: 'youtube_api',
    returnedCount: 15,
    savedStats: { attempted: 15, inserted: 12, updatedExisting: 2, skippedDuplicate: 3, skippedDisabled: false },
  });

  let status = buildYouTubeLiveStatusSummary({
    youtubeApiConfigured: true,
    supabaseConfigured: true,
    isTotalExhausted: false,
    isSearchExhausted: false,
    exhaustedReason: null,
  });
  assert.equal(status.youtubeApiStatus, 'working');
  assert.equal(status.scraperStatus, 'standby');
  assert.equal(status.activeMode, 'YouTube Data API v3 Active');
  assert.equal(status.telemetry.totalInserted, 12);
  assert.equal(status.telemetry.totalUpdated, 2);
  assert.equal(status.telemetry.totalSkippedDuplicates, 3);

  recordYouTubeWaterfallEvent({
    kind: 'search',
    query: 'believer',
    source: 'supabase_cache',
    returnedCount: 12,
  });
  status = buildYouTubeLiveStatusSummary({
    youtubeApiConfigured: true,
    supabaseConfigured: true,
    isTotalExhausted: false,
    isSearchExhausted: false,
    exhaustedReason: null,
  });
  assert.equal(status.telemetry.cacheHits, 1);
  assert.equal(status.activeMode, 'Supabase Cache Serving');

  recordYouTubeWaterfallEvent({
    kind: 'search',
    query: 'new song',
    source: 'scraper_quota_fallback',
    returnedCount: 8,
    quotaReason: 'daily_quota_cap_reached',
    savedStats: { attempted: 8, inserted: 8, updatedExisting: 0, skippedDuplicate: 0, skippedDisabled: false },
  });
  status = buildYouTubeLiveStatusSummary({
    youtubeApiConfigured: true,
    supabaseConfigured: true,
    isTotalExhausted: true,
    isSearchExhausted: true,
    exhaustedReason: 'daily_quota_cap_reached',
  });
  assert.equal(status.youtubeApiStatus, 'quota_exhausted');
  assert.equal(status.scraperStatus, 'active_fallback');
  assert.equal(status.activeMode, 'Scraper Fallback Active');
  assert.equal(status.telemetry.totalInserted, 20);
  assert.equal(status.telemetry.recentLogs.length, 3);
});

test('getSupabaseCatalogAnalytics reports exact env_missing diagnostic instead of blaming migration 002', async () => {
  await withEnv({ SUPABASE_URL: undefined, SUPABASE_SECRET_KEY: undefined }, async () => {
    const res = await getSupabaseCatalogAnalytics();
    assert.equal(res.diagnostic.status, 'env_missing');
    assert.equal(res.catalog.rpcAvailable, false);
    assert.match(res.diagnostic.message, /SUPABASE_URL/);
  });
});

test('getSupabaseCatalogAnalytics reports rpc_missing when Supabase responds 404 PGRST202', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/rpc/get_catalog_storage_and_stats')) {
      return new Response('{"code":"PGRST202","message":"Could not find the function"}', { status: 404 });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-range': '0-0/42' } });
  }) as typeof fetch;

  try {
    await withEnv(
      { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'secret' },
      async () => {
        const res = await getSupabaseCatalogAnalytics();
        assert.equal(res.diagnostic.status, 'rpc_missing');
        assert.equal(res.catalog.counts.songs, 42);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getSupabaseCatalogAnalytics parses live migration 002 RPC response and checks canonical_key', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/rpc/get_catalog_storage_and_stats')) {
      return new Response(
        JSON.stringify({
          db_size_bytes: 12345678,
          db_limit_bytes: 524288000,
          table_sizes: { songs: 4000000, playlists: 50000, playlist_items: 120000, user_playlists: 10000, youtube_quota_logs: 5000 },
          counts: { songs: 320, playlists: 12, playlist_items: 510, user_playlists: 4 },
          by_source: { youtube: 10, manual: 2 },
          top_tags: [{ tag: 'rock', count: 40 }],
          growth_daily: [],
          quota_daily: [],
          maintenance: { runs: 1, total_merged_songs: 3, total_unioned_tags: 9, total_removed_playlists: 0, last_run: null },
        }),
        { status: 200 },
      );
    }
    if (url.includes('select=canonical_key')) {
      return new Response(JSON.stringify([{ canonical_key: 'believer::imagine dragons::normal' }]), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'secret' },
      async () => {
        const res = await getSupabaseCatalogAnalytics();
        assert.equal(res.diagnostic.status, 'ok');
        assert.equal(res.catalog.rpcAvailable, true);
        assert.equal(res.catalog.counts.songs, 320);
        assert.equal(res.catalog.dbSizeBytes, 12345678);
        assert.equal(res.diagnostic.canonicalKeyColumnAvailable, true);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
