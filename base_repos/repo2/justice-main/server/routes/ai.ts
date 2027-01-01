import { Router } from 'express';
import { getGeminiClient, isGeminiConfigured } from '../gemini.ts';
import { providerRegistry } from '../providers/registry.ts';
import { searchMusic } from '../providers/searchMusic.ts';
import type { Track } from '../../src/types/music.ts';

export const aiRouter = Router();

interface AssistantRequestBody {
  message?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  playerContext?: {
    isPlaying: boolean;
    currentTitle: string | null;
    currentArtist?: string | null;
    isDemoSynth: boolean;
    volumePercent?: number;
    queueCount?: number;
    queueTitles?: string[];
    likedCount?: number;
    likedTitles?: string[];
    playlistNames?: string[];
    playlistsSummary?: Array<{ title: string; trackCount: number; tracks: string[] }>;
    chatGroupNames?: string[];
    activeGroupName?: string | null;
    activeGroupRooms?: Array<{ slot: 1 | 2; name: string; currentTitle: string | null; queueCount: number }>;
    liveRoomNames?: string[];
    activeRoomSummary?: {
      kind: 'group' | 'live';
      title: string;
      groupName?: string;
      slot?: 1 | 2;
      currentTitle: string | null;
      isPlaying: boolean;
      queueTitles: string[];
    } | null;
    activeScreen?: string;
  };
  tasteSummary?: string;
  tasteWeights?: Record<string, number>;
}

function formatMoodWeightsContext(weights?: Record<string, number>): string {
  if (!weights || typeof weights !== 'object') return '';
  const entries = Object.entries(weights)
    .filter(([, val]) => typeof val === 'number' && Number.isFinite(val) && val > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  if (entries.length === 0) return '';
  return entries
    .map(([key, val]) => `${key.replace(/_/g, ' ')}: ${Math.round(val * 100)}%`)
    .join(', ');
}

const ASSISTANT_TOOLS = [
  {
    type: 'function' as const,
    name: 'search_catalogue',
    description:
      'Search Justice music providers right now on the server to inspect real playable songs, artists, or live radio stations before replying or recommending.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Song title, artist, genre, or mood query.' },
        provider: {
          type: 'string',
          enum: ['all', 'audius', 'jamendo', 'youtube', 'archive', 'radio'],
        },
        limit: { type: 'integer', description: 'Max number of results to inspect (1-10).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'play_song',
    description:
      'Search for a specific song, artist, or mood and start playing the best match immediately (single song in queue).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Song title and/or artist to search and play.' },
        provider: {
          type: 'string',
          enum: ['all', 'audius', 'jamendo', 'youtube', 'archive', 'radio'],
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_songs',
    description: 'Open the Search screen and show results for a query without auto-playing.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to display.' },
        provider: {
          type: 'string',
          enum: ['all', 'audius', 'jamendo', 'youtube', 'archive', 'radio'],
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'queue_songs',
    description:
      'Search and add one or more songs to the personal playback queue. Use queue_songs_in_room instead when targeting a private group music room or public live room.',
    parameters: {
      type: 'object',
      properties: {
        songs: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more song queries (title/artist) to add to the personal playback queue.',
        },
        provider: {
          type: 'string',
          enum: ['all', 'audius', 'jamendo', 'youtube', 'archive', 'radio'],
        },
      },
      required: ['songs'],
    },
  },
  {
    type: 'function' as const,
    name: 'clear_personal_queue',
    description: 'Clear upcoming songs from the personal playback queue.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'control_playback',
    description: 'Control global music playback state (play, pause, next, previous, shuffle, mute, unmute, volume).',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: ['play', 'pause', 'next', 'previous', 'toggle_shuffle', 'mute', 'unmute', 'set_volume'],
        },
        value: { type: 'number', description: 'Volume percentage 0..100 when command is set_volume.' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'manage_liked_songs',
    description: 'Check if a song is in Liked Songs, remove a song from Liked Songs, or toggle like on the current track.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['check_liked', 'remove_liked', 'like_current_track'],
        },
        query: { type: 'string', description: 'Song title/artist for check_liked or remove_liked.' },
      },
      required: ['action'],
    },
  },
  {
    type: 'function' as const,
    name: 'manage_playlist',
    description:
      'Create, play, open, rename, delete, merge, add songs to, remove songs from, or reorder songs inside saved playlists.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'create_playlist',
            'add_to_playlist',
            'play_playlist',
            'open_playlist',
            'rename_playlist',
            'delete_playlist',
            'merge_playlists',
            'remove_from_playlist',
            'reorder_playlist',
          ],
        },
        playlistName: { type: 'string', description: 'Existing saved playlist title to target.' },
        librarySource: {
          type: 'string',
          enum: ['all', 'playlists', 'favourites', 'local'],
          description:
            'For play_playlist when user asks to play from their library, playlists, favorites/liked songs, or local files without naming a specific track.',
        },
        title: { type: 'string', description: 'New playlist title for create_playlist, rename_playlist, or merge_playlists.' },
        description: { type: 'string', description: 'Optional playlist description.' },
        songs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Songs to add or remove.',
        },
        sourcePlaylists: {
          type: 'array',
          items: { type: 'string' },
          description: 'Two or more saved playlist names for merge_playlists.',
        },
        deleteSources: { type: 'boolean', description: 'For merge_playlists: delete originals after merge.' },
        reorderMode: {
          type: 'string',
          enum: ['move', 'swap', 'shuffle', 'reverse', 'move_first_to_last', 'move_last_to_first'],
        },
        query: { type: 'string', description: 'Song title when moving or swapping by name.' },
        fromPosition: { type: 'integer', description: '1-based source position (-1 = last).' },
        toPosition: { type: 'integer', description: '1-based target position (-1 = last, 1 = top).' },
        moveBy: { type: 'integer', description: 'Relative move offset (-1 = up, +1 = down).' },
      },
      required: ['action'],
    },
  },
  {
    type: 'function' as const,
    name: 'create_chat_group',
    description: 'Create a new private chat group (with 2 private music rooms included) and optionally invite friends by @username.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the new chat group.' },
        description: { type: 'string', description: 'Optional short description.' },
        usernames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of friend @usernames to add right away.',
        },
      },
      required: ['name'],
    },
  },
  {
    type: 'function' as const,
    name: 'add_group_member',
    description: 'Invite/add a friend by their @username to an existing private chat group.',
    parameters: {
      type: 'object',
      properties: {
        groupName: { type: 'string', description: 'Target chat group name (defaults to active group).' },
        username: { type: 'string', description: 'Friend @username to add.' },
      },
      required: ['username'],
    },
  },
  {
    type: 'function' as const,
    name: 'switch_group',
    description: 'Open Social & Groups and switch the active chat group.',
    parameters: {
      type: 'object',
      properties: {
        groupName: { type: 'string', description: 'Name of the chat group to open.' },
      },
      required: ['groupName'],
    },
  },
  {
    type: 'function' as const,
    name: 'send_group_message',
    description:
      'Send a text message, attach the currently playing song, or search & share a specific track card in a private chat group.',
    parameters: {
      type: 'object',
      properties: {
        groupName: { type: 'string', description: 'Chat group name (defaults to active or first group).' },
        message: { type: 'string', description: 'Message text to send.' },
        shareCurrentTrack: { type: 'boolean', description: 'Attach the currently playing song.' },
        query: { type: 'string', description: 'Optional song title/artist to search and attach as a playable track card.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'join_group_room',
    description:
      'Open and join Music Room 1 or Music Room 2 inside a private chat group to listen in sync with group members.',
    parameters: {
      type: 'object',
      properties: {
        groupName: { type: 'string', description: 'Target chat group name (defaults to active/first group).' },
        roomSlot: { type: 'integer', enum: [1, 2], description: 'Which private music room to join (1 or 2).' },
      },
      required: ['roomSlot'],
    },
  },
  {
    type: 'function' as const,
    name: 'create_live_room',
    description:
      'Start a new public worldwide Live Room in Social & Groups where anyone in the world can join, chat, and queue music.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Public live room title.' },
        description: { type: 'string', description: 'Optional description or vibe.' },
        query: { type: 'string', description: 'Optional first song to search and start playing in the room.' },
      },
      required: ['title'],
    },
  },
  {
    type: 'function' as const,
    name: 'join_live_room',
    description: 'Join an active public worldwide Live Room by title and tune into its synced audio stream.',
    parameters: {
      type: 'object',
      properties: {
        roomTitle: { type: 'string', description: 'Name/title of the public live room (or omit for active/top room).' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'queue_songs_in_room',
    description:
      'Search for song(s) and add them to a shared listening room queue (or play immediately inside the room). Supports private Group Music Room 1/2 and Public Live Rooms.',
    parameters: {
      type: 'object',
      properties: {
        songs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Song titles/artists to search and queue into the room.',
        },
        roomTarget: {
          type: 'string',
          enum: ['active', 'group_room', 'live_room'],
          description: 'Use "active" for whichever room the user is currently in, "group_room" for a chat group room, or "live_room" for a public live room.',
        },
        groupName: { type: 'string', description: 'Chat group name when roomTarget is group_room.' },
        roomSlot: { type: 'integer', enum: [1, 2], description: 'Private group music room slot (1 or 2).' },
        roomTitle: { type: 'string', description: 'Public live room title when roomTarget is live_room.' },
        playNow: { type: 'boolean', description: 'True to start playing the first song immediately in that room; false to append to its queue.' },
      },
      required: ['songs'],
    },
  },
  {
    type: 'function' as const,
    name: 'control_room',
    description:
      'Control playback in the active/target listening room (play idle queue, skip next, clear_queue, or leave). Broadcast rooms are continuous and cannot be paused locally.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: ['play', 'next', 'clear_queue', 'leave'],
        },
        roomTarget: { type: 'string', enum: ['active', 'group_room', 'live_room'] },
        groupName: { type: 'string' },
        roomSlot: { type: 'integer', enum: [1, 2] },
        roomTitle: { type: 'string' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'send_live_room_message',
    description: 'Post a chat message (and optional current or searched song) inside a public Live Room.',
    parameters: {
      type: 'object',
      properties: {
        roomTitle: { type: 'string', description: 'Public live room title (defaults to active live room).' },
        message: { type: 'string', description: 'Chat text to send.' },
        shareCurrentTrack: { type: 'boolean' },
        query: { type: 'string', description: 'Optional song title to search and attach.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'navigate_to',
    description: 'Navigate to a screen in Justice.',
    parameters: {
      type: 'object',
      properties: {
        screen: {
          type: 'string',
          enum: ['home', 'search', 'discover', 'library', 'social', 'profile'],
        },
      },
      required: ['screen'],
    },
  },
  {
    type: 'function' as const,
    name: 'suggest_playlist_draft',
    description: 'Present a clickable Save Draft playlist card when the user asks for a mood/vibe playlist concept.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        targetEnergy: { type: 'string' },
        recommendedTrackCount: { type: 'integer' },
      },
      required: ['title', 'description', 'targetEnergy', 'recommendedTrackCount'],
    },
  },
  {
    type: 'function' as const,
    name: 'play_catalog_playlist',
    description:
      'Resolve and play a shared relational catalog playlist from Supabase (0 YouTube quota). Use for explicit playlist requests (e.g. "workout phonk playlist"), vibe/genre/era requests (e.g. "romantic lo-fi modern songs"), or song-anchored auto-queueing.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Playlist name, youtube_playlist_id, vibe, genre, or context.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional normalized lowercase tags such as workout, phonk, romantic, lofi, remix.',
        },
        seedVideoId: { type: 'string', description: 'Optional canonical 11-char YouTube video_id anchor.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'import_youtube_playlist',
    description:
      'Unwrap and import a YouTube playlist (by ID or URL) into the shared Supabase catalog and start playing it.',
    parameters: {
      type: 'object',
      properties: {
        youtubePlaylistId: { type: 'string', description: 'YouTube playlist ID or playlist URL.' },
        name: { type: 'string', description: 'Optional custom display name.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional normalized tags.',
        },
      },
      required: ['youtubePlaylistId'],
    },
  },
  {
    type: 'function' as const,
    name: 'dance_robot',
    description:
      'Make the Justice robot mascot land on screen and perform a 5-step disco dance when the user says "dance", "bro, dance", "do a dance", or asks the robot to groove.',
    parameters: {
      type: 'object',
      properties: {
        withFriend: {
          type: 'boolean',
          description: 'True if the user wants the robot to dance together with the Girl Robot companion.',
        },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'control_robot_companion',
    description:
      'Control the on-screen Justice Demon Robot mascot and its Girl Robot companion: perform 5-step dances (solo or together), call the Girl Robot friend to stay and hang out, sit together at a coffee table and drink coffee, transform into the Crimson Bird and fly around, return to normal form, dismiss the Girl Robot, or launch mid-screen boss battles (Cyber T-Rex / dinosaur, Katana Boss Robot, Shadow Crow, or Armored Elephant).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'dance',
            'dual_dance',
            'call_friend',
            'coffee_break',
            'transform_bird',
            'normal_form',
            'dismiss_friend',
            'fight_trex',
            'fight_boss',
            'fight_crow',
            'fight_elephant',
          ],
          description:
            'Companion command: dance (5-step solo or partner dance), dual_dance (dance together with Girl Robot), call_friend (summon Girl Robot friend to stay and chill), coffee_break (both robots sit at a pixel coffee table and drink coffee), transform_bird (turn into Crimson Bird), normal_form (revert back to demon robot form), dismiss_friend (send Girl Robot away), fight_trex (duel Cyber T-Rex dinosaur), fight_boss (duel Giant Katana Boss Robot), fight_crow (duel Shadow Crow), fight_elephant (duel Armored Cyber-Elephant).',
        },
        withFriend: {
          type: 'boolean',
          description: 'Optional: true if dancing should summon the Girl Robot partner.',
        },
      },
      required: ['action'],
    },
  },
];

async function runServerCatalogueSearch(
  query: string,
  provider = 'all',
  limit = 6
): Promise<{
  items: Array<{
    title: string;
    artist: string;
    providerId: string;
    genre?: string;
    durationSec: number;
    isLive: boolean;
    isRemix?: boolean;
    version?: string;
    tags?: string[];
  }>;
  debugLogs: string[];
}> {
  const cleanQuery = query.trim().slice(0, 120);
  if (!cleanQuery) return { items: [], debugLogs: [] };
  const safeLimit = Math.max(1, Math.min(10, Math.round(limit)));

  try {
    const result = await searchMusic<Track>({
      query: cleanQuery,
      type: 'tracks',
      provider,
      limit: safeLimit,
      page: 1,
      reason: 'ai_server_tool',
    });
    return {
      items: (result.items ?? []).slice(0, safeLimit).map((t) => ({
        title: t.title,
        artist: t.artist,
        providerId: t.providerId,
        genre: t.genre || undefined,
        durationSec: t.durationSec,
        isLive: Boolean(t.isLive),
        ...(typeof t.isRemix === 'boolean' ? { isRemix: t.isRemix } : {}),
        ...(t.version ? { version: t.version } : {}),
        ...(Array.isArray(t.tags) && t.tags.length > 0 ? { tags: t.tags } : {}),
      })),
      debugLogs: result.debugLogs ?? [],
    };
  } catch {
    return { items: [], debugLogs: [] };
  }
}

function mapToolCallToClientActions(
  name: string,
  args: Record<string, unknown>,
  collectedActions: Array<Record<string, unknown>>,
  state: { playlistDraft?: Record<string, unknown>; searchQueries: string[] }
) {
  switch (name) {
    case 'play_song':
      if (typeof args.query === 'string' && args.query.trim()) {
        const requestedProvider =
          typeof args.provider === 'string' && args.provider.trim() ? args.provider.trim() : 'all';
        collectedActions.push({
          type: 'search_and_play',
          query: args.query.trim(),
          provider: requestedProvider,
        });
      }
      break;

    case 'search_songs':
      if (typeof args.query === 'string' && args.query.trim()) {
        state.searchQueries.push(args.query.trim());
        collectedActions.push({
          type: 'search_only',
          query: args.query.trim(),
          ...(typeof args.provider === 'string' ? { provider: args.provider } : {}),
        });
      }
      break;

    case 'queue_songs': {
      const songs = Array.isArray(args.songs)
        ? args.songs.map((s) => String(s).trim()).filter(Boolean)
        : [];
      for (const s of songs.slice(0, 8)) {
        collectedActions.push({
          type: 'add_to_queue',
          query: s,
          ...(typeof args.provider === 'string' ? { provider: args.provider } : {}),
        });
      }
      break;
    }

    case 'clear_personal_queue':
      collectedActions.push({ type: 'clear_queue' });
      break;

    case 'control_playback':
      if (typeof args.command === 'string') {
        collectedActions.push({
          type: 'control_playback',
          command: args.command,
          ...(typeof args.value === 'number' ? { value: args.value } : {}),
        });
      }
      break;

    case 'manage_liked_songs': {
      const action = String(args.action ?? '');
      if (action === 'check_liked' || action === 'remove_liked' || action === 'like_current_track') {
        collectedActions.push({
          type: action,
          ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
        });
      }
      break;
    }

    case 'manage_playlist': {
      const action = String(args.action ?? '');
      const allowed = new Set([
        'create_playlist',
        'add_to_playlist',
        'play_playlist',
        'open_playlist',
        'rename_playlist',
        'delete_playlist',
        'merge_playlists',
        'remove_from_playlist',
        'reorder_playlist',
      ]);
      if (allowed.has(action)) {
        collectedActions.push({
          type: action,
          ...(typeof args.playlistName === 'string' && args.playlistName.trim()
            ? { playlistName: args.playlistName.trim() }
            : {}),
          ...(typeof args.librarySource === 'string' &&
          ['all', 'playlists', 'favourites', 'local'].includes(args.librarySource)
            ? { librarySource: args.librarySource }
            : {}),
          ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          ...(typeof args.description === 'string' && args.description.trim()
            ? { description: args.description.trim() }
            : {}),
          ...(Array.isArray(args.songs) ? { songs: args.songs.map(String) } : {}),
          ...(Array.isArray(args.sourcePlaylists) ? { sourcePlaylists: args.sourcePlaylists.map(String) } : {}),
          ...(typeof args.deleteSources === 'boolean' ? { deleteSources: args.deleteSources } : {}),
          ...(typeof args.reorderMode === 'string' ? { reorderMode: args.reorderMode } : {}),
          ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
          ...(typeof args.fromPosition === 'number' ? { fromPosition: args.fromPosition } : {}),
          ...(typeof args.toPosition === 'number' ? { toPosition: args.toPosition } : {}),
          ...(typeof args.moveBy === 'number' ? { moveBy: args.moveBy } : {}),
        });
      }
      break;
    }

    case 'create_chat_group':
      collectedActions.push({
        type: 'create_group',
        title: typeof args.name === 'string' ? args.name.trim() : 'New Group',
        ...(typeof args.description === 'string' ? { description: args.description.trim() } : {}),
        ...(Array.isArray(args.usernames) ? { usernames: args.usernames.map(String) } : {}),
      });
      break;

    case 'add_group_member':
      collectedActions.push({
        type: 'add_group_member',
        ...(typeof args.groupName === 'string' && args.groupName.trim()
          ? { groupName: args.groupName.trim() }
          : {}),
        username: typeof args.username === 'string' ? args.username.trim() : '',
      });
      break;

    case 'switch_group':
      if (typeof args.groupName === 'string' && args.groupName.trim()) {
        collectedActions.push({ type: 'switch_group', groupName: args.groupName.trim() });
      }
      break;

    case 'send_group_message':
      collectedActions.push({
        type: 'send_group_message',
        ...(typeof args.groupName === 'string' && args.groupName.trim()
          ? { groupName: args.groupName.trim() }
          : {}),
        ...(typeof args.message === 'string' ? { message: args.message.trim() } : {}),
        ...(typeof args.shareCurrentTrack === 'boolean' ? { shareCurrentTrack: args.shareCurrentTrack } : {}),
        ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
      });
      break;

    case 'join_group_room':
      collectedActions.push({
        type: 'join_group_room',
        ...(typeof args.groupName === 'string' && args.groupName.trim()
          ? { groupName: args.groupName.trim() }
          : {}),
        roomSlot: Number(args.roomSlot) === 2 ? 2 : 1,
      });
      break;

    case 'create_live_room':
      collectedActions.push({
        type: 'create_live_room',
        title: typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'Community Radio',
        ...(typeof args.description === 'string' ? { description: args.description.trim() } : {}),
        ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
      });
      break;

    case 'join_live_room':
      collectedActions.push({
        type: 'join_live_room',
        ...(typeof args.roomTitle === 'string' && args.roomTitle.trim()
          ? { roomTitle: args.roomTitle.trim() }
          : {}),
      });
      break;

    case 'queue_songs_in_room':
      collectedActions.push({
        type: 'add_to_room_queue',
        songs: Array.isArray(args.songs) ? args.songs.map(String).filter(Boolean) : [],
        roomTarget:
          args.roomTarget === 'group_room' || args.roomTarget === 'live_room'
            ? args.roomTarget
            : 'active',
        ...(typeof args.groupName === 'string' && args.groupName.trim()
          ? { groupName: args.groupName.trim() }
          : {}),
        ...(Number(args.roomSlot) === 1 || Number(args.roomSlot) === 2
          ? { roomSlot: Number(args.roomSlot) as 1 | 2 }
          : {}),
        ...(typeof args.roomTitle === 'string' && args.roomTitle.trim()
          ? { roomTitle: args.roomTitle.trim() }
          : {}),
        playNow: Boolean(args.playNow),
      });
      break;

    case 'control_room':
      collectedActions.push({
        type: 'control_room_playback',
        command: typeof args.command === 'string' ? args.command : 'play',
        roomTarget:
          args.roomTarget === 'group_room' || args.roomTarget === 'live_room'
            ? args.roomTarget
            : 'active',
        ...(typeof args.groupName === 'string' && args.groupName.trim()
          ? { groupName: args.groupName.trim() }
          : {}),
        ...(Number(args.roomSlot) === 1 || Number(args.roomSlot) === 2
          ? { roomSlot: Number(args.roomSlot) as 1 | 2 }
          : {}),
        ...(typeof args.roomTitle === 'string' && args.roomTitle.trim()
          ? { roomTitle: args.roomTitle.trim() }
          : {}),
      });
      break;

    case 'send_live_room_message':
      collectedActions.push({
        type: 'send_live_room_message',
        ...(typeof args.roomTitle === 'string' && args.roomTitle.trim()
          ? { roomTitle: args.roomTitle.trim() }
          : {}),
        ...(typeof args.message === 'string' ? { message: args.message.trim() } : {}),
        ...(typeof args.shareCurrentTrack === 'boolean' ? { shareCurrentTrack: args.shareCurrentTrack } : {}),
        ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
      });
      break;

    case 'navigate_to':
      if (typeof args.screen === 'string') {
        collectedActions.push({ type: 'navigate', screen: args.screen });
      }
      break;

    case 'suggest_playlist_draft':
      state.playlistDraft = {
        title: String(args.title ?? 'Justice Mix'),
        description: String(args.description ?? 'Curated listening session'),
        targetEnergy: String(args.targetEnergy ?? 'Balanced'),
        recommendedTrackCount: Math.max(3, Math.min(40, Number(args.recommendedTrackCount ?? 10) || 10)),
      };
      break;

    case 'play_catalog_playlist':
      if (typeof args.query === 'string' && args.query.trim()) {
        collectedActions.push({
          type: 'play_catalog_playlist',
          query: args.query.trim(),
          ...(Array.isArray(args.tags) ? { tags: args.tags.map(String).slice(0, 8) } : {}),
          ...(typeof args.seedVideoId === 'string' && args.seedVideoId.trim()
            ? { seedVideoId: args.seedVideoId.trim() }
            : {}),
        });
      }
      break;

    case 'import_youtube_playlist':
      if (typeof args.youtubePlaylistId === 'string' && args.youtubePlaylistId.trim()) {
        collectedActions.push({
          type: 'import_youtube_playlist',
          youtubePlaylistId: args.youtubePlaylistId.trim(),
          ...(typeof args.name === 'string' && args.name.trim() ? { title: args.name.trim() } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags.map(String).slice(0, 8) } : {}),
        });
      }
      break;

    case 'dance_robot':
      collectedActions.push({
        type: 'control_robot',
        robotAction: args.withFriend ? 'dual_dance' : 'dance',
        ...(typeof args.withFriend === 'boolean' ? { withFriend: args.withFriend } : {}),
      });
      break;

    case 'control_robot_companion': {
      const validRobotActions = new Set([
        'dance',
        'dual_dance',
        'call_friend',
        'coffee_break',
        'transform_bird',
        'normal_form',
        'dismiss_friend',
        'fight_trex',
        'fight_boss',
        'fight_crow',
        'fight_elephant',
      ]);
      const act = typeof args.action === 'string' && validRobotActions.has(args.action) ? args.action : 'dance';
      collectedActions.push({
        type: 'control_robot',
        robotAction: act,
        ...(typeof args.withFriend === 'boolean' ? { withFriend: args.withFriend } : {}),
      });
      break;
    }

    default:
      break;
  }
}

function summarizeQueuedActionsFallback(actions: Array<Record<string, unknown>>): string {
  if (actions.length === 0) return 'Done.';
  const first = actions[0];
  switch (first.type) {
    case 'search_and_play':
      return `Playing "${String(first.query ?? 'song')}".`;
    case 'play_catalog_playlist':
      return `Loading matching playlist for "${String(first.query ?? 'your vibe')}".`;
    case 'import_youtube_playlist':
      return `Importing YouTube playlist.`;
    case 'play_playlist':
      return first.playlistName ? `Playing playlist "${String(first.playlistName)}".` : 'Playing your playlist.';
    case 'create_group':
      return `Creating chat group "${String(first.title ?? 'New Group')}".`;
    case 'add_group_member':
      return `Adding @${String(first.username ?? '').replace(/^@+/, '')} to the group.`;
    case 'join_group_room':
      return `Joining Music Room ${String(first.roomSlot ?? 1)}.`;
    case 'create_live_room':
      return `Starting public Live Room "${String(first.title ?? 'Live Room')}".`;
    case 'join_live_room':
      return `Tuning into Live Room.`;
    case 'add_to_room_queue': {
      const count = Array.isArray(first.songs) ? first.songs.length : 1;
      return `Queueing ${count} ${count === 1 ? 'song' : 'songs'} into the room.`;
    }
    case 'send_group_message':
      return `Posting to group chat.`;
    case 'send_live_room_message':
      return `Posting to Live Room chat.`;
    case 'dance_robot':
      return 'Hitting a 5-step dance routine!';
    case 'control_robot': {
      switch (first.robotAction) {
        case 'dual_dance':
          return 'Synchronized 5-step partner dance activated!';
        case 'call_friend':
          return 'Calling the cyber girl companion to hang out!';
        case 'coffee_break':
          return 'Setting up a coffee table — time for a cozy coffee break together!';
        case 'transform_bird':
          return 'Transforming into Crimson Bird form!';
        case 'normal_form':
          return 'Transforming back to normal Demon Robot form.';
        case 'dismiss_friend':
          return 'Waving goodbye to the companion robot.';
        case 'fight_trex':
          return 'Summoning the Cyber T-Rex boss for a mid-screen duel!';
        case 'fight_boss':
          return 'Opening a portal to duel the Katana Boss Robot!';
        case 'fight_crow':
          return 'Locking on to the Shadow Crow for an aerial battle!';
        case 'fight_elephant':
          return 'Engaging the Armored Cyber-Elephant boss!';
        default:
          return 'Hitting a 5-step dance routine!';
      }
    }
    default:
      return 'Running that right now.';
  }
}

aiRouter.post('/ai/assistant', async (req, res) => {
  const body = (req.body ?? {}) as AssistantRequestBody;
  const message = typeof body.message === 'string' ? body.message.trim() : '';

  if (!message) {
    res.status(400).json({ error: 'Message is required.' });
    return;
  }

  if (message.length > 2000) {
    res.status(400).json({ error: 'Message must be 2,000 characters or fewer.' });
    return;
  }

  if (!isGeminiConfigured()) {
    res.status(503).json({
      code: 'ASSISTANT_NOT_CONFIGURED',
      error:
        'Assistant is not configured on the server yet. Add your assistant API key in Settings > Secrets.',
    });
    return;
  }

  const activeProviders = providerRegistry.getActive();
  const providerSummary =
    activeProviders.length > 0
      ? activeProviders
          .map(
            (p) =>
              `${p.name} (previews: ${p.capabilities.supportsPreviewPlayback}, full playback: ${p.capabilities.supportsFullPlayback})`
          )
          .join(', ')
      : 'None';

  const ctx = body.playerContext ?? { isPlaying: false, currentTitle: null, isDemoSynth: false };
  const moodWeightsContext = formatMoodWeightsContext(body.tasteWeights);

  const systemInstruction = [
    'You are the interactive music & social controller inside Justice.',
    'You control the app directly via function tool calls. Whenever the user asks to perform ANY action (play, queue, search, control playback, edit playlists, create/switch chat groups, add @username members, join private Group Music Room 1 or 2, start or join Public Live Rooms, add songs to room queues, or chat in groups/live rooms), ALWAYS invoke the appropriate function tool(s) instead of telling the user to do it manually.',
    'Critical Rules:',
    '- Saved playlists & library: If user says "play from my library", "play my library", "play my songs", "play my favorites", "play my local files", "play my playlist", or names a playlist in `playlistNames` without naming a specific song, call `manage_playlist` with `action: "play_playlist"` (set `librarySource` to `"favourites"` for favorites/liked songs, `"local"` for local files, `"playlists"` for playlists, or `"all"` for generic library; set `playlistName` when a playlist name is given). NEVER call `play_song` when they want to pick from their library or playlists.',
    '- Playlist ordering: Handle "put first song at bottom" (`move_first_to_last`), "move X to position N" (`reorderMode: "move"`), "swap X and Y" (`reorderMode: "swap"`), "shuffle playlist" (`reorderMode: "shuffle"`).',
    '- Social chat groups: Each group has 2 private music rooms (`roomSlot: 1` or `2`). Use `create_chat_group`, `add_group_member`, `switch_group`, `send_group_message`, and `join_group_room` cleanly.',
    '- Sending a song in group chat or live room chat: pass `query` (e.g. "Kesariya") or `shareCurrentTrack: true` so Justice attaches a playable track card.',
    '- Public Live Rooms (`liveRoomNames`): Open worldwide music rooms with synced playback, collaborative queue, and chat. Use `create_live_room`, `join_live_room`, `queue_songs_in_room`, `control_room`, and `send_live_room_message`.',
    '- Room sync rules: Music rooms and Live Rooms run continuously from the server clock and cannot be paused locally. If a user asks to stop listening while in a room (`activeRoomSummary` is non-null), call `control_room` with `command: "leave"` (or inform them it cannot be paused without leaving).',
    '- Queue routing: If the user specifies a room ("in room 1", "in live room") OR `activeRoomSummary` is non-null and they say "add X to queue" / "queue X" / "skip song in the room", use `queue_songs_in_room` / `control_room`. Otherwise use `queue_songs` / `control_playback` for personal playback.',
    '- Shared catalog playlists (quota-first): For explicit playlist requests (e.g. "workout phonk playlist") or vague vibe/genre/era requests (e.g. "play romantic songs", "romantic lo-fi modern songs", "workout phonk music") that do NOT name a personal saved playlist, call `play_catalog_playlist` first (costs 0 YouTube quota!). If the user pastes a YouTube playlist URL or ID to import/play, call `import_youtube_playlist`.',
    '- Mood detection & proportional suggestions: Detect mood or vibe cues in the message (such as romantic, phonk, funk, sad, hip hop, rap, pop, rock, lofi, english, hindi, movie/OST, bhakti, ambient, workout, or live radio) and pair them with the listener mood weights.',
    '- Robot mascot & companion control (`control_robot_companion`): You control the floating cyber-demon robot mascot and its cyber Girl Robot companion. Always call `control_robot_companion` for requests like: "dance" / "bro, dance" (`action: "dance"`), "dance together" (`action: "dual_dance"`), "call the girl" / "call your friend" (`action: "call_friend"`), "sit and drink coffee" / "coffee break" (`action: "coffee_break"`), "turn into a bird" / "bird mode" (`action: "transform_bird"`), "turn back to normal" (`action: "normal_form"`), "tell her to leave" (`action: "dismiss_friend"`), "fight the dinosaur / t-rex" (`action: "fight_trex"`), "fight the boss / robot" (`action: "fight_boss"`), "fight the crow" (`action: "fight_crow"`), or "fight the elephant" (`action: "fight_elephant"`). Music continues uninterrupted during these actions.',
    '- Discovery vs Action: Use `search_catalogue` ONLY when you need to inspect real available songs before recommending/replying; otherwise call action tools directly in parallel or sequence.',
    '- Keep spoken/written replies concise, plain prose, zero markdown tables or emojis.',
    `- Connected music provider(s): ${providerSummary}.`,
    `- Live Justice state: ${JSON.stringify(ctx)}.`,
    ...(moodWeightsContext
      ? [`- Listener mood weights (proportional share): ${moodWeightsContext}.`]
      : typeof body.tasteSummary === 'string' && body.tasteSummary.trim()
      ? [`- Listener taste profile (higher = listened more): ${body.tasteSummary.trim().slice(0, 300)}.`]
      : []),
  ].join('\n');

  const safeHistory = Array.isArray(body.history)
    ? body.history
        .slice(-8)
        .filter((item) => item && typeof item.text === 'string' && (item.role === 'user' || item.role === 'assistant'))
        .map((item) => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.text.slice(0, 600)}`)
        .join('\n')
    : '';

  const initialPrompt = safeHistory ? `Recent context:\n${safeHistory}\n\nLatest user request:\n${message}` : message;

  try {
    const ai = getGeminiClient();
    const collectedActions: Array<Record<string, unknown>> = [];
    const emittedToolCalls: string[] = [];
    const debugLogs: string[] = [];
    const draftState: { playlistDraft?: Record<string, unknown>; searchQueries: string[] } = {
      searchQueries: [],
    };

    let interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: initialPrompt,
      system_instruction: systemInstruction,
      tools: ASSISTANT_TOOLS,
      generation_config: {
        thinking_level: 'minimal',
      },
    });

    // Run up to 3 tool hops whenever the model invokes server-side search_catalogue
    for (let hop = 0; hop < 3; hop += 1) {
      const calls = (interaction.steps ?? []).filter(
        (step): step is Extract<typeof step, { type: 'function_call' }> => step.type === 'function_call'
      );
      if (calls.length === 0) break;

      let invokedServerSearch = false;
      const resultSteps = await Promise.all(
        calls.map(async (call) => {
          emittedToolCalls.push(call.name);
          const args = (call.arguments ?? {}) as Record<string, unknown>;
          if (call.name === 'search_catalogue') {
            invokedServerSearch = true;
            const searchRes = await runServerCatalogueSearch(
              String(args.query ?? ''),
              typeof args.provider === 'string' ? args.provider : 'all',
              typeof args.limit === 'number' ? args.limit : 6
            );
            debugLogs.push(...searchRes.debugLogs);
            return {
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ items: searchRes.items }),
            };
          }

          mapToolCallToClientActions(call.name, args, collectedActions, draftState);
          return {
            type: 'function_result' as const,
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({ status: 'queued_for_client', tool: call.name }),
          };
        })
      );

      // Skip extra continuation round-trip when no server lookup needs interpreting (keeps voice latency instant)
      if (!invokedServerSearch) {
        break;
      }

      interaction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        previous_interaction_id: interaction.id,
        input: resultSteps,
        system_instruction: systemInstruction,
        tools: ASSISTANT_TOOLS,
        generation_config: {
          thinking_level: 'minimal',
        },
      });
    }

    const aiToolsLog = `[AI TOOLS] msg=${JSON.stringify(message.slice(0, 120))} calls=${JSON.stringify(emittedToolCalls)} actions=${JSON.stringify(collectedActions)}`;
    console.log(aiToolsLog);
    debugLogs.push(aiToolsLog);

    const reply =
      interaction.output_text?.trim() || summarizeQueuedActionsFallback(collectedActions);

    res.json({
      reply,
      moods: [],
      genres: [],
      searchQueries: Array.from(new Set(draftState.searchQueries)).slice(0, 4),
      actions: collectedActions.slice(0, 10),
      ...(draftState.playlistDraft ? { playlistDraft: draftState.playlistDraft } : {}),
      toolStatus:
        collectedActions.length > 0
          ? `Executing ${collectedActions.length} action${collectedActions.length === 1 ? '' : 's'}.`
          : 'Ready.',
      providerConnected: activeProviders.length > 0,
      debugLogs,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unable to reach Music Assistant right now.';
    res.status(502).json({
      code: 'AI_REQUEST_FAILED',
      error: detail,
    });
  }
});

const PICK_TRACK_SCHEMA = {
  type: 'object',
  properties: {
    chosenIndex: {
      type: 'integer',
      description: '0-based index of the single best matching track from the provided candidates list.',
    },
    reason: {
      type: 'string',
      description: 'Very short reason (max 10 words) why this track best matches the request and mood.',
    },
    needsClarification: {
      type: 'boolean',
      description:
        'True ONLY when 2+ genuinely distinct candidates match equally well (e.g., original vs. remix/slowed or different creators) and the user gave no artist/version clue.',
    },
    clarificationQuestion: {
      type: 'string',
      description: 'Brief question (max 20 words) asking which match to play when needsClarification is true.',
    },
    optionIndices: {
      type: 'array',
      items: { type: 'integer' },
      description: 'Top 2 or 3 distinct candidate indices to offer when needsClarification is true.',
    },
  },
  required: ['chosenIndex', 'reason', 'needsClarification'],
};

interface PickTrackCandidate {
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
}

interface PickTrackRequestBody {
  userRequest?: string;
  query?: string;
  tasteSummary?: string;
  tasteWeights?: Record<string, number>;
  allowClarification?: boolean;
  candidates?: PickTrackCandidate[];
}

aiRouter.post('/ai/pick-track', async (req, res) => {
  const body = (req.body ?? {}) as PickTrackRequestBody;
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  const userRequest = typeof body.userRequest === 'string' ? body.userRequest.trim() : query;
  const allowClarification = Boolean(body.allowClarification);
  const candidates = Array.isArray(body.candidates) ? body.candidates.slice(0, 8) : [];

  if (candidates.length === 0) {
    res.status(400).json({ error: 'At least one track candidate is required.' });
    return;
  }

  if (candidates.length === 1 || !isGeminiConfigured()) {
    res.json({ chosenIndex: 0, reason: 'Best available match.', needsClarification: false });
    return;
  }

  const formattedCandidates = candidates
    .map((c, idx) => {
      const dur =
        typeof c.durationSec === 'number' && c.durationSec > 0
          ? `${Math.round(c.durationSec)}s`
          : c.isLive
          ? 'LIVE'
          : 'unknown';
      const versionLabel = c.version ? `ver:${c.version}` : '';
      const remixLabel = c.isRemix ? 'REMIX' : '';
      const tagsLabel = Array.isArray(c.tags) && c.tags.length > 0 ? `tags:[${c.tags.slice(0, 5).join(', ')}]` : '';
      const meta = [c.genre, c.providerId, dur, versionLabel, remixLabel, tagsLabel].filter(Boolean).join(', ');
      return `${idx}. "${String(c.title).slice(0, 120)}" by ${String(c.artist).slice(0, 80)} (${meta})`;
    })
    .join('\n');

  const moodWeightsContext = formatMoodWeightsContext(body.tasteWeights);

  const systemInstruction = [
    'You are the music track selector for Justice.',
    'Given a user request, a search query, optional listener mood weights, and candidate tracks (including tags, remix flag, and version), pick the SINGLE best track to play.',
    'Selection rules:',
    '- Prioritize the EXACT song title, artist, and version (normal, remix, slowed, super_slowed, fast, lofi, live, acoustic) the user asked for.',
    '- Use `tags`, `isRemix`, and `version` clues strictly: if the user asked for a remix/slowed/fast version, pick that variant; if they did not specify, prefer the official/original normal version over remixes, slowed edits, covers, mashups, or karaoke.',
    '- Avoid LIVE radio stations unless the user asked for radio/live.',
    '- When multiple candidates match equally well on a mood request, weigh listener mood weights.',
    allowClarification
      ? '- Clarification rule: Set `needsClarification: true` ONLY if 2+ genuinely distinct songs/versions (e.g., original vs. remix by a different DJ, or multiple distinct songs sharing a generic title like "Mind Relaxing") match equally well AND the user gave no artist or version clue. Do NOT ask for clarification when all top candidates are simply duplicate uploads/lyrics/video versions of the exact same original song.'
      : '- Clarification rule: ALWAYS set `needsClarification: false` for this request and pick the single best candidate.',
    `- Return a valid chosenIndex between 0 and ${candidates.length - 1}.`,
  ].join('\n');

  const prompt = [
    `User request: ${userRequest || query}`,
    `Search query: ${query}`,
    ...(moodWeightsContext
      ? [`Listener mood weights: ${moodWeightsContext}`]
      : typeof body.tasteSummary === 'string' && body.tasteSummary.trim()
      ? [`Listener taste profile (higher = listened more): ${body.tasteSummary.trim().slice(0, 300)}`]
      : []),
    '',
    'Candidates:',
    formattedCandidates,
  ].join('\n');

  try {
    const ai = getGeminiClient();
    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: prompt,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'minimal',
      },
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: PICK_TRACK_SCHEMA,
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      res.json({ chosenIndex: 0, reason: 'Best available match.', needsClarification: false });
      return;
    }
    const parsed = JSON.parse(raw) as {
      chosenIndex?: number;
      reason?: string;
      needsClarification?: boolean;
      clarificationQuestion?: string;
      optionIndices?: number[];
    };
    const idx =
      typeof parsed.chosenIndex === 'number' &&
      Number.isInteger(parsed.chosenIndex) &&
      parsed.chosenIndex >= 0 &&
      parsed.chosenIndex < candidates.length
        ? parsed.chosenIndex
        : 0;

    const validOptionIndices = Array.isArray(parsed.optionIndices)
      ? Array.from(
          new Set(
            parsed.optionIndices.filter(
              (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < candidates.length
            )
          )
        ).slice(0, 3)
      : [];

    const needsClarification =
      allowClarification && Boolean(parsed.needsClarification) && validOptionIndices.length >= 2;

    const options = needsClarification
      ? validOptionIndices.map((optIdx) => {
          const cand = candidates[optIdx];
          const suffix = cand.isRemix
            ? ' [Remix]'
            : cand.version && cand.version !== 'normal'
            ? ` [${cand.version.replace('_', ' ')}]`
            : '';
          return {
            index: optIdx,
            label: `${String(cand.title).slice(0, 60)} — ${String(cand.artist).slice(0, 40)}${suffix}`,
          };
        })
      : undefined;

    res.json({
      chosenIndex: idx,
      reason: typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 100) : 'Best match for your request.',
      needsClarification,
      ...(needsClarification && typeof parsed.clarificationQuestion === 'string'
        ? { clarificationQuestion: parsed.clarificationQuestion.trim().slice(0, 160) }
        : {}),
      ...(options ? { options } : {}),
    });
  } catch {
    res.json({ chosenIndex: 0, reason: 'Best available match.', needsClarification: false });
  }
});
