import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../lib/firebase';
import { LocalChatProvider } from './LocalSocialProviders';
import type { Track } from '../types/music';
import type {
  DirectoryUser,
  GroupInviteSummary,
  GroupMemberPermissions,
  GroupMemberRole,
  SharedTrackPayload,
} from '../types/social';
import { useAuth } from './AuthContext';

export type { SharedTrackPayload };

export const DEFAULT_ADMIN_PERMISSIONS: GroupMemberPermissions = {
  canInvite: true,
  canManageRooms: true,
  canRemoveMembers: true,
};

export const DEFAULT_MEMBER_PERMISSIONS: GroupMemberPermissions = {
  canInvite: false,
  canManageRooms: false,
  canRemoveMembers: false,
};

export interface ChatGroupSummary {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  memberIds: string[];
  memberUsernames: Record<string, string>;
  memberRoles?: Record<string, GroupMemberRole>;
  memberPermissions?: Record<string, GroupMemberPermissions>;
  lastMessageText?: string;
  lastMessageAt?: string;
  createdAt: string;
  updatedAt: string;
}

export function getGroupMemberRole(group: ChatGroupSummary, memberUid: string): GroupMemberRole {
  if (group.ownerId === memberUid) return 'admin';
  return group.memberRoles?.[memberUid] === 'admin' ? 'admin' : 'member';
}

export function getGroupMemberPermissions(
  group: ChatGroupSummary,
  memberUid: string
): GroupMemberPermissions {
  if (group.ownerId === memberUid) return { ...DEFAULT_ADMIN_PERMISSIONS };
  const explicit = group.memberPermissions?.[memberUid];
  if (explicit) {
    return {
      canInvite: Boolean(explicit.canInvite),
      canManageRooms: Boolean(explicit.canManageRooms),
      canRemoveMembers: Boolean(explicit.canRemoveMembers),
    };
  }
  const role = getGroupMemberRole(group, memberUid);
  if (role === 'admin') return { ...DEFAULT_ADMIN_PERMISSIONS };
  return {
    canInvite: false,
    canManageRooms: true,
    canRemoveMembers: false,
  };
}

export interface ChatGroupMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderUsername: string;
  text: string;
  sharedTrack?: SharedTrackPayload;
  createdAt: string;
}

interface CreateGroupResult {
  groupId: string;
  addedHandles: string[];
  missingHandles: string[];
}

export interface ChatContextValue {
  groups: ChatGroupSummary[];
  activeGroupId: string | null;
  activeGroupMemberReady: boolean;
  setActiveGroupId: (id: string | null) => void;
  unreadGroupIds: Set<string>;
  hasUnreadChat: boolean;
  pendingInvites: GroupInviteSummary[];
  hasPendingInvites: boolean;
  hasSocialNotification: boolean;
  outgoingPendingInviteUids: Set<string>;
  setViewingChatGroupId: (id: string | null) => void;
  markGroupAsRead: (groupId: string) => void;
  openGroupChat: (groupId: string) => void;
  chatFocusNonce: number;
  chatLoading: boolean;
  chatError: string | null;
  clearChatError: () => void;
  isCreateModalOpen: boolean;
  openCreateModal: () => void;
  closeCreateModal: () => void;
  createGroup: (name: string, description: string, usernames?: string[]) => Promise<CreateGroupResult>;
  addMemberByUsername: (groupId: string, rawUsername: string) => Promise<{ username: string }>;
  fetchDirectoryUsers: () => Promise<DirectoryUser[]>;
  sendGroupInvite: (
    groupId: string,
    targetUser: DirectoryUser,
    role: GroupMemberRole,
    permissions: GroupMemberPermissions
  ) => Promise<void>;
  respondToGroupInvite: (inviteId: string, accept: boolean) => Promise<void>;
  updateMemberPermissions: (
    groupId: string,
    targetUid: string,
    role: GroupMemberRole,
    permissions: GroupMemberPermissions
  ) => Promise<void>;
  removeGroupMember: (groupId: string, targetUid: string) => Promise<void>;
  sendMessage: (groupId: string, text: string, track?: Track | null) => Promise<void>;
  leaveGroup: (groupId: string) => Promise<void>;
  deleteGroup: (groupId: string) => Promise<void>;
  subscribeGroupMessages: (
    groupId: string,
    onUpdate: (messages: ChatGroupMessage[]) => void,
    onError?: () => void
  ) => () => void;
}

export const ChatContext = createContext<ChatContextValue | null>(null);

export function normalizeUsernameHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

const SHARED_TRACK_AVAILABILITY = new Set<Track['availability']>([
  'full',
  'preview',
  'embed_only',
  'region_restricted',
  'unavailable',
  'local_synth_demo',
]);

export function toSharedTrackPayload(
  track: Track,
  addedBy?: { uid: string; username: string }
): SharedTrackPayload {
  const safeId = (track.id?.trim() || `${track.providerId}_${track.providerTrackId}` || 'track').slice(0, 160);
  const safeProviderId = (track.providerId?.trim() || 'audius').slice(0, 64);
  const safeProviderTrackId = (track.providerTrackId?.trim() || safeId).slice(0, 160);
  const safeAvailability: Track['availability'] = SHARED_TRACK_AVAILABILITY.has(track.availability)
    ? track.availability
    : 'full';

  const payload: SharedTrackPayload = {
    id: safeId,
    title: (track.title?.trim() || 'Untitled').slice(0, 160),
    artist: (track.artist?.trim() || 'Unknown Artist').slice(0, 120),
    providerId: safeProviderId,
    providerTrackId: safeProviderTrackId,
    availability: safeAvailability,
    durationSec: Number.isFinite(track.durationSec)
      ? Math.max(0, Math.min(86400, track.durationSec))
      : 0,
  };
  if (
    typeof track.artworkUrl === 'string' &&
    track.artworkUrl.length > 0 &&
    track.artworkUrl.length <= 600 &&
    !track.artworkUrl.startsWith('data:')
  ) {
    payload.artworkUrl = track.artworkUrl;
  }
  if (
    typeof track.streamUrl === 'string' &&
    track.streamUrl.length > 0 &&
    track.streamUrl.length <= 1000 &&
    track.providerId !== 'local' &&
    !track.streamUrl.startsWith('blob:')
  ) {
    payload.streamUrl = track.streamUrl;
  }
  if (typeof track.isLive === 'boolean') {
    payload.isLive = track.isLive;
  }
  if (addedBy?.uid?.trim() && /^[a-zA-Z0-9_-]{1,128}$/.test(addedBy.uid.trim())) {
    payload.addedBy = addedBy.uid.trim();
  }
  const safeAddedHandle = (addedBy?.username ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 30);
  if (safeAddedHandle.length >= 3) {
    payload.addedByUsername = safeAddedHandle;
  }
  return payload;
}

export function sharedTrackToTrack(p: SharedTrackPayload): Track {
  return {
    id: p.id,
    title: p.title,
    artist: p.artist,
    providerId: p.providerId,
    providerTrackId: p.providerTrackId,
    availability: p.availability,
    artworkUrl: p.artworkUrl ?? '',
    durationSec: p.durationSec,
    streamUrl: p.streamUrl ?? '',
    isLive: p.isLive,
    album: '',
    genre: '',
    mood: '',
    accentColor: 'var(--accent-color)',
    isDemoSynth: false,
  };
}

const SEEN_STORAGE_PREFIX = 'justice_chat_seen_';

function loadSeenMap(uid: string | null): Record<string, string> {
  if (!uid || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${uid}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.length > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSeenMap(uid: string | null, map: Record<string, string>) {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${SEEN_STORAGE_PREFIX}${uid}`, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function isTimestampNewer(candidateIso: string | undefined, seenIso: string | undefined): boolean {
  if (!candidateIso) return false;
  if (!seenIso) return true;
  const candidateMs = Date.parse(candidateIso);
  const seenMs = Date.parse(seenIso);
  if (Number.isFinite(candidateMs) && Number.isFinite(seenMs)) {
    return candidateMs > seenMs;
  }
  return candidateIso > seenIso;
}

function FirebaseChatProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, authReady } = useAuth();
  const uid = user?.uid ?? null;

  const [groups, setGroups] = useState<ChatGroupSummary[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [confirmedGroupIds, setConfirmedGroupIds] = useState<Set<string>>(() => new Set());
  const [viewingChatGroupId, setViewingChatGroupId] = useState<string | null>(null);
  const [chatFocusNonce, setChatFocusNonce] = useState(0);
  const [seenMap, setSeenMap] = useState<Record<string, string>>({});
  const [pendingInvites, setPendingInvites] = useState<GroupInviteSummary[]>([]);
  const [outgoingPendingInviteUids, setOutgoingPendingInviteUids] = useState<Set<string>>(new Set());
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  const recentSelfSendRef = useRef<Record<string, number>>({});
  const groupsRef = useRef<ChatGroupSummary[]>([]);
  groupsRef.current = groups;
  const confirmedGroupIdsRef = useRef<Set<string>>(confirmedGroupIds);
  confirmedGroupIdsRef.current = confirmedGroupIds;

  useEffect(() => {
    setSeenMap(loadSeenMap(uid));
  }, [uid]);

  const markGroupSeenAt = useCallback(
    (groupId: string, timestampIso?: string) => {
      if (!uid || !groupId) return;
      const targetGroup = groupsRef.current.find((g) => g.id === groupId);
      const effectiveTs = timestampIso ?? targetGroup?.lastMessageAt;
      if (!effectiveTs) return;

      setSeenMap((prev) => {
        if (prev[groupId] && !isTimestampNewer(effectiveTs, prev[groupId])) {
          return prev;
        }
        const next = { ...prev, [groupId]: effectiveTs };
        saveSeenMap(uid, next);
        return next;
      });
    },
    [uid]
  );

  const markGroupAsRead = useCallback(
    (groupId: string) => {
      markGroupSeenAt(groupId);
    },
    [markGroupSeenAt]
  );

  const openGroupChat = useCallback(
    (groupId: string) => {
      setActiveGroupId(groupId);
      setChatFocusNonce((n) => n + 1);
      markGroupSeenAt(groupId);
    },
    [markGroupSeenAt]
  );

  useEffect(() => {
    if (!authReady) return;
    if (!uid) {
      setGroups([]);
      setActiveGroupId(null);
      setConfirmedGroupIds(new Set());
      setViewingChatGroupId(null);
      setChatLoading(false);
      return;
    }

    setChatLoading(true);
    const q = query(
      collection(db, 'chatGroups'),
      where('memberIds', 'array-contains', uid),
      limit(25)
    );

    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => {
        let hasNewlyConfirmed = false;
        const knownConfirmed = confirmedGroupIdsRef.current;
        for (const d of snap.docs) {
          if (!d.metadata.hasPendingWrites && !knownConfirmed.has(d.id)) {
            hasNewlyConfirmed = true;
            break;
          }
        }
        if (hasNewlyConfirmed) {
          setConfirmedGroupIds((prev) => {
            const next = new Set(prev);
            for (const d of snap.docs) {
              if (!d.metadata.hasPendingWrites) {
                next.add(d.id);
              }
            }
            return next;
          });
        }

        const list: ChatGroupSummary[] = snap.docs
          .map((d) => {
            const data = d.data();
            const rawRoles =
              data.memberRoles && typeof data.memberRoles === 'object'
                ? (data.memberRoles as Record<string, GroupMemberRole>)
                : undefined;
            const rawPerms =
              data.memberPermissions && typeof data.memberPermissions === 'object'
                ? (data.memberPermissions as Record<string, GroupMemberPermissions>)
                : undefined;
            return {
              id: String(data.id ?? d.id),
              name: String(data.name ?? 'Untitled Group'),
              description: String(data.description ?? ''),
              ownerId: String(data.ownerId ?? ''),
              memberIds: Array.isArray(data.memberIds) ? data.memberIds.map(String) : [],
              memberUsernames:
                data.memberUsernames && typeof data.memberUsernames === 'object'
                  ? (data.memberUsernames as Record<string, string>)
                  : {},
              memberRoles: rawRoles,
              memberPermissions: rawPerms,
              lastMessageText: typeof data.lastMessageText === 'string' ? data.lastMessageText : undefined,
              lastMessageAt: data.lastMessageAt?.toDate?.()?.toISOString?.(),
              createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
              updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
            };
          })
          .sort((a, b) => (b.lastMessageAt ?? b.updatedAt).localeCompare(a.lastMessageAt ?? a.updatedAt));

        setGroups(list);
        setActiveGroupId((prev) => {
          if (prev && list.some((g) => g.id === prev)) return prev;
          return list[0]?.id ?? null;
        });

        // Auto-mark seen if this snapshot update came immediately after our own sendMessage
        const now = Date.now();
        setSeenMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const grp of list) {
            if (!grp.lastMessageAt) continue;
            const selfTs = recentSelfSendRef.current[grp.id];
            const isRecentSelfSend = typeof selfTs === 'number' && now - selfTs < 15_000;
            if (isRecentSelfSend && isTimestampNewer(grp.lastMessageAt, next[grp.id])) {
              next[grp.id] = grp.lastMessageAt;
              changed = true;
            }
          }
          if (changed) {
            saveSeenMap(uid, next);
            return next;
          }
          return prev;
        });

        setChatLoading(false);
      },
      (error) => {
        setChatLoading(false);
        setChatError('Unable to load your chat groups.');
        try {
          handleFirestoreError(error, OperationType.LIST, 'chatGroups');
        } catch {
          // Already logged
        }
      }
    );

    return () => unsubscribe();
  }, [authReady, uid]);

  // Mark the currently open group chat as read whenever viewing it while page is visible
  useEffect(() => {
    if (!uid || !viewingChatGroupId) return;
    const syncVisibleRead = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const target = groups.find((g) => g.id === viewingChatGroupId);
      if (target?.lastMessageAt) {
        markGroupSeenAt(target.id, target.lastMessageAt);
      }
    };

    syncVisibleRead();
    document.addEventListener('visibilitychange', syncVisibleRead);
    window.addEventListener('focus', syncVisibleRead);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibleRead);
      window.removeEventListener('focus', syncVisibleRead);
    };
  }, [uid, viewingChatGroupId, groups, markGroupSeenAt]);

  // Subscribe to incoming group invites for the signed-in user
  useEffect(() => {
    if (!authReady || !uid) {
      setPendingInvites([]);
      return;
    }

    const q = query(collection(db, 'groupInvites'), where('toUid', '==', uid), limit(25));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const list: GroupInviteSummary[] = snap.docs
          .map((d) => {
            const data = d.data();
            const rawPerms = (data.permissions ?? {}) as Partial<GroupMemberPermissions>;
            return {
              id: String(data.id ?? d.id),
              groupId: String(data.groupId ?? ''),
              groupName: String(data.groupName ?? 'Chat Group'),
              fromUid: String(data.fromUid ?? ''),
              fromUsername: String(data.fromUsername ?? ''),
              fromDisplayName: String(data.fromDisplayName ?? ''),
              toUid: String(data.toUid ?? ''),
              toUsername: String(data.toUsername ?? ''),
              role: data.role === 'admin' ? ('admin' as const) : ('member' as const),
              permissions: {
                canInvite: Boolean(rawPerms.canInvite),
                canManageRooms: Boolean(rawPerms.canManageRooms),
                canRemoveMembers: Boolean(rawPerms.canRemoveMembers),
              },
              status: (data.status as GroupInviteSummary['status']) ?? 'pending',
              createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
              updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
            };
          })
          .filter((inv) => inv.status === 'pending')
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setPendingInvites(list);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'groupInvites');
        } catch {
          // Already logged
        }
      }
    );

    return () => unsubscribe();
  }, [authReady, uid]);

  // Track pending invites already sent from the currently active group
  const activeGroupMemberReady = Boolean(
    uid &&
      activeGroupId &&
      confirmedGroupIds.has(activeGroupId) &&
      groups.some(
        (g) => g.id === activeGroupId && (g.ownerId === uid || g.memberIds.includes(uid))
      )
  );
  useEffect(() => {
    if (!authReady || !uid || !activeGroupId || !activeGroupMemberReady) {
      setOutgoingPendingInviteUids(new Set());
      return;
    }

    const q = query(collection(db, 'groupInvites'), where('groupId', '==', activeGroupId), limit(50));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const nextSet = new Set<string>();
        snap.docs.forEach((d) => {
          const data = d.data();
          if (data.status === 'pending' && typeof data.toUid === 'string') {
            nextSet.add(data.toUid);
          }
        });
        setOutgoingPendingInviteUids(nextSet);
      },
      () => {
        setOutgoingPendingInviteUids(new Set());
      }
    );

    return () => unsubscribe();
  }, [authReady, uid, activeGroupId, activeGroupMemberReady]);

  const createGroup = useCallback(
    async (rawName: string, rawDescription: string, rawUsernames: string[] = []): Promise<CreateGroupResult> => {
      if (!user || !profile) {
        throw new Error('Please sign in first to create a chat group.');
      }
      const name = rawName.trim().slice(0, 60);
      const description = rawDescription.trim().slice(0, 200);
      if (!name) {
        throw new Error('Please enter a group name.');
      }

      const memberIds: string[] = [user.uid];
      const memberUsernames: Record<string, string> = {
        [user.uid]: profile.username,
      };
      const memberRoles: Record<string, GroupMemberRole> = {
        [user.uid]: 'admin',
      };
      const memberPermissions: Record<string, GroupMemberPermissions> = {
        [user.uid]: { ...DEFAULT_ADMIN_PERMISSIONS },
      };
      const addedHandles: string[] = [];
      const missingHandles: string[] = [];

      const uniqueHandles = Array.from(
        new Set(rawUsernames.map(normalizeUsernameHandle).filter(Boolean))
      ).slice(0, 20);

      for (const handle of uniqueHandles) {
        if (handle === profile.username) continue;
        if (!/^[a-z0-9_]{3,30}$/.test(handle)) {
          missingHandles.push(handle);
          continue;
        }
        const snap = await getDoc(doc(db, 'usernames', handle));
        if (!snap.exists()) {
          missingHandles.push(handle);
          continue;
        }
        const targetUid = String(snap.data().uid ?? '');
        if (!targetUid || memberIds.includes(targetUid) || memberIds.length >= 50) continue;
        memberIds.push(targetUid);
        memberUsernames[targetUid] = handle;
        memberRoles[targetUid] = 'member';
        memberPermissions[targetUid] = { ...DEFAULT_MEMBER_PERMISSIONS };
        addedHandles.push(handle);
      }

      const groupId = `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        await setDoc(doc(db, 'chatGroups', groupId), {
          id: groupId,
          name,
          description,
          ownerId: user.uid,
          memberIds,
          memberUsernames,
          memberRoles,
          memberPermissions,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Initialize 2 private synchronized music rooms for this group after parent doc exists
        const roomBatch = writeBatch(db);
        for (const slot of [1, 2] as const) {
          const roomId = `room_${slot}`;
          roomBatch.set(doc(db, 'chatGroups', groupId, 'rooms', roomId), {
            id: roomId,
            groupId,
            slot,
            name: `Music Room ${slot}`,
            isPlaying: false,
            positionSec: 0,
            queue: [],
            hostId: user.uid,
            hostUsername: profile.username,
            updatedBy: user.uid,
            updatedByUsername: profile.username,
            updatedAt: serverTimestamp(),
          });
        }
        await roomBatch.commit().catch(() => undefined);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `chatGroups/${groupId}`);
      }

      setActiveGroupId(groupId);
      return { groupId, addedHandles, missingHandles };
    },
    [user, profile]
  );

  const addMemberByUsername = useCallback(
    async (groupId: string, rawUsername: string): Promise<{ username: string }> => {
      if (!user) throw new Error('Please sign in first.');
      const group = groups.find((g) => g.id === groupId);
      if (!group) throw new Error('Group not found.');

      const handle = normalizeUsernameHandle(rawUsername);
      if (!/^[a-z0-9_]{3,30}$/.test(handle)) {
        throw new Error('Usernames are 3–30 lowercase letters, numbers, or underscores.');
      }
      if (group.memberIds.length >= 50) {
        throw new Error('This group has reached the 50-member limit.');
      }

      const snap = await getDoc(doc(db, 'usernames', handle));
      if (!snap.exists()) {
        throw new Error(`No user found with @${handle}.`);
      }

      const targetUid = String(snap.data().uid ?? '');
      if (!targetUid) {
        throw new Error(`Could not resolve @${handle}.`);
      }
      if (group.memberIds.includes(targetUid)) {
        throw new Error(`@${handle} is already in this group.`);
      }

      const nextMemberIds = [...group.memberIds, targetUid];
      const nextMemberUsernames = {
        ...group.memberUsernames,
        [targetUid]: handle,
      };

      try {
        await updateDoc(doc(db, 'chatGroups', groupId), {
          memberIds: nextMemberIds,
          memberUsernames: nextMemberUsernames,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `chatGroups/${groupId}`);
      }

      return { username: handle };
    },
    [user, groups]
  );

  const fetchDirectoryUsers = useCallback(async (): Promise<DirectoryUser[]> => {
    if (!user) return [];
    try {
      const snap = await getDocs(query(collection(db, 'userDirectory'), limit(100)));
      return snap.docs
        .map((d) => {
          const data = d.data();
          const username = String(data.username ?? '');
          return {
            uid: String(data.uid ?? d.id),
            username,
            usernameLower: String(data.usernameLower || username).toLowerCase(),
            displayName: String(data.displayName ?? username ?? 'Listener'),
            avatarUrl: typeof data.avatarUrl === 'string' && data.avatarUrl ? data.avatarUrl : undefined,
            allowGroupInvites: data.allowGroupInvites !== false,
          };
        })
        .filter((entry) => entry.uid !== user.uid && entry.allowGroupInvites && Boolean(entry.username))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'userDirectory');
      return [];
    }
  }, [user]);

  const sendGroupInvite = useCallback(
    async (
      groupId: string,
      targetUser: DirectoryUser,
      role: GroupMemberRole,
      permissions: GroupMemberPermissions
    ) => {
      if (!user || !profile) throw new Error('Please sign in first.');
      const group = groups.find((g) => g.id === groupId);
      if (!group) throw new Error('Group not found.');

      const myPerms = getGroupMemberPermissions(group, user.uid);
      const myRole = getGroupMemberRole(group, user.uid);
      if (group.ownerId !== user.uid && myRole !== 'admin' && !myPerms.canInvite) {
        throw new Error('You do not have permission to invite people to this group.');
      }
      if (group.memberIds.length >= 50) {
        throw new Error('This group has reached the 50-member limit.');
      }
      if (group.memberIds.includes(targetUser.uid)) {
        throw new Error(`@${targetUser.username} is already in this group.`);
      }

      const inviteId = `${groupId}_${targetUser.uid}`;
      const inviteRef = doc(db, 'groupInvites', inviteId);
      const normalizedPerms: GroupMemberPermissions =
        role === 'admin'
          ? {
              canInvite: permissions.canInvite,
              canManageRooms: permissions.canManageRooms,
              canRemoveMembers: permissions.canRemoveMembers,
            }
          : {
              canInvite: Boolean(permissions.canInvite),
              canManageRooms: Boolean(permissions.canManageRooms),
              canRemoveMembers: Boolean(permissions.canRemoveMembers),
            };

      try {
        const existingSnap = await getDoc(inviteRef).catch(() => null);
        let existingCreatedAt = serverTimestamp();
        if (existingSnap && existingSnap.exists()) {
          const existingData = existingSnap.data();
          if (existingData.status === 'pending') {
            throw new Error(`An invitation is already pending for @${targetUser.username}.`);
          }
          if (existingData.createdAt) {
            existingCreatedAt = existingData.createdAt;
          }
        }
        await setDoc(inviteRef, {
          id: inviteId,
          groupId,
          groupName: group.name.slice(0, 60),
          fromUid: user.uid,
          fromUsername: profile.username,
          fromDisplayName: (profile.displayName || profile.username).slice(0, 60),
          toUid: targetUser.uid,
          toUsername: targetUser.username,
          role,
          permissions: normalizedPerms,
          status: 'pending',
          createdAt: existingCreatedAt,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        if (error instanceof Error && error.message.includes('already pending')) {
          throw error;
        }
        handleFirestoreError(error, OperationType.WRITE, `groupInvites/${inviteId}`);
      }
    },
    [user, profile, groups]
  );

  const respondToGroupInvite = useCallback(
    async (inviteId: string, accept: boolean) => {
      if (!user || !profile) throw new Error('Please sign in first.');
      const invite = pendingInvites.find((item) => item.id === inviteId);
      if (!invite) throw new Error('Invitation is no longer available.');

      const inviteRef = doc(db, 'groupInvites', invite.id);
      if (!accept) {
        try {
          await updateDoc(inviteRef, {
            status: 'declined',
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `groupInvites/${invite.id}`);
        }
        return;
      }

      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'chatGroups', invite.groupId), {
          memberIds: arrayUnion(user.uid),
          [`memberUsernames.${user.uid}`]: profile.username,
          [`memberRoles.${user.uid}`]: invite.role,
          [`memberPermissions.${user.uid}`]: invite.permissions,
          updatedAt: serverTimestamp(),
        });
        batch.update(inviteRef, {
          status: 'accepted',
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        setActiveGroupId(invite.groupId);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `chatGroups/${invite.groupId}`);
      }
    },
    [user, profile, pendingInvites]
  );

  const updateMemberPermissions = useCallback(
    async (
      groupId: string,
      targetUid: string,
      role: GroupMemberRole,
      permissions: GroupMemberPermissions
    ) => {
      if (!user) throw new Error('Please sign in first.');
      const group = groups.find((g) => g.id === groupId);
      if (!group) throw new Error('Group not found.');
      if (targetUid === group.ownerId) {
        throw new Error('The group owner always keeps full admin access.');
      }

      const myRole = getGroupMemberRole(group, user.uid);
      const myPerms = getGroupMemberPermissions(group, user.uid);
      if (group.ownerId !== user.uid && myRole !== 'admin' && !myPerms.canRemoveMembers) {
        throw new Error('You do not have permission to edit member roles.');
      }

      try {
        await updateDoc(doc(db, 'chatGroups', groupId), {
          [`memberRoles.${targetUid}`]: role,
          [`memberPermissions.${targetUid}`]: {
            canInvite: Boolean(permissions.canInvite),
            canManageRooms: Boolean(permissions.canManageRooms),
            canRemoveMembers: Boolean(permissions.canRemoveMembers),
          },
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `chatGroups/${groupId}`);
      }
    },
    [user, groups]
  );

  const removeGroupMember = useCallback(
    async (groupId: string, targetUid: string) => {
      if (!user) throw new Error('Please sign in first.');
      const group = groups.find((g) => g.id === groupId);
      if (!group) throw new Error('Group not found.');
      if (targetUid === group.ownerId) {
        throw new Error('Cannot remove the group owner.');
      }
      if (targetUid === user.uid) {
        throw new Error('Use Leave Group to remove yourself.');
      }

      const myRole = getGroupMemberRole(group, user.uid);
      const myPerms = getGroupMemberPermissions(group, user.uid);
      if (group.ownerId !== user.uid && myRole !== 'admin' && !myPerms.canRemoveMembers) {
        throw new Error('You do not have permission to remove members.');
      }

      const nextIds = group.memberIds.filter((id) => id !== targetUid);
      const nextUsernames = { ...group.memberUsernames };
      delete nextUsernames[targetUid];
      const nextRoles = { ...(group.memberRoles ?? {}) };
      delete nextRoles[targetUid];
      const nextPerms = { ...(group.memberPermissions ?? {}) };
      delete nextPerms[targetUid];

      try {
        await updateDoc(doc(db, 'chatGroups', groupId), {
          memberIds: nextIds,
          memberUsernames: nextUsernames,
          memberRoles: nextRoles,
          memberPermissions: nextPerms,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `chatGroups/${groupId}`);
      }
    },
    [user, groups]
  );

  const sendMessage = useCallback(
    async (groupId: string, rawText: string, track?: Track | null) => {
      if (!user || !profile) {
        throw new Error('Please sign in to send messages.');
      }
      const text = rawText.trim().slice(0, 1000);
      if (!text && !track) return;

      const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const msgRef = doc(db, 'chatGroups', groupId, 'messages', msgId);
      const groupRef = doc(db, 'chatGroups', groupId);

      const messagePayload: Record<string, unknown> = {
        id: msgId,
        groupId,
        senderId: user.uid,
        senderName: (profile.displayName || user.displayName || 'Listener').slice(0, 60),
        senderUsername: profile.username,
        text,
        createdAt: serverTimestamp(),
      };

      if (track) {
        messagePayload.sharedTrack = toSharedTrackPayload(track);
      }

      const previewText = (
        text ||
        (track ? `Shared track: ${track.title} — ${track.artist}` : '')
      ).slice(0, 160);

      try {
        recentSelfSendRef.current[groupId] = Date.now();
        const batch = writeBatch(db);
        batch.set(msgRef, messagePayload);
        batch.update(groupRef, {
          lastMessageText: previewText,
          lastMessageAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        recentSelfSendRef.current[groupId] = Date.now();
      } catch (error) {
        delete recentSelfSendRef.current[groupId];
        handleFirestoreError(error, OperationType.CREATE, `chatGroups/${groupId}/messages/${msgId}`);
      }
    },
    [user, profile]
  );

  const leaveGroup = useCallback(
    async (groupId: string) => {
      if (!user) return;
      const group = groups.find((g) => g.id === groupId);
      if (!group) return;
      if (group.ownerId === user.uid) {
        throw new Error('Group owners can delete the group instead of leaving.');
      }

      const nextIds = group.memberIds.filter((id) => id !== user.uid);
      const nextUsernames = { ...group.memberUsernames };
      delete nextUsernames[user.uid];
      const nextRoles = { ...(group.memberRoles ?? {}) };
      delete nextRoles[user.uid];
      const nextPerms = { ...(group.memberPermissions ?? {}) };
      delete nextPerms[user.uid];

      const wasActive = activeGroupId === groupId;
      const wasConfirmed = confirmedGroupIdsRef.current.has(groupId);
      setConfirmedGroupIds((prev) => {
        if (!prev.has(groupId)) return prev;
        const next = new Set(prev);
        next.delete(groupId);
        return next;
      });
      if (wasActive) {
        setActiveGroupId((prev) => (prev === groupId ? null : prev));
        await new Promise((resolve) => window.setTimeout(resolve, 60));
      }

      try {
        await updateDoc(doc(db, 'chatGroups', groupId), {
          memberIds: nextIds,
          memberUsernames: nextUsernames,
          memberRoles: nextRoles,
          memberPermissions: nextPerms,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        if (wasConfirmed) {
          setConfirmedGroupIds((prev) => new Set(prev).add(groupId));
        }
        if (wasActive) {
          setActiveGroupId((prev) => prev ?? groupId);
        }
        handleFirestoreError(error, OperationType.UPDATE, `chatGroups/${groupId}`);
      }
    },
    [user, groups, activeGroupId]
  );

  const deleteGroup = useCallback(
    async (groupId: string) => {
      if (!user) return;
      const group = groups.find((g) => g.id === groupId);
      if (!group || group.ownerId !== user.uid) return;

      const wasActive = activeGroupId === groupId;
      const wasConfirmed = confirmedGroupIdsRef.current.has(groupId);
      setConfirmedGroupIds((prev) => {
        if (!prev.has(groupId)) return prev;
        const next = new Set(prev);
        next.delete(groupId);
        return next;
      });
      if (wasActive) {
        setActiveGroupId((prev) => (prev === groupId ? null : prev));
        await new Promise((resolve) => window.setTimeout(resolve, 60));
      }

      try {
        // Delete bounded invites, messages, and private music rooms first while parent doc exists, then delete parent doc
        const [msgsSnap, roomsSnap, invitesSnap] = await Promise.all([
          getDocs(query(collection(db, 'chatGroups', groupId, 'messages'), limit(100))),
          getDocs(query(collection(db, 'chatGroups', groupId, 'rooms'), limit(5))),
          getDocs(query(collection(db, 'groupInvites'), where('groupId', '==', groupId), limit(50))),
        ]);
        if (!msgsSnap.empty || !roomsSnap.empty || !invitesSnap.empty) {
          const batch = writeBatch(db);
          msgsSnap.docs.forEach((d) => batch.delete(d.ref));
          roomsSnap.docs.forEach((d) => batch.delete(d.ref));
          invitesSnap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
        await deleteDoc(doc(db, 'chatGroups', groupId));
      } catch (error) {
        if (wasConfirmed) {
          setConfirmedGroupIds((prev) => new Set(prev).add(groupId));
        }
        if (wasActive) {
          setActiveGroupId((prev) => prev ?? groupId);
        }
        handleFirestoreError(error, OperationType.DELETE, `chatGroups/${groupId}`);
      }
    },
    [user, groups, activeGroupId]
  );

  const openCreateModal = useCallback(() => setIsCreateModalOpen(true), []);
  const closeCreateModal = useCallback(() => setIsCreateModalOpen(false), []);
  const clearChatError = useCallback(() => setChatError(null), []);

  const unreadGroupIds = useMemo(() => {
    const set = new Set<string>();
    if (!uid) return set;
    const isPageVisible = typeof document === 'undefined' || !document.hidden;
    for (const grp of groups) {
      if (!grp.lastMessageAt) continue;
      if (viewingChatGroupId === grp.id && isPageVisible) continue;
      if (isTimestampNewer(grp.lastMessageAt, seenMap[grp.id])) {
        set.add(grp.id);
      }
    }
    return set;
  }, [uid, groups, seenMap, viewingChatGroupId]);

  const hasUnreadChat = unreadGroupIds.size > 0;
  const hasPendingInvites = pendingInvites.length > 0;
  const hasSocialNotification = hasUnreadChat || hasPendingInvites;

  const subscribeGroupMessages = useCallback(
    (
      groupId: string,
      onUpdate: (messages: ChatGroupMessage[]) => void,
      onError?: () => void
    ) => {
      const q = query(
        collection(db, 'chatGroups', groupId, 'messages'),
        orderBy('createdAt', 'desc'),
        limit(50)
      );
      return onSnapshot(
        q,
        (snap) => {
          const list: ChatGroupMessage[] = snap.docs
            .map((d) => {
              const data = d.data();
              return {
                id: String(data.id ?? d.id),
                groupId: String(data.groupId ?? groupId),
                senderId: String(data.senderId ?? ''),
                senderName: String(data.senderName ?? 'Listener'),
                senderUsername: String(data.senderUsername ?? ''),
                text: String(data.text ?? ''),
                sharedTrack: data.sharedTrack as SharedTrackPayload | undefined,
                createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
              };
            })
            .reverse();
          onUpdate(list);
        },
        (error) => {
          onError?.();
          try {
            handleFirestoreError(error, OperationType.LIST, `chatGroups/${groupId}/messages`);
          } catch {
            // logged
          }
        }
      );
    },
    []
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      groups,
      activeGroupId,
      activeGroupMemberReady,
      setActiveGroupId,
      unreadGroupIds,
      hasUnreadChat,
      pendingInvites,
      hasPendingInvites,
      hasSocialNotification,
      outgoingPendingInviteUids,
      setViewingChatGroupId,
      markGroupAsRead,
      openGroupChat,
      chatFocusNonce,
      chatLoading,
      chatError,
      clearChatError,
      isCreateModalOpen,
      openCreateModal,
      closeCreateModal,
      createGroup,
      addMemberByUsername,
      fetchDirectoryUsers,
      sendGroupInvite,
      respondToGroupInvite,
      updateMemberPermissions,
      removeGroupMember,
      sendMessage,
      leaveGroup,
      deleteGroup,
      subscribeGroupMessages,
    }),
    [
      groups,
      activeGroupId,
      activeGroupMemberReady,
      unreadGroupIds,
      hasUnreadChat,
      pendingInvites,
      hasPendingInvites,
      hasSocialNotification,
      outgoingPendingInviteUids,
      markGroupAsRead,
      openGroupChat,
      chatFocusNonce,
      chatLoading,
      chatError,
      clearChatError,
      isCreateModalOpen,
      openCreateModal,
      closeCreateModal,
      createGroup,
      addMemberByUsername,
      fetchDirectoryUsers,
      sendGroupInvite,
      respondToGroupInvite,
      updateMemberPermissions,
      removeGroupMember,
      sendMessage,
      leaveGroup,
      deleteGroup,
      subscribeGroupMessages,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  if (!isFirebaseConfigured) {
    return <LocalChatProvider>{children}</LocalChatProvider>;
  }
  return <FirebaseChatProvider>{children}</FirebaseChatProvider>;
}

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used inside ChatProvider.');
  return ctx;
}
