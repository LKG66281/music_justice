/**
 * Song Normalization & AI Metadata Tagging Helper
 *
 * Open-source setup assumptions:
 * - Required for AI tagging: `GEMINI_API_KEY` (or `MUSIC_API_KEY`) on the server only.
 *   If absent or rate-limited, `generateSongTagsWithAI()` automatically falls back to
 *   deterministic rule-based tagging so YouTube -> Supabase saving still works cleanly.
 * - Supabase writes require `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (server-side only;
 *   never expose to browser bundles). Client/anon keys remain strictly read-only via RLS.
 * - Canonical song identity is YouTube's 11-character `video_id`, consistent across
 *   standard watch URLs, Shorts URLs, embed URLs, and `youtu.be` links.
 */
import { getGeminiClient, isGeminiConfigured } from '../gemini.ts';
import type { Track } from '../../src/types/music.ts';

export const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export type SongVersion =
  | 'normal'
  | 'slowed'
  | 'super_slowed'
  | 'fast'
  | 'remix'
  | 'lofi'
  | 'live'
  | 'acoustic'
  | 'instrumental'
  | 'other';

const ALLOWED_VERSIONS = new Set<SongVersion>([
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

export interface SongQueryHints {
  normalized: string;
  wantsRemix: boolean;
  requestedVersion: SongVersion | null;
  hasVariantCue: boolean;
}

export interface GeneratedSongTags {
  exactTitleTag: string;
  isRemix: boolean;
  version: SongVersion;
  tags: string[];
  source: 'ai' | 'fallback';
}

/**
 * Extracts a canonical 11-character YouTube `video_id` from a raw ID or any
 * standard watch, Shorts, embed, music.youtube.com, or youtu.be URL.
 */
export function extractCanonicalYouTubeVideoId(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (VIDEO_ID_RE.test(value)) return value;

  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    const isYouTube =
      host === 'youtu.be' ||
      host.endsWith('.youtube.com') ||
      host === 'youtube.com' ||
      host.endsWith('.youtube-nocookie.com');
    if (!isYouTube) return null;

    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return VIDEO_ID_RE.test(id) ? id : null;
    }

    const vParam = parsed.searchParams.get('v')?.trim() ?? '';
    if (VIDEO_ID_RE.test(vParam)) return vParam;

    const segments = parsed.pathname.split('/').filter(Boolean);
    const markerIdx = segments.findIndex((seg) => seg === 'shorts' || seg === 'embed' || seg === 'live' || seg === 'v');
    if (markerIdx !== -1 && segments[markerIdx + 1] && VIDEO_ID_RE.test(segments[markerIdx + 1])) {
      return segments[markerIdx + 1];
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeTagValue(raw: string, maxLen = 60): string {
  return raw
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[{}(),*"\\%_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Cleans common YouTube title noise (e.g., "| Official Music Video", "(Full Audio)")
 * to produce a stable exact song-name tag.
 */
export function cleanCanonicalSongTitle(rawTitle: string): string {
  const head = rawTitle.split(/\s*[|•—–]\s*/)[0] ?? rawTitle;
  const stripped = head
    .replace(
      /\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric(?:s|al)?\s*video|hd|4k|8k)|full\s*(?:video|audio|song)|lyric(?:s|al)?(?:\s*video)?|video\s*song|audio\s*song|hd|4k|8k|ft\.?[^)\]]*|feat\.?[^)\]]*)\s*[\)\]]/gi,
      ' '
    )
    .replace(/\b(?:official\s*(?:music\s*)?(?:video|audio)|full\s*(?:video|audio|song)|lyric(?:s|al)?\s*(?:video|song)?|8k|4k|hd)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalizeTagValue(stripped || rawTitle, 60);
}

export function parseSongQueryHints(rawQuery: string): SongQueryHints {
  const normalized = normalizeTagValue(rawQuery, 120);
  const wantsRemix = /\b(remix|mashup|dj\s*edit|club\s*mix|rework|flip)\b/.test(normalized);

  let requestedVersion: SongVersion | null = null;
  if (/\bsuper\s*slowed\b|\bultra\s*slowed\b/.test(normalized)) {
    requestedVersion = 'super_slowed';
  } else if (/\bslowed\b|\breverb\b/.test(normalized)) {
    requestedVersion = 'slowed';
  } else if (/\bsped\s*up\b|\bfast\s*version\b|\bnightcore\b|\bfast\b/.test(normalized)) {
    requestedVersion = 'fast';
  } else if (/\blofi\b|\blo\s*fi\b/.test(normalized)) {
    requestedVersion = 'lofi';
  } else if (/\bacoustic\b|\bunplugged\b/.test(normalized)) {
    requestedVersion = 'acoustic';
  } else if (/\binstrumental\b|\bkaraoke\b/.test(normalized)) {
    requestedVersion = 'instrumental';
  } else if (/\blive\s*(?:performance|version|concert|session)\b/.test(normalized)) {
    requestedVersion = 'live';
  } else if (wantsRemix) {
    requestedVersion = 'remix';
  } else if (/\boriginal\b|\bnormal\s*version\b/.test(normalized)) {
    requestedVersion = 'normal';
  }

  return {
    normalized,
    wantsRemix,
    requestedVersion,
    hasVariantCue: wantsRemix || requestedVersion !== null,
  };
}

function finalizeTagList(params: {
  exactTitleTag: string;
  artistName: string;
  isRemix: boolean;
  version: SongVersion;
  extraTags?: string[];
  queryHint?: string;
}): string[] {
  const out: string[] = [];
  const push = (raw?: string) => {
    const clean = raw ? normalizeTagValue(raw, 60) : '';
    if (clean && clean.length >= 2 && !out.includes(clean)) {
      out.push(clean);
    }
  };

  push(params.exactTitleTag);
  if (params.isRemix) push('remix');
  if (params.version && params.version !== 'normal') {
    push(params.version.replace('_', ' '));
  }
  push(params.artistName);
  for (const tag of params.extraTags ?? []) {
    if (out.length >= 8) break;
    push(tag);
  }
  if (out.length < 8 && params.queryHint) {
    push(params.queryHint);
  }
  return out.slice(0, 8);
}

export function inferSongTagsFallback(track: Track, searchQuery?: string): GeneratedSongTags {
  const combined = `${track.title} ${track.artist} ${track.description ?? ''}`.toLowerCase();
  const isRemix = /\b(remix|mashup|dj\s*mix|dj\s*edit|club\s*mix|flip|rework)\b/.test(combined);

  let version: SongVersion = 'normal';
  if (/\bsuper\s*slowed\b|\bultra\s*slowed\b/.test(combined)) version = 'super_slowed';
  else if (/\bslowed\b/.test(combined)) version = 'slowed';
  else if (/\bsped\s*up\b|\bnightcore\b|\bfast\s*version\b/.test(combined)) version = 'fast';
  else if (/\blofi\b|\blo-fi\b/.test(combined)) version = 'lofi';
  else if (/\bacoustic\b|\bunplugged\b/.test(combined)) version = 'acoustic';
  else if (/\binstrumental\b|\bkaraoke\b/.test(combined)) version = 'instrumental';
  else if (/\blive\s*(?:performance|concert|session|version)\b/.test(combined)) version = 'live';
  else if (isRemix) version = 'remix';

  const exactTitleTag = cleanCanonicalSongTitle(track.title);
  const queryHint = searchQuery ? normalizeTagValue(searchQuery, 60) : undefined;

  return {
    exactTitleTag,
    isRemix,
    version,
    tags: finalizeTagList({
      exactTitleTag,
      artistName: track.artist,
      isRemix,
      version,
      queryHint,
    }),
    source: 'fallback',
  };
}

const SONG_TAGGER_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      index: { type: 'integer', description: '0-based index of the song in the input list.' },
      exactTitle: {
        type: 'string',
        description: 'Clean lowercase song name only (no "| Official Video", "8K", "Lyrics", etc.).',
      },
      isRemix: {
        type: 'boolean',
        description: 'True only if this track is a remix, mashup, DJ edit, or flip.',
      },
      version: {
        type: 'string',
        enum: ['normal', 'slowed', 'super_slowed', 'fast', 'remix', 'lofi', 'live', 'acoustic', 'instrumental', 'other'],
      },
      extraTags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to 3 short lowercase tags (e.g., primary artist/singer, language/genre, or variant).',
      },
    },
    required: ['index', 'exactTitle', 'isRemix', 'version', 'extraTags'],
  },
};

/**
 * Generates clean structured tags for newly fetched YouTube tracks in a single batched
 * server-side Gemini call, falling back gracefully to deterministic metadata rules.
 */
export async function generateSongTagsWithAI(
  tracks: Track[],
  searchQuery: string
): Promise<{ tagMap: Map<string, GeneratedSongTags>; log: string }> {
  const tagMap = new Map<string, GeneratedSongTags>();
  if (tracks.length === 0) {
    return { tagMap, log: '[AI TAG] skipped=empty_tracks' };
  }

  // Always seed fallback map first so every track has valid tags even if AI call fails
  for (const track of tracks) {
    tagMap.set(track.providerTrackId, inferSongTagsFallback(track, searchQuery));
  }

  if (!isGeminiConfigured()) {
    return {
      tagMap,
      log: `[AI TAG FALLBACK] q="${normalizeTagValue(searchQuery, 60)}" count=${tracks.length} reason=gemini_not_configured`,
    };
  }

  const lines = tracks.map((t, idx) => {
    const desc = t.description ? t.description.slice(0, 180) : '';
    const dur = t.durationSec > 0 ? `${Math.round(t.durationSec)}s` : 'unknown';
    return `${idx}. title="${t.title.slice(0, 160)}" | channel="${t.artist.slice(0, 80)}" | duration=${dur}${desc ? ` | desc="${desc}"` : ''}`;
  });

  const systemInstruction = [
    'You tag songs for a shared music catalog database.',
    'Keep tags minimal, clean, and lowercase.',
    'For each song return:',
    '- exactTitle: clean song name only (remove "Official Video", "Lyrics", "Full Audio", "4K/8K", channel names).',
    '- isRemix: true if remix, mashup, DJ edit, club mix, or flip; otherwise false.',
    '- version: pick one of normal, slowed, super_slowed, fast, remix, lofi, live, acoustic, instrumental, other.',
    '- extraTags: up to 3 short lowercase tags (primary singer/artist, obvious mood/genre, or language).',
  ].join('\n');

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: `Search query: "${searchQuery.slice(0, 100)}"\n\nSongs:\n${lines.join('\n')}`,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SONG_TAGGER_SCHEMA,
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      return {
        tagMap,
        log: `[AI TAG FALLBACK] q="${normalizeTagValue(searchQuery, 60)}" count=${tracks.length} reason=empty_ai_response`,
      };
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return {
        tagMap,
        log: `[AI TAG FALLBACK] q="${normalizeTagValue(searchQuery, 60)}" count=${tracks.length} reason=invalid_ai_json`,
      };
    }

    let aiTaggedCount = 0;
    const queryHint = normalizeTagValue(searchQuery, 60);

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const idx = typeof entry.index === 'number' && Number.isInteger(entry.index) ? entry.index : -1;
      if (idx < 0 || idx >= tracks.length) continue;

      const track = tracks[idx];
      const fallback = tagMap.get(track.providerTrackId) ?? inferSongTagsFallback(track, searchQuery);
      const exactTitleTag =
        typeof entry.exactTitle === 'string' && entry.exactTitle.trim()
          ? normalizeTagValue(entry.exactTitle, 60)
          : fallback.exactTitleTag;
      const isRemix = typeof entry.isRemix === 'boolean' ? entry.isRemix : fallback.isRemix;
      const rawVersion = typeof entry.version === 'string' ? entry.version.trim().toLowerCase() : '';
      const version: SongVersion = ALLOWED_VERSIONS.has(rawVersion as SongVersion)
        ? (rawVersion as SongVersion)
        : isRemix
        ? 'remix'
        : fallback.version;
      const extraTags = Array.isArray(entry.extraTags)
        ? entry.extraTags.filter((x): x is string => typeof x === 'string').slice(0, 3)
        : [];

      tagMap.set(track.providerTrackId, {
        exactTitleTag,
        isRemix,
        version,
        tags: finalizeTagList({
          exactTitleTag,
          artistName: track.artist,
          isRemix,
          version,
          extraTags,
          queryHint,
        }),
        source: 'ai',
      });
      aiTaggedCount += 1;
    }

    return {
      tagMap,
      log: `[AI TAG] q="${normalizeTagValue(searchQuery, 60)}" tagged=${aiTaggedCount}/${tracks.length}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      tagMap,
      log: `[AI TAG FALLBACK] q="${normalizeTagValue(searchQuery, 60)}" count=${tracks.length} error="${normalizeTagValue(msg, 120)}"`,
    };
  }
}
