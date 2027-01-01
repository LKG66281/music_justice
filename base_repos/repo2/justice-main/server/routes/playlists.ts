import { Router } from 'express';
import {
  extractBearerToken,
  verifyAnalyticsAdminToken,
  verifyFirebaseIdToken,
} from '../lib/firebaseVerify.ts';
import {
  addSongToCatalogPlaylist,
  createManualCatalogPlaylist,
  deleteCatalogPlaylist,
  getCatalogPlaylistWithTracks,
  importOrSyncYouTubePlaylist,
  listCatalogPlaylists,
  removeSongFromCatalogPlaylist,
  reorderCatalogPlaylistItems,
  resolveCatalogPlaylistIntent,
  runCatalogDedupeAndMerge,
  updateCatalogPlaylist,
  type PlaylistSyncMode,
} from '../providers/relationalPlaylists.ts';
import { getYouTubeQuotaSummary } from '../providers/youtubeQuota.ts';

export const playlistsRouter = Router();

async function resolveOptionalUserId(authHeader?: string): Promise<string | null> {
  const token = extractBearerToken(authHeader);
  if (!token) return null;
  const verified = await verifyFirebaseIdToken(token);
  return verified.ok ? verified.uid : null;
}

function sendError(res: import('express').Response, err: unknown, fallback: string) {
  const statusCode =
    err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
      ? err.statusCode
      : 500;
  const code =
    err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
      ? err.code
      : 'PLAYLIST_ERROR';
  const message = err instanceof Error ? err.message : fallback;
  res.status(statusCode).json({ code, error: message });
}

playlistsRouter.get('/playlists/quota', async (_req, res) => {
  try {
    res.json(await getYouTubeQuotaSummary());
  } catch (err) {
    sendError(res, err, 'Failed to read YouTube quota summary.');
  }
});

playlistsRouter.post('/playlists/dedupe', async (req, res) => {
  const idToken = extractBearerToken(req.headers.authorization);
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required. Sign in as admin or lkg to run catalog merge & dedupe.' });
    return;
  }
  const check = await verifyAnalyticsAdminToken(idToken);
  if (!check.ok) {
    res.status(check.statusCode).json({ error: check.reason || 'Admin access required.' });
    return;
  }
  try {
    const summary = await runCatalogDedupeAndMerge();
    res.json(summary);
  } catch (err) {
    sendError(res, err, 'Failed to run catalog deduplication.');
  }
});

playlistsRouter.get('/playlists', async (req, res) => {
  try {
    const userId = await resolveOptionalUserId(req.headers.authorization);
    const items = await listCatalogPlaylists(userId);
    res.json({ items, total: items.length });
  } catch (err) {
    sendError(res, err, 'Failed to list catalog playlists.');
  }
});

playlistsRouter.post('/playlists/resolve', async (req, res) => {
  const body = (req.body ?? {}) as { query?: string; seedVideoId?: string; tags?: string[] };
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 160) : '';
  const seedVideoId = typeof body.seedVideoId === 'string' ? body.seedVideoId.trim().slice(0, 120) : undefined;
  const tags = Array.isArray(body.tags) ? body.tags.map(String).slice(0, 12) : undefined;

  if (!query && !seedVideoId) {
    res.status(400).json({ error: 'Provide query or seedVideoId.' });
    return;
  }

  try {
    const result = await resolveCatalogPlaylistIntent({ query, seedVideoId, tags });
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to resolve playlist.');
  }
});

playlistsRouter.post('/playlists/import-youtube', async (req, res) => {
  const body = (req.body ?? {}) as {
    youtubePlaylistId?: string;
    name?: string;
    tags?: string[] | string;
    syncMode?: PlaylistSyncMode;
    forceSync?: boolean;
  };
  const rawYtId = typeof body.youtubePlaylistId === 'string' ? body.youtubePlaylistId.trim() : '';
  if (!rawYtId) {
    res.status(400).json({ error: 'youtubePlaylistId or YouTube playlist URL is required.' });
    return;
  }

  try {
    const userId = await resolveOptionalUserId(req.headers.authorization);
    const result = await importOrSyncYouTubePlaylist({
      youtubePlaylistId: rawYtId,
      customName: typeof body.name === 'string' ? body.name : undefined,
      userId,
      tags: body.tags,
      syncMode: body.syncMode === 'mirror' ? 'mirror' : 'append_only',
      forceSync: Boolean(body.forceSync),
    });
    res.status(result.syncedFromYouTube ? 201 : 200).json(result);
  } catch (err) {
    sendError(res, err, 'Failed to import YouTube playlist.');
  }
});

playlistsRouter.get('/playlists/:id', async (req, res) => {
  try {
    const userId = await resolveOptionalUserId(req.headers.authorization);
    const pl = await getCatalogPlaylistWithTracks(req.params.id, userId);
    if (!pl) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    res.json(pl);
  } catch (err) {
    sendError(res, err, 'Failed to fetch playlist.');
  }
});

playlistsRouter.post('/playlists', async (req, res) => {
  const body = (req.body ?? {}) as {
    name?: string;
    tags?: string[] | string;
    sourceType?: 'manual' | 'ai';
    syncMode?: PlaylistSyncMode;
    videoIds?: string[];
  };

  try {
    const created = await createManualCatalogPlaylist({
      name: typeof body.name === 'string' ? body.name : '',
      tags: body.tags,
      sourceType: body.sourceType === 'ai' ? 'ai' : 'manual',
      syncMode: body.syncMode === 'mirror' ? 'mirror' : 'append_only',
      videoIds: Array.isArray(body.videoIds) ? body.videoIds.map(String) : undefined,
    });
    res.status(201).json(created);
  } catch (err) {
    sendError(res, err, 'Failed to create playlist.');
  }
});

playlistsRouter.patch('/playlists/:id', async (req, res) => {
  const body = (req.body ?? {}) as {
    name?: string;
    customName?: string;
    tags?: string[] | string;
    syncMode?: PlaylistSyncMode;
  };
  try {
    const userId = await resolveOptionalUserId(req.headers.authorization);
    const updated = await updateCatalogPlaylist(req.params.id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      customName: typeof body.customName === 'string' ? body.customName : undefined,
      userId,
      tags: body.tags,
      syncMode: body.syncMode,
    });
    if (!updated) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    res.json(updated);
  } catch (err) {
    sendError(res, err, 'Failed to update playlist.');
  }
});

playlistsRouter.delete('/playlists/:id', async (req, res) => {
  try {
    await deleteCatalogPlaylist(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    sendError(res, err, 'Failed to delete playlist.');
  }
});

playlistsRouter.post('/playlists/:id/sync', async (req, res) => {
  try {
    const existing = await getCatalogPlaylistWithTracks(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    if (!existing.youtube_playlist_id) {
      res.status(400).json({ error: 'This playlist is not linked to a YouTube playlist ID.' });
      return;
    }
    const userId = await resolveOptionalUserId(req.headers.authorization);
    const result = await importOrSyncYouTubePlaylist({
      youtubePlaylistId: existing.youtube_playlist_id,
      userId,
      syncMode: existing.sync_mode,
      forceSync: true,
    });
    res.json(result);
  } catch (err) {
    sendError(res, err, 'Failed to sync playlist with YouTube.');
  }
});

playlistsRouter.post('/playlists/:id/items', async (req, res) => {
  const body = (req.body ?? {}) as { videoId?: string; position?: number };
  if (typeof body.videoId !== 'string' || !body.videoId.trim()) {
    res.status(400).json({ error: 'videoId is required.' });
    return;
  }
  try {
    const updated = await addSongToCatalogPlaylist(req.params.id, body.videoId, body.position);
    if (!updated) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    res.json(updated);
  } catch (err) {
    sendError(res, err, 'Failed to add song to playlist.');
  }
});

playlistsRouter.delete('/playlists/:id/items/:videoId', async (req, res) => {
  try {
    const updated = await removeSongFromCatalogPlaylist(req.params.id, req.params.videoId);
    if (!updated) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    res.json(updated);
  } catch (err) {
    sendError(res, err, 'Failed to remove song from playlist.');
  }
});

playlistsRouter.put('/playlists/:id/reorder', async (req, res) => {
  const body = (req.body ?? {}) as { videoIds?: string[] };
  if (!Array.isArray(body.videoIds)) {
    res.status(400).json({ error: 'videoIds array is required.' });
    return;
  }
  try {
    const updated = await reorderCatalogPlaylistItems(req.params.id, body.videoIds.map(String));
    if (!updated) {
      res.status(404).json({ error: 'Playlist not found.' });
      return;
    }
    res.json(updated);
  } catch (err) {
    sendError(res, err, 'Failed to reorder playlist items.');
  }
});
