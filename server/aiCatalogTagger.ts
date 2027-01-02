import { GoogleGenAI } from '@google/genai';
import { getGeminiApiKey } from './env.ts';
import { derivePlaylistRemixClassification } from '../shared/fuzzySearch.ts';

export type TrackRemixType = 'normal' | 'remix';
export type PlaylistRemixType = 'normal' | 'remix' | 'semi';
export type AiTaggingStatus = 'verified' | 'unconfigured' | 'error';

export interface AiTrackVerificationInput {
  videoId: string;
  title: string;
  artistName: string;
  description?: string | null;
  durationSec?: number | null;
}

export interface AiTrackVerificationResult {
  videoId: string;
  isValidSong: boolean;
  songName: string;
  type: TrackRemixType;
  tags: string[];
  reason?: string;
}

export interface VerifyTracksResponse {
  status: AiTaggingStatus;
  error?: string;
  results: AiTrackVerificationResult[];
}

export interface ClassifyPlaylistResponse {
  status: AiTaggingStatus;
  error?: string;
  mood: string;
  artist: string;
  remix: PlaylistRemixType;
  tags: string[];
}

const TRACK_VERIFY_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          videoId: { type: 'string' },
          isValidSong: { type: 'boolean' },
          songName: { type: 'string' },
          type: { type: 'string', enum: ['normal', 'remix'] },
          tags: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
        },
        required: ['videoId', 'isValidSong', 'songName', 'type', 'tags'],
      },
    },
  },
  required: ['items'],
};

const PLAYLIST_TAGS_SCHEMA = {
  type: 'object',
  properties: {
    mood: { type: 'string' },
    artist: { type: 'string' },
    remix: { type: 'string', enum: ['normal', 'remix', 'semi'] },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['mood', 'artist', 'remix', 'tags'],
};

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function extractText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string }>;
  };
  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj?.outputs)) {
    return obj.outputs
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function safeJsonParse<T>(raw: string): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        return null;
      }
    }
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function cleanSongNameFallback(rawTitle: string): string {
  const cleaned = (rawTitle || '')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(
      /\s*\((?:official[^)]*|music video|lyric(?:s| video)?|audio(?: only)?|visualizer|hd|4k|hq|full song|full video|video song|remaster(?:ed)?|explicit)\)\s*/gi,
      ' ',
    )
    .replace(/\s*\|\s*.*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const dashIdx = cleaned.indexOf(' - ');
  if (dashIdx > 1 && dashIdx < 50) {
    const right = cleaned.slice(dashIdx + 3).trim();
    if (right) return right.slice(0, 120);
  }
  return (cleaned || rawTitle || 'Untitled').trim().slice(0, 120);
}

/**
 * Uses Gemini (`gemini-helium` via Interactions API) to:
 *   1. Verify each video is a genuine music song (and matches the search query if provided).
 *   2. Produce a clean, accurate `song_name` tag.
 *   3. Classify `type` strictly as `'normal'` or `'remix'`.
 *   4. Return concise mood/genre search tags.
 *
 * Clearly reports `'unconfigured'` or `'error'` when GEMINI_API_KEY is absent or fails
 * (never fakes `ai_verified: true`).
 */
export async function verifyAndTagTracksWithAI(
  tracks: AiTrackVerificationInput[],
  options: { searchQuery?: string } = {},
): Promise<VerifyTracksResponse> {
  if (tracks.length === 0) {
    return { status: 'verified', results: [] };
  }

  const ai = createGeminiClient();
  if (!ai) {
    return {
      status: 'unconfigured',
      error: 'GEMINI_API_KEY is not configured on the server.',
      results: [],
    };
  }

  const CHUNK_SIZE = 25;
  const MAX_AI_TRACKS = 50; // Bound latency for huge playlists; remaining tracks fall back cleanly
  const AI_TIMEOUT_MS = 15_000;
  const tracksToCheck = tracks.slice(0, MAX_AI_TRACKS);
  const chunks: AiTrackVerificationInput[][] = [];
  for (let i = 0; i < tracksToCheck.length; i += CHUNK_SIZE) {
    chunks.push(tracksToCheck.slice(i, i + CHUNK_SIZE));
  }

  const allResults: AiTrackVerificationResult[] = [];
  let firstError: string | undefined;

  const processChunk = async (chunk: AiTrackVerificationInput[]): Promise<AiTrackVerificationResult[]> => {
    const lines = chunk
      .map((t, idx) => {
        const desc = (t.description || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        return [
          `${idx + 1}. videoId="${t.videoId}"`,
          `title="${t.title.replace(/"/g, "'")}"`,
          `artist="${t.artistName.replace(/"/g, "'")}"`,
          t.durationSec ? `duration=${t.durationSec}s` : '',
          desc ? `desc="${desc.replace(/"/g, "'")}"` : '',
        ]
          .filter(Boolean)
          .join(' | ');
      })
      .join('\n');

    const queryRule = options.searchQuery
      ? `User search query: "${options.searchQuery}". Mark isValidSong=false if a video is NOT a song, OR is clearly an unrelated/wrong song that doesn't reasonably match the query (be tolerant of spelling mistakes, Hinglish transliteration, or remixes of that song).`
      : 'Mark isValidSong=false ONLY if a video is NOT a music song/track (e.g. tutorial, podcast, news clip, reaction, vlog, comedy skit, movie trailer, shorts/meme). Keep all genuine songs, acoustic versions, slowed/reverb, and remixes.';

    const prompt = `${queryRule}

For EVERY video below, output one JSON object inside "items":
- videoId: exact videoId string
- isValidSong: true or false
- songName: clean, accurate song name (strip "(Official Video)", "[4K]", channel names, lyrics/audio suffixes)
- type: strictly "normal" or "remix" (use "remix" for remix, flip, mashup, slowed+reverb, nightcore, DJ edit, lofi remix, rework; use "normal" for original studio, lyric video, official audio, acoustic, live)
- tags: 2 to 5 concise lowercase tags (e.g. ["hindi", "romantic", "sad"])
- reason: short 3-8 word explanation

Videos:
${lines}`;

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        system_instruction:
          'You are a strict music catalog curator. Verify each YouTube video is a genuine song, clean its songName, classify type as strictly "normal" or "remix", and return valid JSON only.',
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: TRACK_VERIFY_SCHEMA,
        },
      }),
      AI_TIMEOUT_MS,
      'AI track verification',
    );

    const parsed = safeJsonParse<{
      items?: Array<{
        videoId?: string;
        isValidSong?: boolean;
        songName?: string;
        type?: string;
        tags?: string[];
        reason?: string;
      }>;
    }>(extractText(interaction));

    if (!parsed || !Array.isArray(parsed.items)) {
      throw new Error('AI verification returned malformed JSON.');
    }

    const byId = new Map<string, (typeof parsed.items)[number]>();
    for (const item of parsed.items) {
      if (item?.videoId) byId.set(String(item.videoId).trim(), item);
    }

    const chunkOut: AiTrackVerificationResult[] = [];
    for (const orig of chunk) {
      const match = byId.get(orig.videoId);
      if (!match) continue;
      const normalizedType: TrackRemixType =
        String(match.type || '').toLowerCase() === 'remix' ? 'remix' : 'normal';
      const cleanName = (match.songName || '').trim() || cleanSongNameFallback(orig.title);
      const cleanTags = Array.isArray(match.tags)
        ? Array.from(
            new Set(
              match.tags
                .map((tag) => String(tag).trim().toLowerCase().slice(0, 40))
                .filter(Boolean),
            ),
          ).slice(0, 6)
        : [];
      chunkOut.push({
        videoId: orig.videoId,
        isValidSong: Boolean(match.isValidSong),
        songName: cleanName.slice(0, 120),
        type: normalizedType,
        tags: cleanTags,
        reason: match.reason ? String(match.reason).slice(0, 120) : undefined,
      });
    }
    return chunkOut;
  };

  // Run chunks in parallel (at most 2 chunks for 50 tracks -> max 15s wall time)
  const settled = await Promise.allSettled(chunks.map((c) => processChunk(c)));
  for (const res of settled) {
    if (res.status === 'fulfilled') {
      allResults.push(...res.value);
    } else if (!firstError) {
      firstError = res.reason instanceof Error ? res.reason.message : 'AI verification failed.';
    }
  }

  if (allResults.length === 0 && firstError) {
    return {
      status: 'error',
      error: firstError,
      results: [],
    };
  }

  return {
    status: firstError ? 'error' : 'verified',
    ...(firstError ? { error: firstError } : {}),
    results: allResults,
  };
}

/**
 * Uses Gemini (`gemini-helium` via Interactions API) to generate & verify playlist tags:
 *   - mood: overall vibe/mood (e.g. "romantic", "sad", "chill", "energetic", "devotional")
 *   - artist: specific primary artist name OR "mixed" for compilation playlists
 *   - remix: strictly "normal" | "remix" | "semi" (enforced deterministically from inner track types!)
 *   - tags: concise lowercase tag array including mood, artist, and remix classification
 */
export async function classifyPlaylistTagsWithAI(input: {
  title: string;
  description?: string | null;
  tracks: Array<{ songName: string; artistName: string; type: TrackRemixType }>;
}): Promise<ClassifyPlaylistResponse> {
  const deterministicRemix = derivePlaylistRemixClassification(
    input.tracks.map((t) => t.type),
  );

  // Compute deterministic artist hint so single-artist vs mixed is accurate
  const artistCounts = new Map<string, number>();
  for (const t of input.tracks) {
    const primary = (t.artistName || '')
      .split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0]
      ?.replace(/\s*-\s*topic\s*$/i, '')
      .trim();
    if (!primary || /^unknown/i.test(primary) || /^various/i.test(primary)) continue;
    const key = primary.toLowerCase();
    artistCounts.set(key, (artistCounts.get(key) || 0) + 1);
  }
  const sortedArtists = Array.from(artistCounts.entries()).sort((a, b) => b[1] - a[1]);
  const topArtistDominates =
    input.tracks.length > 0 &&
    sortedArtists.length > 0 &&
    sortedArtists[0][1] / input.tracks.length >= 0.7;
  const fallbackArtist = topArtistDominates ? sortedArtists[0][0] : 'mixed';

  const ai = createGeminiClient();
  if (!ai) {
    return {
      status: 'unconfigured',
      error: 'GEMINI_API_KEY is not configured on the server.',
      mood: '',
      artist: fallbackArtist,
      remix: deterministicRemix,
      tags: Array.from(new Set([fallbackArtist, deterministicRemix].filter(Boolean))),
    };
  }

  const sampleTracks = input.tracks
    .slice(0, 40)
    .map((t, idx) => `${idx + 1}. "${t.songName}" — ${t.artistName} [${t.type}]`)
    .join('\n');

  const prompt = `Analyze this music playlist and generate accurate metadata tags.

Playlist title: "${input.title.replace(/"/g, "'")}"
${input.description ? `Description: "${input.description.replace(/\s+/g, ' ').trim().slice(0, 260)}"` : ''}
Track breakdown (remix classification computed from tracks is "${deterministicRemix}"):
${sampleTracks || '(no tracks yet)'}

Return JSON with:
- mood: concise overall vibe/mood (1-3 lowercase words, e.g. "late night sad", "romantic", "gym phonk", "chill lofi", "bhakti")
- artist: the primary artist name if >=70% of tracks are by that artist, otherwise strictly "mixed"
- remix: strictly "${deterministicRemix}" (use "normal" for all normal tracks, "remix" for all remixes, "semi" if both normal and remix exist)
- tags: 3 to 7 concise lowercase discovery tags (language, genre, mood, vibe)`;

  try {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        system_instruction:
          'You are a music curator classifying playlists with accurate mood, artist focus, and remix status. Respond in JSON only.',
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: PLAYLIST_TAGS_SCHEMA,
        },
      }),
      12_000,
      'AI playlist tagging',
    );

    const parsed = safeJsonParse<{
      mood?: string;
      artist?: string;
      remix?: string;
      tags?: string[];
    }>(extractText(interaction));

    if (!parsed) {
      return {
        status: 'error',
        error: 'AI playlist tagging returned malformed JSON.',
        mood: '',
        artist: fallbackArtist,
        remix: deterministicRemix,
        tags: Array.from(new Set([fallbackArtist, deterministicRemix].filter(Boolean))),
      };
    }

    const mood = (parsed.mood || '').trim().toLowerCase().slice(0, 60);
    const artist = (parsed.artist || fallbackArtist).trim().slice(0, 80) || 'mixed';
    const tags = Array.from(
      new Set(
        [
          ...(Array.isArray(parsed.tags)
            ? parsed.tags.map((t) => String(t).trim().toLowerCase().slice(0, 40))
            : []),
          mood,
          artist.toLowerCase(),
          deterministicRemix,
        ].filter(Boolean),
      ),
    ).slice(0, 12);

    return {
      status: 'verified',
      mood,
      artist,
      // Always enforce deterministic remix rule from verified inner track types
      remix: deterministicRemix,
      tags,
    };
  } catch (err) {
    return {
      status: 'error',
      error: err instanceof Error ? err.message : 'AI playlist tagging failed.',
      mood: '',
      artist: fallbackArtist,
      remix: deterministicRemix,
      tags: Array.from(new Set([fallbackArtist, deterministicRemix].filter(Boolean))),
    };
  }
}
