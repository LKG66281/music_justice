/**
 * Server-side YouTube Data API v3 Quota Guard & Cooldown Tracker
 *
 * Costs per YouTube Data API v3 docs:
 * - `search.list`: 100 units (strictly capped & cooled down)
 * - `playlistItems.list`: 1 unit per page (up to 50 items)
 * - `videos.list`: 1 unit per batch (up to 50 video IDs)
 * - `playlists.list`: 1 unit per call
 *
 * Persists daily UTC counters into `public.youtube_quota_logs` via
 * `rpc/increment_youtube_quota` when `SUPABASE_URL` + `SUPABASE_SECRET_KEY` are set,
 * while also maintaining a fast in-memory counter so quota checks never stall.
 */
export type YouTubeQuotaBucket = 'search.list' | 'playlistItems.list' | 'videos.list' | 'playlists.list';

export const YOUTUBE_QUOTA_COSTS: Record<YouTubeQuotaBucket, number> = {
  'search.list': 100,
  'playlistItems.list': 1,
  'videos.list': 1,
  'playlists.list': 1,
};

interface DailyMemoryCounters {
  dayUtc: string;
  buckets: Record<YouTubeQuotaBucket, number>;
  total: number;
  syncedFromDb: boolean;
}

const memoryCounters: DailyMemoryCounters = {
  dayUtc: currentUtcDay(),
  buckets: {
    'search.list': 0,
    'playlistItems.list': 0,
    'videos.list': 0,
    'playlists.list': 0,
  },
  total: 0,
  syncedFromDb: false,
};

const searchCooldownMap = new Map<string, number>();

function currentUtcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function currentPtDay(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return currentUtcDay();
  }
}

function resetIfNewDay(): void {
  const today = currentUtcDay();
  if (memoryCounters.dayUtc !== today) {
    memoryCounters.dayUtc = today;
    memoryCounters.buckets = {
      'search.list': 0,
      'playlistItems.list': 0,
      'videos.list': 0,
      'playlists.list': 0,
    };
    memoryCounters.total = 0;
    memoryCounters.syncedFromDb = false;
    searchCooldownMap.clear();
  }
}

export function getQuotaLimits() {
  const rawDaily = Number(process.env.YOUTUBE_DAILY_QUOTA_CAP ?? 8000);
  const rawSearch = Number(process.env.YOUTUBE_SEARCH_DAILY_CAP ?? 2500);
  const rawCooldown = Number(process.env.YOUTUBE_SEARCH_COOLDOWN_MS ?? 15000);
  const rawSyncTtl = Number(process.env.YOUTUBE_PLAYLIST_SYNC_TTL_MS ?? 6 * 60 * 60 * 1000);

  return {
    dailyCap: Number.isFinite(rawDaily) && rawDaily >= 0 ? Math.trunc(rawDaily) : 8000,
    searchDailyCap: Number.isFinite(rawSearch) && rawSearch >= 0 ? Math.trunc(rawSearch) : 2500,
    searchCooldownMs: Number.isFinite(rawCooldown) && rawCooldown >= 0 ? Math.trunc(rawCooldown) : 15000,
    playlistSyncTtlMs: Number.isFinite(rawSyncTtl) && rawSyncTtl >= 60_000 ? Math.trunc(rawSyncTtl) : 6 * 60 * 60 * 1000,
  };
}

function getSupabaseServerCreds(): { url: string; secretKey: string } | null {
  const rawUrl = process.env.SUPABASE_URL?.trim();
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!rawUrl || !secretKey) return null;
  try {
    const parsed = new URL(rawUrl);
    const isLocal = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocal) return null;
    return { url: parsed.origin, secretKey };
  } catch {
    return null;
  }
}

function buildHeaders(secretKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    Accept: 'application/json',
    ...extra,
  };
  if (secretKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

async function hydrateCountersFromDb(): Promise<void> {
  resetIfNewDay();
  if (memoryCounters.syncedFromDb) return;
  const creds = getSupabaseServerCreds();
  if (!creds) {
    memoryCounters.syncedFromDb = true;
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const params = new URLSearchParams({
      select: 'bucket,units',
      day_utc: `eq.${memoryCounters.dayUtc}`,
    });
    const res = await fetch(`${creds.url}/rest/v1/youtube_quota_logs?${params.toString()}`, {
      headers: buildHeaders(creds.secretKey),
      signal: controller.signal,
    });
    if (!res.ok) return;
    const rows = (await res.json()) as Array<{ bucket?: string; units?: number }>;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const units = typeof row.units === 'number' && Number.isFinite(row.units) ? Math.max(0, Math.trunc(row.units)) : 0;
      if (row.bucket === 'total') {
        memoryCounters.total = Math.max(memoryCounters.total, units);
      } else if (
        row.bucket === 'search.list' ||
        row.bucket === 'playlistItems.list' ||
        row.bucket === 'videos.list' ||
        row.bucket === 'playlists.list'
      ) {
        memoryCounters.buckets[row.bucket] = Math.max(memoryCounters.buckets[row.bucket], units);
      }
    }
    memoryCounters.syncedFromDb = true;
  } catch {
    // Keep in-memory fallback if quota table is not migrated yet
  } finally {
    clearTimeout(timer);
  }
}

export async function canConsumeYouTubeQuota(
  bucket: YouTubeQuotaBucket,
  units = YOUTUBE_QUOTA_COSTS[bucket]
): Promise<{ allowed: boolean; reason?: string; remainingDaily: number; remainingBucket?: number }> {
  await hydrateCountersFromDb();
  const { dailyCap, searchDailyCap } = getQuotaLimits();
  const remainingDaily = Math.max(0, dailyCap - memoryCounters.total);

  if (memoryCounters.total + units > dailyCap) {
    return {
      allowed: false,
      reason: `daily_quota_cap_reached (${memoryCounters.total}/${dailyCap})`,
      remainingDaily,
    };
  }
  if (bucket === 'search.list' && memoryCounters.buckets['search.list'] + units > searchDailyCap) {
    return {
      allowed: false,
      reason: `search_quota_cap_reached (${memoryCounters.buckets['search.list']}/${searchDailyCap})`,
      remainingDaily,
      remainingBucket: Math.max(0, searchDailyCap - memoryCounters.buckets['search.list']),
    };
  }
  return {
    allowed: true,
    remainingDaily,
    ...(bucket === 'search.list'
      ? { remainingBucket: Math.max(0, searchDailyCap - memoryCounters.buckets['search.list']) }
      : {}),
  };
}

export async function recordYouTubeQuotaUsage(
  bucket: YouTubeQuotaBucket,
  units = YOUTUBE_QUOTA_COSTS[bucket]
): Promise<void> {
  resetIfNewDay();
  const safeUnits = Math.max(0, Math.trunc(units));
  memoryCounters.buckets[bucket] += safeUnits;
  memoryCounters.total += safeUnits;

  const creds = getSupabaseServerCreds();
  if (!creds || safeUnits === 0) return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${creds.url}/rest/v1/rpc/increment_youtube_quota`, {
      method: 'POST',
      headers: buildHeaders(creds.secretKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ p_bucket: bucket, p_units: safeUnits }),
      signal: controller.signal,
    });
  } catch {
    // Non-fatal: in-memory guard remains active
  } finally {
    clearTimeout(timer);
  }
}

export function checkSearchCooldown(rawQuery: string): { coolingDown: boolean; retryAfterMs: number } {
  resetIfNewDay();
  const key = rawQuery.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) return { coolingDown: false, retryAfterMs: 0 };
  const lastAt = searchCooldownMap.get(key) ?? 0;
  const { searchCooldownMs } = getQuotaLimits();
  const elapsed = Date.now() - lastAt;
  if (lastAt > 0 && elapsed < searchCooldownMs) {
    return { coolingDown: true, retryAfterMs: searchCooldownMs - elapsed };
  }
  return { coolingDown: false, retryAfterMs: 0 };
}

export function markSearchCooldown(rawQuery: string): void {
  resetIfNewDay();
  const key = rawQuery.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) return;
  if (searchCooldownMap.size >= 300) {
    const oldest = searchCooldownMap.keys().next().value;
    if (oldest) searchCooldownMap.delete(oldest);
  }
  searchCooldownMap.set(key, Date.now());
}

export async function getYouTubeQuotaSummary() {
  await hydrateCountersFromDb();
  const limits = getQuotaLimits();
  const youtubeDailyLimit = 10000;
  return {
    dayUtc: memoryCounters.dayUtc,
    dayPt: currentPtDay(),
    totalUnitsUsed: memoryCounters.total,
    dailyCap: limits.dailyCap,
    youtubeDailyLimit,
    remainingDaily: Math.max(0, limits.dailyCap - memoryCounters.total),
    remainingOfYouTubeLimit: Math.max(0, youtubeDailyLimit - memoryCounters.total),
    searchDailyCap: limits.searchDailyCap,
    searchCooldownMs: limits.searchCooldownMs,
    playlistSyncTtlMs: limits.playlistSyncTtlMs,
    buckets: { ...memoryCounters.buckets },
  };
}
