import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractYouTubeApiErrorReason,
  isQuotaExhaustedApiError,
  parseIso8601Duration,
  searchYouTubeWithStrictWaterfall,
} from './youtubeWaterfall.ts';
import {
  clearSupabaseCatalogDatabase,
  getYouTubeQuotaStatus,
  isCacheMissSavingEnabled,
  resetQuotaStateForTests,
  saveYouTubeTracksBatchToSupabase,
} from './supabaseCatalog.ts';
import { detectMediaTools, downloadAudioWithYtDlp, isServerYtDlpEnabled } from './kova/ytdlp-engine.ts';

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

test('parseIso8601Duration parses hours, minutes, and seconds', () => {
  assert.equal(parseIso8601Duration('PT3M24S'), 204);
  assert.equal(parseIso8601Duration('PT1H2M3S'), 3723);
  assert.equal(parseIso8601Duration('PT45S'), 45);
  assert.equal(parseIso8601Duration('INVALID'), null);
});

test('isQuotaExhaustedApiError matches quota/limit errors only', () => {
  assert.equal(isQuotaExhaustedApiError(429, ''), true);
  assert.equal(isQuotaExhaustedApiError(403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}'), true);
  assert.equal(isQuotaExhaustedApiError(403, '{"error":{"errors":[{"reason":"dailyLimitExceeded"}]}}'), true);
  assert.equal(isQuotaExhaustedApiError(403, '{"error":{"errors":[{"reason":"keyInvalid"}]}}'), false);
  assert.equal(isQuotaExhaustedApiError(500, 'quotaExceeded'), false);
});

test('extractYouTubeApiErrorReason parses reason/message and redacts API keys', () => {
  const parsed = extractYouTubeApiErrorReason(
    403,
    JSON.stringify({
      error: {
        message: 'API key AIzaSyFakeKey1234567890 is invalid for key=secret123.',
        errors: [{ reason: 'keyInvalid' }],
      },
    }),
  );
  assert.equal(parsed.includes('http_403: keyInvalid'), true);
  assert.equal(parsed.includes('AIzaSyFakeKey1234567890'), false);
  assert.equal(parsed.includes('secret123'), false);
  assert.equal(parsed.includes('[redacted]'), true);
  assert.equal(extractYouTubeApiErrorReason(400, 'not json'), 'http_400');
});

test('cache-miss saving is enabled by default and disabled only with SUPABASE_DISABLE_CACHE_WRITES=1', async () => {
  await withEnv(
    {
      SUPABASE_URL: 'https://test-proj.supabase.co',
      SUPABASE_SECRET_KEY: 'test-secret-key',
      SUPABASE_DISABLE_CACHE_WRITES: undefined,
    },
    () => {
      assert.equal(isCacheMissSavingEnabled(), true);
    },
  );
  await withEnv(
    {
      SUPABASE_URL: 'https://test-proj.supabase.co',
      SUPABASE_SECRET_KEY: 'test-secret-key',
      SUPABASE_DISABLE_CACHE_WRITES: '1',
    },
    () => {
      assert.equal(isCacheMissSavingEnabled(), false);
    },
  );
});

test('Tier 1 Supabase cache hit returns immediately without calling YouTube API or scraper', async () => {
  resetQuotaStateForTests();
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  let scraperCalled = false;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calledUrls.push(url);
    if (url.includes('/rest/v1/songs')) {
      return new Response(
        JSON.stringify([
          {
            video_id: 'W0DM5lcj6mw',
            title: 'Believer',
            artist_name: 'Imagine Dragons',
            duration_sec: 204,
            version: 'original',
            is_remix: false,
            tags: ['rock'],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        YOUTUBE_API_KEY: 'test-yt-key',
      },
      async () => {
        const res = await searchYouTubeWithStrictWaterfall({
          query: 'Believer',
          page: 1,
          limit: 10,
          scraperFallback: async () => {
            scraperCalled = true;
            return { tracks: [], total: 0, page: 1, hasMore: false };
          },
        });

        assert.equal(res.source, 'supabase_cache');
        assert.equal(res.tracks.length, 1);
        assert.equal(res.tracks[0].youtubeVideoId, 'W0DM5lcj6mw');
        assert.equal(scraperCalled, false);
        assert.equal(calledUrls.some((u) => u.includes('googleapis.com')), false);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Tier 2 cache miss calls metered search.list + videos.list and batch-saves without scraping', async () => {
  resetQuotaStateForTests();
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  let insertPayload: unknown = null;
  let scraperCalled = false;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calledUrls.push(url);

    if (url.includes('/rest/v1/rpc/get_youtube_quota_today')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/rpc/increment_youtube_quota')) {
      return new Response(JSON.stringify(null), { status: 200 });
    }
    if (url.includes('/rest/v1/songs') && (!init?.method || init.method === 'GET')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/songs') && init?.method === 'POST') {
      insertPayload = JSON.parse(String(init.body || '[]'));
      return new Response(JSON.stringify([]), { status: 201 });
    }
    if (url.includes('googleapis.com/youtube/v3/search')) {
      return new Response(
        JSON.stringify({
          items: [
            { id: { videoId: '7wtfhZwyrcc' }, snippet: { title: 'Imagine Dragons - Believer', channelTitle: 'ImagineDragonsVEVO' } },
            { id: { videoId: 'W0DM5lcj6mw' }, snippet: { title: 'Believer (Official Audio)', channelTitle: 'Imagine Dragons - Topic' } },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes('googleapis.com/youtube/v3/videos')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: '7wtfhZwyrcc',
              snippet: { title: 'Imagine Dragons - Believer (Official Music Video)', channelTitle: 'ImagineDragonsVEVO', description: 'Official MV', tags: ['rock'] },
              contentDetails: { duration: 'PT3M36S' },
            },
            {
              id: 'W0DM5lcj6mw',
              snippet: { title: 'Believer (Official Audio)', channelTitle: 'Imagine Dragons - Topic', description: 'Audio release', tags: ['pop'] },
              contentDetails: { duration: 'PT3M24S' },
            },
          ],
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        YOUTUBE_API_KEY: 'test-yt-key',
        SUPABASE_DISABLE_CACHE_WRITES: undefined,
      },
      async () => {
        const res = await searchYouTubeWithStrictWaterfall({
          query: 'Believer',
          page: 1,
          limit: 10,
          scraperFallback: async () => {
            scraperCalled = true;
            return { tracks: [], total: 0, page: 1, hasMore: false };
          },
        });

        assert.equal(res.source, 'youtube_api');
        assert.equal(res.tracks.length, 2);
        assert.equal(scraperCalled, false);
        assert.equal(calledUrls.some((u) => u.includes('/youtube/v3/search')), true);
        assert.equal(calledUrls.some((u) => u.includes('/youtube/v3/videos')), true);

        const quota = await getYouTubeQuotaStatus();
        assert.equal(quota.searchUnits, 100);
        assert.equal(quota.videosUnits, 1);
        assert.equal(quota.totalUnits, 101);

        // Two videos of the exact same canonical song should collapse into 1 DB insert with merged tags
        assert.ok(Array.isArray(insertPayload));
        assert.equal((insertPayload as Array<Record<string, unknown>>).length, 1);
        const insertedRow = (insertPayload as Array<Record<string, unknown>>)[0];
        assert.deepEqual(insertedRow.tags, ['believer', 'pop', 'rock']);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Non-quota YouTube API error does NOT trigger scraper fallback', async () => {
  resetQuotaStateForTests();
  const originalFetch = globalThis.fetch;
  let scraperCalled = false;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/rest/v1/')) return new Response(JSON.stringify([]), { status: 200 });
    if (url.includes('googleapis.com/youtube/v3/search')) {
      return new Response('{"error":{"errors":[{"reason":"keyInvalid"}]}}', { status: 403 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        YOUTUBE_API_KEY: 'bad-key',
      },
      async () => {
        const res = await searchYouTubeWithStrictWaterfall({
          query: 'Believer',
          scraperFallback: async () => {
            scraperCalled = true;
            return { tracks: [], total: 0, page: 1, hasMore: false };
          },
        });
        assert.equal(res.source, 'youtube_api_error');
        assert.equal(res.quotaReason?.includes('keyInvalid'), true);
        assert.equal(scraperCalled, false);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Tier 3 scraper fallback runs ONLY on quota exhaustion', async () => {
  resetQuotaStateForTests();
  const originalFetch = globalThis.fetch;
  let scraperCalled = false;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/rest/v1/')) return new Response(JSON.stringify([]), { status: 200 });
    if (url.includes('googleapis.com/youtube/v3/search')) {
      return new Response('{"error":{"errors":[{"reason":"quotaExceeded"}]}}', { status: 403 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        YOUTUBE_API_KEY: 'test-yt-key',
      },
      async () => {
        const res = await searchYouTubeWithStrictWaterfall({
          query: 'Believer',
          scraperFallback: async () => {
            scraperCalled = true;
            return {
              tracks: [
                {
                  id: 'ytm-W0DM5lcj6mw',
                  providerId: 'youtube',
                  providerTrackId: 'W0DM5lcj6mw',
                  title: 'Believer',
                  artist: 'Imagine Dragons',
                  album: 'Evolve',
                  artworkUrl: 'https://i.ytimg.com/vi/W0DM5lcj6mw/hqdefault.jpg',
                  durationSec: 204,
                  genre: 'Rock',
                  availability: 'embed_only',
                  streamUrl: 'https://www.youtube.com/embed/W0DM5lcj6mw',
                  attribution: 'YouTube',
                  accentColor: '#FF2A3B',
                  isDemoSynth: false,
                  isLive: false,
                  youtubeVideoId: 'W0DM5lcj6mw',
                },
              ],
              total: 1,
              page: 1,
              hasMore: false,
            };
          },
        });
        assert.equal(scraperCalled, true);
        assert.equal(res.source, 'scraper_quota_fallback');
        assert.equal(res.tracks.length, 1);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('server-side yt-dlp is disabled by default on web', async () => {
  await withEnv({ ENABLE_SERVER_YTDLP: undefined }, async () => {
    assert.equal(isServerYtDlpEnabled(), false);
    const tools = await detectMediaTools(true);
    assert.equal(tools.downloader, 'none');
    assert.equal(tools.ytdlpPath, null);
    const dl = await downloadAudioWithYtDlp({ videoId: 'W0DM5lcj6mw', title: 'Believer', artist: 'Imagine Dragons' });
    assert.equal(dl.ok, false);
    assert.equal(dl.reason, 'ytdlp_disabled_on_web');
  });
});

test('saveYouTubeTracksBatchToSupabase strictly rejects non-YouTube providers and invalid video IDs', async () => {
  const origFetch = globalThis.fetch;
  let insertedRows: Array<Record<string, unknown>> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/rest/v1/songs') && (!init?.method || init.method === 'GET')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes('/rest/v1/songs') && init?.method === 'POST') {
      insertedRows = JSON.parse(String(init.body || '[]')) as Array<Record<string, unknown>>;
      return new Response(JSON.stringify(insertedRows), { status: 201 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        SUPABASE_DISABLE_CACHE_WRITES: undefined,
      },
      async () => {
        const stats = await saveYouTubeTracksBatchToSupabase([
          { videoId: 'W0DM5lcj6mw', title: 'Valid YT', artistName: 'Artist', providerId: 'youtube' },
          { videoId: '7wtfhZwyrcc', title: 'Sneaky SC', artistName: 'Artist', providerId: 'soundcloud' },
          { videoId: 'sc-123456', title: 'SoundCloud Track', artistName: 'Artist', providerId: 'soundcloud' },
          { videoId: 'jio-abcdefg', title: 'JioSaavn Track', artistName: 'Artist', providerId: 'jiosaavn' },
          { videoId: 'not-valid', title: 'Bad YT ID', artistName: 'Artist', providerId: 'youtube' },
        ]);

        assert.equal(stats.inserted, 1);
        assert.equal(stats.skippedNonYouTube, 4);
        assert.equal(insertedRows.length, 1);
        assert.equal(insertedRows[0].video_id, 'W0DM5lcj6mw');
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('clearSupabaseCatalogDatabase deletes all catalog tables in FK-safe order', async () => {
  const origFetch = globalThis.fetch;
  const deletedTables: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (init?.method === 'DELETE') {
      const m = /\/rest\/v1\/([^?]+)/.exec(url);
      if (m?.[1]) deletedTables.push(m[1]);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await withEnv(
      {
        SUPABASE_URL: 'https://test-proj.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
      },
      async () => {
        const res = await clearSupabaseCatalogDatabase();
        assert.equal(res.ok, true);
        assert.deepEqual(deletedTables, [
          'playlist_items',
          'user_playlists',
          'playlists',
          'songs',
          'youtube_quota_logs',
          'catalog_maintenance_logs',
        ]);
      },
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
