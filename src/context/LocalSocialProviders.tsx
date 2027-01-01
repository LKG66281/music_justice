import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { socialFetch, subscribeSocialEvents } from '../lib/socialApi';
import type { EqPresetId, Track } from '../types/music';
import type {
  ActiveRoomSession,
  DirectoryUser,
  GroupInviteSummary,
  GroupListeningRoom,
  GroupMemberPermissions,
  GroupMemberRole,
  LiveRoom,
  LiveRoomMessage,
  UserPrivacySettings,
  UserProfile,
} from '../types/social';
import {
  DEFAULT_PRIVACY_SETTINGS,
  type AuthContextValue,
  AuthContext,
  useAuth,
} from './AuthContext';
import {
  ChatContext,
  normalizeUsernameHandle,
  sharedTrackToTrack,
  toSharedTrackPayload,
  useChat,
  type ChatContextValue,
  type ChatGroupMessage,
  type ChatGroupSummary,
} from './ChatContext';
import { usePlayer } from './PlayerContext';
import {
  RoomsContext,
  type RoomsContextValue,
  type RoomTarget,
  type SocialViewTab,
} from './RoomsContext';

const LOCAL_UID_KEY = 'justice_local_studio_uid_v1';
const SEEN_STORAGE_PREFIX = 'justice_chat_seen_';

function loadSeenMap(uid: string | null): Record<string, string> {
  if (!uid || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`${SEEN_STORAGE_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveSeenMap(uid: string | null, map: Record<string, string>) {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${SEEN_STORAGE_PREFIX}${uid}`, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function isTimestampNewer(candidateIso?: string, seenIso?: string): boolean {
  if (!candidateIso) return false;
  if (!seenIso) return true;
  return Date.parse(candidateIso) > Date.parse(seenIso);
}

function makeLocalUser(profile: UserProfile): User {
  return {
    uid: profile.uid,
    displayName: profile.displayName,
    email: `${profile.username}@studio.local`,
    photoURL: profile.avatarUrl || null,
    emailVerified: true,
    isAnonymous: false,
    providerData: [{ providerId: 'local', email: `${profile.username}@studio.local` }],
    getIdToken: async () => 'local-studio-token',
  } as unknown as User;
}

export function LocalAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [preferences, setPreferences] = useState<UserPrivacySettings>(DEFAULT_PRIVACY_SETTINGS);
  const [eqPresetPref, setEqPresetPref] = useState<EqPresetId>('flat');

  useEffect(() => {
    let cancelled = false;
    const savedUid = typeof window !== 'undefined' ? window.localStorage.getItem(LOCAL_UID_KEY) : null;
    if (!savedUid) {
      setAuthReady(true);
      return;
    }
    socialFetch<{ profile: UserProfile; preferences: UserPrivacySettings & { eqPreset?: EqPresetId } }>(
      `/api/social/users/${encodeURIComponent(savedUid)}`
    )
      .then((res) => {
        if (cancelled) return;
        setProfile(res.profile);
        setUser(makeLocalUser(res.profile));
        setPreferences({
          shareActivity: Boolean(res.preferences.shareActivity),
          shareRecentlyPlayed: Boolean(res.preferences.shareRecentlyPlayed),
          showOnlineStatus: res.preferences.showOnlineStatus !== false,
          allowGroupInvites: res.preferences.allowGroupInvites !== false,
          publicProfile: Boolean(res.preferences.publicProfile),
        });
        if (res.preferences.eqPreset) setEqPresetPref(res.preferences.eqPreset);
      })
      .catch(() => {
        if (!cancelled) {
          try {
            window.localStorage.removeItem(LOCAL_UID_KEY);
          } catch {
            // ignore
          }
        }
      })
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const existingUid = typeof window !== 'undefined' ? window.localStorage.getItem(LOCAL_UID_KEY) : null;
      const suffix = Math.random().toString(36).slice(2, 5);
      const res = await socialFetch<{
        profile: UserProfile;
        preferences: UserPrivacySettings & { eqPreset?: EqPresetId };
      }>('/api/social/auth/signin', {
        method: 'POST',
        body: JSON.stringify({
          uid: existingUid || undefined,
          displayName: `Studio DJ ${suffix.toUpperCase()}`,
          username: `dj_${suffix}`,
        }),
      });
      try {
        window.localStorage.setItem(LOCAL_UID_KEY, res.profile.uid);
      } catch {
        // ignore
      }
      setProfile(res.profile);
      setUser(makeLocalUser(res.profile));
      setPreferences({
        shareActivity: Boolean(res.preferences.shareActivity),
        shareRecentlyPlayed: Boolean(res.preferences.shareRecentlyPlayed),
        showOnlineStatus: res.preferences.showOnlineStatus !== false,
        allowGroupInvites: res.preferences.allowGroupInvites !== false,
        publicProfile: Boolean(res.preferences.publicProfile),
      });
      if (res.preferences.eqPreset) setEqPresetPref(res.preferences.eqPreset);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to start Studio listener session.');
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    try {
      window.localStorage.removeItem(LOCAL_UID_KEY);
    } catch {
      // ignore
    }
    setUser(null);
    setProfile(null);
    setPreferences(DEFAULT_PRIVACY_SETTINGS);
    setEqPresetPref('flat');
  }, []);

  const saveProfile = useCallback(
    async (input: {
      displayName: string;
      username: string;
      bio: string;
      avatarUrl?: string;
      favoriteArtists: string[];
      musicInterests: string[];
    }) => {
      if (!user) return;
      setAuthBusy(true);
      setAuthError(null);
      try {
        const res = await socialFetch<{ profile: UserProfile }>(
          `/api/social/users/${encodeURIComponent(user.uid)}`,
          {
            method: 'PATCH',
            body: JSON.stringify(input),
          }
        );
        setProfile(res.profile);
        setUser(makeLocalUser(res.profile));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to save profile.';
        setAuthError(msg);
        throw err;
      } finally {
        setAuthBusy(false);
      }
    },
    [user]
  );

  const updatePreferences = useCallback(
    async (patch: Partial<UserPrivacySettings> & { eqPreset?: EqPresetId }) => {
      const nextPrivacy: UserPrivacySettings = {
        shareActivity: patch.shareActivity ?? preferences.shareActivity,
        shareRecentlyPlayed: patch.shareRecentlyPlayed ?? preferences.shareRecentlyPlayed,
        showOnlineStatus: patch.showOnlineStatus ?? preferences.showOnlineStatus,
        allowGroupInvites: patch.allowGroupInvites ?? preferences.allowGroupInvites,
        publicProfile: patch.publicProfile ?? preferences.publicProfile,
      };
      const nextEq = patch.eqPreset ?? eqPresetPref;
      setPreferences(nextPrivacy);
      setEqPresetPref(nextEq);
      if (!user) return;
      await socialFetch(`/api/social/users/${encodeURIComponent(user.uid)}/preferences`, {
        method: 'PATCH',
        body: JSON.stringify({ ...nextPrivacy, eqPreset: nextEq }),
      }).catch(() => undefined);
    },
    [user, preferences, eqPresetPref]
  );

  const deleteAccount = useCallback(async () => {
    await signOutUser();
  }, [signOutUser]);

  const clearAuthError = useCallback(() => setAuthError(null), []);
  const isAnalyticsAdmin = Boolean(
    profile && ['admin', 'lkg'].includes((profile.usernameLower || profile.username).toLowerCase())
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      authReady,
      authBusy,
      authError,
      clearAuthError,
      profile,
      isAnalyticsAdmin,
      preferences,
      eqPresetPref,
      signInWithGoogle,
      signOutUser,
      saveProfile,
      updatePreferences,
      deleteAccount,
    }),
    [
      user,
      authReady,
      authBusy,
      authError,
      clearAuthError,
      profile,
      isAnalyticsAdmin,
      preferences,
      eqPresetPref,
      signInWithGoogle,
      signOutUser,
      saveProfile,
      updatePreferences,
      deleteAccount,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function LocalChatProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, authReady } = useAuth();
  const uid = user?.uid ?? null;

  const [groups, setGroups] = useState<ChatGroupSummary[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [viewingChatGroupId, setViewingChatGroupId] = useState<string | null>(null);
  const [chatFocusNonce, setChatFocusNonce] = useState(0);
  const [seenMap, setSeenMap] = useState<Record<string, string>>({});
  const [pendingInvites, setPendingInvites] = useState<GroupInviteSummary[]>([]);
  const [outgoingPendingInviteUids, setOutgoingPendingInviteUids] = useState<Set<string>>(new Set());
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const msgListenersRef = useRef<Map<string, Set<(msgs: ChatGroupMessage[]) => void>>>(new Map());

  useEffect(() => {
    setSeenMap(loadSeenMap(uid));
  }, [uid]);

  const refreshGroupsAndInvites = useCallback(async () => {
    if (!uid) {
      setGroups([]);
      setPendingInvites([]);
      setActiveGroupId(null);
      setChatLoading(false);
      return;
    }
    try {
      const [grpRes, invRes] = await Promise.all([
        socialFetch<{ groups: ChatGroupSummary[] }>(`/api/social/groups?uid=${encodeURIComponent(uid)}`),
        socialFetch<{ invites: GroupInviteSummary[] }>(`/api/social/invites?uid=${encodeURIComponent(uid)}`),
      ]);
      const list = grpRes.groups || [];
      setGroups(list);
      setActiveGroupId((prev) => {
        if (prev && list.some((g) => g.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
      setPendingInvites(invRes.invites || []);
    } catch {
      setChatError('Unable to load your chat groups.');
    } finally {
      setChatLoading(false);
    }
  }, [uid]);

  const refreshGroupMessages = useCallback(async (groupId: string) => {
    const subs = msgListenersRef.current.get(groupId);
    if (!subs || subs.size === 0) return;
    try {
      const res = await socialFetch<{ messages: ChatGroupMessage[] }>(
        `/api/social/groups/${encodeURIComponent(groupId)}/messages`
      );
      for (const cb of subs) cb(res.messages || []);
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshOutgoingInvites = useCallback(async () => {
    if (!uid || !activeGroupId) {
      setOutgoingPendingInviteUids(new Set());
      return;
    }
    try {
      const res = await socialFetch<{ uids: string[] }>(
        `/api/social/groups/${encodeURIComponent(activeGroupId)}/invites/outgoing`
      );
      setOutgoingPendingInviteUids(new Set(res.uids || []));
    } catch {
      setOutgoingPendingInviteUids(new Set());
    }
  }, [uid, activeGroupId]);

  useEffect(() => {
    if (!authReady) return;
    setChatLoading(Boolean(uid));
    void refreshGroupsAndInvites();
  }, [authReady, uid, refreshGroupsAndInvites]);

  useEffect(() => {
    void refreshOutgoingInvites();
  }, [refreshOutgoingInvites]);

  useEffect(() => {
    if (!uid) return;
    return subscribeSocialEvents((event, payload) => {
      if (event !== 'social') return;
      void refreshGroupsAndInvites();
      void refreshOutgoingInvites();
      const data = payload as { kind?: string; groupId?: string } | null;
      if (data?.groupId) {
        void refreshGroupMessages(data.groupId);
      } else {
        for (const gid of msgListenersRef.current.keys()) {
          void refreshGroupMessages(gid);
        }
      }
    });
  }, [uid, refreshGroupsAndInvites, refreshOutgoingInvites, refreshGroupMessages]);

  const markGroupAsRead = useCallback(
    (groupId: string) => {
      if (!uid) return;
      const target = groups.find((g) => g.id === groupId);
      const ts = target?.lastMessageAt || new Date().toISOString();
      setSeenMap((prev) => {
        const next = { ...prev, [groupId]: ts };
        saveSeenMap(uid, next);
        return next;
      });
    },
    [uid, groups]
  );

  const openGroupChat = useCallback(
    (groupId: string) => {
      setActiveGroupId(groupId);
      setChatFocusNonce((n) => n + 1);
      markGroupAsRead(groupId);
    },
    [markGroupAsRead]
  );

  const subscribeGroupMessages = useCallback(
    (groupId: string, onUpdate: (messages: ChatGroupMessage[]) => void, onError?: () => void) => {
      let set = msgListenersRef.current.get(groupId);
      if (!set) {
        set = new Set();
        msgListenersRef.current.set(groupId, set);
      }
      set.add(onUpdate);
      socialFetch<{ messages: ChatGroupMessage[] }>(
        `/api/social/groups/${encodeURIComponent(groupId)}/messages`
      )
        .then((res) => onUpdate(res.messages || []))
        .catch(() => onError?.());
      return () => {
        const cur = msgListenersRef.current.get(groupId);
        if (cur) {
          cur.delete(onUpdate);
          if (cur.size === 0) msgListenersRef.current.delete(groupId);
        }
      };
    },
    []
  );

  const createGroup = useCallback(
    async (name: string, description: string, usernames: string[] = []) => {
      if (!user || !profile) throw new Error('Please sign in first to create a chat group.');
      const res = await socialFetch<{
        group: ChatGroupSummary;
        addedHandles: string[];
        missingHandles: string[];
      }>('/api/social/groups', {
        method: 'POST',
        body: JSON.stringify({ ownerUid: user.uid, name, description, usernames }),
      });
      await refreshGroupsAndInvites();
      setActiveGroupId(res.group.id);
      return {
        groupId: res.group.id,
        addedHandles: res.addedHandles,
        missingHandles: res.missingHandles,
      };
    },
    [user, profile, refreshGroupsAndInvites]
  );

  const addMemberByUsername = useCallback(
    async (groupId: string, rawUsername: string) => {
      const res = await socialFetch<{ username: string }>(
        `/api/social/groups/${encodeURIComponent(groupId)}/members`,
        {
          method: 'POST',
          body: JSON.stringify({ username: normalizeUsernameHandle(rawUsername) }),
        }
      );
      await refreshGroupsAndInvites();
      return res;
    },
    [refreshGroupsAndInvites]
  );

  const fetchDirectoryUsers = useCallback(async (): Promise<DirectoryUser[]> => {
    if (!user) return [];
    const res = await socialFetch<{ users: DirectoryUser[] }>(
      `/api/social/directory?excludeUid=${encodeURIComponent(user.uid)}`
    );
    return res.users || [];
  }, [user]);

  const sendGroupInvite = useCallback(
    async (
      groupId: string,
      targetUser: DirectoryUser,
      role: GroupMemberRole,
      permissions: GroupMemberPermissions
    ) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch('/api/social/invites', {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          fromUid: user.uid,
          toUid: targetUser.uid,
          role,
          permissions,
        }),
      });
      await refreshOutgoingInvites();
    },
    [user, refreshOutgoingInvites]
  );

  const respondToGroupInvite = useCallback(
    async (inviteId: string, accept: boolean) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(`/api/social/invites/${encodeURIComponent(inviteId)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ actorUid: user.uid, accept }),
      });
      await refreshGroupsAndInvites();
    },
    [user, refreshGroupsAndInvites]
  );

  const updateMemberPermissions = useCallback(
    async (
      groupId: string,
      targetUid: string,
      role: GroupMemberRole,
      permissions: GroupMemberPermissions
    ) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(
        `/api/social/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(targetUid)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ actorUid: user.uid, role, permissions }),
        }
      );
      await refreshGroupsAndInvites();
    },
    [user, refreshGroupsAndInvites]
  );

  const removeGroupMember = useCallback(
    async (groupId: string, targetUid: string) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(
        `/api/social/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(targetUid)}?actorUid=${encodeURIComponent(user.uid)}`,
        { method: 'DELETE' }
      );
      await refreshGroupsAndInvites();
    },
    [user, refreshGroupsAndInvites]
  );

  const sendMessage = useCallback(
    async (groupId: string, text: string, track?: Track | null) => {
      if (!user) throw new Error('Please sign in to send messages.');
      await socialFetch(`/api/social/groups/${encodeURIComponent(groupId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          senderUid: user.uid,
          text,
          sharedTrack: track ? toSharedTrackPayload(track) : undefined,
        }),
      });
      await refreshGroupMessages(groupId);
      await refreshGroupsAndInvites();
      markGroupAsRead(groupId);
    },
    [user, refreshGroupMessages, refreshGroupsAndInvites, markGroupAsRead]
  );

  const leaveGroup = useCallback(
    async (groupId: string) => {
      if (!user) return;
      await socialFetch(
        `/api/social/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(user.uid)}?actorUid=${encodeURIComponent(user.uid)}`,
        { method: 'DELETE' }
      );
      await refreshGroupsAndInvites();
    },
    [user, refreshGroupsAndInvites]
  );

  const deleteGroup = useCallback(
    async (groupId: string) => {
      if (!user) return;
      await socialFetch(
        `/api/social/groups/${encodeURIComponent(groupId)}?actorUid=${encodeURIComponent(user.uid)}`,
        { method: 'DELETE' }
      );
      await refreshGroupsAndInvites();
    },
    [user, refreshGroupsAndInvites]
  );

  const unreadGroupIds = useMemo(() => {
    const set = new Set<string>();
    if (!uid) return set;
    for (const grp of groups) {
      if (!grp.lastMessageAt) continue;
      if (viewingChatGroupId === grp.id) continue;
      if (isTimestampNewer(grp.lastMessageAt, seenMap[grp.id])) {
        set.add(grp.id);
      }
    }
    return set;
  }, [uid, groups, seenMap, viewingChatGroupId]);

  const activeGroupMemberReady = Boolean(
    uid && activeGroupId && groups.some((g) => g.id === activeGroupId && g.memberIds.includes(uid))
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      groups,
      activeGroupId,
      activeGroupMemberReady,
      setActiveGroupId,
      unreadGroupIds,
      hasUnreadChat: unreadGroupIds.size > 0,
      pendingInvites,
      hasPendingInvites: pendingInvites.length > 0,
      hasSocialNotification: unreadGroupIds.size > 0 || pendingInvites.length > 0,
      outgoingPendingInviteUids,
      setViewingChatGroupId,
      markGroupAsRead,
      openGroupChat,
      chatFocusNonce,
      chatLoading,
      chatError,
      clearChatError: () => setChatError(null),
      isCreateModalOpen,
      openCreateModal: () => setIsCreateModalOpen(true),
      closeCreateModal: () => setIsCreateModalOpen(false),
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
      pendingInvites,
      outgoingPendingInviteUids,
      markGroupAsRead,
      openGroupChat,
      chatFocusNonce,
      chatLoading,
      chatError,
      isCreateModalOpen,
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

export function LocalRoomsProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, authReady } = useAuth();
  const { activeGroupId, activeGroupMemberReady } = useChat();
  const {
    currentTrack,
    isPlaying,
    playTrack,
    pausePlayback,
    resumePlayback,
    syncSeek,
    setBroadcastLock,
    setBeforePersonalPlayHandler,
    setExternalTrackEndHandler,
    rememberTrack,
  } = usePlayer();

  const uid = user?.uid ?? null;
  const [activeGroupRooms, setActiveGroupRooms] = useState<GroupListeningRoom[]>([]);
  const [groupRoomsLoading, setGroupRoomsLoading] = useState(false);
  const [liveRooms, setLiveRooms] = useState<LiveRoom[]>([]);
  const [liveRoomsLoading, setLiveRoomsLoading] = useState(false);
  const [activeRoomSession, setActiveRoomSession] = useState<ActiveRoomSession | null>(null);
  const [activeGroupRoomDoc, setActiveGroupRoomDoc] = useState<GroupListeningRoom | null>(null);
  const [activeLiveRoomDoc, setActiveLiveRoomDoc] = useState<LiveRoom | null>(null);
  const [activeLiveRoomMessages, setActiveLiveRoomMessages] = useState<LiveRoomMessage[]>([]);
  const [activeLiveMessagesLoading, setActiveLiveMessagesLoading] = useState(false);
  const [requestedSocialTab, setRequestedSocialTab] = useState<SocialViewTab | null>(null);
  const activeSessionRef = useRef<ActiveRoomSession | null>(null);
  activeSessionRef.current = activeRoomSession;
  const syncSigRef = useRef('');

  const playerRef = useRef({ currentTrack, isPlaying, playTrack, pausePlayback, resumePlayback, syncSeek, rememberTrack });
  playerRef.current = { currentTrack, isPlaying, playTrack, pausePlayback, resumePlayback, syncSeek, rememberTrack };

  const reconcileRoomPlayback = useCallback((room: GroupListeningRoom | LiveRoom) => {
    const p = playerRef.current;
    if (!room.currentTrack) {
      if (p.isPlaying) p.pausePlayback(true);
      syncSigRef.current = 'empty';
      return;
    }
    const sig = `${room.currentTrack.id}|${room.isPlaying ? '1' : '0'}|${room.startedAtMs ?? 'n'}`;
    if (sig === syncSigRef.current) return;
    syncSigRef.current = sig;
    const track = sharedTrackToTrack(room.currentTrack);
    p.rememberTrack(track);
    if (!room.isPlaying) {
      if (p.isPlaying) p.pausePlayback(true);
      return;
    }
    const pos = room.startedAtMs ? room.positionSec + Math.max(0, (Date.now() - room.startedAtMs) / 1000) : room.positionSec;
    if (p.currentTrack?.id !== track.id) {
      p.playTrack(track, [track], { startAtSec: pos, fromRoom: true });
    } else if (!p.isPlaying) {
      p.resumePlayback();
    }
  }, []);

  const refreshLiveRooms = useCallback(async () => {
    try {
      const res = await socialFetch<{ rooms: LiveRoom[] }>('/api/social/live-rooms');
      const list = res.rooms || [];
      setLiveRooms(list);
      const sess = activeSessionRef.current;
      if (sess?.kind === 'live') {
        const hit = list.find((r) => r.id === sess.roomId) || null;
        setActiveLiveRoomDoc(hit);
        if (hit) reconcileRoomPlayback(hit);
      }
    } finally {
      setLiveRoomsLoading(false);
    }
  }, [reconcileRoomPlayback]);

  const refreshGroupRooms = useCallback(async () => {
    if (!uid || !activeGroupId || !activeGroupMemberReady) {
      setActiveGroupRooms([]);
      setGroupRoomsLoading(false);
      return;
    }
    try {
      const res = await socialFetch<{ rooms: GroupListeningRoom[] }>(
        `/api/social/groups/${encodeURIComponent(activeGroupId)}/rooms?uid=${encodeURIComponent(uid)}`
      );
      const list = res.rooms || [];
      setActiveGroupRooms(list);
      const sess = activeSessionRef.current;
      if (sess?.kind === 'group' && sess.groupId === activeGroupId) {
        const hit = list.find((r) => r.id === sess.roomId) || null;
        setActiveGroupRoomDoc(hit);
        if (hit) reconcileRoomPlayback(hit);
      }
    } finally {
      setGroupRoomsLoading(false);
    }
  }, [uid, activeGroupId, activeGroupMemberReady, reconcileRoomPlayback]);

  const refreshLiveMessages = useCallback(async (roomId: string) => {
    try {
      const res = await socialFetch<{ messages: LiveRoomMessage[] }>(
        `/api/social/live-rooms/${encodeURIComponent(roomId)}/messages`
      );
      setActiveLiveRoomMessages(res.messages || []);
    } finally {
      setActiveLiveMessagesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    setLiveRoomsLoading(true);
    void refreshLiveRooms();
  }, [authReady, refreshLiveRooms]);

  useEffect(() => {
    if (!authReady) return;
    setGroupRoomsLoading(Boolean(uid && activeGroupId));
    void refreshGroupRooms();
  }, [authReady, uid, activeGroupId, activeGroupMemberReady, refreshGroupRooms]);

  useEffect(() => {
    return subscribeSocialEvents((event) => {
      if (event !== 'social') return;
      void refreshLiveRooms();
      void refreshGroupRooms();
      const sess = activeSessionRef.current;
      if (sess?.kind === 'live') void refreshLiveMessages(sess.roomId);
    });
  }, [refreshLiveRooms, refreshGroupRooms, refreshLiveMessages]);

  useEffect(() => {
    if (!activeRoomSession) {
      setBroadcastLock(false);
      setActiveGroupRoomDoc(null);
      setActiveLiveRoomDoc(null);
      setActiveLiveRoomMessages([]);
      setExternalTrackEndHandler(null);
      syncSigRef.current = '';
      return;
    }
    setBroadcastLock(true);
    if (activeRoomSession.kind === 'live') {
      setActiveLiveMessagesLoading(true);
      void refreshLiveMessages(activeRoomSession.roomId);
    }
    setExternalTrackEndHandler((endedTrack) => {
      if (!uid) return;
      const endpoint =
        activeRoomSession.kind === 'group'
          ? `/api/social/groups/${encodeURIComponent(activeRoomSession.groupId)}/rooms/${activeRoomSession.roomId}/mutate`
          : `/api/social/live-rooms/${encodeURIComponent(activeRoomSession.roomId)}/mutate`;
      void socialFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({ actorUid: uid, op: 'advance_end', endedTrackId: endedTrack.id }),
      }).catch(() => undefined);
    });
    return () => setExternalTrackEndHandler(null);
  }, [activeRoomSession, uid, refreshLiveMessages, setBroadcastLock, setExternalTrackEndHandler]);

  const leaveRoom = useCallback(
    (opts?: { skipPause?: boolean }) => {
      const leaving = activeSessionRef.current;
      if (leaving && uid) {
        const endpoint =
          leaving.kind === 'group'
            ? `/api/social/groups/${encodeURIComponent(leaving.groupId)}/rooms/${leaving.roomId}/leave`
            : `/api/social/live-rooms/${encodeURIComponent(leaving.roomId)}/leave`;
        void socialFetch(endpoint, { method: 'POST', body: JSON.stringify({ actorUid: uid }) }).catch(() => undefined);
      }
      setBroadcastLock(false);
      setActiveRoomSession(null);
      setActiveGroupRoomDoc(null);
      setActiveLiveRoomDoc(null);
      syncSigRef.current = '';
      if (!opts?.skipPause) playerRef.current.pausePlayback(true);
    },
    [uid, setBroadcastLock]
  );

  useEffect(() => {
    if (!activeRoomSession) {
      setBeforePersonalPlayHandler(null);
      return;
    }
    setBeforePersonalPlayHandler(() => leaveRoom({ skipPause: true }));
    return () => setBeforePersonalPlayHandler(null);
  }, [activeRoomSession, leaveRoom, setBeforePersonalPlayHandler]);

  const mutateTarget = useCallback(
    async (target: RoomTarget, body: Record<string, unknown>) => {
      if (!user) throw new Error('Please sign in first.');
      const endpoint =
        target.kind === 'group'
          ? `/api/social/groups/${encodeURIComponent(target.groupId)}/rooms/${target.roomId}/mutate`
          : `/api/social/live-rooms/${encodeURIComponent(target.roomId)}/mutate`;
      const res = await socialFetch<{ room: GroupListeningRoom | LiveRoom; startedPlaying?: boolean }>(
        endpoint,
        {
          method: 'POST',
          body: JSON.stringify({ ...body, actorUid: user.uid }),
        }
      );
      if (target.kind === 'group') await refreshGroupRooms();
      else await refreshLiveRooms();
      return res;
    },
    [user, refreshGroupRooms, refreshLiveRooms]
  );

  const ensureGroupRooms = useCallback(
    async () => {
      await refreshGroupRooms();
    },
    [refreshGroupRooms]
  );

  const renameGroupRoom = useCallback(
    async (groupId: string, slot: 1 | 2, name: string) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(`/api/social/groups/${encodeURIComponent(groupId)}/rooms/room_${slot}`, {
        method: 'PATCH',
        body: JSON.stringify({ actorUid: user.uid, name }),
      });
      await refreshGroupRooms();
    },
    [user, refreshGroupRooms]
  );

  const joinGroupRoom = useCallback(
    async (groupId: string, slot: 1 | 2, opts?: { beforePlay?: () => Promise<void> | void }) => {
      if (!user) throw new Error('Please sign in first to join a private music room.');
      if (opts?.beforePlay) await opts.beforePlay();
      const roomId: 'room_1' | 'room_2' = slot === 2 ? 'room_2' : 'room_1';
      const res = await socialFetch<{ room: GroupListeningRoom }>(
        `/api/social/groups/${encodeURIComponent(groupId)}/rooms/${roomId}/join`,
        { method: 'POST', body: JSON.stringify({ actorUid: user.uid }) }
      );
      syncSigRef.current = '';
      setActiveRoomSession({ kind: 'group', groupId, roomId });
      setActiveGroupRoomDoc(res.room);
      await refreshGroupRooms();
    },
    [user, refreshGroupRooms]
  );

  const createLiveRoom = useCallback(
    async (
      input: { title: string; description?: string; initialTrack?: Track | null },
      opts?: { beforePlay?: () => Promise<void> | void }
    ) => {
      if (!user || !profile) throw new Error('Please sign in first to start a public live room.');
      if (opts?.beforePlay) await opts.beforePlay();
      const res = await socialFetch<{ room: LiveRoom }>('/api/social/live-rooms', {
        method: 'POST',
        body: JSON.stringify({
          hostUid: user.uid,
          title: input.title,
          description: input.description,
          initialTrack: input.initialTrack
            ? toSharedTrackPayload(input.initialTrack, { uid: user.uid, username: profile.username })
            : null,
        }),
      });
      syncSigRef.current = '';
      setActiveRoomSession({ kind: 'live', roomId: res.room.id });
      setActiveLiveRoomDoc(res.room);
      await refreshLiveRooms();
      return res.room.id;
    },
    [user, profile, refreshLiveRooms]
  );

  const joinLiveRoom = useCallback(
    async (roomId: string, opts?: { beforePlay?: () => Promise<void> | void }) => {
      if (opts?.beforePlay) await opts.beforePlay();
      if (user) {
        const res = await socialFetch<{ room: LiveRoom }>(
          `/api/social/live-rooms/${encodeURIComponent(roomId)}/join`,
          { method: 'POST', body: JSON.stringify({ actorUid: user.uid }) }
        );
        setActiveLiveRoomDoc(res.room);
      }
      syncSigRef.current = '';
      setActiveRoomSession({ kind: 'live', roomId });
      await refreshLiveRooms();
    },
    [user, refreshLiveRooms]
  );

  const playTrackInRoom = useCallback(
    async (target: RoomTarget, track: Track) => {
      if (!user || !profile) throw new Error('Please sign in first.');
      rememberTrack(track);
      await mutateTarget(target, {
        op: 'play',
        track: toSharedTrackPayload(track, { uid: user.uid, username: profile.username }),
      });
    },
    [user, profile, rememberTrack, mutateTarget]
  );

  const enqueueTrackInRoom = useCallback(
    async (target: RoomTarget, track: Track, opts?: { autoPlayIfIdle?: boolean }) => {
      if (!user || !profile) throw new Error('Please sign in first.');
      rememberTrack(track);
      const res = await mutateTarget(target, {
        op: 'enqueue',
        track: toSharedTrackPayload(track, { uid: user.uid, username: profile.username }),
        autoPlayIfIdle: opts?.autoPlayIfIdle,
      });
      return { startedPlaying: Boolean(res.startedPlaying) };
    },
    [user, profile, rememberTrack, mutateTarget]
  );

  const sendLiveRoomMessage = useCallback(
    async (roomId: string, text: string, track?: Track | null) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(`/api/social/live-rooms/${encodeURIComponent(roomId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          senderUid: user.uid,
          text,
          sharedTrack: track ? toSharedTrackPayload(track) : undefined,
        }),
      });
      await refreshLiveMessages(roomId);
    },
    [user, refreshLiveMessages]
  );

  const deleteLiveRoom = useCallback(
    async (roomId: string) => {
      if (!user) throw new Error('Please sign in first.');
      await socialFetch(
        `/api/social/live-rooms/${encodeURIComponent(roomId)}?actorUid=${encodeURIComponent(user.uid)}`,
        { method: 'DELETE' }
      );
      if (activeSessionRef.current?.kind === 'live' && activeSessionRef.current.roomId === roomId) {
        leaveRoom();
      }
      await refreshLiveRooms();
    },
    [user, leaveRoom, refreshLiveRooms]
  );

  const value = useMemo<RoomsContextValue>(
    () => ({
      activeGroupRooms,
      groupRoomsLoading,
      liveRooms,
      liveRoomsLoading,
      activeRoomSession,
      activeGroupRoomDoc,
      activeLiveRoomDoc,
      activeLiveRoomMessages,
      activeLiveMessagesLoading,
      requestedSocialTab,
      clearRequestedSocialTab: () => setRequestedSocialTab(null),
      requestSocialTab: (tab) => setRequestedSocialTab(tab),
      ensureGroupRooms,
      renameGroupRoom,
      joinGroupRoom,
      createLiveRoom,
      joinLiveRoom,
      leaveRoom,
      playTrackInRoom,
      enqueueTrackInRoom,
      removeTrackFromRoomQueue: async (target, index) => {
        await mutateTarget(target, { op: 'remove', index });
      },
      moveRoomQueueItem: async (target, fromIndex, toIndex) => {
        await mutateTarget(target, { op: 'move', fromIndex, toIndex });
      },
      clearRoomQueue: async (target) => {
        await mutateTarget(target, { op: 'clear' });
      },
      startRoomQueue: async (target) => {
        await mutateTarget(target, { op: 'start_queue' });
      },
      skipRoomNext: async (target) => {
        await mutateTarget(target, { op: 'skip' });
      },
      sendLiveRoomMessage,
      deleteLiveRoom,
    }),
    [
      activeGroupRooms,
      groupRoomsLoading,
      liveRooms,
      liveRoomsLoading,
      activeRoomSession,
      activeGroupRoomDoc,
      activeLiveRoomDoc,
      activeLiveRoomMessages,
      activeLiveMessagesLoading,
      requestedSocialTab,
      ensureGroupRooms,
      renameGroupRoom,
      joinGroupRoom,
      createLiveRoom,
      joinLiveRoom,
      leaveRoom,
      playTrackInRoom,
      enqueueTrackInRoom,
      mutateTarget,
      sendLiveRoomMessage,
      deleteLiveRoom,
    ]
  );

  return <RoomsContext.Provider value={value}>{children}</RoomsContext.Provider>;
}
