import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { extractBearerToken, verifyAnalyticsAdminToken } from '../lib/firebaseVerify.ts';
import { fetchCatalogAdminAnalytics } from '../providers/relationalPlaylists.ts';
import { getYouTubeQuotaSummary } from '../providers/youtubeQuota.ts';

export const analyticsRouter = Router();

interface TrackMetric {
  trackId: string;
  title: string;
  artist: string;
  providerId: string;
  plays: number;
}

interface DailyMetric {
  dauActors: string[];
  plays: number;
  listenSeconds: number;
  signups: number;
}

interface AnalyticsStore {
  version: 1;
  userIds: string[];
  userSignupDates: Record<string, string>;
  pwaInstallKeys: string[];
  pwaInstalls: number;
  totalPlays: number;
  liveRadioPlays: number;
  listenSecondsAllTime: number;
  playlistLookupHits: number;
  externalSearchFallbacks: number;
  aiSongCommands: number;
  aiNonPlaybackQueries: number;
  audioErrors: number;
  micErrors: number;
  tracks: Record<string, TrackMetric>;
  moods: Record<string, number>;
  devices: Record<string, number>;
  browsers: Record<string, number>;
  os: Record<string, number>;
  actorAgentsSeenToday: Record<string, string>;
  daily: Record<string, DailyMetric>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'analytics.json');

function createEmptyStore(): AnalyticsStore {
  return {
    version: 1,
    userIds: [],
    userSignupDates: {},
    pwaInstallKeys: [],
    pwaInstalls: 0,
    totalPlays: 0,
    liveRadioPlays: 0,
    listenSecondsAllTime: 0,
    playlistLookupHits: 0,
    externalSearchFallbacks: 0,
    aiSongCommands: 0,
    aiNonPlaybackQueries: 0,
    audioErrors: 0,
    micErrors: 0,
    tracks: {},
    moods: {},
    devices: { mobile: 0, desktop: 0, tablet: 0 },
    browsers: {},
    os: {},
    actorAgentsSeenToday: {},
    daily: {},
  };
}

let store: AnalyticsStore = (() => {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<AnalyticsStore>;
      return { ...createEmptyStore(), ...parsed };
    }
  } catch {
    // Fall back to clean store
  }
  return createEmptyStore();
})();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(STORE_PATH, JSON.stringify(store), 'utf8');
    } catch {
      // Ignore disk persistence errors cleanly
    }
  }, 800);
}

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function getOrCreateDay(dayKey: string): DailyMetric {
  if (!store.daily[dayKey]) {
    store.daily[dayKey] = {
      dauActors: [],
      plays: 0,
      listenSeconds: 0,
      signups: 0,
    };
  }
  return store.daily[dayKey];
}

function pruneOldDaily() {
  const keys = Object.keys(store.daily).sort();
  if (keys.length > 45) {
    for (const oldKey of keys.slice(0, keys.length - 45)) {
      delete store.daily[oldKey];
    }
  }
}

function parseUserAgent(uaRaw: string): { device: 'mobile' | 'tablet' | 'desktop'; browser: string; os: string } {
  const ua = uaRaw.toLowerCase();
  let device: 'mobile' | 'tablet' | 'desktop' = 'desktop';
  if (/ipad|tablet|playbook|silk/.test(ua) || (/android/.test(ua) && !/mobile/.test(ua))) {
    device = 'tablet';
  } else if (/mobi|iphone|ipod|android/.test(ua)) {
    device = 'mobile';
  }

  let browser = 'Other';
  if (ua.includes('edg/')) browser = 'Edge';
  else if (ua.includes('opr/') || ua.includes('opera')) browser = 'Opera';
  else if (ua.includes('chrome/') || ua.includes('crios/')) browser = 'Chrome';
  else if (ua.includes('firefox/') || ua.includes('fxios/')) browser = 'Firefox';
  else if (ua.includes('safari/')) browser = 'Safari';

  let os = 'Other';
  if (ua.includes('android')) os = 'Android';
  else if (/iphone|ipad|ipod/.test(ua)) os = 'iOS';
  else if (ua.includes('windows')) os = 'Windows';
  else if (ua.includes('mac os') || ua.includes('macintosh')) os = 'macOS';
  else if (ua.includes('linux')) os = 'Linux';

  return { device, browser, os };
}

function recordActorEnv(actorId: string, dayKey: string, userAgent: string) {
  if (!actorId) return;
  const day = getOrCreateDay(dayKey);
  if (!day.dauActors.includes(actorId)) {
    if (day.dauActors.length < 10000) {
      day.dauActors.push(actorId);
    }
  }
  const seenKey = `${dayKey}:${actorId}`;
  if (!store.actorAgentsSeenToday[seenKey]) {
    const keys = Object.keys(store.actorAgentsSeenToday);
    if (keys.length > 5000) {
      store.actorAgentsSeenToday = {};
    }
    store.actorAgentsSeenToday[seenKey] = '1';
    const { device, browser, os } = parseUserAgent(userAgent);
    store.devices[device] = (store.devices[device] ?? 0) + 1;
    store.browsers[browser] = (store.browsers[browser] ?? 0) + 1;
    store.os[os] = (store.os[os] ?? 0) + 1;
  }
}

// Token and Admin/LKG role verification now live in ../lib/firebaseVerify.ts

analyticsRouter.post('/analytics/event', (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body.type !== 'string') {
    res.status(400).json({ error: 'Invalid event.' });
    return;
  }

  const dayKey = getTodayKey();
  const actorId = typeof body.actorId === 'string' ? body.actorId.slice(0, 128) : 'guest';
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  recordActorEnv(actorId, dayKey, ua);
  const day = getOrCreateDay(dayKey);

  switch (body.type) {
    case 'user_seen': {
      const uid = typeof body.uid === 'string' ? body.uid.slice(0, 128) : '';
      if (uid && !store.userIds.includes(uid)) {
        if (store.userIds.length < 50000) {
          store.userIds.push(uid);
        }
        store.userSignupDates[uid] = dayKey;
      }
      if (uid && body.isNewSignup === true) {
        store.userSignupDates[uid] = dayKey;
        day.signups += 1;
      }
      break;
    }
    case 'pwa_installed': {
      const key = typeof body.installKey === 'string' ? body.installKey.slice(0, 128) : actorId;
      if (!store.pwaInstallKeys.includes(key)) {
        if (store.pwaInstallKeys.length < 50000) {
          store.pwaInstallKeys.push(key);
        }
        store.pwaInstalls += 1;
      }
      break;
    }
    case 'track_play': {
      store.totalPlays += 1;
      day.plays += 1;
      if (body.isLive === true || body.providerId === 'radio') {
        store.liveRadioPlays += 1;
      }
      const trackId = typeof body.trackId === 'string' ? body.trackId.slice(0, 160) : '';
      const title = typeof body.title === 'string' ? body.title.slice(0, 160) : '';
      const artist = typeof body.artist === 'string' ? body.artist.slice(0, 120) : 'Unknown Artist';
      const providerId = typeof body.providerId === 'string' ? body.providerId.slice(0, 64) : 'unknown';
      if (trackId && title) {
        const existing = store.tracks[trackId];
        if (existing) {
          existing.plays += 1;
          existing.title = title;
          existing.artist = artist;
        } else if (Object.keys(store.tracks).length < 1500) {
          store.tracks[trackId] = { trackId, title, artist, providerId, plays: 1 };
        }
      }
      if (Array.isArray(body.moods)) {
        for (const m of body.moods.slice(0, 4)) {
          if (typeof m === 'string' && m.trim()) {
            const key = m.trim().slice(0, 40);
            store.moods[key] = (store.moods[key] ?? 0) + 1;
          }
        }
      }
      break;
    }
    case 'listen_time': {
      const sec = typeof body.seconds === 'number' && Number.isFinite(body.seconds)
        ? Math.max(0, Math.min(300, Math.round(body.seconds)))
        : 0;
      if (sec > 0) {
        store.listenSecondsAllTime += sec;
        day.listenSeconds += sec;
      }
      break;
    }
    case 'playlist_lookup': {
      if (body.hit === true) {
        store.playlistLookupHits += 1;
      } else {
        store.externalSearchFallbacks += 1;
      }
      break;
    }
    case 'ai_query': {
      if (body.kind === 'song_command') {
        store.aiSongCommands += 1;
      } else {
        store.aiNonPlaybackQueries += 1;
      }
      break;
    }
    case 'device_error': {
      if (body.kind === 'audio') {
        store.audioErrors += 1;
      } else if (body.kind === 'mic') {
        store.micErrors += 1;
      }
      break;
    }
    default:
      break;
  }

  pruneOldDaily();
  schedulePersist();
  res.status(204).end();
});

analyticsRouter.get('/analytics/summary', async (req, res) => {
  const idToken = extractBearerToken(req.headers.authorization);
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required. Please sign in with your admin or lkg account.' });
    return;
  }

  const check = await verifyAnalyticsAdminToken(idToken);
  if (!check.ok) {
    res.status(check.statusCode).json({ error: check.reason || 'Access denied.' });
    return;
  }

  const [catalog, quota] = await Promise.all([
    fetchCatalogAdminAnalytics().catch(() => null),
    getYouTubeQuotaSummary().catch(() => null),
  ]);

  const todayKey = getTodayKey();
  const todayMetrics = store.daily[todayKey] ?? {
    dauActors: [],
    plays: 0,
    listenSeconds: 0,
    signups: 0,
  };

  // Compute 7-day window dates
  const dailySeries: Array<{
    date: string;
    dau: number;
    plays: number;
    listenMinutes: number;
    signups: number;
  }> = [];

  let signups7d = 0;
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400_000);
    const key = d.toISOString().slice(0, 10);
    const entry = store.daily[key];
    const daySignups = entry?.signups ?? 0;
    signups7d += daySignups;
    dailySeries.push({
      date: key,
      dau: entry?.dauActors.length ?? 0,
      plays: entry?.plays ?? 0,
      listenMinutes: Math.round((entry?.listenSeconds ?? 0) / 60),
      signups: daySignups,
    });
  }

  const topTracks = Object.values(store.tracks)
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 10);

  const topMoods = Object.entries(store.moods)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  res.json({
    generatedAt: new Date().toISOString(),
    verifiedAs: check.username,
    kpis: {
      totalTrackedUsers: store.userIds.length,
      signupsToday: todayMetrics.signups,
      signups7d,
      dauToday: todayMetrics.dauActors.length,
      totalPlays: store.totalPlays,
      playsToday: todayMetrics.plays,
      listenMinutesToday: Number((todayMetrics.listenSeconds / 60).toFixed(1)),
      listenMinutesAllTime: Number((store.listenSecondsAllTime / 60).toFixed(1)),
      pwaInstalls: store.pwaInstalls,
    },
    content: {
      topTracks,
      topMoods,
      playlistLookupHits: store.playlistLookupHits,
      externalSearchFallbacks: store.externalSearchFallbacks,
      liveRadioPlays: store.liveRadioPlays,
    },
    assistantAndReliability: {
      aiSongCommands: store.aiSongCommands,
      aiNonPlaybackQueries: store.aiNonPlaybackQueries,
      audioErrors: store.audioErrors,
      micErrors: store.micErrors,
      devices: store.devices,
      browsers: store.browsers,
      os: store.os,
    },
    dailySeries,
    catalog,
    quota,
  });
});
