import fs from 'node:fs';
import path from 'node:path';
import type { BatchSaveStats } from './supabaseCatalog.ts';

export type YouTubeWaterfallSourceKind =
  | 'supabase_cache'
  | 'youtube_api'
  | 'scraper_quota_fallback'
  | 'youtube_api_unconfigured'
  | 'youtube_api_error'
  | 'quota_exhausted_no_results';

export interface YouTubeFetchLogEntry {
  id: string;
  timestamp: string;
  kind: 'search' | 'popular' | 'probe';
  query: string;
  source: YouTubeWaterfallSourceKind;
  returnedCount: number;
  quotaReason: string | null;
  savedStats?: BatchSaveStats;
}

export interface AdminRuntimeSettings {
  allowOnDeviceYtDlp: boolean;
  allowServerYtDlp: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface YouTubeTelemetryState {
  cacheHits: number;
  apiFetches: number;
  scraperFetches: number;
  apiErrors: number;
  totalInserted: number;
  totalUpdated: number;
  totalSkippedDuplicates: number;
  saveErrors: number;
  lastSource: YouTubeWaterfallSourceKind | null;
  lastFetchedAt: string | null;
  lastQuery: string | null;
  lastError: string | null;
  lastSaveStats: BatchSaveStats | null;
  recentLogs: YouTubeFetchLogEntry[];
}

interface PersistedAdminControlState {
  settings: AdminRuntimeSettings;
  telemetry: YouTubeTelemetryState;
}

const MAX_RECENT_LOGS = 25;

function getStateFilePath(): string {
  const custom = (process.env.ADMIN_CONTROL_STATE_PATH || '').trim();
  if (custom) return custom;
  return path.join(process.cwd(), 'data', 'admin-runtime-settings.json');
}

function createDefaultState(): PersistedAdminControlState {
  return {
    settings: {
      allowOnDeviceYtDlp: process.env.DISABLE_ON_DEVICE_YTDLP !== '1',
      allowServerYtDlp: process.env.ENABLE_SERVER_YTDLP === '1',
      updatedAt: null,
      updatedBy: null,
    },
    telemetry: {
      cacheHits: 0,
      apiFetches: 0,
      scraperFetches: 0,
      apiErrors: 0,
      totalInserted: 0,
      totalUpdated: 0,
      totalSkippedDuplicates: 0,
      saveErrors: 0,
      lastSource: null,
      lastFetchedAt: null,
      lastQuery: null,
      lastError: null,
      lastSaveStats: null,
      recentLogs: [],
    },
  };
}

let memoryState: PersistedAdminControlState | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function ensureLoaded(): PersistedAdminControlState {
  if (memoryState) return memoryState;
  const fallback = createDefaultState();
  try {
    const filePath = getStateFilePath();
    if (!fs.existsSync(filePath)) {
      memoryState = fallback;
      return memoryState;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedAdminControlState>;
    memoryState = {
      settings: {
        allowOnDeviceYtDlp:
          typeof parsed.settings?.allowOnDeviceYtDlp === 'boolean'
            ? parsed.settings.allowOnDeviceYtDlp
            : fallback.settings.allowOnDeviceYtDlp,
        allowServerYtDlp:
          typeof parsed.settings?.allowServerYtDlp === 'boolean'
            ? parsed.settings.allowServerYtDlp
            : fallback.settings.allowServerYtDlp,
        updatedAt: parsed.settings?.updatedAt ?? null,
        updatedBy: parsed.settings?.updatedBy ?? null,
      },
      telemetry: {
        cacheHits: Number(parsed.telemetry?.cacheHits || 0),
        apiFetches: Number(parsed.telemetry?.apiFetches || 0),
        scraperFetches: Number(parsed.telemetry?.scraperFetches || 0),
        apiErrors: Number(parsed.telemetry?.apiErrors || 0),
        totalInserted: Number(parsed.telemetry?.totalInserted || 0),
        totalUpdated: Number(parsed.telemetry?.totalUpdated || 0),
        totalSkippedDuplicates: Number(parsed.telemetry?.totalSkippedDuplicates || 0),
        saveErrors: Number(parsed.telemetry?.saveErrors || 0),
        lastSource: parsed.telemetry?.lastSource ?? null,
        lastFetchedAt: parsed.telemetry?.lastFetchedAt ?? null,
        lastQuery: parsed.telemetry?.lastQuery ?? null,
        lastError: parsed.telemetry?.lastError ?? null,
        lastSaveStats: parsed.telemetry?.lastSaveStats ?? null,
        recentLogs: Array.isArray(parsed.telemetry?.recentLogs)
          ? parsed.telemetry.recentLogs.slice(0, MAX_RECENT_LOGS)
          : [],
      },
    };
  } catch {
    memoryState = fallback;
  }
  return memoryState;
}

function flushToDiskNow(): void {
  if (!memoryState) return;
  try {
    const filePath = getStateFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(memoryState, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Keep serving from memory if filesystem is read-only
  }
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushToDiskNow();
  }, 400);
}

export function getAdminRuntimeSettings(): AdminRuntimeSettings {
  return { ...ensureLoaded().settings };
}

export function isOnDeviceYtDlpAllowed(): boolean {
  if (process.env.DISABLE_ON_DEVICE_YTDLP === '1') return false;
  return ensureLoaded().settings.allowOnDeviceYtDlp;
}

export function isServerYtDlpAllowedByAdmin(): boolean {
  if (process.env.ENABLE_SERVER_YTDLP !== '1') return false;
  return ensureLoaded().settings.allowServerYtDlp;
}

export function getYtDlpControlSnapshot() {
  const settings = getAdminRuntimeSettings();
  const envServerEnabled = process.env.ENABLE_SERVER_YTDLP === '1';
  const envOnDeviceDisabled = process.env.DISABLE_ON_DEVICE_YTDLP === '1';
  return {
    allowOnDeviceYtDlp: settings.allowOnDeviceYtDlp,
    allowServerYtDlp: settings.allowServerYtDlp,
    effectiveOnDeviceYtDlp: !envOnDeviceDisabled && settings.allowOnDeviceYtDlp,
    effectiveServerYtDlp: envServerEnabled && settings.allowServerYtDlp,
    envServerEnabled,
    envOnDeviceDisabled,
    updatedAt: settings.updatedAt,
    updatedBy: settings.updatedBy,
  };
}

export function updateAdminRuntimeSettings(
  patch: {
    allowOnDeviceYtDlp?: boolean;
    allowServerYtDlp?: boolean;
  },
  updatedBy: string,
): AdminRuntimeSettings {
  const state = ensureLoaded();
  if (typeof patch.allowOnDeviceYtDlp === 'boolean') {
    state.settings.allowOnDeviceYtDlp = patch.allowOnDeviceYtDlp;
  }
  if (typeof patch.allowServerYtDlp === 'boolean') {
    state.settings.allowServerYtDlp = patch.allowServerYtDlp;
  }
  state.settings.updatedAt = new Date().toISOString();
  state.settings.updatedBy = (updatedBy || 'admin').slice(0, 80);
  flushToDiskNow();
  return { ...state.settings };
}

export function recordYouTubeWaterfallEvent(entry: {
  kind: 'search' | 'popular' | 'probe';
  query: string;
  source: YouTubeWaterfallSourceKind;
  returnedCount: number;
  quotaReason?: string | null;
  savedStats?: BatchSaveStats;
}): void {
  const state = ensureLoaded();
  const t = state.telemetry;
  const nowIso = new Date().toISOString();

  if (entry.source === 'supabase_cache') {
    t.cacheHits += 1;
  } else if (entry.source === 'youtube_api') {
    t.apiFetches += 1;
  } else if (entry.source === 'scraper_quota_fallback') {
    t.scraperFetches += 1;
  } else if (entry.source === 'youtube_api_error' || entry.source === 'quota_exhausted_no_results') {
    t.apiErrors += 1;
  }

  if (entry.savedStats) {
    t.totalInserted += entry.savedStats.inserted || 0;
    t.totalUpdated += entry.savedStats.updatedExisting || 0;
    t.totalSkippedDuplicates += entry.savedStats.skippedDuplicate || 0;
    if (entry.savedStats.error) {
      t.saveErrors += 1;
    }
    t.lastSaveStats = { ...entry.savedStats };
  }

  t.lastSource = entry.source;
  t.lastFetchedAt = nowIso;
  t.lastQuery = (entry.query || '').slice(0, 120);
  if (
    entry.source === 'youtube_api_error' ||
    entry.source === 'youtube_api_unconfigured' ||
    entry.source === 'quota_exhausted_no_results' ||
    entry.savedStats?.error
  ) {
    t.lastError = (entry.savedStats?.error || entry.quotaReason || entry.source).slice(0, 240);
  } else if (entry.source === 'youtube_api' || entry.source === 'supabase_cache') {
    t.lastError = null;
  }

  const logItem: YouTubeFetchLogEntry = {
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowIso,
    kind: entry.kind,
    query: (entry.query || '').slice(0, 120),
    source: entry.source,
    returnedCount: Math.max(0, Math.floor(entry.returnedCount || 0)),
    quotaReason: entry.quotaReason ?? null,
    ...(entry.savedStats ? { savedStats: { ...entry.savedStats } } : {}),
  };

  t.recentLogs = [logItem, ...t.recentLogs].slice(0, MAX_RECENT_LOGS);
  scheduleSave();
}

export function getYouTubeTelemetrySnapshot(): YouTubeTelemetryState {
  const t = ensureLoaded().telemetry;
  return {
    ...t,
    lastSaveStats: t.lastSaveStats ? { ...t.lastSaveStats } : null,
    recentLogs: t.recentLogs.map((l) => ({
      ...l,
      ...(l.savedStats ? { savedStats: { ...l.savedStats } } : {}),
    })),
  };
}

export function buildYouTubeLiveStatusSummary(params: {
  youtubeApiConfigured: boolean;
  supabaseConfigured: boolean;
  isTotalExhausted: boolean;
  isSearchExhausted: boolean;
  exhaustedReason: string | null;
}) {
  const telemetry = getYouTubeTelemetrySnapshot();
  const scraperAllowedWithoutKey = process.env.ALLOW_YOUTUBE_SCRAPER_FALLBACK === '1';

  let youtubeApiStatus: 'working' | 'quota_exhausted' | 'unconfigured' | 'error' | 'unknown' = 'unknown';
  if (!params.youtubeApiConfigured) {
    youtubeApiStatus = 'unconfigured';
  } else if (params.isTotalExhausted || params.isSearchExhausted) {
    youtubeApiStatus = 'quota_exhausted';
  } else if (telemetry.lastSource === 'youtube_api') {
    youtubeApiStatus = 'working';
  } else if (telemetry.lastSource === 'youtube_api_error') {
    youtubeApiStatus = 'error';
  } else if (telemetry.apiFetches > 0) {
    youtubeApiStatus = 'working';
  }

  let scraperStatus: 'active_fallback' | 'standby' | 'disabled' = 'standby';
  if (telemetry.lastSource === 'scraper_quota_fallback') {
    scraperStatus = 'active_fallback';
  } else if (
    !params.youtubeApiConfigured &&
    !scraperAllowedWithoutKey
  ) {
    scraperStatus = 'disabled';
  } else if (params.isTotalExhausted || params.isSearchExhausted) {
    scraperStatus = 'active_fallback';
  }

  let activeMode: string;
  if (telemetry.lastSource === 'supabase_cache') {
    activeMode = 'Supabase Cache Serving';
  } else if (telemetry.lastSource === 'youtube_api') {
    activeMode = 'YouTube Data API v3 Active';
  } else if (telemetry.lastSource === 'scraper_quota_fallback') {
    activeMode = 'Scraper Fallback Active';
  } else if (youtubeApiStatus === 'quota_exhausted') {
    activeMode = 'API Quota Exhausted (Scraper Standby)';
  } else if (!params.youtubeApiConfigured) {
    activeMode = scraperAllowedWithoutKey
      ? 'Scraper Only (No API Key)'
      : 'YouTube API Key Missing';
  } else if (youtubeApiStatus === 'error') {
    activeMode = 'YouTube API Error';
  } else {
    activeMode = 'Ready (Awaiting First Search)';
  }

  return {
    youtubeApiConfigured: params.youtubeApiConfigured,
    supabaseConfigured: params.supabaseConfigured,
    youtubeApiStatus,
    scraperStatus,
    scraperAllowedWithoutKey,
    activeMode,
    exhaustedReason: params.exhaustedReason,
    cacheMissSavingActive:
      params.supabaseConfigured && process.env.SUPABASE_DISABLE_CACHE_WRITES !== '1',
    telemetry,
  };
}

export function resetAdminControlStoreForTests(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  memoryState = createDefaultState();
}
