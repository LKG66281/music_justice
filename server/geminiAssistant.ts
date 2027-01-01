import { GoogleGenAI } from '@google/genai';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function extractInteractionText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string }>;
  };
  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj?.outputs)) {
    const joined = obj.outputs
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .join('')
      .trim();
    if (joined) return joined;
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

const ASSISTANT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    moods: { type: 'array', items: { type: 'string' } },
    genres: { type: 'array', items: { type: 'string' } },
    searchQueries: { type: 'array', items: { type: 'string' } },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          query: { type: 'string' },
          provider: { type: 'string' },
          command: { type: 'string' },
          robotAction: { type: 'string' },
          value: { type: 'number' },
          groupName: { type: 'string' },
          username: { type: 'string' },
          usernames: { type: 'array', items: { type: 'string' } },
          roomSlot: { type: 'number' },
          roomTitle: { type: 'string' },
          roomTarget: { type: 'string' },
          playNow: { type: 'boolean' },
          message: { type: 'string' },
          shareCurrentTrack: { type: 'boolean' },
          screen: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          playlistName: { type: 'string' },
          songs: { type: 'array', items: { type: 'string' } },
        },
        required: ['type'],
      },
    },
    playlistDraft: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        targetEnergy: { type: 'string' },
        recommendedTrackCount: { type: 'number' },
      },
    },
  },
  required: ['reply', 'moods', 'genres', 'searchQueries', 'actions'],
};

const PICK_TRACK_SCHEMA = {
  type: 'object',
  properties: {
    chosenIndex: { type: 'number' },
    reason: { type: 'string' },
    needsClarification: { type: 'boolean' },
    clarificationQuestion: { type: 'string' },
    options: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'number' },
          label: { type: 'string' },
        },
        required: ['index', 'label'],
      },
    },
  },
  required: ['chosenIndex', 'reason', 'needsClarification'],
};

export async function runMusicAssistant(payload: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  playerContext?: Record<string, unknown>;
  tasteSummary?: string;
  tasteWeights?: Record<string, number>;
}) {
  const ai = getGeminiClient();

  const historyLines = (payload.history || [])
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.text || '').slice(0, 400)}`)
    .join('\n');

  const systemInstruction = `You are Justice AI, the music DJ & social companion inside the JUSTICE x KOVA music app.
The app uses KOVA's multi-source music fetching engine (JioSaavn, Audius, Archive.org, Deezer, iTunes, YouTube Music) to search and stream real full-length tracks, plus Justice's private chat groups, 2 private group listening rooms, public live listening rooms, playlists, and robot mascot.
Respond warmly, concisely, and naturally in the user's language (English/Hinglish/Hindi).
Return structured JSON matching the schema with executable actions when the user asks you to do something:
- search_and_play (with query, optional provider)
- search_only (with query)
- add_to_queue (with query)
- control_playback (command: play | pause | next | previous | toggle_shuffle | mute | unmute | set_volume | clear_queue)
- like_current_track / check_liked / remove_liked
- navigate (screen: home | search | discover | library | social | profile | about)
- create_playlist (title, description, songs[])
- add_to_playlist (playlistName, query or songs[])
- play_playlist (playlistName)
- create_group (groupName, description, usernames[])
- send_group_message (groupName, message, shareCurrentTrack)
- switch_group (groupName)
- join_group_room (roomSlot: 1 or 2)
- create_live_room (roomTitle, description, query)
- join_live_room (roomTitle)
- send_live_room_message (message, shareCurrentTrack)
- dance_robot / control_robot (robotAction: dance | wave | jump | vibe | chill | idle | hide | show)
Include 2-4 crisp searchQueries for discovering songs matching the user's vibe even when they only ask for recommendations. Never invent fake URLs.`;

  const userPrompt = [
    `Current app state JSON:\n${JSON.stringify(payload.playerContext || {}, null, 0)}`,
    payload.tasteSummary ? `Listener taste summary: ${payload.tasteSummary}` : '',
    historyLines ? `Recent conversation:\n${historyLines}` : '',
    `User message: ${payload.message}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: userPrompt,
    system_instruction: systemInstruction,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: ASSISTANT_SCHEMA,
    },
  });

  const text = extractInteractionText(interaction);
  const parsed = safeJsonParse<{
    reply?: string;
    moods?: string[];
    genres?: string[];
    searchQueries?: string[];
    actions?: Array<Record<string, unknown>>;
    playlistDraft?: {
      title: string;
      description: string;
      targetEnergy: string;
      recommendedTrackCount: number;
    };
  }>(text);

  if (!parsed || !parsed.reply) {
    return {
      reply: text || 'I heard you — try asking me to play a song, build a playlist, or start a live room.',
      moods: [],
      genres: [],
      searchQueries: [],
      actions: [],
      toolStatus: 'ready',
      providerConnected: true,
    };
  }

  return {
    reply: parsed.reply,
    moods: Array.isArray(parsed.moods) ? parsed.moods.slice(0, 6) : [],
    genres: Array.isArray(parsed.genres) ? parsed.genres.slice(0, 6) : [],
    searchQueries: Array.isArray(parsed.searchQueries) ? parsed.searchQueries.slice(0, 5) : [],
    actions: Array.isArray(parsed.actions) ? parsed.actions.slice(0, 8) : [],
    playlistDraft: parsed.playlistDraft,
    toolStatus: 'connected',
    providerConnected: true,
  };
}

export async function runPickTrackWithAI(payload: {
  userRequest: string;
  query: string;
  tasteSummary?: string;
  allowClarification?: boolean;
  candidates: Array<{
    index: number;
    title: string;
    artist: string;
    album?: string;
    genre?: string;
    providerId: string;
    durationSec?: number;
    isLive?: boolean;
    isRemix?: boolean;
    version?: string;
    tags?: string[];
    description?: string;
  }>;
}) {
  const ai = getGeminiClient();
  const candidateLines = payload.candidates
    .slice(0, 12)
    .map((c) => {
      const parts = [
        `${c.index}. "${c.title}" by ${c.artist}`,
        `[provider: ${c.providerId}]`,
        c.version ? `[version: ${c.version}]` : '',
        c.durationSec ? `[${c.durationSec}s]` : '',
        c.isRemix ? '(remix)' : '',
        c.isLive ? '(live)' : '',
        Array.isArray(c.tags) && c.tags.length > 0 ? `tags=${c.tags.slice(0, 6).join(',')}` : '',
        c.description ? `desc="${c.description.replace(/\s+/g, ' ').trim().slice(0, 100)}"` : '',
      ].filter(Boolean);
      return parts.join(' ');
    })
    .join('\n');

  const prompt = `User asked: "${payload.userRequest}" (search query: "${payload.query}").
${payload.tasteSummary ? `Listener taste: ${payload.tasteSummary}` : ''}
Candidates (from all music providers — do NOT blindly assume one provider is always right):
${candidateLines}

Evaluate title, artist, provider, version, duration, remix/live flags, tags, and description across ALL candidates.
Choose the candidate MOST LIKELY to be the actual/original song the user asked for:
- Prefer the original studio release by the real artist (avoid covers, karaoke, slowed/reverb, nightcore, fan remixes, mashups, lyric-line replies, or unrelated uploads from any provider unless the user explicitly requested that version).
- If two candidates are both genuinely the exact original recording, prefer the cleaner/more authentic metadata and standard full song duration (~120–360s when applicable).
Return JSON only.`;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction:
      'You are an expert music librarian. Evaluate every candidate from every provider (YouTube, SoundCloud, Audius, Jamendo, JioSaavn, Deezer, iTunes, etc.) objectively and select the single best match that is the actual/original song requested by the user.',
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: PICK_TRACK_SCHEMA,
    },
  });

  const parsed = safeJsonParse<{
    chosenIndex?: number;
    reason?: string;
    needsClarification?: boolean;
    clarificationQuestion?: string;
    options?: Array<{ index: number; label: string }>;
  }>(extractInteractionText(interaction));

  const maxIdx = Math.max(0, payload.candidates.length - 1);
  const chosenIndex =
    typeof parsed?.chosenIndex === 'number' && parsed.chosenIndex >= 0 && parsed.chosenIndex <= maxIdx
      ? Math.round(parsed.chosenIndex)
      : 0;

  return {
    chosenIndex,
    reason: parsed?.reason || 'Best matching studio version.',
    needsClarification: Boolean(payload.allowClarification && parsed?.needsClarification),
    clarificationQuestion: parsed?.clarificationQuestion,
    options: parsed?.options,
  };
}
