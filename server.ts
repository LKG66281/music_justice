import {
  getSafeEnvDiagnostics,
  isGeminiApiKeyConfigured,
  isYouTubeApiKeyConfigured,
  loadServerEnvFiles,
} from './server/env.ts';
loadServerEnvFiles();

import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import { fileURLToPath } from 'url';
import {
  fetchAlbumTracksLive,
  fetchArtistPageData,
  fetchDiscoverFeed,
  fetchDiscoverTopArtistsRanking,
  fetchHomeMusicHub,
  fetchLiveCatalogFeed,
  fetchLiveDiscoverGenres,
  fetchRecommendationCandidates,
  resolveFullAudioCandidates,
  searchFullMusicEcosystem,
  searchSoundCloudTracksPaged,
  searchYouTubeTracksPaged,
} from './server/kova/music-backend.ts';
import {
  cleanTrackTitleForSearch,
  extractPrimaryArtist,
  parseLrc,
  parsePlainLyrics,
} from './server/kova/lyrics-engine.ts';
import { sanitizeAddonUrl } from './server/kova/sources-config.ts';
import type { AudioSourceId } from './server/kova/types.ts';
import {
  detectMediaTools,
  downloadAudioWithYtDlp,
  inferAudioMimeFromPath,
  sanitizeMediaQuery,
  sanitizeYouTubeVideoId,
} from './server/kova/ytdlp-engine.ts';
import {
  kovaAlbumToJusticeAlbum,
  kovaArtistToJusticeArtist,
  kovaTrackToJusticeTrack,
  paginateSlice,
  proxyAudioUrl,
  radioStationToJusticeTrack,
  type JusticeTrack,
  type RadioBrowserStationRaw,
} from './server/trackAdapter.ts';
import { LocalSocialStore } from './server/socialStore.ts';
import { runMusicAssistant, runPickTrackWithAI } from './server/geminiAssistant.ts';
import {
  compareSemver,
  isVersionBelowMinimum,
  isVersionGateExemptPath,
  normalizeSemver,
  sanitizeUpdateUrl,
  type ClientConfigUpdateUrls,
} from './shared/versionGate.ts';
import {
  dedupeTracksBySongIdentity,
} from './shared/songDedupe.ts';
import {
  clearSupabaseCatalogDatabase,
  getSupabaseCatalogAnalytics,
  getYouTubeQuotaStatus,
  isSupabaseCatalogConfigured,
  runSupabaseCatalogDedupe,
} from './server/supabaseCatalog.ts';
import {
  fetchYouTubePopularWithWaterfall,
  searchYouTubeWithStrictWaterfall,
} from './server/youtubeWaterfall.ts';
import {
  buildYouTubeLiveStatusSummary,
  getYtDlpControlSnapshot,
  isOnDeviceYtDlpAllowed,
  isServerYtDlpAllowedByAdmin,
  updateAdminRuntimeSettings,
} from './server/adminControlStore.ts';
import { verifyAdminRequest, verifyOptionalFirebaseUser } from './server/adminAuth.ts';
import { runThirdPartyHealthCheck } from './server/providerHealth.ts';
import { scoreSongSearchRelevance } from './server/kova/search-engine.ts';
import {
  createManualCatalogPlaylist,
  deleteCatalogPlaylist,
  getCatalogPlaylistDetail,
  importOrSyncYouTubePlaylist,
  listCatalogPlaylists,
  removeCatalogPlaylistTrack,
  reorderCatalogPlaylistItems,
  resolveCatalogPlaylistFuzzy,
  updateCatalogPlaylist,
} from './server/youtubePlaylists.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ALLOWED_SOURCE_IDS = new Set<AudioSourceId>([
  'jiosaavn',
  'saavn_mirror',
  'audius',
  'archive_org',
  'soundcloud',
  'invidious',
  'piped',
  'jamendo',
  'youtube_music',
]);

const socialStore = new LocalSocialStore();
const trackLookupCache = new Map<string, JusticeTrack>();

function rememberAdapterTracks(tracks: JusticeTrack[]): void {
  for (const t of tracks) {
    if (!t?.id) continue;
    trackLookupCache.set(t.id, t);
    trackLookupCache.set(`${t.providerId}:${t.providerTrackId}`, t);
  }
  if (trackLookupCache.size > 1200) {
    const firstKeys = Array.from(trackLookupCache.keys()).slice(0, 300);
    for (const k of firstKeys) trackLookupCache.delete(k);
  }
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h.startsWith('fc') ||
    h.startsWith('fd')
  );
}

const ALLOWED_EXACT_MEDIA_HOSTS = new Set([
  'p.scdn.co',
  'audio-ssl.itunes.apple.com',
  'video-ssl.itunes.apple.com',
  'discoveryprovider.audius.co',
  'api.audius.co',
]);

function isAllowedMediaHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (isPrivateOrLocalHost(h)) return false;
  if (ALLOWED_EXACT_MEDIA_HOSTS.has(h)) return true;
  if (h.endsWith('.dzcdn.net')) return true;
  if (h === 'saavncdn.com' || h.endsWith('.saavncdn.com') || h.endsWith('.saavncdn.net')) return true;
  if (h === 'jiosaavn.com' || h.endsWith('.jiosaavn.com') || h === 'saavn.com' || h.endsWith('.saavn.com')) return true;
  if (h === 'jamendo.com' || h.endsWith('.jamendo.com')) return true;
  if (h.endsWith('.cloudfront.net') || h.endsWith('.akamaized.net')) return true;
  if (
    h.endsWith('.audius.co') ||
    h.endsWith('.audius.org') ||
    h.includes('creatornode') ||
    h.endsWith('.r2.cloudflarestorage.com') ||
    h.endsWith('.cloudflarestorage.com')
  ) {
    return true;
  }
  if (h === 'archive.org' || h.endsWith('.archive.org')) return true;
  if (h === 'cf-preview-media.sndcdn.com') return false;
  if (h.endsWith('.sndcdn.com') || h.endsWith('.soundcloud.cloud')) return true;
  if (h.endsWith('.googlevideo.com')) return true;
  if (h.includes('piped') || h.includes('invidious')) return true;
  return false;
}

const lyricsCache = new Map<string, { expiresAt: number; payload: unknown }>();
const radioCache = new Map<string, { expiresAt: number; items: JusticeTrack[] }>();

async function fetchLiveRadioStations(tag: string, limit: number): Promise<JusticeTrack[]> {
  const key = `${tag.toLowerCase()}|${limit}`;
  const cached = radioCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.items;

  const hosts = [
    'https://de1.api.radio-browser.info',
    'https://nl1.api.radio-browser.info',
    'https://at1.api.radio-browser.info',
  ];
  const pathSuffix =
    tag && tag !== 'all'
      ? `/json/stations/bytag/${encodeURIComponent(tag)}?order=votes&reverse=true&hidebroken=true&limit=${limit}`
      : `/json/stations/topvote/${limit}?hidebroken=true`;

  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${host}${pathSuffix}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'JUSTICE-x-KOVA/1.0' },
      });
      if (!res.ok) continue;
      const raw = (await res.json()) as RadioBrowserStationRaw[];
      const mapped = (Array.isArray(raw) ? raw : [])
        .map(radioStationToJusticeTrack)
        .filter((t): t is JusticeTrack => Boolean(t));
      if (mapped.length > 0) {
        radioCache.set(key, { expiresAt: Date.now() + 5 * 60_000, items: mapped });
        rememberAdapterTracks(mapped);
        return mapped;
      }
    } catch {
      // try next mirror
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const allowedOrigins = new Set<string>([
    'https://localhost',
    'capacitor://localhost',
    'http://localhost',
    'http://localhost:3000',
  ]);
  if (process.env.APP_URL) {
    try {
      allowedOrigins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  if (process.env.ALLOWED_ORIGINS) {
    for (const rawOrigin of process.env.ALLOWED_ORIGINS.split(',')) {
      const trimmed = rawOrigin.trim();
      if (!trimmed) continue;
      try {
        allowedOrigins.add(new URL(trimmed).origin);
      } catch {
        // ignore invalid origin entry
      }
    }
  }

  app.use((req: Request, res: Response, next) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,Range,X-App-Version,X-Platform'
      );
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Accept-Ranges,Content-Length');
    }
    if (req.method === 'OPTIONS' && req.path.startsWith('/api/')) {
      res.status(204).end();
      return;
    }
    next();
  });

  const getServerVersionGate = (req?: Request) => {
    const minSupportedVersion = normalizeSemver(process.env.MIN_SUPPORTED_VERSION) || '1.0.0';
    const rawLatest = normalizeSemver(process.env.LATEST_APP_VERSION) || minSupportedVersion;
    const latestVersion =
      compareSemver(rawLatest, minSupportedVersion) >= 0 ? rawLatest : minSupportedVersion;

    const updateUrls: ClientConfigUpdateUrls = {
      androidApk: sanitizeUpdateUrl(process.env.ANDROID_APK_URL),
      androidStore: sanitizeUpdateUrl(process.env.ANDROID_STORE_URL),
      iosStore: sanitizeUpdateUrl(process.env.IOS_STORE_URL),
      desktop: sanitizeUpdateUrl(
        process.env.DESKTOP_UPDATE_URL ||
          process.env.WINDOWS_APP_URL ||
          process.env.MACOS_APP_URL ||
          process.env.LINUX_APP_URL
      ),
    };

    const rawClientVersion = req ? String(req.headers['x-app-version'] || '').trim() : '';
    const currentVersion = normalizeSemver(rawClientVersion);
    const platform = req ? String(req.headers['x-platform'] || '').trim() || null : null;
    const forceBlocking = process.env.FORCE_UPDATE_BLOCKING === '1';
    const belowMinimum = Boolean(currentVersion) && isVersionBelowMinimum(currentVersion, minSupportedVersion);
    const blocking = forceBlocking || belowMinimum;

    return {
      minSupportedVersion,
      latestVersion,
      currentVersion,
      platform,
      blocking,
      updateUrls,
    };
  };

  // Enforce mandatory HTTP 426 Upgrade Required on outdated client versions (except exempt config & health endpoints)
  app.use((req: Request, res: Response, next) => {
    if (req.method === 'OPTIONS' || !req.path.startsWith('/api/') || isVersionGateExemptPath(req.path)) {
      next();
      return;
    }
    const gate = getServerVersionGate(req);
    if (gate.blocking) {
      res.status(426).json({
        ok: false,
        code: 'UPGRADE_REQUIRED',
        blocking: true,
        minSupportedVersion: gate.minSupportedVersion,
        latestVersion: gate.latestVersion,
        currentVersion: gate.currentVersion,
        platform: gate.platform,
        updateUrls: gate.updateUrls,
        message: `App version ${gate.currentVersion || 'unknown'} is no longer supported. Update to ${gate.minSupportedVersion} or newer to continue.`,
      });
      return;
    }
    next();
  });

  const firebaseConfigPath = [
    path.resolve(__dirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ].find((p) => fs.existsSync(p));
  const firebaseConfigured = Boolean(firebaseConfigPath) || Boolean(process.env.VITE_FIREBASE_API_KEY?.trim());
  const geminiConfigured = isGeminiApiKeyConfigured();

  const runYouTubeScraperFallback = async (query: string, page: number, limit: number) => {
    const scraped = await searchYouTubeTracksPaged(query, page, limit);
    return {
      tracks: scraped.tracks.map(kovaTrackToJusticeTrack),
      total: scraped.total,
      page: scraped.page,
      hasMore: scraped.hasMore,
    };
  };

  // ===== HEALTH & PROVIDER STATUS =====
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      integrations: {
        geminiConfigured,
        musicProvidersConfigured: 6,
        firebaseConfigured,
        supabaseConfigured: isSupabaseCatalogConfigured(),
        youtubeApiConfigured: isYouTubeApiKeyConfigured(),
      },
    });
  });

  app.get('/api/catalogue/quota', async (_req: Request, res: Response) => {
    const quota = await getYouTubeQuotaStatus();
    res.json({
      ok: true,
      supabaseConfigured: isSupabaseCatalogConfigured(),
      youtubeApiConfigured: isYouTubeApiKeyConfigured(),
      quota,
    });
  });

  app.get('/api/client-config', async (req: Request, res: Response) => {
    const serverYtDlpEnabled = isServerYtDlpAllowedByAdmin();
    const allowOnDeviceExtractor = isOnDeviceYtDlpAllowed();
    const tools = serverYtDlpEnabled
      ? await detectMediaTools().catch(() => ({
          ytdlpPath: null,
          aria2cPath: null,
          downloader: 'none' as const,
          cookiesPath: null,
        }))
      : {
          ytdlpPath: null,
          aria2cPath: null,
          downloader: 'none' as const,
          cookiesPath: null,
        };
    const gate = getServerVersionGate(req);
    res.json({
      ok: true,
      serverYtDlpEnabled,
      ytdlpAvailable: serverYtDlpEnabled && Boolean(tools.ytdlpPath),
      allowOnDeviceExtractor,
      latestYtDlpChannel: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest',
      minSupportedAndroidExtractor: '0.18.1',
      minSupportedVersion: gate.minSupportedVersion,
      latestVersion: gate.latestVersion,
      blocking: gate.blocking,
      updateUrls: gate.updateUrls,
      downloads: {
        android: gate.updateUrls.androidApk || gate.updateUrls.androidStore,
        windows: sanitizeUpdateUrl(process.env.WINDOWS_APP_URL) || gate.updateUrls.desktop,
        macos: sanitizeUpdateUrl(process.env.MACOS_APP_URL) || gate.updateUrls.desktop,
        ios: gate.updateUrls.iosStore || sanitizeUpdateUrl(process.env.IOS_APP_URL),
        linux: sanitizeUpdateUrl(process.env.LINUX_APP_URL) || gate.updateUrls.desktop,
      },
    });
  });

  app.get('/api/providers/status', (_req: Request, res: Response) => {
    const fullCaps = {
      supportsSearchTracks: true,
      supportsSearchArtists: true,
      supportsSearchAlbums: true,
      supportsFullPlayback: true,
      supportsPreviewPlayback: true,
      supportsOfflineDownloads: false,
      supportsSynchronizedRooms: true,
      requiresUserAuth: false,
      attributionRequired: false,
    };
    const providers = [
      {
        id: 'jiosaavn',
        name: 'JioSaavn Direct (KOVA)',
        configured: true,
        availability: 'connected',
        capabilities: fullCaps,
        message: 'Full-length high-bitrate streams resolved via KOVA engine.',
      },
      {
        id: 'audius',
        name: 'Audius Open Catalog',
        configured: true,
        availability: 'connected',
        capabilities: fullCaps,
        message: 'Decentralized full-track streaming via KOVA.',
      },
      {
        id: 'archive',
        name: 'Archive.org Audio',
        configured: true,
        availability: 'connected',
        capabilities: { ...fullCaps, supportsOfflineDownloads: true },
        message: 'Public domain & live recordings via KOVA.',
      },
      {
        id: 'youtube',
        name: 'YouTube Music Fallback',
        configured: true,
        availability: 'connected',
        capabilities: {
          ...fullCaps,
          supportsFullPlayback: false,
          supportsPreviewPlayback: false,
        },
        message: 'Embedded video playback fallback resolved via KOVA.',
      },
      {
        id: 'radio',
        name: 'Live Radio Directory',
        configured: true,
        availability: 'connected',
        capabilities: {
          supportsSearchTracks: true,
          supportsSearchArtists: false,
          supportsSearchAlbums: false,
          supportsFullPlayback: true,
          supportsPreviewPlayback: false,
          supportsOfflineDownloads: false,
          supportsSynchronizedRooms: true,
          requiresUserAuth: false,
          attributionRequired: false,
        },
        message: '24/7 live internet radio stations.',
      },
    ];
    res.json({
      activeCount: providers.length,
      configured: true,
      providers,
      message: 'KOVA multi-source fetching engine active (JioSaavn, Audius, Archive.org, Deezer/iTunes, YouTube, Live Radio).',
    });
  });

  // ===== REPO 1 (KOVA) NATIVE ENDPOINTS =====
  app.get('/api/full-audio', async (req: Request, res: Response) => {
    const title = String(req.query.title || '').trim().slice(0, 180);
    const artist = String(req.query.artist || '').trim().slice(0, 140);
    const durRaw = Number(req.query.duration || '0');
    const expectedDurationSec = Number.isFinite(durRaw) && durRaw > 20 ? durRaw : undefined;
    const orderRaw = String(req.query.order || '').trim();
    const sourceOrder = orderRaw
      ? orderRaw.split(',').map((s) => s.trim() as AudioSourceId).filter((s) => ALLOWED_SOURCE_IDS.has(s))
      : undefined;
    const preferredRaw = String(req.query.preferredSource || '').trim() as AudioSourceId;
    const preferredSource = ALLOWED_SOURCE_IDS.has(preferredRaw) ? preferredRaw : undefined;
    const addonsRaw = String(req.query.addons || '').trim();
    const addonUrls = addonsRaw
      ? addonsRaw.split(',').map((u) => sanitizeAddonUrl(u)).filter((u): u is string => Boolean(u)).slice(0, 4)
      : undefined;
    const broad = req.query.broad === '1';
    const quality = String(req.query.quality || '').trim().toLowerCase();

    if (!title) {
      res.status(400).json({ ok: false, error: 'Track title is required.' });
      return;
    }

    try {
      const result = await resolveFullAudioCandidates(title, artist, expectedDurationSec, {
        sourceOrder,
        addonUrls,
        broad,
        preferredSource,
        strictSource: req.query.strictSource === '1',
        bypassCache: req.query.bypassCache === '1',
        probeAllSources: req.query.probeAll === '1',
        quality,
      });
      const rawCandidates = Array.isArray(result.directAudioCandidates) ? [...result.directAudioCandidates] : [];
      const isHlsUrl = (u?: string | null) => Boolean(u && /\.m3u8(\?|$)/i.test(u));
      const candidates = rawCandidates.sort((a, b) => {
        const aHls = Boolean(a.isHls || isHlsUrl(a.url)) ? 1 : 0;
        const bHls = Boolean(b.isHls || isHlsUrl(b.url)) ? 1 : 0;
        return aHls - bHls;
      });
      const primaryDirect = candidates[0]?.url || result.directAudioUrl;
      const primaryIsHls = Boolean(candidates[0]?.isHls || isHlsUrl(primaryDirect));
      res.json({
        ok: true,
        directAudioUrl: primaryDirect,
        directAudioIsHls: primaryIsHls,
        proxiedAudioUrl: primaryDirect ? proxyAudioUrl(primaryDirect) : null,
        directAudioCandidates: candidates.map((c) => ({ ...c, proxiedUrl: proxyAudioUrl(c.url) })),
        sourceId: candidates[0]?.sourceId || result.sourceId,
        sourceLabel: candidates[0]?.sourceLabel || result.sourceLabel,
        videoIds: result.videoIds,
        primaryVideoId: result.videoIds[0] || null,
        durationSec: result.durationSec,
        verifiedFull: Boolean(primaryDirect || result.videoIds.length > 0),
        diagnostics: result.diagnostics || [],
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to resolve audio stream.',
        directAudioUrl: null,
        proxiedAudioUrl: null,
        directAudioCandidates: [],
        videoIds: [],
        primaryVideoId: null,
        verifiedFull: false,
      });
    }
  });

  app.options('/api/ytdlp-audio', (_req: Request, res: Response) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
    });
    res.status(204).end();
  });

  app.get('/api/ytdlp-audio', async (req: Request, res: Response) => {
    const mode = String(req.query.mode || 'stream').trim().toLowerCase();
    const serverYtDlpEnabled = isServerYtDlpAllowedByAdmin();
    const disabledReason =
      process.env.ENABLE_SERVER_YTDLP !== '1' ? 'ytdlp_disabled_on_web' : 'ytdlp_disabled_by_admin';
    if (mode === 'info') {
      if (!serverYtDlpEnabled) {
        res.json({
          ok: true,
          serverYtDlpEnabled: false,
          ytdlpAvailable: false,
          aria2cAvailable: false,
          downloader: 'none',
          cookiesConfigured: false,
          reason: disabledReason,
        });
        return;
      }
      const tools = await detectMediaTools();
      res.json({
        ok: true,
        serverYtDlpEnabled: true,
        ytdlpAvailable: Boolean(tools.ytdlpPath),
        aria2cAvailable: Boolean(tools.aria2cPath),
        downloader: tools.downloader,
        cookiesConfigured: Boolean(tools.cookiesPath),
      });
      return;
    }

    if (!serverYtDlpEnabled) {
      res.status(503).json({
        ok: false,
        downloader: 'none',
        reason: disabledReason,
        error:
          disabledReason === 'ytdlp_disabled_by_admin'
            ? 'Server-side yt-dlp is currently turned OFF by the administrator.'
            : 'Server-side yt-dlp is disabled on web. Use Android APK bridge or official player fallback.',
      });
      return;
    }

    const videoId = sanitizeYouTubeVideoId(String(req.query.videoId || ''));
    const title = sanitizeMediaQuery(String(req.query.title || ''));
    const artist = sanitizeMediaQuery(String(req.query.artist || ''));
    const rawDuration = Number(req.query.duration || 0);
    const expectedDurationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
    const quality = String(req.query.quality || 'original').trim().toLowerCase();

    if (!videoId && !title) {
      res.status(400).json({ ok: false, reason: 'invalid_input', error: 'Provide videoId or title.' });
      return;
    }

    const result = await downloadAudioWithYtDlp({
      videoId,
      title,
      artist,
      expectedDurationSec,
      quality,
    });
    if (!result.ok || !result.filePath) {
      const status = result.reason === 'ytdlp_unavailable' || result.reason === 'bot_blocked' ? 503 : 404;
      res.status(status).json({
        ok: false,
        downloader: result.downloader,
        reason: result.reason || 'no_stream',
        error: result.error || 'Unable to extract audio via yt-dlp.',
      });
      return;
    }

    const filePath = result.filePath;
    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const mimeType = result.mimeType || inferAudioMimeFromPath(filePath);
    const rangeHeader = req.headers.range;

    res.set({
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Kova-Downloader',
      'X-Kova-Downloader': result.downloader,
    });

    if (rangeHeader) {
      const match = /bytes=(\d*)-(\d*)/.exec(String(rangeHeader));
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < totalSize) {
          res.status(206);
          res.set({
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Content-Length': String(end - start + 1),
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.status(200);
    res.set('Content-Length', String(totalSize));
    fs.createReadStream(filePath).pipe(res);
  });

  app.options('/api/audio-proxy', (_req: Request, res: Response) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
    });
    res.status(204).end();
  });

  const handleAudioProxy = async (req: Request, res: Response, method: 'GET' | 'HEAD') => {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl || rawUrl.length > 2000) {
      res.status(400).json({ error: 'Missing media url.' });
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Invalid media url.' });
      return;
    }
    if (parsed.protocol !== 'https:' || !isAllowedMediaHost(parsed.hostname)) {
      res.status(403).json({ error: 'Unsupported media host.' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 KOVA-Audio-Engine/2.2',
        Accept: '*/*',
      };
      if (req.headers.range) headers.Range = String(req.headers.range);
      if (req.headers['if-range']) headers['If-Range'] = String(req.headers['if-range']);

      const upstream = await fetch(parsed.toString(), {
        method,
        signal: controller.signal,
        headers,
        redirect: 'follow',
      });
      clearTimeout(timer);

      if (!upstream.ok && upstream.status !== 206) {
        res.status(502).json({ error: 'Upstream stream unavailable.' });
        return;
      }
      try {
        const finalUrl = new URL(upstream.url || parsed.toString());
        if (finalUrl.protocol !== 'https:' || isPrivateOrLocalHost(finalUrl.hostname)) {
          res.status(403).json({ error: 'Disallowed redirect host.' });
          return;
        }
      } catch {
        // ignore
      }

      const upstreamContentType = upstream.headers.get('content-type') || 'audio/mp4';
      const isHlsPlaylist =
        /mpegurl|m3u8/i.test(upstreamContentType) || /\.m3u8(\?|$)/i.test(parsed.pathname + parsed.search);

      if (method === 'GET' && isHlsPlaylist && upstream.body) {
        const playlistText = await upstream.text();
        if (playlistText.length <= 2_000_000 && /^\s*#EXTM3U/i.test(playlistText)) {
          const rewriteTarget = (rawRef: string): string => {
            try {
              const abs = new URL(rawRef, upstream.url || parsed.toString());
              if (abs.protocol === 'https:' && isAllowedMediaHost(abs.hostname)) {
                return `/api/audio-proxy?url=${encodeURIComponent(abs.toString())}`;
              }
            } catch {
              // ignore invalid ref
            }
            return rawRef;
          };

          const rewritten = playlistText
            .split(/\r?\n/)
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed) return line;
              if (trimmed.startsWith('#')) {
                return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => `URI="${rewriteTarget(uri)}"`);
              }
              return rewriteTarget(trimmed);
            })
            .join('\n');

          res.status(200);
          res.set({
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Length, Content-Type',
          });
          res.send(rewritten);
          return;
        }
        // Not a valid M3U8 text playlist; return raw text
        res.status(200);
        res.set({
          'Content-Type': upstreamContentType,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.send(playlistText);
        return;
      }

      res.status(upstream.status === 206 ? 206 : 200);
      res.set('Content-Type', upstreamContentType);
      res.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
      res.set('Cache-Control', isHlsPlaylist ? 'no-store' : 'public, max-age=3600');
      res.set('Access-Control-Allow-Origin', '*');
      res.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag');
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.set('Content-Range', contentRange);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.set('Content-Length', contentLength);
      const etag = upstream.headers.get('etag');
      if (etag) res.set('ETag', etag);

      if (method === 'HEAD' || !upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
      req.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch {
      clearTimeout(timer);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to proxy media stream.' });
      }
    }
  };

  app.get('/api/audio-proxy', (req: Request, res: Response) => {
    void handleAudioProxy(req, res, 'GET');
  });
  app.head('/api/audio-proxy', (req: Request, res: Response) => {
    void handleAudioProxy(req, res, 'HEAD');
  });

  app.get('/api/lyrics', async (req: Request, res: Response) => {
    const rawTitle = String(req.query.title || '').trim().slice(0, 160);
    const rawArtist = String(req.query.artist || '').trim().slice(0, 140);
    const durationSec = Math.max(30, Math.min(3600, Number(req.query.duration || 210)));
    if (!rawTitle) {
      res.status(400).json({ error: 'Track title is required.' });
      return;
    }
    const cleanTitle = cleanTrackTitleForSearch(rawTitle) || rawTitle;
    const primaryArtist = extractPrimaryArtist(rawArtist);
    const key = `${primaryArtist.toLowerCase()}::${cleanTitle.toLowerCase()}`;
    const cached = lyricsCache.get(key);
    if (req.query.refresh !== '1' && cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const fetchJsonSafe = async <T,>(url: string, timeoutMs = 4200): Promise<T | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const r = await fetch(url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'JUSTICE-x-KOVA/1.0', Accept: 'application/json' },
        });
        if (!r.ok) return null;
        return (await r.json()) as T;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    type LrcRec = {
      trackName?: string;
      artistName?: string;
      duration?: number;
      syncedLyrics?: string | null;
      plainLyrics?: string | null;
    };

    const searchQuery = [cleanTitle, primaryArtist].filter(Boolean).join(' ');
    const [exactHit, searchHits, ovhHit] = await Promise.all([
      primaryArtist
        ? fetchJsonSafe<LrcRec>(
            `https://lrclib.net/api/get?${new URLSearchParams({ track_name: cleanTitle, artist_name: primaryArtist }).toString()}`,
            3200
          )
        : Promise.resolve(null),
      fetchJsonSafe<LrcRec[]>(`https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`, 3800),
      primaryArtist
        ? fetchJsonSafe<{ lyrics?: string }>(
            `https://api.lyrics.ovh/v1/${encodeURIComponent(primaryArtist)}/${encodeURIComponent(cleanTitle)}`,
            3200
          )
        : Promise.resolve(null),
    ]);

    const pool: LrcRec[] = [];
    if (exactHit) pool.push(exactHit);
    if (Array.isArray(searchHits)) pool.push(...searchHits);

    const best = pool.find((r) => r.syncedLyrics?.trim()) || pool.find((r) => r.plainLyrics?.trim());
    let payload: Record<string, unknown> = { found: false, source: 'unavailable', synced: false, lrcText: '', lines: [] };
    if (best?.syncedLyrics?.trim()) {
      payload = {
        found: true,
        source: 'lrclib',
        synced: true,
        lrcText: best.syncedLyrics,
        lines: parseLrc(best.syncedLyrics),
        matchedTrack: best.trackName || cleanTitle,
        matchedArtist: best.artistName || primaryArtist,
      };
    } else if (best?.plainLyrics?.trim()) {
      payload = {
        found: true,
        source: 'lrclib_plain',
        synced: false,
        lrcText: best.plainLyrics,
        lines: parsePlainLyrics(best.plainLyrics, best.duration || durationSec),
        matchedTrack: best.trackName || cleanTitle,
        matchedArtist: best.artistName || primaryArtist,
      };
    } else if (ovhHit?.lyrics?.trim()) {
      const cleaned = ovhHit.lyrics.replace(/^Paroles de la chanson.*?\n/i, '').trim();
      payload = {
        found: true,
        source: 'lyrics_ovh',
        synced: false,
        lrcText: cleaned,
        lines: parsePlainLyrics(cleaned, durationSec),
        matchedTrack: cleanTitle,
        matchedArtist: primaryArtist,
      };
    }

    lyricsCache.set(key, { expiresAt: Date.now() + (payload.found ? 20 * 60_000 : 60_000), payload });
    res.json(payload);
  });

  app.get('/api/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 160);
    const limit = Math.max(4, Math.min(40, Number(req.query.limit || 24)));
    if (!q) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }
    try {
      const [eco, ytRes] = await Promise.all([
        searchFullMusicEcosystem(q, limit, 'all'),
        searchYouTubeWithStrictWaterfall({
          query: q,
          page: 1,
          limit: Math.min(18, limit),
          scraperFallback: runYouTubeScraperFallback,
        }),
      ]);
      const combined = [
        ...(eco.tracks || []).map(kovaTrackToJusticeTrack),
        ...ytRes.tracks,
      ];
      const ranked = dedupeTracksBySongIdentity(
        combined
          .map((track, idx) => ({
            track,
            idx,
            score: scoreSongSearchRelevance(
              {
                title: track.title,
                artist: track.artist,
                album: track.album,
                durationSec: track.durationSec,
              },
              q,
              'all',
            ),
          }))
          .sort((a, b) => b.score - a.score || a.idx - b.idx)
          .map((x) => x.track),
      ).slice(0, limit);
      rememberAdapterTracks(ranked);
      res.json({
        ...eco,
        tracks: ranked,
        youtubeSource: ytRes.source,
        youtubeQuotaReason: ytRes.quotaReason || null,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Search failed.' });
    }
  });

  app.get('/api/catalog', async (req: Request, res: Response) => {
    try {
      const mode = String(req.query.mode || 'catalog');
      if (mode === 'home') {
        res.json(await fetchHomeMusicHub(req.query.refresh === '1'));
        return;
      }
      if (mode === 'genres') {
        res.json({ genres: await fetchLiveDiscoverGenres() });
        return;
      }
      if (mode === 'discover') {
        const genre = String(req.query.genre || 'all');
        const result = await fetchDiscoverFeed({
          genreId: genre === 'all' ? '0' : genre,
          genreLabel: String(req.query.genreLabel || genre || 'Global Top'),
          vibeQuery: String(req.query.vibe || req.query.q || ''),
          offset: Number(req.query.offset || 0),
          limit: Number(req.query.limit || 24),
        });
        res.json(result);
        return;
      }
      if (mode === 'top_artists') {
        res.json({ artists: await fetchDiscoverTopArtistsRanking(Number(req.query.limit || 10)) });
        return;
      }
      if (mode === 'artist') {
        const artistName = String(req.query.name || req.query.q || '').trim();
        res.json(await fetchArtistPageData({ name: artistName }));
        return;
      }
      if (mode === 'album') {
        const albumId = String(req.query.albumId || '');
        const title = String(req.query.title || '');
        const artist = String(req.query.artist || '');
        res.json({ tracks: await fetchAlbumTracksLive({ albumId, title, artist }) });
        return;
      }
      res.json(await fetchLiveCatalogFeed(String(req.query.category || 'all')));
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Catalog lookup failed.' });
    }
  });

  app.post('/api/recommendations', async (req: Request, res: Response) => {
    try {
      const topArtists = Array.isArray(req.body?.artists)
        ? req.body.artists.map(String)
        : Array.isArray(req.body?.topArtists)
        ? req.body.topArtists.map(String)
        : [];
      const topGenres = Array.isArray(req.body?.genres)
        ? req.body.genres.map(String)
        : Array.isArray(req.body?.topGenres)
        ? req.body.topGenres.map(String)
        : [];
      const result = await fetchRecommendationCandidates({
        topArtists,
        topGenres,
      });
      res.json({
        tracks: (result.candidates || []).map(kovaTrackToJusticeTrack),
        relatedArtistNames: result.relatedArtistNames || [],
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Recommendations failed.' });
    }
  });

  // ===== REPO 2 (JUSTICE) CATALOGUE ENDPOINTS POWERED BY REPO 1 (KOVA) =====
  app.get('/api/catalogue/search', async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().slice(0, 160);
    const type = String(req.query.type || 'tracks');
    const limit = Math.max(1, Math.min(48, Number(req.query.limit || 24)));
    const page = Math.max(1, Number(req.query.page || 1));
    const provider = String(req.query.provider || 'all').toLowerCase();

    if (!q) {
      res.json({ providerId: provider, items: [], total: 0, page, hasMore: false });
      return;
    }

    try {
      if (provider === 'radio' && type === 'tracks') {
        const stations = await fetchLiveRadioStations(q, Math.min(40, limit * page));
        const paged = paginateSlice(stations, page, limit);
        res.json({ providerId: 'radio', ...paged, sourceCounts: { radio: stations.length } });
        return;
      }

      if (provider === 'youtube' && type === 'tracks') {
        const ytRes = await searchYouTubeWithStrictWaterfall({
          query: q,
          page,
          limit,
          scraperFallback: runYouTubeScraperFallback,
          discoverPlaylists: page === 1,
        });
        rememberAdapterTracks(ytRes.tracks);
        res.json({
          providerId: 'youtube',
          items: ytRes.tracks,
          total: ytRes.total,
          page: ytRes.page,
          hasMore: ytRes.hasMore,
          sourceCounts: { youtube: ytRes.total },
          youtubeSource: ytRes.source,
          youtubeQuotaReason: ytRes.quotaReason || null,
          savedStats: ytRes.savedStats,
        });
        return;
      }

      if (provider === 'soundcloud' && type === 'tracks') {
        const scPaged = await searchSoundCloudTracksPaged(q, page, limit);
        const mapped = scPaged.tracks.map(kovaTrackToJusticeTrack);
        rememberAdapterTracks(mapped);
        res.json({
          providerId: 'soundcloud',
          items: mapped,
          total: scPaged.total,
          page: scPaged.page,
          hasMore: scPaged.hasMore,
          sourceCounts: { soundcloud: scPaged.total },
        });
        return;
      }

      const fetchLimit = Math.min(60, Math.max(limit * page + 12, 48));
      const [eco, ytRes] = await Promise.all([
        searchFullMusicEcosystem(q, fetchLimit, 'all', { provider }),
        provider === 'all' && type === 'tracks'
          ? searchYouTubeWithStrictWaterfall({
              query: q,
              page,
              limit: Math.min(24, limit),
              scraperFallback: runYouTubeScraperFallback,
              discoverPlaylists: page === 1,
            })
          : Promise.resolve(null),
      ]);

      if (type === 'artists') {
        const artists = (eco.artists || []).map(kovaArtistToJusticeArtist);
        const paged = paginateSlice(artists, page, limit);
        res.json({ providerId: 'kova', ...paged, sourceCounts: { kova: artists.length } });
        return;
      }

      if (type === 'albums') {
        const albums = (eco.albums || []).map(kovaAlbumToJusticeAlbum);
        const paged = paginateSlice(albums, page, limit);
        res.json({ providerId: 'kova', ...paged, sourceCounts: { kova: albums.length } });
        return;
      }

      const rawCombined = [
        ...(eco.tracks || []).map(kovaTrackToJusticeTrack),
        ...(ytRes ? ytRes.tracks : []),
      ];

      // Provider-neutral relevance sort + cross-ID deduplication (keeps richest metadata, merges tags)
      let mapped = dedupeTracksBySongIdentity(
        rawCombined
          .map((track, idx) => ({
            track,
            idx,
            score: scoreSongSearchRelevance(
              {
                title: track.title,
                artist: track.artist,
                album: track.album,
                durationSec: track.durationSec,
              },
              q,
              'all',
            ),
          }))
          .sort((a, b) => b.score - a.score || a.idx - b.idx)
          .map((x) => x.track),
      );
      rememberAdapterTracks(mapped);

      const allCounts: Record<string, number> = {};
      for (const t of mapped) {
        allCounts[t.providerId] = (allCounts[t.providerId] || 0) + 1;
      }

      if (provider !== 'all' && provider !== 'kova') {
        mapped = mapped.filter(
          (t) =>
            t.providerId === provider ||
            (provider === 'youtube' && Boolean(t.youtubeVideoId)),
        );
      }

      const sourceCounts: Record<string, number> =
        provider !== 'all' && provider !== 'kova'
          ? { [provider]: mapped.length }
          : allCounts;

      const paged = paginateSlice(mapped, page, limit);
      res.json({
        providerId: provider === 'all' ? 'all' : provider,
        ...paged,
        sourceCounts,
        ...(ytRes
          ? {
              youtubeSource: ytRes.source,
              youtubeQuotaReason: ytRes.quotaReason || null,
              savedStats: ytRes.savedStats,
            }
          : {}),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to search KOVA music catalog.',
        items: [],
      });
    }
  });

  app.get('/api/catalogue/trending', async (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(40, Number(req.query.limit || 16)));
    const page = Math.max(1, Number(req.query.page || 1));
    const genre = String(req.query.genre || 'all').trim();

    try {
      let rawTracks;
      if (!genre || genre.toLowerCase() === 'all') {
        const hub = await fetchHomeMusicHub(false);
        rawTracks = [...(hub.trending || []), ...(hub.latestReleases || [])];
      } else {
        const disc = await fetchDiscoverFeed({
          genreLabel: genre,
          vibeQuery: genre,
          limit: Math.max(limit * page, 24),
        });
        rawTracks = disc.tracks || [];
      }

      if (!rawTracks || rawTracks.length === 0) {
        const fallback = await searchFullMusicEcosystem(genre && genre !== 'all' ? genre : 'top hits', Math.max(limit * page, 24), 'all');
        rawTracks = fallback.tracks || [];
      }

      const seen = new Set<string>();
      const unique: JusticeTrack[] = [];
      for (const r of rawTracks) {
        const mapped = kovaTrackToJusticeTrack(r);
        if (seen.has(mapped.id)) continue;
        seen.add(mapped.id);
        unique.push(mapped);
      }
      rememberAdapterTracks(unique);
      const paged = paginateSlice(unique, page, limit);
      res.json({ providerId: 'kova', ...paged });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to fetch trending tracks.',
        items: [],
      });
    }
  });

  app.get('/api/catalogue/youtube/popular', async (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(24, Number(req.query.limit || 10)));
    try {
      const ytRes = await fetchYouTubePopularWithWaterfall({
        limit,
        scraperFallback: runYouTubeScraperFallback,
      });
      rememberAdapterTracks(ytRes.tracks);
      res.json({
        providerId: 'youtube',
        items: ytRes.tracks.slice(0, limit),
        total: ytRes.total,
        page: 1,
        hasMore: false,
        youtubeSource: ytRes.source,
        youtubeQuotaReason: ytRes.quotaReason || null,
        savedStats: ytRes.savedStats,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Popular tracks unavailable.', items: [] });
    }
  });

  app.get('/api/catalogue/jamendo/popular', async (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(24, Number(req.query.limit || 12)));
    const tag = String(req.query.tag || 'indie').trim();
    try {
      const eco = await searchFullMusicEcosystem(tag === 'all' ? 'indie chill' : tag, limit, 'all');
      const items = (eco.tracks || []).map(kovaTrackToJusticeTrack).slice(0, limit);
      rememberAdapterTracks(items);
      res.json({ providerId: 'kova', items, total: items.length, page: 1, hasMore: false });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Popular catalog unavailable.', items: [] });
    }
  });

  app.get('/api/catalogue/radio', async (req: Request, res: Response) => {
    const limit = Math.max(1, Math.min(32, Number(req.query.limit || 16)));
    const page = Math.max(1, Number(req.query.page || 1));
    const tag = String(req.query.tag || 'all').trim();
    try {
      const stations = await fetchLiveRadioStations(tag, Math.min(48, limit * page));
      const paged = paginateSlice(stations, page, limit);
      res.json({ providerId: 'radio', ...paged });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Live radio unavailable.', items: [] });
    }
  });

  app.get('/api/catalogue/track/:providerId/:trackId', (req: Request, res: Response) => {
    const providerId = String(req.params.providerId || '');
    const trackId = String(req.params.trackId || '');
    const hit = trackLookupCache.get(`${providerId}:${trackId}`) || trackLookupCache.get(trackId) || trackLookupCache.get(`${providerId}_${trackId}`);
    if (!hit) {
      res.status(404).json({ error: 'Track not found in session cache.' });
      return;
    }
    res.json(hit);
  });

  app.get('/api/catalogue/playlist/:providerId/:playlistId', async (req: Request, res: Response) => {
    const playlistId = String(req.params.playlistId || '').replace(/[-_]/g, ' ');
    try {
      const eco = await searchFullMusicEcosystem(playlistId || 'bollywood hits', 20, 'all');
      const items = (eco.tracks || []).map(kovaTrackToJusticeTrack);
      rememberAdapterTracks(items);
      res.json({ items });
    } catch {
      res.json({ items: [] });
    }
  });

  // ===== AI ASSISTANT ENDPOINTS (GEMINI HELIUM via Interactions API) =====
  app.post('/api/ai/assistant', async (req: Request, res: Response) => {
    const message = String(req.body?.message || '').trim().slice(0, 1200);
    if (!message) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }
    try {
      const result = await runMusicAssistant({
        message,
        history: Array.isArray(req.body?.history) ? req.body.history : [],
        playerContext: req.body?.playerContext || {},
        tasteSummary: typeof req.body?.tasteSummary === 'string' ? req.body.tasteSummary : undefined,
        tasteWeights: req.body?.tasteWeights,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI assistant error.';
      res.status(msg.includes('GEMINI_API_KEY') ? 503 : 502).json({
        error: msg,
        providerConnected: false,
      });
    }
  });

  app.post('/api/ai/pick-track', async (req: Request, res: Response) => {
    const candidates = Array.isArray(req.body?.candidates) ? req.body.candidates : [];
    if (candidates.length === 0) {
      res.json({ chosenIndex: 0, reason: 'No candidates provided.', needsClarification: false });
      return;
    }
    try {
      const result = await runPickTrackWithAI({
        userRequest: String(req.body?.userRequest || ''),
        query: String(req.body?.query || ''),
        tasteSummary: typeof req.body?.tasteSummary === 'string' ? req.body.tasteSummary : undefined,
        allowClarification: Boolean(req.body?.allowClarification),
        candidates,
      });
      res.json(result);
    } catch {
      res.json({ chosenIndex: 0, reason: 'Closest match.', needsClarification: false });
    }
  });

  // ===== REAL-TIME SOCIAL API (LOCAL STUDIO MODE) + SSE STREAM =====
  app.get('/api/social/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    const unsub = socialStore.subscribe((event, payload) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // closed
      }
    });
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        // closed
      }
    }, 25_000);
    req.on('close', () => {
      clearInterval(ping);
      unsub();
    });
  });

  app.post('/api/social/auth/signin', (req: Request, res: Response) => {
    try {
      const result = socialStore.signInOrCreateUser({
        uid: typeof req.body?.uid === 'string' ? req.body.uid : undefined,
        displayName: String(req.body?.displayName || 'Studio Listener'),
        username: typeof req.body?.username === 'string' ? req.body.username : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sign in.' });
    }
  });

  app.get('/api/social/users/:uid', (req: Request, res: Response) => {
    const data = socialStore.getUser(String(req.params.uid || ''));
    if (!data) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    res.json(data);
  });

  app.patch('/api/social/users/:uid', (req: Request, res: Response) => {
    try {
      const profile = socialStore.updateUserProfile(String(req.params.uid || ''), req.body || {});
      res.json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update profile.' });
    }
  });

  app.patch('/api/social/users/:uid/preferences', (req: Request, res: Response) => {
    try {
      const preferences = socialStore.updateUserPreferences(String(req.params.uid || ''), req.body || {});
      res.json({ preferences });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update preferences.' });
    }
  });

  app.get('/api/social/usernames/check', (req: Request, res: Response) => {
    const username = String(req.query.username || '');
    const currentUid = typeof req.query.uid === 'string' ? req.query.uid : undefined;
    res.json(socialStore.isUsernameAvailable(username, currentUid));
  });

  app.get('/api/social/directory', (req: Request, res: Response) => {
    const excludeUid = typeof req.query.excludeUid === 'string' ? req.query.excludeUid : undefined;
    res.json({ users: socialStore.getDirectoryUsers(excludeUid) });
  });

  app.get('/api/social/groups', (req: Request, res: Response) => {
    const uid = String(req.query.uid || '');
    res.json({ groups: uid ? socialStore.listGroupsForUser(uid) : [] });
  });

  app.post('/api/social/groups', (req: Request, res: Response) => {
    try {
      const result = socialStore.createGroup({
        ownerUid: String(req.body?.ownerUid || ''),
        name: String(req.body?.name || ''),
        description: String(req.body?.description || ''),
        usernames: Array.isArray(req.body?.usernames) ? req.body.usernames : [],
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create group.' });
    }
  });

  app.post('/api/social/groups/:groupId/members', (req: Request, res: Response) => {
    try {
      const result = socialStore.addMemberByUsername(String(req.params.groupId), String(req.body?.username || ''));
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add member.' });
    }
  });

  app.patch('/api/social/groups/:groupId/members/:targetUid', (req: Request, res: Response) => {
    try {
      const group = socialStore.updateMemberPermissions(
        String(req.params.groupId),
        String(req.body?.actorUid || ''),
        String(req.params.targetUid),
        req.body?.role === 'admin' ? 'admin' : 'member',
        req.body?.permissions || {}
      );
      res.json({ group });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update member.' });
    }
  });

  app.delete('/api/social/groups/:groupId/members/:targetUid', (req: Request, res: Response) => {
    try {
      socialStore.removeOrLeaveMember(
        String(req.params.groupId),
        String(req.query.actorUid || req.body?.actorUid || ''),
        String(req.params.targetUid)
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to remove member.' });
    }
  });

  app.delete('/api/social/groups/:groupId', (req: Request, res: Response) => {
    try {
      socialStore.deleteGroup(String(req.params.groupId), String(req.query.actorUid || req.body?.actorUid || ''));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete group.' });
    }
  });

  app.get('/api/social/groups/:groupId/messages', (req: Request, res: Response) => {
    res.json({ messages: socialStore.listGroupMessages(String(req.params.groupId)) });
  });

  app.post('/api/social/groups/:groupId/messages', (req: Request, res: Response) => {
    try {
      const message = socialStore.sendGroupMessage({
        groupId: String(req.params.groupId),
        senderUid: String(req.body?.senderUid || ''),
        text: String(req.body?.text || ''),
        sharedTrack: req.body?.sharedTrack,
      });
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send message.' });
    }
  });

  app.get('/api/social/groups/:groupId/invites/outgoing', (req: Request, res: Response) => {
    res.json({ uids: socialStore.listOutgoingPendingInviteUids(String(req.params.groupId)) });
  });

  app.get('/api/social/invites', (req: Request, res: Response) => {
    const uid = String(req.query.uid || '');
    res.json({ invites: uid ? socialStore.listInvitesForUser(uid) : [] });
  });

  app.post('/api/social/invites', (req: Request, res: Response) => {
    try {
      const invite = socialStore.sendInvite({
        groupId: String(req.body?.groupId || ''),
        fromUid: String(req.body?.fromUid || ''),
        toUid: String(req.body?.toUid || ''),
        role: req.body?.role === 'admin' ? 'admin' : 'member',
        permissions: req.body?.permissions || {},
      });
      res.json({ invite });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send invite.' });
    }
  });

  app.post('/api/social/invites/:inviteId/respond', (req: Request, res: Response) => {
    try {
      socialStore.respondToInvite(
        String(req.params.inviteId),
        String(req.body?.actorUid || ''),
        Boolean(req.body?.accept)
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to respond to invite.' });
    }
  });

  app.get('/api/social/groups/:groupId/rooms', (req: Request, res: Response) => {
    res.json({ rooms: socialStore.getGroupRooms(String(req.params.groupId), String(req.query.uid || '')) });
  });

  app.patch('/api/social/groups/:groupId/rooms/:roomId', (req: Request, res: Response) => {
    try {
      const slot = req.params.roomId === 'room_2' ? 2 : 1;
      const room = socialStore.renameGroupRoom(
        String(req.params.groupId),
        slot,
        String(req.body?.actorUid || ''),
        String(req.body?.name || '')
      );
      res.json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to rename room.' });
    }
  });

  app.post('/api/social/groups/:groupId/rooms/:roomId/join', (req: Request, res: Response) => {
    try {
      const roomId = req.params.roomId === 'room_2' ? 'room_2' : 'room_1';
      const room = socialStore.joinOrHeartbeatRoom(
        { kind: 'group', groupId: String(req.params.groupId), roomId },
        String(req.body?.actorUid || '')
      );
      res.json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to join room.' });
    }
  });

  app.post('/api/social/groups/:groupId/rooms/:roomId/leave', (req: Request, res: Response) => {
    const roomId = req.params.roomId === 'room_2' ? 'room_2' : 'room_1';
    socialStore.leaveRoom({ kind: 'group', groupId: String(req.params.groupId), roomId }, String(req.body?.actorUid || ''));
    res.json({ ok: true });
  });

  app.post('/api/social/groups/:groupId/rooms/:roomId/mutate', (req: Request, res: Response) => {
    try {
      const roomId = req.params.roomId === 'room_2' ? 'room_2' : 'room_1';
      const result = socialStore.mutateRoom(
        { kind: 'group', groupId: String(req.params.groupId), roomId },
        String(req.body?.actorUid || ''),
        req.body || {}
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update room.' });
    }
  });

  app.get('/api/social/live-rooms', (_req: Request, res: Response) => {
    res.json({ rooms: socialStore.listLiveRooms() });
  });

  app.post('/api/social/live-rooms', (req: Request, res: Response) => {
    try {
      const room = socialStore.createLiveRoom({
        hostUid: String(req.body?.hostUid || ''),
        title: String(req.body?.title || ''),
        description: String(req.body?.description || ''),
        initialTrack: req.body?.initialTrack || null,
      });
      res.json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create live room.' });
    }
  });

  app.delete('/api/social/live-rooms/:roomId', (req: Request, res: Response) => {
    try {
      socialStore.deleteLiveRoom(String(req.params.roomId), String(req.query.actorUid || req.body?.actorUid || ''));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete live room.' });
    }
  });

  app.post('/api/social/live-rooms/:roomId/join', (req: Request, res: Response) => {
    try {
      const room = socialStore.joinOrHeartbeatRoom(
        { kind: 'live', roomId: String(req.params.roomId) },
        String(req.body?.actorUid || '')
      );
      res.json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to join live room.' });
    }
  });

  app.post('/api/social/live-rooms/:roomId/leave', (req: Request, res: Response) => {
    socialStore.leaveRoom({ kind: 'live', roomId: String(req.params.roomId) }, String(req.body?.actorUid || ''));
    res.json({ ok: true });
  });

  app.post('/api/social/live-rooms/:roomId/mutate', (req: Request, res: Response) => {
    try {
      const result = socialStore.mutateRoom(
        { kind: 'live', roomId: String(req.params.roomId) },
        String(req.body?.actorUid || ''),
        req.body || {}
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update live room.' });
    }
  });

  app.get('/api/social/live-rooms/:roomId/messages', (req: Request, res: Response) => {
    res.json({ messages: socialStore.listLiveRoomMessages(String(req.params.roomId)) });
  });

  app.post('/api/social/live-rooms/:roomId/messages', (req: Request, res: Response) => {
    try {
      const message = socialStore.sendLiveRoomMessage({
        roomId: String(req.params.roomId),
        senderUid: String(req.body?.senderUid || ''),
        text: String(req.body?.text || ''),
        sharedTrack: req.body?.sharedTrack,
      });
      res.json({ message });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send message.' });
    }
  });

  // ===== ANALYTICS & CATALOG PLAYLIST COMPAT ENDPOINTS =====
  app.post('/api/analytics/event', (req: Request, res: Response) => {
    socialStore.recordAnalyticsEvent({
      type: String(req.body?.type || 'event'),
      uid: req.body?.uid ?? null,
      trackId: req.body?.trackId,
      title: req.body?.title,
      artist: req.body?.artist,
      providerId: req.body?.providerId,
      moods: Array.isArray(req.body?.moods) ? req.body.moods : [],
      isLive: Boolean(req.body?.isLive),
      timestamp: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  app.get('/api/analytics/summary', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }

    const base = socialStore.getAnalyticsSummary();
    const [{ catalog, diagnostic }, quota] = await Promise.all([
      getSupabaseCatalogAnalytics(),
      getYouTubeQuotaStatus(),
    ]);

    const youtubeApiConfigured = isYouTubeApiKeyConfigured();
    const supabaseConfigured = isSupabaseCatalogConfigured();
    const envDiagnostics = getSafeEnvDiagnostics();
    const youtubeStatus = buildYouTubeLiveStatusSummary({
      youtubeApiConfigured,
      supabaseConfigured,
      isTotalExhausted: quota.isTotalExhausted,
      isSearchExhausted: quota.isSearchExhausted,
      exhaustedReason: quota.exhaustedReason,
    });

    const ytLimit = 10_000;
    const dayPt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    res.json({
      generatedAt: base.generatedAt,
      verifiedAs: adminCheck.username,
      kpis: {
        totalTrackedUsers: base.kpis.totalTrackedUsers,
        signupsToday: 0,
        signups7d: 0,
        dauToday: base.kpis.activeUsers7d,
        totalPlays: base.kpis.totalPlays,
        playsToday: base.kpis.totalPlays,
        listenMinutesToday: 0,
        listenMinutesAllTime: 0,
        pwaInstalls: 0,
        totalChatGroups: base.kpis.totalChatGroups,
        totalLiveRooms: base.kpis.totalLiveRooms,
      },
      content: {
        topTracks: base.topTracks.map((t, idx) => ({
          trackId: `local-${idx}`,
          title: t.title,
          artist: t.artist,
          providerId: 'mixed',
          plays: t.plays,
        })),
        topMoods: base.topMoods.map((m) => ({ name: m.label, count: m.value })),
        playlistLookupHits: youtubeStatus.telemetry.cacheHits,
        externalSearchFallbacks:
          youtubeStatus.telemetry.apiFetches + youtubeStatus.telemetry.scraperFetches,
        liveRadioPlays: 0,
      },
      assistantAndReliability: {
        aiSongCommands: 0,
        aiNonPlaybackQueries: 0,
        audioErrors: 0,
        micErrors: 0,
        devices: {},
        browsers: {},
        os: {},
      },
      dailySeries: [],
      catalog,
      catalogDiagnostic: diagnostic,
      quota: {
        dayUtc: quota.dayUtc,
        dayPt,
        totalUnitsUsed: quota.totalUnits,
        dailyCap: quota.dailyCap,
        youtubeDailyLimit: ytLimit,
        remainingDaily: Math.max(0, quota.dailyCap - quota.totalUnits),
        remainingOfYouTubeLimit: Math.max(0, ytLimit - quota.totalUnits),
        searchDailyCap: quota.searchDailyCap,
        buckets: {
          'search.list': quota.searchUnits,
          'playlistItems.list': quota.playlistItemsUnits,
          'videos.list': quota.videosUnits,
          'playlists.list': quota.playlistsUnits,
        },
      },
      youtubeStatus,
      ytdlpControl: getYtDlpControlSnapshot(),
      envDiagnostics,
    });
  });

  app.get('/api/admin/settings', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }
    res.json({
      ok: true,
      ytdlpControl: getYtDlpControlSnapshot(),
    });
  });

  app.post('/api/admin/settings', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }

    const patch: { allowOnDeviceYtDlp?: boolean; allowServerYtDlp?: boolean } = {};
    if (typeof req.body?.allowOnDeviceYtDlp === 'boolean') {
      patch.allowOnDeviceYtDlp = req.body.allowOnDeviceYtDlp;
    }
    if (typeof req.body?.allowServerYtDlp === 'boolean') {
      patch.allowServerYtDlp = req.body.allowServerYtDlp;
    }
    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: 'Provide allowOnDeviceYtDlp or allowServerYtDlp boolean.' });
      return;
    }

    updateAdminRuntimeSettings(patch, adminCheck.username);
    res.json({
      ok: true,
      ytdlpControl: getYtDlpControlSnapshot(),
    });
  });

  app.get('/api/admin/providers/health', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }

    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const probeYoutubeApi = req.query.probeYoutube === '1' || req.query.probeYoutube === 'true';
    const report = await runThirdPartyHealthCheck({ forceRefresh, probeYoutubeApi });
    res.json(report);
  });

  // ===== SHARED CATALOG RELATIONAL PLAYLISTS (SUPABASE + AI TAGGING + DEDUPE) =====
  app.get('/api/playlists/quota', async (_req: Request, res: Response) => {
    try {
      const status = await getYouTubeQuotaStatus();
      res.json({
        dayUtc: status.dayUtc,
        totalUnitsUsed: status.totalUnits,
        dailyCap: status.dailyCap,
        youtubeDailyLimit: 10000,
        remainingDaily: Math.max(0, status.dailyCap - status.totalUnits),
        remainingOfYouTubeLimit: Math.max(0, 10000 - status.totalUnits),
        searchDailyCap: status.searchDailyCap,
        searchCooldownMs: 0,
        playlistSyncTtlMs: Number(process.env.YOUTUBE_PLAYLIST_SYNC_TTL_MS || 1000 * 60 * 60 * 6),
        buckets: {
          'search.list': status.searchUnits,
          'playlistItems.list': status.playlistItemsUnits,
          'videos.list': status.videosUnits,
          'playlists.list': status.playlistsUnits,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read YouTube quota.' });
    }
  });

  app.get('/api/playlists', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const items = await listCatalogPlaylists(actor?.uid || null);
      res.json({ items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load shared catalog playlists.' });
    }
  });

  app.post('/api/playlists/import-youtube', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const youtubePlaylistId = String(req.body?.youtubePlaylistId || req.body?.url || '').trim();
      if (!youtubePlaylistId) {
        res.status(400).json({ error: 'Provide a YouTube playlist URL or ID.' });
        return;
      }
      const result = await importOrSyncYouTubePlaylist({
        youtubePlaylistIdOrUrl: youtubePlaylistId,
        customName: typeof req.body?.name === 'string' ? req.body.name : undefined,
        tags: req.body?.tags,
        syncMode: req.body?.syncMode === 'mirror' ? 'mirror' : 'append_only',
        forceSync: Boolean(req.body?.forceSync),
        userId: actor?.uid || null,
      });
      rememberAdapterTracks(result.playlist.tracks);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not import YouTube playlist.',
      });
    }
  });

  app.post('/api/playlists/resolve', async (req: Request, res: Response) => {
    try {
      const result = await resolveCatalogPlaylistFuzzy({
        query: String(req.body?.query || ''),
        seedVideoId: typeof req.body?.seedVideoId === 'string' ? req.body.seedVideoId : undefined,
        tags: Array.isArray(req.body?.tags) ? req.body.tags : undefined,
      });
      if (result.orderedTracks.length > 0) {
        rememberAdapterTracks(result.orderedTracks);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not resolve playlist.' });
    }
  });

  app.post('/api/playlists', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const created = await createManualCatalogPlaylist({
        name: String(req.body?.name || ''),
        tags: req.body?.tags,
        syncMode: req.body?.syncMode === 'mirror' ? 'mirror' : 'append_only',
        sourceType: req.body?.sourceType === 'ai' ? 'ai' : 'manual',
        videoIds: Array.isArray(req.body?.videoIds) ? req.body.videoIds : undefined,
        userId: actor?.uid || null,
      });
      res.status(201).json(created);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create playlist.' });
    }
  });

  app.get('/api/playlists/:id', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const detail = await getCatalogPlaylistDetail(String(req.params.id || ''), actor?.uid || null);
      if (!detail) {
        res.status(404).json({ error: 'Playlist not found.' });
        return;
      }
      rememberAdapterTracks(detail.tracks);
      res.json(detail);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not load playlist.' });
    }
  });

  app.patch('/api/playlists/:id', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const updated = await updateCatalogPlaylist(
        String(req.params.id || ''),
        {
          name: typeof req.body?.name === 'string' ? req.body.name : undefined,
          customName: typeof req.body?.customName === 'string' ? req.body.customName : undefined,
          tags: req.body?.tags,
          syncMode: req.body?.syncMode,
        },
        actor?.uid || null,
      );
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update playlist.' });
    }
  });

  app.post('/api/playlists/:id/sync', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const existing = await getCatalogPlaylistDetail(String(req.params.id || ''), actor?.uid || null);
      if (!existing?.youtube_playlist_id) {
        res.status(404).json({ error: 'This playlist is not linked to a YouTube playlist.' });
        return;
      }
      const result = await importOrSyncYouTubePlaylist({
        youtubePlaylistIdOrUrl: existing.youtube_playlist_id,
        syncMode: existing.sync_mode,
        forceSync: true,
        userId: actor?.uid || null,
      });
      rememberAdapterTracks(result.playlist.tracks);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not sync playlist.' });
    }
  });

  app.delete('/api/playlists/:id', async (req: Request, res: Response) => {
    try {
      await deleteCatalogPlaylist(String(req.params.id || ''));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete playlist.' });
    }
  });

  app.delete('/api/playlists/:id/items/:videoId', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const updated = await removeCatalogPlaylistTrack(
        String(req.params.id || ''),
        String(req.params.videoId || ''),
        actor?.uid || null,
      );
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not remove track.' });
    }
  });

  app.put('/api/playlists/:id/reorder', async (req: Request, res: Response) => {
    try {
      const actor = await verifyOptionalFirebaseUser(req);
      const videoIds = Array.isArray(req.body?.videoIds)
        ? req.body.videoIds.map((v: unknown) => String(v || '').trim()).filter(Boolean)
        : [];
      const updated = await reorderCatalogPlaylistItems(
        String(req.params.id || ''),
        videoIds,
        actor?.uid || null,
      );
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not reorder playlist tracks.' });
    }
  });

  app.post('/api/playlists/dedupe', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }

    const result = await runSupabaseCatalogDedupe();
    if (!result.ok) {
      res.status(result.status).json({ error: result.error || 'Dedupe RPC failed.' });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/admin/supabase/clear', async (req: Request, res: Response) => {
    const adminCheck = await verifyAdminRequest(req);
    if (!adminCheck.ok) {
      res.status(adminCheck.status).json({ error: adminCheck.error });
      return;
    }
    if (String(req.body?.confirm || '').trim() !== 'CLEAR') {
      res.status(400).json({ error: 'Confirmation required. Pass { "confirm": "CLEAR" } to wipe the Supabase catalog.' });
      return;
    }

    const result = await clearSupabaseCatalogDatabase();
    if (!result.ok) {
      res.status(result.status).json({
        ok: false,
        error: result.error || 'Unable to clear Supabase database.',
        clearedTables: result.clearedTables,
      });
      return;
    }
    res.json({
      ok: true,
      clearedTables: result.clearedTables,
      clearedBy: adminCheck.username,
      clearedAt: new Date().toISOString(),
    });
  });

  app.get('/api/catalog-playlists', (_req: Request, res: Response) => {
    res.json({ playlists: [] });
  });

  // ===== VITE MIDDLEWARE OR STATIC PROD =====
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = [
      path.resolve(__dirname),
      path.resolve(__dirname, 'dist'),
      path.resolve(process.cwd(), 'dist'),
    ].find((dir) => fs.existsSync(path.join(dir, 'index.html')));

    if (distDir) {
      app.use(express.static(distDir));
      app.get('*', (req: Request, res: Response, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JUSTICE x KOVA server listening on http://localhost:${PORT} (firebase=${firebaseConfigured}, gemini=${geminiConfigured})`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
