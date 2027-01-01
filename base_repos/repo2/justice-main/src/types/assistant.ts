import type { AppScreen } from '../context/PlayerContext';
import type { CatalogueProviderFilter } from '../lib/api';
import type { RobotCompanionCommand } from '../lib/robotEvents';

export type { RobotCompanionCommand };

export type AssistantActionType =
  | 'search_and_play'
  | 'search_only'
  | 'add_to_queue'
  | 'clear_queue'
  | 'control_playback'
  | 'check_liked'
  | 'remove_liked'
  | 'like_current_track'
  | 'send_group_message'
  | 'create_group'
  | 'add_group_member'
  | 'switch_group'
  | 'join_group_room'
  | 'create_live_room'
  | 'join_live_room'
  | 'add_to_room_queue'
  | 'control_room_playback'
  | 'send_live_room_message'
  | 'navigate'
  | 'create_playlist'
  | 'add_to_playlist'
  | 'play_playlist'
  | 'open_playlist'
  | 'rename_playlist'
  | 'delete_playlist'
  | 'merge_playlists'
  | 'remove_from_playlist'
  | 'reorder_playlist'
  | 'play_catalog_playlist'
  | 'import_youtube_playlist'
  | 'dance_robot'
  | 'control_robot';

export type PlaylistReorderMode =
  | 'move'
  | 'swap'
  | 'shuffle'
  | 'reverse'
  | 'move_first_to_last'
  | 'move_last_to_first';

export interface AssistantAction {
  type: AssistantActionType;
  query?: string;
  provider?: CatalogueProviderFilter;
  command?:
    | 'play'
    | 'pause'
    | 'next'
    | 'previous'
    | 'toggle_shuffle'
    | 'mute'
    | 'unmute'
    | 'set_volume'
    | 'clear_queue'
    | 'leave';
  robotAction?: RobotCompanionCommand;
  withFriend?: boolean;
  value?: number;
  groupName?: string;
  username?: string;
  usernames?: string[];
  roomSlot?: 1 | 2;
  roomTitle?: string;
  roomTarget?: 'active' | 'group_room' | 'live_room';
  playNow?: boolean;
  message?: string;
  shareCurrentTrack?: boolean;
  screen?: Exclude<AppScreen, 'assistant'>;
  title?: string;
  description?: string;
  playlistName?: string;
  librarySource?: 'all' | 'playlists' | 'favourites' | 'local';
  songs?: string[];
  sourcePlaylists?: string[];
  deleteSources?: boolean;
  reorderMode?: PlaylistReorderMode;
  fromPosition?: number;
  toPosition?: number;
  moveBy?: number;
  youtubePlaylistId?: string;
  seedVideoId?: string;
  tags?: string[];
}

export interface AssistantActionResult {
  id: string;
  type: AssistantActionType;
  status: 'success' | 'info' | 'error';
  summary: string;
}

export interface AssistantPlaylistSummary {
  title: string;
  trackCount: number;
  tracks: string[];
}

export interface AssistantAppContext {
  isPlaying: boolean;
  currentTitle: string | null;
  currentArtist: string | null;
  isDemoSynth: boolean;
  volumePercent: number;
  queueCount: number;
  queueTitles: string[];
  likedCount: number;
  likedTitles: string[];
  localFileCount?: number;
  playlistNames?: string[];
  playlistsSummary?: AssistantPlaylistSummary[];
  chatGroupNames: string[];
  activeGroupName: string | null;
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
  activeScreen: string;
}
