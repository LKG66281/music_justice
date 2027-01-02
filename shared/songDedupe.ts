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

export interface NormalizedSongRecord {
  video_id: string;
  title: string;
  song_name: string;
  artist_name: string;
  description: string | null;
  duration_sec: number | null;
  version: string;
  is_remix: boolean;
  track_type: 'normal' | 'remix';
  ai_verified: boolean;
  tags: string[];
  search_tags: string;
  canonical_key: string | null;
  status: 'active';
}

const VALID_SONG_VERSIONS = new Set([
  'normal',
  'slowed',
  'super_slowed',
  'fast',
  'remix',
  'lofi',
  'live',
  'acoustic',
  'instrumental',
  'other',
]);

/**
 * Neutral provider helper retained for display/metadata compatibility.
 * General search ordering is strictly provider-neutral (ranked by relevance,
 * never blindly forcing YouTube above SoundCloud, Audius, Jamendo, etc.).
 */
export function getProviderPriority(_providerId: string | undefined | null): number {
  return 0;
}

export function isValidYouTubeVideoId(raw?: string | null): boolean {
  return /^[a-zA-Z0-9_-]{11}$/.test((raw || '').trim());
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
  if (normExplicit && normExplicit !== 'normal' && VALID_SONG_VERSIONS.has(normExplicit)) {
    return normExplicit;
  }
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
  const cleanedArtist =
    (track.artist || '')
      .split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]
      ?.replace(/\s*-\s*topic\s*$/i, '')
      .replace(/\s*vevo\s*$/i, '') || '';
  const normArtist = normalizeSongIdentityPart(cleanedArtist) || 'unknown';
  const version = inferSongVersion(track.title, track.version);
  return `${normArtist}::${normTitle}::${version}`;
}

export function mergeSongTags(a?: string[] | null, b?: string[] | null): string[] {
  const set = new Set<string>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = (raw || '').trim().toLowerCase().slice(0, 60);
      if (clean) set.add(clean);
    }
  }
  return Array.from(set).sort();
}

export function mergeSearchTagsText(a?: string | null, b?: string | null): string {
  const tokens = new Set<string>();
  for (const raw of [a, b]) {
    if (!raw) continue;
    for (const tok of raw.toLowerCase().split(/\s+/)) {
      const clean = tok.trim();
      if (clean && clean.length >= 2 && clean.length <= 48) {
        tokens.add(clean);
      }
    }
  }
  return Array.from(tokens).slice(0, 80).join(' ');
}

export function extractNormalizedSongRecord(input: {
  videoId: string;
  title: string;
  artistName: string;
  songName?: string | null;
  description?: string | null;
  durationSec?: number | null;
  version?: string;
  isRemix?: boolean;
  trackType?: 'normal' | 'remix';
  aiVerified?: boolean;
  tags?: string[];
  searchQuery?: string;
}): NormalizedSongRecord | null {
  const video_id = (input.videoId || '').trim();
  const title = (input.title || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!video_id || !title) return null;

  const artist_name = (input.artistName || 'Unknown Artist')
    .replace(/\s*-\s*topic\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);

  const version = inferSongVersion(title, input.version);
  const is_remix = Boolean(
    input.trackType === 'remix' ||
      input.isRemix ||
      version === 'remix' ||
      /\b(remix|flip|mashup|edit|rework|slowed|reverb|lofi|lo-fi)\b/i.test(title),
  );
  const track_type: 'normal' | 'remix' =
    input.trackType === 'remix' || is_remix ? 'remix' : 'normal';
  const ai_verified = Boolean(input.aiVerified);
  const cleanedFromTitle = title
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(
      /\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|full song|full video|video song)\)\s*/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  const song_name = (input.songName || cleanedFromTitle || title)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  const rawDur = Number(input.durationSec ?? 0);
  const duration_sec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : null;
  const description = input.description
    ? input.description.replace(/\s+/g, ' ').trim().slice(0, 1500) || null
    : null;

  const queryTagTokens = (input.searchQuery || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && t.length <= 32);

  const tags = mergeSongTags(
    input.tags,
    [
      version !== 'normal' ? version : '',
      is_remix ? 'remix' : '',
      input.searchQuery ? input.searchQuery.trim().toLowerCase().slice(0, 50) : '',
    ].filter(Boolean),
  );

  const search_tags = mergeSearchTagsText(
    [
      normalizeSongIdentityPart(song_name),
      normalizeSongIdentityPart(title),
      normalizeSongIdentityPart(artist_name),
      ...queryTagTokens,
      ...tags,
    ]
      .filter(Boolean)
      .join(' '),
    null,
  );

  const canonical_key = getSongIdentityKey({
    title: song_name || title,
    artist: artist_name,
    version,
  });

  return {
    video_id,
    title,
    song_name,
    artist_name,
    description,
    duration_sec,
    version,
    is_remix,
    track_type,
    ai_verified,
    tags,
    search_tags,
    canonical_key,
    status: 'active',
  };
}

/**
 * Provider-neutral tie-breaker for deduplicating identical songs across IDs.
 * Prefers richer metadata (duration, artwork, direct stream, description, tags)
 * and earlier relevance rank — NEVER blindly favoring YouTube over other providers.
 */
function compareTrackPreference<T extends DedupeTrackLike>(
  a: T,
  aIdx: number,
  b: T,
  bIdx: number,
): number {
  const aDur = Number(a.durationSec || 0) > 0 ? 0 : 1;
  const bDur = Number(b.durationSec || 0) > 0 ? 0 : 1;
  if (aDur !== bDur) return aDur - bDur;

  const aArt = a.artworkUrl ? 0 : 1;
  const bArt = b.artworkUrl ? 0 : 1;
  if (aArt !== bArt) return aArt - bArt;

  const aStream = a.streamUrl && !a.streamUrl.includes('youtube.com/embed') ? 0 : 1;
  const bStream = b.streamUrl && !b.streamUrl.includes('youtube.com/embed') ? 0 : 1;
  if (aStream !== bStream) return aStream - bStream;

  const aDesc = (a.description || '').length;
  const bDesc = (b.description || '').length;
  if (aDesc !== bDesc) return bDesc - aDesc;

  const aTags = Array.isArray(a.tags) ? a.tags.length : 0;
  const bTags = Array.isArray(b.tags) ? b.tags.length : 0;
  if (aTags !== bTags) return bTags - aTags;

  return aIdx - bIdx;
}

/**
 * Deduplicates tracks that have different IDs / video_ids when they represent the
 * same normalized song (artist + title + version). Keeps the single richest
 * canonical track and union-merges tags/metadata without blind provider bias.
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

    const mergedTags = mergeSongTags(winner.tags, loser.tags);
    if (mergedTags.length > 0) winner.tags = mergedTags;
    if (typeof winner.isRemix === 'boolean' || typeof loser.isRemix === 'boolean') {
      winner.isRemix = Boolean(winner.isRemix || loser.isRemix);
    }
    if (!winner.version && loser.version) winner.version = loser.version;
    if (!winner.durationSec && loser.durationSec) winner.durationSec = loser.durationSec;
    if (!winner.artworkUrl && loser.artworkUrl) winner.artworkUrl = loser.artworkUrl;
    if (!winner.mood && loser.mood) winner.mood = loser.mood;
    if (!winner.genre && loser.genre) winner.genre = loser.genre;
    if (loser.description && loser.description.length > (winner.description?.length || 0)) {
      winner.description = loser.description;
    }
    if (!winner.youtubeVideoId && loser.youtubeVideoId) {
      winner.youtubeVideoId = loser.youtubeVideoId;
    }

    byKey.set(mapKey, {
      track: winner,
      idx: existing.idx,
    });
  }

  return orderedKeys
    .map((k) => byKey.get(k)?.track)
    .filter((t): t is T => Boolean(t));
}

/**
 * Provider-neutral pass-through preserved for compatibility.
 * Does NOT reorder YouTube above other providers in general search results.
 */
export function sortTracksByProviderPriority<T extends Pick<DedupeTrackLike, 'providerId'>>(
  tracks: T[],
  _mode: string = 'all',
): T[] {
  return [...tracks];
}
