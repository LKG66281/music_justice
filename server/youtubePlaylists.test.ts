import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resetQuotaStateForTests,
  resolveAndSaveYouTubeSongsBatch,
  searchSupabaseSongs,
} from './supabaseCatalog.ts';
import { importOrSyncYouTubePlaylist } from './youtubePlaylists.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

interface EnvBackup {
  SUPABASE_URL?: string;
  SUPABASE_SECRET_KEY?: string;
  YOUTUBE_API_KEY?: string;
  GEMINI_API_KEY?: string;
  ALLOW_YOUTUBE_SCRAPER_FALLBACK?: string;
  SUPABASE_DISABLE_CACHE_WRITES?: string;
}

function setupTestEnv(): () => void {
  const backup: EnvBackup = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    ALLOW_YOUTUBE_SCRAPER_FALLBACK: process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK,
    SUPABASE_DISABLE_CACHE_WRITES: process.env.SUPABASE_DISABLE_CACHE_WRITES,
  };
  process.env.SUPABASE_URL = 'https://mock-supabase.local';
  process.env.SUPABASE_SECRET_KEY = 'mock-service-role-key';
  process.env.YOUTUBE_API_KEY = 'mock-yt-key';
  delete process.env.GEMINI_API_KEY;
  delete process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK;
  delete process.env.SUPABASE_DISABLE_CACHE_WRITES;
  resetQuotaStateForTests();

  return () => {
    for (const [k, v] of Object.entries(backup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetQuotaStateForTests();
  };
}

test('resolveAndSaveYouTubeSongsBatch collapses duplicates and returns canonical video_id mapping', async () => {
  const restoreEnv = setupTestEnv();
  const originalFetch = globalThis.fetch;

  const insertedPayloads: Array<Record<string, unknown>> = [];

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    if (url.includes('/rest/v1/songs') && method === 'GET') {
      // Simulate existing canonical row for "Jo Tum Mere Ho" under video ID "canonJoTum1"
      if (url.includes('canonical_key=in.')) {
        return jsonResponse([
          {
            video_id: 'canonJoTum1',
            title: 'Jo Tum Mere Ho',
            song_name: 'Jo Tum Mere Ho',
            artist_name: 'Anuv Jain',
            version: 'normal',
            is_remix: false,
            tags: ['hindi'],
            search_tags: 'jo tum mere ho anuv jain',
            canonical_key: 'anuv jain::jo tum mere ho::normal',
            status: 'active',
          },
        ]);
      }
      return jsonResponse([]);
    }

    if (url.includes('/rest/v1/songs') && method === 'POST') {
      const rows = JSON.parse(String(init?.body || '[]')) as Array<Record<string, unknown>>;
      insertedPayloads.push(...rows);
      return jsonResponse(rows, 201);
    }

    if (url.includes('/rest/v1/songs') && method === 'PATCH') {
      return emptyResponse(204);
    }

    return jsonResponse({});
  };

  try {
    const result = await resolveAndSaveYouTubeSongsBatch(
      [
        {
          videoId: 'dupJoTum111',
          title: 'Jo Tum Mere Ho (Official Video)',
          songName: 'Jo Tum Mere Ho',
          artistName: 'Anuv Jain',
          providerId: 'youtube',
          durationSec: 250,
          trackType: 'normal',
        },
        {
          videoId: 'kalyani1111',
          title: 'Kalyani (Full Song)',
          songName: 'Kalyani',
          artistName: 'Shreya Ghoshal',
          providerId: 'youtube',
          durationSec: 220,
          trackType: 'normal',
        },
        {
          videoId: 'kalyani2222',
          title: 'Kalyani [Official Audio]',
          songName: 'Kalyani',
          artistName: 'Shreya Ghoshal',
          providerId: 'youtube',
          durationSec: 220,
          trackType: 'normal',
        },
      ],
      'hindi hits',
    );

    // Only ONE row inserted ("Kalyani"); "Jo Tum Mere Ho" matched existing DB canonical row,
    // and duplicate "kalyani2222" collapsed into "kalyani1111"
    assert.equal(insertedPayloads.length, 1);
    assert.equal(insertedPayloads[0].video_id, 'kalyani1111');
    assert.equal(result.stats.inserted, 1);
    assert.equal(result.stats.skippedDuplicate, 2);

    // Canonical mapping must point duplicate IDs to the single canonical DB/batch row
    assert.equal(result.canonicalByInputVideoId.get('dupJoTum111'), 'canonJoTum1');
    assert.equal(result.canonicalByInputVideoId.get('kalyani1111'), 'kalyani1111');
    assert.equal(result.canonicalByInputVideoId.get('kalyani2222'), 'kalyani1111');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('searchSupabaseSongs falls back to fuzzy JS ranking when rpc/search_songs_fuzzy is missing (404)', async () => {
  const restoreEnv = setupTestEnv();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('/rest/v1/rpc/search_songs_fuzzy')) {
      return jsonResponse({ code: 'PGRST202', message: 'function not found' }, 404);
    }

    if (url.includes('/rest/v1/songs')) {
      return jsonResponse([
        {
          video_id: 'unrelated11',
          title: 'Thunderstorm Ambience',
          song_name: 'Thunderstorm Ambience',
          artist_name: 'Nature Sounds',
          tags: ['rain'],
          search_tags: 'rain storm sleep',
          is_remix: false,
          track_type: 'normal',
          version: 'normal',
          status: 'active',
        },
        {
          video_id: 'jotum000001',
          title: 'Anuv Jain - Jo Tum Mere Ho (Official Video)',
          song_name: 'Jo Tum Mere Ho',
          artist_name: 'Anuv Jain',
          tags: ['hindi', 'indie'],
          search_tags: 'jo tum mere ho anuv jain',
          is_remix: false,
          track_type: 'normal',
          version: 'normal',
          ai_verified: true,
          status: 'active',
        },
      ]);
    }

    return jsonResponse({});
  };

  try {
    const res = await searchSupabaseSongs('jo tum meray ho', { limit: 10 });
    assert.equal(res.tracks.length, 1);
    assert.equal(res.tracks[0].youtubeVideoId, 'jotum000001');
    assert.equal(res.tracks[0].songName, 'Jo Tum Mere Ho');
    assert.equal(res.tracks[0].aiVerified, true);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('importOrSyncYouTubePlaylist merges near-duplicate playlist and computes deterministic remix_type=semi', async () => {
  const restoreEnv = setupTestEnv();
  const originalFetch = globalThis.fetch;

  const songsTable = new Map<string, Record<string, unknown>>([
    [
      'songVid0001',
      {
        video_id: 'songVid0001',
        title: 'Kalyani',
        song_name: 'Kalyani',
        artist_name: 'Shreya Ghoshal',
        tags: ['hindi'],
        search_tags: 'kalyani shreya ghoshal',
        is_remix: false,
        track_type: 'normal',
        version: 'normal',
        canonical_key: 'shreya ghoshal::kalyani::normal',
        status: 'active',
      },
    ],
    [
      'songVid0002',
      {
        video_id: 'songVid0002',
        title: 'Tu Hai Kahan',
        song_name: 'Tu Hai Kahan',
        artist_name: 'AUR',
        tags: ['hindi'],
        search_tags: 'tu hai kahan aur',
        is_remix: false,
        track_type: 'normal',
        version: 'normal',
        canonical_key: 'aur::tu hai kahan::normal',
        status: 'active',
      },
    ],
    [
      'songVid0003',
      {
        video_id: 'songVid0003',
        title: 'Jo Tum Mere Ho (Remix)',
        song_name: 'Jo Tum Mere Ho',
        artist_name: 'Anuv Jain',
        tags: ['remix'],
        search_tags: 'jo tum mere ho remix',
        is_remix: true,
        track_type: 'remix',
        version: 'remix',
        canonical_key: 'anuv jain::jo tum mere ho::remix',
        status: 'active',
      },
    ],
  ]);

  const playlistsTable: Array<Record<string, unknown>> = [
    {
      id: 'pl-existing-1',
      name: 'Existing Hindi Vibes',
      source_title: 'Existing Hindi Vibes',
      youtube_playlist_id: 'PL_EXISTING_PLAYLIST_001',
      source_type: 'youtube',
      sync_mode: 'append_only',
      tags: ['hindi'],
      mood: 'chill',
      artist: 'mixed',
      remix_type: 'normal',
      description: 'Existing playlist',
      last_synced_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    },
  ];

  const playlistItems: Array<{ playlist_id: string; song_video_id: string; position: number }> = [
    { playlist_id: 'pl-existing-1', song_video_id: 'songVid0001', position: 1 },
    { playlist_id: 'pl-existing-1', song_video_id: 'songVid0002', position: 2 },
    { playlist_id: 'pl-existing-1', song_video_id: 'songVid0003', position: 3 },
  ];

  let playlistPostCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();

    // Quota RPC stubs
    if (url.includes('/rest/v1/rpc/get_youtube_quota_today')) {
      return jsonResponse({ total: 0 });
    }
    if (url.includes('/rest/v1/rpc/increment_youtube_quota')) {
      return emptyResponse(204);
    }

    // YouTube Data API v3 mocks
    if (url.startsWith('https://www.googleapis.com/youtube/v3/playlists?')) {
      return jsonResponse({
        items: [
          {
            snippet: {
              title: 'Near Duplicate Mix',
              description: 'Contains same songs plus remix',
            },
          },
        ],
      });
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems?')) {
      return jsonResponse({
        items: [
          {
            snippet: { title: 'Kalyani', videoOwnerChannelTitle: 'Shreya Ghoshal', resourceId: { videoId: 'songVid0001' } },
            contentDetails: { videoId: 'songVid0001' },
          },
          {
            snippet: { title: 'Tu Hai Kahan', videoOwnerChannelTitle: 'AUR', resourceId: { videoId: 'songVid0002' } },
            contentDetails: { videoId: 'songVid0002' },
          },
          {
            snippet: { title: 'Jo Tum Mere Ho (Remix)', videoOwnerChannelTitle: 'Anuv Jain', resourceId: { videoId: 'songVid0003' } },
            contentDetails: { videoId: 'songVid0003' },
          },
          {
            snippet: { title: 'New Track', videoOwnerChannelTitle: 'Test Artist', resourceId: { videoId: 'songVid0004' } },
            contentDetails: { videoId: 'songVid0004' },
          },
        ],
      });
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/videos?')) {
      return jsonResponse({
        items: [
          { id: 'songVid0004', snippet: { description: 'Fresh song' }, contentDetails: { duration: 'PT3M10S' } },
        ],
      });
    }

    // Supabase playlists
    if (url.includes('/rest/v1/playlists') && method === 'GET') {
      if (url.includes('id=eq.pl-existing-1')) {
        return jsonResponse([playlistsTable[0]]);
      }
      return jsonResponse(playlistsTable);
    }
    if (url.includes('/rest/v1/playlists') && method === 'POST') {
      playlistPostCount += 1;
      return jsonResponse([], 500);
    }
    if (url.includes('/rest/v1/playlists') && method === 'PATCH') {
      const patch = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      Object.assign(playlistsTable[0], patch);
      return emptyResponse(204);
    }

    // Supabase playlist_items junction table
    if (url.includes('/rest/v1/playlist_items') && method === 'GET') {
      return jsonResponse(playlistItems);
    }
    if (url.includes('/rest/v1/playlist_items') && method === 'POST') {
      const rows = JSON.parse(String(init?.body || '[]')) as Array<{
        playlist_id: string;
        song_video_id: string;
        position: number;
      }>;
      for (const r of rows) {
        if (!playlistItems.some((it) => it.playlist_id === r.playlist_id && it.song_video_id === r.song_video_id)) {
          playlistItems.push(r);
        }
      }
      return emptyResponse(204);
    }

    // Supabase songs
    if (url.includes('/rest/v1/songs') && method === 'GET') {
      const decodedUrl = decodeURIComponent(url);
      const match = /video_id=in\.\(([^)]+)\)/.exec(decodedUrl);
      if (match?.[1]) {
        const ids = match[1].split(',').map((s) => s.trim());
        return jsonResponse(ids.map((id) => songsTable.get(id)).filter(Boolean));
      }
      return jsonResponse([]);
    }
    if (url.includes('/rest/v1/songs') && method === 'POST') {
      const rows = JSON.parse(String(init?.body || '[]')) as Array<Record<string, unknown>>;
      for (const r of rows) {
        songsTable.set(String(r.video_id), r);
      }
      return jsonResponse(rows, 201);
    }
    if (url.includes('/rest/v1/songs') && method === 'PATCH') {
      return emptyResponse(204);
    }

    return jsonResponse({});
  };

  try {
    const res = await importOrSyncYouTubePlaylist({
      youtubePlaylistIdOrUrl: 'https://www.youtube.com/playlist?list=PL_NEAR_DUPLICATE_002',
    });

    // Must merge into existing playlist instead of inserting a duplicate playlist row
    assert.equal(playlistPostCount, 0);
    assert.equal(res.mergedIntoExisting, true);
    assert.equal(res.playlist.id, 'pl-existing-1');
    assert.ok(res.mergedReason?.includes('Existing Hindi Vibes'));

    // Deterministic remix classification: 3 normal + 1 remix = 'semi'
    assert.equal(res.playlist.remix_type, 'semi');

    // Existing 3 songs reused, ONLY the 1 new song inserted, all 4 linked via junction table
    assert.equal(res.importedNewSongs, 1);
    assert.equal(res.reusedExistingSongs, 3);
    assert.equal(res.playlist.track_count, 4);
    assert.equal(playlistItems.length, 4);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});
