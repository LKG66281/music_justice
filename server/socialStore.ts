import fs from 'fs';
import path from 'path';
import type {
  DirectoryUser,
  GroupInviteSummary,
  GroupListeningRoom,
  GroupMemberPermissions,
  GroupMemberRole,
  LiveRoom,
  LiveRoomMessage,
  RoomListenerInfo,
  SharedTrackPayload,
  UserPrivacySettings,
  UserProfile,
} from '../src/types/social.ts';

export interface StoredChatGroup {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  memberIds: string[];
  memberUsernames: Record<string, string>;
  memberRoles: Record<string, GroupMemberRole>;
  memberPermissions: Record<string, GroupMemberPermissions>;
  lastMessageText?: string;
  lastMessageAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredGroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderUsername: string;
  text: string;
  sharedTrack?: SharedTrackPayload;
  createdAt: string;
}

export interface StoredUserPreferences extends UserPrivacySettings {
  eqPreset: string;
}

export interface SocialSnapshotData {
  users: Record<string, UserProfile>;
  usernames: Record<string, string>; // usernameLower -> uid
  preferences: Record<string, StoredUserPreferences>;
  groups: Record<string, StoredChatGroup>;
  groupMessages: Record<string, StoredGroupMessage[]>;
  groupRooms: Record<string, Record<'room_1' | 'room_2', GroupListeningRoom>>;
  groupInvites: Record<string, GroupInviteSummary>;
  liveRooms: Record<string, LiveRoom>;
  liveRoomMessages: Record<string, LiveRoomMessage[]>;
  analyticsEvents: Array<{
    type: string;
    uid?: string | null;
    trackId?: string;
    title?: string;
    artist?: string;
    providerId?: string;
    moods?: string[];
    isLive?: boolean;
    timestamp: string;
  }>;
}

export const LISTENER_STALE_MS = 35_000;

export const DEFAULT_PRIVACY: UserPrivacySettings = {
  shareActivity: false,
  shareRecentlyPlayed: false,
  showOnlineStatus: true,
  allowGroupInvites: true,
  publicProfile: false,
};

export const ADMIN_PERMS: GroupMemberPermissions = {
  canInvite: true,
  canManageRooms: true,
  canRemoveMembers: true,
};

export const MEMBER_PERMS: GroupMemberPermissions = {
  canInvite: false,
  canManageRooms: true,
  canRemoveMembers: false,
};

export function sanitizeHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30);
}

export function pruneStaleListenersMap(
  map: Record<string, RoomListenerInfo>,
  nowMs = Date.now()
): Record<string, RoomListenerInfo> {
  const out: Record<string, RoomListenerInfo> = {};
  for (const [uid, info] of Object.entries(map || {})) {
    if (info && typeof info.lastSeenMs === 'number' && nowMs - info.lastSeenMs <= LISTENER_STALE_MS) {
      out[uid] = info;
    }
  }
  return out;
}

export function computeRoomPlaybackPosition(
  room: {
    positionSec: number;
    isPlaying: boolean;
    startedAtMs: number | null;
    currentTrack: SharedTrackPayload | null;
  },
  nowMs = Date.now()
): number {
  const base = Number.isFinite(room.positionSec) ? Math.max(0, room.positionSec) : 0;
  if (!room.isPlaying || !room.startedAtMs || !room.currentTrack) return base;
  const elapsed = Math.max(0, (nowMs - room.startedAtMs) / 1000);
  const raw = base + elapsed;
  if (room.currentTrack.durationSec > 0 && !room.currentTrack.isLive) {
    return Math.min(room.currentTrack.durationSec, raw);
  }
  return Math.min(86400, raw);
}

function createInitialState(): SocialSnapshotData {
  const now = new Date().toISOString();
  const sampleUsers: UserProfile[] = [
    {
      uid: 'sample_priya',
      username: 'priya_vibes',
      usernameLower: 'priya_vibes',
      displayName: 'Priya Sharma',
      bio: 'Late-night Bollywood, acoustic covers & chill lo-fi.',
      favoriteArtists: ['Arijit Singh', 'Prateek Kuhad', 'Shreya Ghoshal'],
      musicInterests: ['Lo-Fi', 'Bollywood', 'Acoustic'],
      privacy: { ...DEFAULT_PRIVACY, allowGroupInvites: true, publicProfile: true },
      createdAt: now,
    },
    {
      uid: 'sample_arjun',
      username: 'arjun_beats',
      usernameLower: 'arjun_beats',
      displayName: 'Arjun Verma',
      bio: 'Desi hip-hop, phonk & gym playlists.',
      favoriteArtists: ['Karan Aujla', 'Seedhe Maut', 'Diljit Dosanjh'],
      musicInterests: ['Hip-Hop', 'Punjabi', 'Workout'],
      privacy: { ...DEFAULT_PRIVACY, allowGroupInvites: true, publicProfile: true },
      createdAt: now,
    },
    {
      uid: 'sample_maya',
      username: 'maya_synth',
      usernameLower: 'maya_synth',
      displayName: 'Maya Nair',
      bio: 'Synthwave, indie pop & studio sessions.',
      favoriteArtists: ['The Weeknd', 'Tame Impala', 'AP Dhillon'],
      musicInterests: ['Synthwave', 'Indie', 'Electronic'],
      privacy: { ...DEFAULT_PRIVACY, allowGroupInvites: true, publicProfile: true },
      createdAt: now,
    },
  ];

  const users: Record<string, UserProfile> = {};
  const usernames: Record<string, string> = {};
  const preferences: Record<string, StoredUserPreferences> = {};
  for (const u of sampleUsers) {
    users[u.uid] = u;
    usernames[u.usernameLower || u.username.toLowerCase()] = u.uid;
    preferences[u.uid] = { ...u.privacy, eqPreset: 'flat' };
  }

  const seededLiveId = 'live_late_night_studio';
  const liveRooms: Record<string, LiveRoom> = {
    [seededLiveId]: {
      id: seededLiveId,
      title: 'Late Night Bollywood & Lo-Fi',
      description: 'Open studio room — drop in, queue tracks via KOVA search, and chat live.',
      visibility: 'public',
      hostId: 'sample_priya',
      hostName: 'Priya Sharma',
      hostUsername: 'priya_vibes',
      currentTrack: null,
      isPlaying: false,
      positionSec: 0,
      startedAtMs: null,
      queue: [],
      activeListeners: {},
      updatedBy: 'sample_priya',
      updatedByUsername: 'priya_vibes',
      createdAt: now,
      updatedAt: now,
    },
  };

  const liveRoomMessages: Record<string, LiveRoomMessage[]> = {
    [seededLiveId]: [
      {
        id: 'lmsg_welcome_1',
        roomId: seededLiveId,
        senderId: 'sample_priya',
        senderName: 'Priya Sharma',
        senderUsername: 'priya_vibes',
        text: 'Welcome to the studio live room! Jump in and queue your favorite tracks.',
        createdAt: now,
      },
    ],
  };

  return {
    users,
    usernames,
    preferences,
    groups: {},
    groupMessages: {},
    groupRooms: {},
    groupInvites: {},
    liveRooms,
    liveRoomMessages,
    analyticsEvents: [],
  };
}

export class LocalSocialStore {
  private state: SocialSnapshotData;
  private filePath: string | null;
  private listeners = new Set<(event: string, payload: unknown) => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(storageFilePath?: string | null) {
    this.filePath = storageFilePath === undefined ? path.resolve(process.cwd(), '.data', 'social.json') : storageFilePath;
    this.state = this.load();
  }

  private load(): SocialSnapshotData {
    if (!this.filePath) return createInitialState();
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<SocialSnapshotData>;
        const base = createInitialState();
        return {
          users: { ...base.users, ...(parsed.users || {}) },
          usernames: { ...base.usernames, ...(parsed.usernames || {}) },
          preferences: { ...base.preferences, ...(parsed.preferences || {}) },
          groups: parsed.groups || {},
          groupMessages: parsed.groupMessages || {},
          groupRooms: parsed.groupRooms || {},
          groupInvites: parsed.groupInvites || {},
          liveRooms: Object.keys(parsed.liveRooms || {}).length > 0 ? (parsed.liveRooms as Record<string, LiveRoom>) : base.liveRooms,
          liveRoomMessages: parsed.liveRoomMessages || base.liveRoomMessages,
          analyticsEvents: Array.isArray(parsed.analyticsEvents) ? parsed.analyticsEvents.slice(-500) : [],
        };
      }
    } catch {
      // Corrupt or unreadable file — fall back to fresh initial state
    }
    return createInitialState();
  }

  private scheduleSave(): void {
    if (!this.filePath) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushNow();
    }, 120);
  }

  public flushNow(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // Ignore write failures in read-only environments
    }
  }

  public subscribe(listener: (event: string, payload: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: string, payload: unknown): void {
    this.scheduleSave();
    for (const listener of this.listeners) {
      try {
        listener(event, payload);
      } catch {
        // Never break broadcast loop
      }
    }
  }

  private ensureGroupRoomsInternal(groupId: string, actorUid: string, actorUsername: string): Record<'room_1' | 'room_2', GroupListeningRoom> {
    if (!this.state.groupRooms[groupId]) {
      const now = new Date().toISOString();
      this.state.groupRooms[groupId] = {
        room_1: {
          id: 'room_1',
          groupId,
          slot: 1,
          name: 'Music Room 1',
          currentTrack: null,
          isPlaying: false,
          positionSec: 0,
          startedAtMs: null,
          queue: [],
          activeListeners: {},
          hostId: actorUid,
          hostUsername: actorUsername,
          updatedBy: actorUid,
          updatedByUsername: actorUsername,
          updatedAt: now,
        },
        room_2: {
          id: 'room_2',
          groupId,
          slot: 2,
          name: 'Music Room 2',
          currentTrack: null,
          isPlaying: false,
          positionSec: 0,
          startedAtMs: null,
          queue: [],
          activeListeners: {},
          hostId: actorUid,
          hostUsername: actorUsername,
          updatedBy: actorUid,
          updatedByUsername: actorUsername,
          updatedAt: now,
        },
      };
    }
    return this.state.groupRooms[groupId];
  }

  public getUser(uid: string): { profile: UserProfile; preferences: StoredUserPreferences } | null {
    const profile = this.state.users[uid];
    if (!profile) return null;
    const preferences = this.state.preferences[uid] || { ...DEFAULT_PRIVACY, eqPreset: 'flat' };
    return { profile, preferences };
  }

  public signInOrCreateUser(input: { uid?: string; displayName: string; username?: string }): {
    profile: UserProfile;
    preferences: StoredUserPreferences;
  } {
    const existingUid = input.uid && this.state.users[input.uid] ? input.uid : null;
    if (existingUid) {
      return {
        profile: this.state.users[existingUid],
        preferences: this.state.preferences[existingUid] || { ...DEFAULT_PRIVACY, eqPreset: 'flat' },
      };
    }

    const displayName = (input.displayName || 'Listener').trim().slice(0, 60) || 'Listener';
    const uid = input.uid?.trim().slice(0, 80) || `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    let baseHandle = sanitizeHandle(input.username || displayName || 'listener');
    if (baseHandle.length < 3) baseHandle = `listener_${uid.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`;

    let finalHandle = baseHandle;
    let counter = 1;
    while (this.state.usernames[finalHandle] && this.state.usernames[finalHandle] !== uid) {
      finalHandle = `${baseHandle.slice(0, 24)}_${counter++}`;
    }

    const now = new Date().toISOString();
    const profile: UserProfile = {
      uid,
      username: finalHandle,
      usernameLower: finalHandle,
      displayName,
      bio: '',
      favoriteArtists: [],
      musicInterests: [],
      privacy: { ...DEFAULT_PRIVACY },
      createdAt: now,
    };
    const preferences: StoredUserPreferences = { ...DEFAULT_PRIVACY, eqPreset: 'flat' };

    this.state.users[uid] = profile;
    this.state.usernames[finalHandle] = uid;
    this.state.preferences[uid] = preferences;
    this.emit('directory', { uid });
    return { profile, preferences };
  }

  public isUsernameAvailable(username: string, currentUid?: string): { status: 'available' | 'taken' | 'invalid' } {
    const trimmed = username.trim();
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(trimmed)) return { status: 'invalid' };
    const lower = trimmed.toLowerCase();
    const owner = this.state.usernames[lower];
    if (owner && owner !== currentUid) return { status: 'taken' };
    return { status: 'available' };
  }

  public updateUserProfile(
    uid: string,
    patch: {
      displayName?: string;
      username?: string;
      bio?: string;
      avatarUrl?: string;
      favoriteArtists?: string[];
      musicInterests?: string[];
    }
  ): UserProfile {
    const current = this.state.users[uid];
    if (!current) throw new Error('User profile not found.');

    let nextUsername = current.username;
    let nextLower = (current.usernameLower || current.username).toLowerCase();

    if (patch.username !== undefined) {
      const trimmed = patch.username.trim();
      if (!/^[a-zA-Z0-9_]{3,30}$/.test(trimmed)) {
        throw new Error('Username must be 3–30 letters, numbers, or underscores.');
      }
      const candidateLower = trimmed.toLowerCase();
      const takenBy = this.state.usernames[candidateLower];
      if (takenBy && takenBy !== uid) {
        throw new Error(`@${trimmed} is already taken. Usernames are unique ignoring case.`);
      }
      if (candidateLower !== nextLower) {
        delete this.state.usernames[nextLower];
        this.state.usernames[candidateLower] = uid;
        nextLower = candidateLower;
      }
      nextUsername = trimmed;
    }

    const updated: UserProfile = {
      ...current,
      displayName: patch.displayName !== undefined ? (patch.displayName.trim().slice(0, 60) || current.displayName) : current.displayName,
      username: nextUsername,
      usernameLower: nextLower,
      bio: patch.bio !== undefined ? patch.bio.trim().slice(0, 240) : current.bio,
      avatarUrl: patch.avatarUrl !== undefined ? (patch.avatarUrl.trim().slice(0, 35000) || undefined) : current.avatarUrl,
      favoriteArtists: patch.favoriteArtists
        ? patch.favoriteArtists.map((s) => s.trim().slice(0, 60)).filter(Boolean).slice(0, 10)
        : current.favoriteArtists,
      musicInterests: patch.musicInterests
        ? patch.musicInterests.map((s) => s.trim().slice(0, 40)).filter(Boolean).slice(0, 12)
        : current.musicInterests,
    };

    this.state.users[uid] = updated;

    for (const grp of Object.values(this.state.groups)) {
      if (grp.memberIds.includes(uid)) {
        grp.memberUsernames[uid] = nextUsername;
        grp.updatedAt = new Date().toISOString();
      }
    }
    this.emit('social', { kind: 'profile', uid });
    return updated;
  }

  public updateUserPreferences(uid: string, patch: Partial<StoredUserPreferences>): StoredUserPreferences {
    const existing = this.state.preferences[uid] || { ...DEFAULT_PRIVACY, eqPreset: 'flat' };
    const next: StoredUserPreferences = {
      shareActivity: patch.shareActivity ?? existing.shareActivity,
      shareRecentlyPlayed: patch.shareRecentlyPlayed ?? existing.shareRecentlyPlayed,
      showOnlineStatus: patch.showOnlineStatus ?? existing.showOnlineStatus,
      allowGroupInvites: patch.allowGroupInvites ?? existing.allowGroupInvites,
      publicProfile: patch.publicProfile ?? existing.publicProfile,
      eqPreset: patch.eqPreset ?? existing.eqPreset,
    };
    this.state.preferences[uid] = next;
    if (this.state.users[uid]) {
      this.state.users[uid].privacy = {
        shareActivity: next.shareActivity,
        shareRecentlyPlayed: next.shareRecentlyPlayed,
        showOnlineStatus: next.showOnlineStatus,
        allowGroupInvites: next.allowGroupInvites,
        publicProfile: next.publicProfile,
      };
    }
    this.emit('social', { kind: 'prefs', uid });
    return next;
  }

  public getDirectoryUsers(excludeUid?: string): DirectoryUser[] {
    return Object.values(this.state.users)
      .filter((u) => {
        if (excludeUid && u.uid === excludeUid) return false;
        const prefs = this.state.preferences[u.uid];
        return prefs ? prefs.allowGroupInvites !== false : true;
      })
      .map((u) => ({
        uid: u.uid,
        username: u.username,
        usernameLower: (u.usernameLower || u.username).toLowerCase(),
        displayName: u.displayName,
        avatarUrl: u.avatarUrl,
        allowGroupInvites: true,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  public listGroupsForUser(uid: string): StoredChatGroup[] {
    return Object.values(this.state.groups)
      .filter((g) => g.memberIds.includes(uid))
      .sort((a, b) => (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt));
  }

  public createGroup(input: {
    ownerUid: string;
    name: string;
    description?: string;
    usernames?: string[];
  }): { group: StoredChatGroup; addedHandles: string[]; missingHandles: string[] } {
    const owner = this.state.users[input.ownerUid];
    if (!owner) throw new Error('Please sign in first to create a chat group.');
    const name = (input.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Please enter a group name.');
    const description = (input.description || '').trim().slice(0, 200);

    const memberIds: string[] = [owner.uid];
    const memberUsernames: Record<string, string> = { [owner.uid]: owner.username };
    const memberRoles: Record<string, GroupMemberRole> = { [owner.uid]: 'admin' };
    const memberPermissions: Record<string, GroupMemberPermissions> = { [owner.uid]: { ...ADMIN_PERMS } };
    const addedHandles: string[] = [];
    const missingHandles: string[] = [];

    for (const rawHandle of input.usernames || []) {
      const handle = sanitizeHandle(rawHandle);
      if (!handle || handle === owner.username.toLowerCase()) continue;
      const targetUid = this.state.usernames[handle];
      if (!targetUid || !this.state.users[targetUid]) {
        missingHandles.push(handle);
        continue;
      }
      if (!memberIds.includes(targetUid) && memberIds.length < 50) {
        memberIds.push(targetUid);
        memberUsernames[targetUid] = this.state.users[targetUid].username;
        memberRoles[targetUid] = 'member';
        memberPermissions[targetUid] = { ...MEMBER_PERMS };
        addedHandles.push(this.state.users[targetUid].username);
      }
    }

    const now = new Date().toISOString();
    const groupId = `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const group: StoredChatGroup = {
      id: groupId,
      name,
      description,
      ownerId: owner.uid,
      memberIds,
      memberUsernames,
      memberRoles,
      memberPermissions,
      createdAt: now,
      updatedAt: now,
    };
    this.state.groups[groupId] = group;
    this.state.groupMessages[groupId] = [];
    this.ensureGroupRoomsInternal(groupId, owner.uid, owner.username);
    this.emit('social', { kind: 'group_created', groupId });
    return { group, addedHandles, missingHandles };
  }

  public addMemberByUsername(groupId: string, rawUsername: string): { username: string; group: StoredChatGroup } {
    const group = this.state.groups[groupId];
    if (!group) throw new Error('Group not found.');
    const handle = sanitizeHandle(rawUsername);
    const targetUid = this.state.usernames[handle];
    if (!targetUid || !this.state.users[targetUid]) {
      throw new Error(`No user found with @${handle}.`);
    }
    if (group.memberIds.includes(targetUid)) {
      throw new Error(`@${handle} is already in this group.`);
    }
    group.memberIds.push(targetUid);
    group.memberUsernames[targetUid] = this.state.users[targetUid].username;
    group.memberRoles[targetUid] = 'member';
    group.memberPermissions[targetUid] = { ...MEMBER_PERMS };
    group.updatedAt = new Date().toISOString();
    this.emit('social', { kind: 'group_updated', groupId });
    return { username: this.state.users[targetUid].username, group };
  }

  public updateMemberPermissions(
    groupId: string,
    actorUid: string,
    targetUid: string,
    role: GroupMemberRole,
    permissions: GroupMemberPermissions
  ): StoredChatGroup {
    const group = this.state.groups[groupId];
    if (!group) throw new Error('Group not found.');
    if (targetUid === group.ownerId) throw new Error('The group owner always keeps full admin access.');
    const actorIsAdmin = group.ownerId === actorUid || group.memberRoles[actorUid] === 'admin' || group.memberPermissions[actorUid]?.canRemoveMembers;
    if (!actorIsAdmin) throw new Error('You do not have permission to edit member roles.');
    group.memberRoles[targetUid] = role;
    group.memberPermissions[targetUid] = {
      canInvite: Boolean(permissions.canInvite),
      canManageRooms: Boolean(permissions.canManageRooms),
      canRemoveMembers: Boolean(permissions.canRemoveMembers),
    };
    group.updatedAt = new Date().toISOString();
    this.emit('social', { kind: 'group_updated', groupId });
    return group;
  }

  public removeOrLeaveMember(groupId: string, actorUid: string, targetUid: string): void {
    const group = this.state.groups[groupId];
    if (!group) throw new Error('Group not found.');
    if (targetUid === group.ownerId) throw new Error('Cannot remove the group owner.');
    if (actorUid !== targetUid) {
      const actorIsAdmin = group.ownerId === actorUid || group.memberRoles[actorUid] === 'admin' || group.memberPermissions[actorUid]?.canRemoveMembers;
      if (!actorIsAdmin) throw new Error('You do not have permission to remove members.');
    }
    group.memberIds = group.memberIds.filter((id) => id !== targetUid);
    delete group.memberUsernames[targetUid];
    delete group.memberRoles[targetUid];
    delete group.memberPermissions[targetUid];
    group.updatedAt = new Date().toISOString();
    this.emit('social', { kind: 'group_updated', groupId });
  }

  public deleteGroup(groupId: string, actorUid: string): void {
    const group = this.state.groups[groupId];
    if (!group) return;
    if (group.ownerId !== actorUid) throw new Error('Only the group owner can delete this group.');
    delete this.state.groups[groupId];
    delete this.state.groupMessages[groupId];
    delete this.state.groupRooms[groupId];
    for (const [id, inv] of Object.entries(this.state.groupInvites)) {
      if (inv.groupId === groupId) delete this.state.groupInvites[id];
    }
    this.emit('social', { kind: 'group_deleted', groupId });
  }

  public listInvitesForUser(uid: string): GroupInviteSummary[] {
    return Object.values(this.state.groupInvites)
      .filter((inv) => inv.toUid === uid && inv.status === 'pending')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public listOutgoingPendingInviteUids(groupId: string): string[] {
    return Object.values(this.state.groupInvites)
      .filter((inv) => inv.groupId === groupId && inv.status === 'pending')
      .map((inv) => inv.toUid);
  }

  public sendInvite(input: {
    groupId: string;
    fromUid: string;
    toUid: string;
    role: GroupMemberRole;
    permissions: GroupMemberPermissions;
  }): GroupInviteSummary {
    const group = this.state.groups[input.groupId];
    const fromUser = this.state.users[input.fromUid];
    const toUser = this.state.users[input.toUid];
    if (!group || !fromUser || !toUser) throw new Error('Group or user not found.');
    if (group.memberIds.includes(toUser.uid)) {
      throw new Error(`@${toUser.username} is already in this group.`);
    }
    const id = `${input.groupId}_${input.toUid}`;
    const existing = this.state.groupInvites[id];
    if (existing && existing.status === 'pending') {
      throw new Error(`An invitation is already pending for @${toUser.username}.`);
    }
    const now = new Date().toISOString();
    const invite: GroupInviteSummary = {
      id,
      groupId: group.id,
      groupName: group.name,
      fromUid: fromUser.uid,
      fromUsername: fromUser.username,
      fromDisplayName: fromUser.displayName,
      toUid: toUser.uid,
      toUsername: toUser.username,
      role: input.role,
      permissions: {
        canInvite: Boolean(input.permissions.canInvite),
        canManageRooms: Boolean(input.permissions.canManageRooms),
        canRemoveMembers: Boolean(input.permissions.canRemoveMembers),
      },
      status: 'pending',
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    this.state.groupInvites[id] = invite;
    this.emit('social', { kind: 'invite', groupId: group.id });
    return invite;
  }

  public respondToInvite(inviteId: string, actorUid: string, accept: boolean): void {
    const invite = this.state.groupInvites[inviteId];
    if (!invite || invite.toUid !== actorUid) throw new Error('Invitation is no longer available.');
    invite.status = accept ? 'accepted' : 'declined';
    invite.updatedAt = new Date().toISOString();
    if (accept) {
      const group = this.state.groups[invite.groupId];
      const user = this.state.users[actorUid];
      if (group && user && !group.memberIds.includes(actorUid)) {
        group.memberIds.push(actorUid);
        group.memberUsernames[actorUid] = user.username;
        group.memberRoles[actorUid] = invite.role;
        group.memberPermissions[actorUid] = invite.permissions;
        group.updatedAt = new Date().toISOString();
      }
    }
    this.emit('social', { kind: 'invite_response', inviteId });
  }

  public listGroupMessages(groupId: string): StoredGroupMessage[] {
    return (this.state.groupMessages[groupId] || []).slice(-60);
  }

  public sendGroupMessage(input: {
    groupId: string;
    senderUid: string;
    text: string;
    sharedTrack?: SharedTrackPayload;
  }): StoredGroupMessage {
    const group = this.state.groups[input.groupId];
    const sender = this.state.users[input.senderUid];
    if (!group || !sender) throw new Error('Group or user not found.');
    const text = (input.text || '').trim().slice(0, 1000);
    if (!text && !input.sharedTrack) throw new Error('Message cannot be empty.');
    const now = new Date().toISOString();
    const msg: StoredGroupMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      groupId: input.groupId,
      senderId: sender.uid,
      senderName: sender.displayName,
      senderUsername: sender.username,
      text,
      ...(input.sharedTrack ? { sharedTrack: input.sharedTrack } : {}),
      createdAt: now,
    };
    if (!this.state.groupMessages[input.groupId]) this.state.groupMessages[input.groupId] = [];
    this.state.groupMessages[input.groupId].push(msg);
    if (this.state.groupMessages[input.groupId].length > 200) {
      this.state.groupMessages[input.groupId] = this.state.groupMessages[input.groupId].slice(-200);
    }
    group.lastMessageText = (text || (input.sharedTrack ? `Shared track: ${input.sharedTrack.title} — ${input.sharedTrack.artist}` : '')).slice(0, 160);
    group.lastMessageAt = now;
    group.updatedAt = now;
    this.emit('social', { kind: 'group_message', groupId: input.groupId });
    return msg;
  }

  // ===== GROUP LISTENING ROOMS =====
  public getGroupRooms(groupId: string, actorUid?: string): GroupListeningRoom[] {
    const grp = this.state.groups[groupId];
    const fallbackUid = actorUid || grp?.ownerId || 'system';
    const fallbackUsername = this.state.users[fallbackUid]?.username || 'listener';
    const rooms = this.ensureGroupRoomsInternal(groupId, fallbackUid, fallbackUsername);
    const nowMs = Date.now();
    return [rooms.room_1, rooms.room_2].map((r) => this.normalizeRoomSnapshot(r, nowMs));
  }

  private normalizeRoomSnapshot<T extends GroupListeningRoom | LiveRoom>(room: T, nowMs: number): T {
    const cleanListeners = pruneStaleListenersMap(room.activeListeners, nowMs);
    const hasLive = Object.keys(cleanListeners).length > 0;
    if (room.isPlaying && !hasLive) {
      const frozen = computeRoomPlaybackPosition(room, nowMs);
      room.isPlaying = false;
      room.positionSec = frozen;
      room.startedAtMs = null;
      room.activeListeners = {};
    } else {
      room.activeListeners = cleanListeners;
    }
    return { ...room, activeListeners: { ...room.activeListeners }, queue: [...room.queue] };
  }

  public renameGroupRoom(groupId: string, slot: 1 | 2, actorUid: string, name: string): GroupListeningRoom {
    const user = this.state.users[actorUid];
    const rooms = this.ensureGroupRoomsInternal(groupId, actorUid, user?.username || 'listener');
    const roomId: 'room_1' | 'room_2' = slot === 2 ? 'room_2' : 'room_1';
    const clean = name.trim().slice(0, 60);
    if (!clean) throw new Error('Room name cannot be empty.');
    rooms[roomId].name = clean;
    rooms[roomId].updatedBy = actorUid;
    rooms[roomId].updatedByUsername = user?.username || 'listener';
    rooms[roomId].updatedAt = new Date().toISOString();
    this.emit('social', { kind: 'group_room', groupId, roomId });
    return rooms[roomId];
  }

  // ===== LIVE ROOMS =====
  public listLiveRooms(): LiveRoom[] {
    const nowMs = Date.now();
    return Object.values(this.state.liveRooms)
      .map((r) => this.normalizeRoomSnapshot(r, nowMs))
      .sort((a, b) => {
        if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }

  public createLiveRoom(input: {
    hostUid: string;
    title: string;
    description?: string;
    initialTrack?: SharedTrackPayload | null;
  }): LiveRoom {
    const host = this.state.users[input.hostUid];
    if (!host) throw new Error('Please sign in first to start a public live room.');
    const title = (input.title || '').trim().slice(0, 60);
    if (!title) throw new Error('Please enter a Live Room title.');
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const roomId = `live_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
    const room: LiveRoom = {
      id: roomId,
      title,
      description: (input.description || '').trim().slice(0, 200),
      visibility: 'public',
      hostId: host.uid,
      hostName: host.displayName,
      hostUsername: host.username,
      currentTrack: input.initialTrack || null,
      isPlaying: Boolean(input.initialTrack),
      positionSec: 0,
      startedAtMs: input.initialTrack ? nowMs : null,
      queue: [],
      activeListeners: {
        [host.uid]: {
          uid: host.uid,
          username: host.username,
          displayName: host.displayName,
          lastSeenMs: nowMs,
        },
      },
      updatedBy: host.uid,
      updatedByUsername: host.username,
      createdAt: now,
      updatedAt: now,
    };
    this.state.liveRooms[roomId] = room;
    this.state.liveRoomMessages[roomId] = [];
    this.emit('social', { kind: 'live_room_created', roomId });
    return room;
  }

  public deleteLiveRoom(roomId: string, actorUid: string): void {
    const room = this.state.liveRooms[roomId];
    if (!room) return;
    if (room.hostId !== actorUid) throw new Error('Only the current Live Room host can close this room.');
    delete this.state.liveRooms[roomId];
    delete this.state.liveRoomMessages[roomId];
    this.emit('social', { kind: 'live_room_deleted', roomId });
  }

  public listLiveRoomMessages(roomId: string): LiveRoomMessage[] {
    return (this.state.liveRoomMessages[roomId] || []).slice(-60);
  }

  public sendLiveRoomMessage(input: {
    roomId: string;
    senderUid: string;
    text: string;
    sharedTrack?: SharedTrackPayload;
  }): LiveRoomMessage {
    const room = this.state.liveRooms[input.roomId];
    const sender = this.state.users[input.senderUid];
    if (!room || !sender) throw new Error('Room or user not found.');
    const text = (input.text || '').trim().slice(0, 500);
    if (!text && !input.sharedTrack) throw new Error('Message cannot be empty.');
    const msg: LiveRoomMessage = {
      id: `lmsg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      roomId: input.roomId,
      senderId: sender.uid,
      senderName: sender.displayName,
      senderUsername: sender.username,
      text,
      ...(input.sharedTrack ? { sharedTrack: input.sharedTrack } : {}),
      createdAt: new Date().toISOString(),
    };
    if (!this.state.liveRoomMessages[input.roomId]) this.state.liveRoomMessages[input.roomId] = [];
    this.state.liveRoomMessages[input.roomId].push(msg);
    if (this.state.liveRoomMessages[input.roomId].length > 150) {
      this.state.liveRoomMessages[input.roomId] = this.state.liveRoomMessages[input.roomId].slice(-150);
    }
    this.emit('social', { kind: 'live_room_message', roomId: input.roomId });
    return msg;
  }

  private resolveRoomRef(target: { kind: 'group'; groupId: string; roomId: 'room_1' | 'room_2' } | { kind: 'live'; roomId: string }): GroupListeningRoom | LiveRoom | null {
    if (target.kind === 'group') {
      const grp = this.state.groupRooms[target.groupId];
      return grp ? grp[target.roomId] || null : null;
    }
    return this.state.liveRooms[target.roomId] || null;
  }

  public joinOrHeartbeatRoom(
    target: { kind: 'group'; groupId: string; roomId: 'room_1' | 'room_2' } | { kind: 'live'; roomId: string },
    actorUid: string
  ): GroupListeningRoom | LiveRoom {
    const user = this.state.users[actorUid];
    if (!user) throw new Error('Please sign in first.');
    if (target.kind === 'group') {
      this.ensureGroupRoomsInternal(target.groupId, user.uid, user.username);
    }
    const room = this.resolveRoomRef(target);
    if (!room) throw new Error('Listening room no longer exists.');
    const nowMs = Date.now();
    const clean = pruneStaleListenersMap(room.activeListeners, nowMs);
    const wasEmpty = Object.keys(clean).length === 0;
    clean[user.uid] = {
      uid: user.uid,
      username: user.username,
      displayName: user.displayName,
      lastSeenMs: nowMs,
    };
    room.activeListeners = clean;

    if (target.kind === 'live') {
      const live = room as LiveRoom;
      if (wasEmpty || !clean[live.hostId]) {
        live.hostId = user.uid;
        live.hostName = user.displayName;
        live.hostUsername = user.username;
      }
    }

    if (room.currentTrack) {
      if (!room.isPlaying || wasEmpty) {
        const resumePos = computeRoomPlaybackPosition(room, nowMs);
        if (room.currentTrack.durationSec > 0 && !room.currentTrack.isLive && resumePos >= room.currentTrack.durationSec - 1) {
          if (room.queue.length > 0) {
            room.currentTrack = room.queue.shift()!;
            room.positionSec = 0;
            room.isPlaying = true;
            room.startedAtMs = nowMs;
          } else {
            room.currentTrack = null;
            room.positionSec = 0;
            room.isPlaying = false;
            room.startedAtMs = null;
          }
        } else {
          room.positionSec = resumePos;
          room.isPlaying = true;
          room.startedAtMs = nowMs;
        }
      }
    } else if (room.queue.length > 0) {
      room.currentTrack = room.queue.shift()!;
      room.positionSec = 0;
      room.isPlaying = true;
      room.startedAtMs = nowMs;
    }

    room.updatedBy = user.uid;
    room.updatedByUsername = user.username;
    room.updatedAt = new Date(nowMs).toISOString();
    this.emit('social', { kind: 'room_updated', target });
    return { ...room };
  }

  public leaveRoom(
    target: { kind: 'group'; groupId: string; roomId: 'room_1' | 'room_2' } | { kind: 'live'; roomId: string },
    actorUid: string
  ): void {
    const room = this.resolveRoomRef(target);
    if (!room) return;
    const nowMs = Date.now();
    const clean = pruneStaleListenersMap(room.activeListeners, nowMs);
    delete clean[actorUid];
    const remaining = Object.values(clean);
    room.activeListeners = clean;

    if (target.kind === 'live') {
      const live = room as LiveRoom;
      if (live.hostId === actorUid && remaining.length > 0) {
        const nextAdmin = remaining[0];
        live.hostId = nextAdmin.uid;
        live.hostName = nextAdmin.displayName;
        live.hostUsername = nextAdmin.username;
      }
    }

    if (remaining.length === 0 && room.isPlaying) {
      room.positionSec = computeRoomPlaybackPosition(room, nowMs);
      room.isPlaying = false;
      room.startedAtMs = null;
    }
    room.updatedAt = new Date(nowMs).toISOString();
    this.emit('social', { kind: 'room_updated', target });
  }

  public mutateRoom(
    target: { kind: 'group'; groupId: string; roomId: 'room_1' | 'room_2' } | { kind: 'live'; roomId: string },
    actorUid: string,
    action: {
      op: 'play' | 'enqueue' | 'remove' | 'move' | 'clear' | 'start_queue' | 'skip' | 'advance_end';
      track?: SharedTrackPayload;
      autoPlayIfIdle?: boolean;
      index?: number;
      fromIndex?: number;
      toIndex?: number;
      endedTrackId?: string;
    }
  ): { room: GroupListeningRoom | LiveRoom; startedPlaying?: boolean } {
    const user = this.state.users[actorUid];
    if (!user) throw new Error('Please sign in first.');
    if (target.kind === 'group') {
      this.ensureGroupRoomsInternal(target.groupId, user.uid, user.username);
    }
    const room = this.resolveRoomRef(target);
    if (!room) throw new Error('Listening room no longer exists.');
    const nowMs = Date.now();
    const clean = pruneStaleListenersMap(room.activeListeners, nowMs);
    const hasAnyone = Object.keys(clean).length > 0;
    room.activeListeners = clean;

    let startedPlaying = false;

    if (action.op === 'play' && action.track) {
      if (target.kind === 'group' && room.currentTrack) {
        throw new Error('Group room members can add songs to the queue, but cannot stop or replace another playing song.');
      }
      if (target.kind === 'live' && (room as LiveRoom).hostId !== actorUid) {
        throw new Error('Only the current Live Room admin can play or change songs.');
      }
      room.currentTrack = action.track;
      room.positionSec = 0;
      room.isPlaying = hasAnyone;
      room.startedAtMs = hasAnyone ? nowMs : null;
      startedPlaying = hasAnyone;
    } else if (action.op === 'enqueue' && action.track) {
      if (target.kind === 'live' && (room as LiveRoom).hostId !== actorUid) {
        throw new Error('Only the current Live Room admin can add songs here.');
      }
      if (!room.currentTrack && action.autoPlayIfIdle !== false) {
        room.currentTrack = action.track;
        room.positionSec = 0;
        room.isPlaying = hasAnyone;
        room.startedAtMs = hasAnyone ? nowMs : null;
        startedPlaying = hasAnyone;
      } else {
        if (room.queue.length >= 25) throw new Error('Room queue has reached the 25-song limit.');
        room.queue.push(action.track);
      }
    } else if (action.op === 'remove' && typeof action.index === 'number') {
      if (target.kind === 'live' && (room as LiveRoom).hostId !== actorUid) {
        throw new Error('Only the current Live Room admin can remove songs.');
      }
      if (action.index >= 0 && action.index < room.queue.length) {
        room.queue.splice(action.index, 1);
      }
    } else if (action.op === 'move' && typeof action.fromIndex === 'number' && typeof action.toIndex === 'number') {
      if (target.kind === 'group') throw new Error('Group members cannot reorder other members’ tracks.');
      if ((room as LiveRoom).hostId !== actorUid) throw new Error('Only the current Live Room admin can reorder the queue.');
      if (
        action.fromIndex >= 0 &&
        action.toIndex >= 0 &&
        action.fromIndex < room.queue.length &&
        action.toIndex < room.queue.length
      ) {
        const [moved] = room.queue.splice(action.fromIndex, 1);
        room.queue.splice(action.toIndex, 0, moved);
      }
    } else if (action.op === 'clear') {
      if (target.kind === 'group') throw new Error('Group members cannot clear the shared queue.');
      if ((room as LiveRoom).hostId !== actorUid) throw new Error('Only the current Live Room admin can clear the queue.');
      room.queue = [];
    } else if (action.op === 'start_queue') {
      if (!room.currentTrack && room.queue.length > 0) {
        room.currentTrack = room.queue.shift()!;
        room.positionSec = 0;
        room.isPlaying = hasAnyone;
        room.startedAtMs = hasAnyone ? nowMs : null;
        startedPlaying = hasAnyone;
      }
    } else if (action.op === 'skip' || action.op === 'advance_end') {
      if (action.op === 'skip' && target.kind === 'live' && (room as LiveRoom).hostId !== actorUid) {
        throw new Error('Only the current Live Room admin can skip songs.');
      }
      if (action.op === 'advance_end' && action.endedTrackId && room.currentTrack?.id !== action.endedTrackId) {
        return { room: { ...room } };
      }
      if (room.queue.length > 0) {
        room.currentTrack = room.queue.shift()!;
        room.positionSec = 0;
        room.isPlaying = hasAnyone;
        room.startedAtMs = hasAnyone ? nowMs : null;
      } else {
        room.currentTrack = null;
        room.positionSec = 0;
        room.isPlaying = false;
        room.startedAtMs = null;
      }
    }

    room.updatedBy = user.uid;
    room.updatedByUsername = user.username;
    room.updatedAt = new Date(nowMs).toISOString();
    this.emit('social', { kind: 'room_updated', target });
    return { room: { ...room }, startedPlaying };
  }

  public recordAnalyticsEvent(evt: SocialSnapshotData['analyticsEvents'][number]): void {
    this.state.analyticsEvents.push({ ...evt, timestamp: evt.timestamp || new Date().toISOString() });
    if (this.state.analyticsEvents.length > 500) {
      this.state.analyticsEvents = this.state.analyticsEvents.slice(-500);
    }
    this.scheduleSave();
  }

  public getAnalyticsSummary() {
    const now = new Date().toISOString();
    const totalPlays = this.state.analyticsEvents.filter((e) => e.type === 'track_play').length;
    const moodCounts = new Map<string, number>();
    const trackCounts = new Map<string, { title: string; artist: string; plays: number }>();
    for (const evt of this.state.analyticsEvents) {
      if (evt.type !== 'track_play') continue;
      for (const m of evt.moods || []) moodCounts.set(m, (moodCounts.get(m) || 0) + 1);
      if (evt.title) {
        const key = `${evt.title}|${evt.artist || ''}`;
        const prev = trackCounts.get(key) || { title: evt.title, artist: evt.artist || 'Unknown', plays: 0 };
        prev.plays += 1;
        trackCounts.set(key, prev);
      }
    }
    return {
      generatedAt: now,
      kpis: {
        totalTrackedUsers: Object.keys(this.state.users).length,
        activeUsers7d: Object.keys(this.state.users).length,
        totalPlays,
        totalCatalogTracks: 0,
        totalCatalogPlaylists: 0,
        totalChatGroups: Object.keys(this.state.groups).length,
        totalLiveRooms: Object.keys(this.state.liveRooms).length,
      },
      topMoods: Array.from(moodCounts.entries()).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8),
      topTracks: Array.from(trackCounts.values()).sort((a, b) => b.plays - a.plays).slice(0, 8),
    };
  }
}
