export interface DedupeTrackLike {
  id: string;
  providerId: string;
  title: string;
  artist: string;
  durationSec?: number;
  artworkUrl?: string;
  tags?: string[];
  isRemix?: boolean;
  version?: string;
  mood?: string;
  genre?: string;
  description?: string;
  streamUrl?: string;
  youtubeVideoId?: string;
}

/**
 * Search/display priority order requested by user:
 * 1. YouTube (#1)
 * 2. SoundCloud (#2)
 * 3. All other providers after
 */
const PROVIDER_PRIORITY_ORDER: Record<string, number> = {
  youtube: 0,
  soundcloud: 1,
  jiosaavn: 2,
  audius: 3,
  jamendo: 4,
  archive: 5,
  deezer: 6,
  itunes: 7,
  radio: 8,
  kova: 9,
};

export function getProviderPriority(providerId: string | undefined | null): number {
  const key = (providerId || '').trim().toLowerCase();
  if (key === 'youtube_music' || key === 'yt') return PROVIDER_PRIORITY_ORDER.youtube;
  if (key === 'saavn' || key === 'saavn_mirror') return PROVIDER_PRIORITY_ORDER.jiosaavn;
  if (key === 'archive_org') return PROVIDER_PRIORITY_ORDER.archive;
  return PROVIDER_PRIORITY_ORDER[key] ?? 20;
}

export function normalizeSongIdentityPart(raw: string | undefined | null): string {
  return (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(
      /\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|remaster(?:ed)?|explicit|radio edit|single version|full song|full video|video song|feat\.?[^)]*|ft\.?[^)]*|with [^)]*)\)\s*/gi,
      ' ',
    )
    .replace(/\b(?:feat|ft)\.?\s+.*$/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function inferSongVersion(title: string | undefined | null, explicitVersion?: string): string {
  const normExplicit = (explicitVersion || '').trim().toLowerCase();
  if (normExplicit && normExplicit !== 'normal') return normExplicit;
  const lower = (title || '').toLowerCase();
  if (/\bsuper\s+slowed\b/.test(lower)) return 'super_slowed';
  if (/\bslowed\b/.test(lower)) return 'slowed';
  if (/\bsped\s+up\b|\bnightcore\b/.test(lower)) return 'fast';
  if (/\blo[\s-]?fi\b/.test(lower)) return 'lofi';
  if (/\bremix\b/.test(lower)) return 'remix';
  if (/\bacoustic\b/.test(lower)) return 'acoustic';
  if (/\binstrumental\b/.test(lower)) return 'instrumental';
  if (/\blive\b/.test(lower)) return 'live';
  return 'normal';
}

export function getSongIdentityKey(
  track: Pick<DedupeTrackLike, 'title' | 'artist' | 'version'>,
): string | null {
  const normTitle = normalizeSongIdentityPart(track.title);
  if (!normTitle) return null;
  const cleanedArtist = (track.artist || '')
    .split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]
    ?.replace(/\s*-\s*topic\s*$/i, '')
    .replace(/\s*vevo\s*$/i, '') || '';
  const normArtist = normalizeSongIdentityPart(cleanedArtist) || 'unknown';
  const version = inferSongVersion(track.title, track.version);
  return `${normArtist}::${normTitle}::${version}`;
}

function mergeTags(a?: string[], b?: string[]): string[] | undefined {
  const set = new Set<string>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = (raw || '').trim().toLowerCase();
      if (clean) set.add(clean);
    }
  }
  if (set.size === 0) return undefined;
  return Array.from(set).sort();
}

function compareTrackPreference<T extends DedupeTrackLike>(
  a: T,
  aIdx: number,
  b: T,
  bIdx: number,
): number {
  const prioDiff = getProviderPriority(a.providerId) - getProviderPriority(b.providerId);
  if (prioDiff !== 0) return prioDiff;

  const aDur = Number(a.durationSec || 0) > 0 ? 0 : 1;
  const bDur = Number(b.durationSec || 0) > 0 ? 0 : 1;
  if (aDur !== bDur) return aDur - bDur;

  const aArt = a.artworkUrl ? 0 : 1;
  const bArt = b.artworkUrl ? 0 : 1;
  if (aArt !== bArt) return aArt - bArt;

  const aStream = a.streamUrl || a.youtubeVideoId ? 0 : 1;
  const bStream = b.streamUrl || b.youtubeVideoId ? 0 : 1;
  if (aStream !== bStream) return aStream - bStream;

  return aIdx - bIdx;
}

/**
 * Deduplicates tracks that have different IDs / video_ids when they represent the
 * same normalized song (artist + title + version). Keeps the single best canonical
 * track (preferring YouTube #1 > SoundCloud #2 > others) and merges tags/metadata.
 */
export function dedupeTracksBySongIdentity<T extends DedupeTrackLike>(tracks: T[]): T[] {
  const byKey = new Map<string, { track: T; idx: number }>();
  const orderedKeys: string[] = [];

  for (let i = 0; i < tracks.length; i++) {
    const incoming = tracks[i];
    if (!incoming) continue;
    const identityKey = getSongIdentityKey(incoming);
    const mapKey = identityKey ? `song:${identityKey}` : `id:${incoming.id}`;

    const existing = byKey.get(mapKey);
    if (!existing) {
      byKey.set(mapKey, { track: { ...incoming }, idx: i });
      orderedKeys.push(mapKey);
      continue;
    }

    const preferIncoming = compareTrackPreference(incoming, i, existing.track, existing.idx) < 0;
    const winner = preferIncoming ? { ...incoming } : { ...existing.track };
    const loser = preferIncoming ? existing.track : incoming;

    const mergedTags = mergeTags(winner.tags, loser.tags);
    if (mergedTags) winner.tags = mergedTags;
    if (typeof winner.isRemix === 'boolean' || typeof loser.isRemix === 'boolean') {
      winner.isRemix = Boolean(winner.isRemix || loser.isRemix);
    }
    if (!winner.durationSec && loser.durationSec) winner.durationSec = loser.durationSec;
    if (!winner.artworkUrl && loser.artworkUrl) winner.artworkUrl = loser.artworkUrl;
    if (!winner.mood && loser.mood) winner.mood = loser.mood;
    if (!winner.genre && loser.genre) winner.genre = loser.genre;
    if (
      loser.description &&
      loser.description.length > (winner.description?.length || 0)
    ) {
      winner.description = loser.description;
    }
    if (!winner.youtubeVideoId && loser.youtubeVideoId) {
      winner.youtubeVideoId = loser.youtubeVideoId;
    }

    byKey.set(mapKey, {
      track: winner,
      idx: preferIncoming ? existing.idx : existing.idx,
    });
  }

  return orderedKeys
    .map((k) => byKey.get(k)?.track)
    .filter((t): t is T => Boolean(t));
}

/**
 * Stably sorts tracks so in `all` mode:
 *   YouTube (#1) -> SoundCloud (#2) -> all other providers after.
 * Within each provider tier, the original relevance order is preserved.
 */
export function sortTracksByProviderPriority<T extends Pick<DedupeTrackLike, 'providerId'>>(
  tracks: T[],
  mode: string = 'all',
): T[] {
  if (mode !== 'all') return tracks;
  return tracks
    .map((track, idx) => ({ track, idx, prio: getProviderPriority(track.providerId) }))
    .sort((a, b) => a.prio - b.prio || a.idx - b.idx)
    .map((entry) => entry.track);
}
