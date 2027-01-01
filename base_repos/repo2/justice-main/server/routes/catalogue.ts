import { Router } from 'express';
import {
  audiusProvider,
  jamendoProvider,
  archiveProvider,
  providerRegistry,
  radioProvider,
  youtubeProvider,
} from '../providers/registry.ts';
import { searchMusic } from '../providers/searchMusic.ts';
import type { Album, Artist, Track } from '../../src/types/music.ts';

export const catalogueRouter = Router();

catalogueRouter.get('/providers/status', (_req, res) => {
  const providers = providerRegistry.listStatuses();
  const activeCount = providerRegistry.getActive().length;

  res.json({
    activeCount,
    configured: activeCount > 0,
    providers,
    message:
      activeCount > 0
        ? `${activeCount} music source${activeCount === 1 ? '' : 's'} active.`
        : 'No music catalogue provider is connected yet.',
  });
});

catalogueRouter.get('/catalogue/trending', async (req, res) => {
  const limitRaw = Number(req.query.limit ?? 12);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 30) : 12;
  const pageRaw = Number(req.query.page ?? 1);
  const page = Number.isFinite(pageRaw) ? Math.max(Math.trunc(pageRaw), 1) : 1;
  const timeRaw = typeof req.query.time === 'string' ? req.query.time : 'week';
  const time: 'week' | 'month' | 'allTime' =
    timeRaw === 'month' || timeRaw === 'allTime' ? timeRaw : 'week';
  const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().slice(0, 60) : '';

  try {
    const result = await audiusProvider.getTrendingTracks({ limit, page, time, genre });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      code: 'PROVIDER_ERROR',
      error: err instanceof Error ? err.message : 'Unable to load trending tracks from Audius.',
      items: [],
      hasMore: false,
      page,
    });
  }
});

catalogueRouter.get('/catalogue/jamendo/popular', async (req, res) => {
  if (!jamendoProvider.isConfigured()) {
    res.status(503).json({
      code: 'PROVIDER_NOT_CONFIGURED',
      error: 'JAMENDO_CLIENT_ID is not configured on the server.',
      items: [],
      hasMore: false,
    });
    return;
  }

  const limitRaw = Number(req.query.limit ?? 12);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 30) : 12;
  const pageRaw = Number(req.query.page ?? 1);
  const page = Number.isFinite(pageRaw) ? Math.max(Math.trunc(pageRaw), 1) : 1;
  const orderRaw = typeof req.query.order === 'string' ? req.query.order : 'popularity_week';
  const order: 'popularity_week' | 'popularity_month' | 'popularity_total' =
    orderRaw === 'popularity_month' || orderRaw === 'popularity_total' ? orderRaw : 'popularity_week';
  const tag = typeof req.query.tag === 'string' ? req.query.tag.trim().slice(0, 40) : '';

  try {
    const result = await jamendoProvider.getPopularTracks({ limit, page, order, tag });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      code: 'PROVIDER_ERROR',
      error: err instanceof Error ? err.message : 'Unable to load Jamendo tracks.',
      items: [],
      hasMore: false,
      page,
    });
  }
});

catalogueRouter.get('/catalogue/youtube/popular', async (req, res) => {
  if (!youtubeProvider.isConfigured()) {
    res.status(503).json({
      code: 'PROVIDER_NOT_CONFIGURED',
      error: 'YOUTUBE_API_KEY is not configured on the server.',
      items: [],
      hasMore: false,
    });
    return;
  }

  const limitRaw = Number(req.query.limit ?? 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 25) : 10;

  try {
    const result = await youtubeProvider.getPopularMusic(limit);
    res.json(result);
  } catch (err) {
    res.status(502).json({
      code: 'PROVIDER_ERROR',
      error: err instanceof Error ? err.message : 'Unable to load YouTube music videos.',
      items: [],
      hasMore: false,
    });
  }
});

catalogueRouter.get('/catalogue/radio', async (req, res) => {
  const tag = typeof req.query.tag === 'string' ? req.query.tag.trim().slice(0, 40) : '';
  const limitRaw = Number(req.query.limit ?? 18);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 40) : 18;
  const pageRaw = Number(req.query.page ?? 1);
  const page = Number.isFinite(pageRaw) ? Math.max(Math.trunc(pageRaw), 1) : 1;

  try {
    const result = await radioProvider.getPopularStations({ tag, limit, page });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      code: 'PROVIDER_ERROR',
      error: err instanceof Error ? err.message : 'Unable to load live radio stations.',
      items: [],
      hasMore: false,
      page,
    });
  }
});

catalogueRouter.get('/catalogue/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const typeRaw = typeof req.query.type === 'string' ? req.query.type : 'tracks';
  const type: 'tracks' | 'artists' | 'albums' =
    typeRaw === 'artists' || typeRaw === 'albums' ? typeRaw : 'tracks';
  const providerParam = typeof req.query.provider === 'string' ? req.query.provider : 'all';
  const limitRaw = Number(req.query.limit ?? 24);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 40) : 24;
  const pageRaw = Number(req.query.page ?? 1);
  const page = Number.isFinite(pageRaw) ? Math.max(Math.trunc(pageRaw), 1) : 1;
  const reason = typeof req.query.reason === 'string' ? req.query.reason.trim().slice(0, 40) : 'http_catalogue_search';
  const allowYoutubeFallback = req.query.ytFallback !== '0';

  if (!q) {
    res.status(400).json({ error: 'Query parameter "q" is required.' });
    return;
  }

  if (q.length > 160) {
    res.status(400).json({ error: 'Query must be 160 characters or fewer.' });
    return;
  }

  try {
    const result = await searchMusic<Track | Artist | Album>({
      query: q,
      type,
      provider: providerParam,
      limit,
      page,
      reason,
      allowYoutubeFallback,
    });
    res.json(result);
  } catch (err) {
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
        ? err.statusCode
        : 502;
    const code =
      err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
        ? err.code
        : 'PROVIDER_ERROR';
    const message = err instanceof Error ? err.message : 'Music provider search failed.';
    res.status(statusCode).json({
      code,
      error: message,
      items: [],
      hasMore: false,
      page,
    });
  }
});

catalogueRouter.get('/catalogue/playlist/:providerId/:playlistId', async (req, res) => {
  const { providerId, playlistId } = req.params;
  if (!/^[a-zA-Z0-9._-]+$/.test(playlistId)) {
    res.status(400).json({ error: 'Invalid playlist identifier.', items: [] });
    return;
  }

  try {
    if (providerId === 'audius') {
      const items = await audiusProvider.getPlaylistTracks(playlistId, 40);
      res.json({ items, providerId, playlistId, total: items.length });
      return;
    }
    if (providerId === 'jamendo') {
      const items = await jamendoProvider.getAlbumTracks(playlistId, 40);
      res.json({ items, providerId, playlistId, total: items.length });
      return;
    }
    if (providerId === 'archive') {
      const items = await archiveProvider.getAlbumTracks(playlistId, 30);
      res.json({ items, providerId, playlistId, total: items.length });
      return;
    }
    res.status(404).json({ error: 'Playlist expansion is not supported for this provider.', items: [] });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to load playlist tracks.',
      items: [],
    });
  }
});

catalogueRouter.get('/catalogue/track/:providerId/:trackId', async (req, res) => {
  const { providerId, trackId } = req.params;
  const adapter = providerRegistry.getById(providerId);
  if (!adapter || !adapter.isConfigured()) {
    res.status(404).json({ error: 'Music provider not found or not configured.' });
    return;
  }
  try {
    const track = await adapter.getTrack(trackId);
    if (!track) {
      res.status(404).json({ error: 'Track not found.' });
      return;
    }
    res.json(track);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch track.' });
  }
});
