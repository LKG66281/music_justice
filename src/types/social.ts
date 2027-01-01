import type { Track } from './music';

export type PresenceState = 'online' | 'listening' | 'browsing' | 'away' | 'hidden';

export interface UserPrivacySettings {
  shareActivity: boolean;
  shareRecentlyPlayed: boolean;
  showOnlineStatus: boolean;
  allowGroupInvites: boolean;
  publicProfile: boolean;
}

export interface UserProfile {
  uid: string;
  username: string;
  usernameLower?: string;
  displayName: string;
  bio: string;
  avatarUrl?: string;
  favoriteArtists: string[];
  musicInterests: string[];
  privacy: UserPrivacySettings;
  createdAt: string;
}

export interface SharedTrackPayload {
  id: string;
  title: string;
  artist: string;
  providerId: string;
  providerTrackId: string;
  availability: Track['availability'];
  artworkUrl?: string;
  durationSec: number;
  streamUrl?: string;
  isLive?: boolean;
  addedBy?: string;
  addedByUsername?: string;
}

export interface RoomListenerInfo {
  uid: string;
  username: string;
  displayName: string;
  lastSeenMs: number;
}

export interface GroupListeningRoom {
  id: 'room_1' | 'room_2';
  groupId: string;
  slot: 1 | 2;
  name: string;
  currentTrack: SharedTrackPayload | null;
  isPlaying: boolean;
  positionSec: number;
  startedAtMs: number | null;
  queue: SharedTrackPayload[];
  activeListeners: Record<string, RoomListenerInfo>;
  hostId: string;
  hostUsername: string;
  updatedBy: string;
  updatedByUsername: string;
  updatedAt: string;
}

export interface LiveRoom {
  id: string;
  title: string;
  description: string;
  visibility: 'public';
  hostId: string;
  hostName: string;
  hostUsername: string;
  currentTrack: SharedTrackPayload | null;
  isPlaying: boolean;
  positionSec: number;
  startedAtMs: number | null;
  queue: SharedTrackPayload[];
  activeListeners: Record<string, RoomListenerInfo>;
  updatedBy: string;
  updatedByUsername: string;
  createdAt: string;
  updatedAt: string;
}

export interface LiveRoomMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderUsername: string;
  text: string;
  sharedTrack?: SharedTrackPayload;
  createdAt: string;
}

export type ActiveRoomSession =
  | { kind: 'group'; groupId: string; roomId: 'room_1' | 'room_2' }
  | { kind: 'live'; roomId: string };

export interface GroupSummary {
  id: string;
  name: string;
  description: string;
  inviteCode: string;
  isPrivate: boolean;
  memberCount: number;
  createdBy: string;
  createdAt: string;
}

export interface GroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderUsername: string;
  type: 'text' | 'track_share' | 'playlist_share';
  content: string;
  referenceId?: string;
  reactions: Record<string, string[]>;
  createdAt: string;
}

export type GroupMemberRole = 'admin' | 'member';

export interface GroupMemberPermissions {
  canInvite: boolean;
  canManageRooms: boolean;
  canRemoveMembers: boolean;
}

export interface DirectoryUser {
  uid: string;
  username: string;
  usernameLower?: string;
  displayName: string;
  avatarUrl?: string;
  allowGroupInvites: boolean;
}

export interface GroupInviteSummary {
  id: string;
  groupId: string;
  groupName: string;
  fromUid: string;
  fromUsername: string;
  fromDisplayName: string;
  toUid: string;
  toUsername: string;
  role: GroupMemberRole;
  permissions: GroupMemberPermissions;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: string;
  updatedAt: string;
}

