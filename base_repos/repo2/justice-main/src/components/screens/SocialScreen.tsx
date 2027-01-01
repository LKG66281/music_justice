import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  Headphones,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Music2,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { useAuth } from '../../context/AuthContext';
import {
  type ChatGroupMessage,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  getGroupMemberPermissions,
  getGroupMemberRole,
  sharedTrackToTrack,
  useChat,
} from '../../context/ChatContext';
import { usePlayer } from '../../context/PlayerContext';
import { getRoomActiveListenerList, type SocialViewTab, useRooms } from '../../context/RoomsContext';
import { searchCatalogue } from '../../lib/api';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { formatDuration } from '../../lib/format';
import type { Track } from '../../types/music';
import type {
  DirectoryUser,
  GroupListeningRoom,
  GroupMemberPermissions,
  GroupMemberRole,
  SharedTrackPayload,
} from '../../types/social';
import { SafeImage } from '../SafeImage';
import { RoomPlayerQueuePanel } from '../social/RoomPlayerQueuePanel';

type GroupPaneView = 'chat' | 'room_1' | 'room_2';

export function SocialScreen() {
  const { user, signInWithGoogle, authBusy } = useAuth();
  const {
    groups,
    activeGroupId,
    activeGroupMemberReady,
    setActiveGroupId,
    unreadGroupIds,
    hasUnreadChat,
    pendingInvites,
    hasPendingInvites,
    outgoingPendingInviteUids,
    setViewingChatGroupId,
    markGroupAsRead,
    chatFocusNonce,
    chatLoading,
    chatError,
    clearChatError,
    openCreateModal,
    fetchDirectoryUsers,
    sendGroupInvite,
    respondToGroupInvite,
    updateMemberPermissions,
    removeGroupMember,
    sendMessage,
    leaveGroup,
    deleteGroup,
  } = useChat();
  const { currentTrack, playTrack } = usePlayer();
  const {
    activeGroupRooms,
    liveRooms,
    liveRoomsLoading,
    activeRoomSession,
    activeLiveRoomMessages,
    activeLiveMessagesLoading,
    requestedSocialTab,
    clearRequestedSocialTab,
    renameGroupRoom,
    joinGroupRoom,
    createLiveRoom,
    joinLiveRoom,
    leaveRoom,
    sendLiveRoomMessage,
    deleteLiveRoom,
  } = useRooms();

  const [tab, setTab] = useState<SocialViewTab>('groups');
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [groupPaneView, setGroupPaneView] = useState<GroupPaneView>('chat');
  const [roomsTabSlot, setRoomsTabSlot] = useState<1 | 2>(1);

  const [messages, setMessages] = useState<ChatGroupMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messageInput, setMessageInput] = useState('');
  const [sending, setSending] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [friendFilter, setFriendFilter] = useState('');
  const [selectedFriend, setSelectedFriend] = useState<DirectoryUser | null>(null);
  const [inviteRole, setInviteRole] = useState<GroupMemberRole>('member');
  const [invitePerms, setInvitePerms] = useState<GroupMemberPermissions>({
    ...DEFAULT_MEMBER_PERMISSIONS,
  });
  const [inviteBusy, setInviteBusy] = useState(false);
  const [respondingInviteId, setRespondingInviteId] = useState<string | null>(null);
  const [memberActionUid, setMemberActionUid] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Public Live Rooms state
  const [selectedLiveRoomId, setSelectedLiveRoomId] = useState<string | null>(null);
  const [createLiveOpen, setCreateLiveOpen] = useState(false);
  const [liveTitleInput, setLiveTitleInput] = useState('');
  const [liveDescInput, setLiveDescInput] = useState('');
  const [starterQuery, setStarterQuery] = useState('');
  const [starterResults, setStarterResults] = useState<Track[]>([]);
  const [starterSearching, setStarterSearching] = useState(false);
  const [starterSelected, setStarterSelected] = useState<Track | null>(null);
  const [creatingLive, setCreatingLive] = useState(false);
  const [liveChatInput, setLiveChatInput] = useState('');
  const [sendingLiveChat, setSendingLiveChat] = useState(false);
  const [liveFeedback, setLiveFeedback] = useState<string | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const liveScrollEndRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const activeGroup = groups.find((g) => g.id === activeGroupId) ?? null;
  const activeGroupIndex = groups.findIndex((g) => g.id === activeGroupId);

  // Sync requested tab switches from AI actions or navigation triggers
  useEffect(() => {
    if (requestedSocialTab) {
      setTab(requestedSocialTab);
      clearRequestedSocialTab();
    }
  }, [requestedSocialTab, clearRequestedSocialTab]);

  // Clicking a chat group from the desktop sidebar always opens that group's chat box
  useEffect(() => {
    if (chatFocusNonce > 0) {
      setTab('groups');
      setGroupPaneView('chat');
    }
  }, [chatFocusNonce]);

  // Report to ChatContext which group chat is actively being viewed so unread red dots clear accurately
  useEffect(() => {
    const viewingId =
      user && tab === 'groups' && groupPaneView === 'chat' && activeGroupId
        ? activeGroupId
        : null;
    setViewingChatGroupId(viewingId);
    return () => setViewingChatGroupId(null);
  }, [user, tab, groupPaneView, activeGroupId, setViewingChatGroupId]);

  // Keep subviews synced when activeRoomSession changes programmatically (e.g. via AI)
  useEffect(() => {
    if (activeRoomSession?.kind === 'group') {
      setGroupPaneView(activeRoomSession.roomId);
      setRoomsTabSlot(activeRoomSession.roomId === 'room_2' ? 2 : 1);
    } else if (activeRoomSession?.kind === 'live') {
      setSelectedLiveRoomId(activeRoomSession.roomId);
    }
  }, [activeRoomSession]);

  // Ensure selectedLiveRoomId always points to an existing public room when available
  useEffect(() => {
    if (liveRooms.length === 0) {
      setSelectedLiveRoomId(null);
      return;
    }
    setSelectedLiveRoomId((prev) => {
      if (prev && liveRooms.some((r) => r.id === prev)) return prev;
      return liveRooms[0].id;
    });
  }, [liveRooms]);

  // Close modern group dropdown on outside click
  useEffect(() => {
    if (!groupMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setGroupMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [groupMenuOpen]);

  useEffect(() => {
    setFeedback(null);
    setInviteOpen(false);
    setMembersOpen(false);
    setSelectedFriend(null);
    setFriendFilter('');
    setConfirmDelete(false);
  }, [activeGroupId]);

  useEffect(() => {
    if (!inviteOpen || !user) return;
    let cancelled = false;
    setDirectoryLoading(true);
    fetchDirectoryUsers()
      .then((list) => {
        if (!cancelled) setDirectoryUsers(list);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setDirectoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inviteOpen, user, fetchDirectoryUsers]);

  useEffect(() => {
    if (!user || !activeGroupId || !activeGroupMemberReady) {
      setMessages([]);
      setMessagesLoading(false);
      return;
    }

    setMessagesLoading(true);
    const q = query(
      collection(db, 'chatGroups', activeGroupId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(50)
    );

    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const list: ChatGroupMessage[] = snap.docs
          .map((d) => {
            const data = d.data();
            return {
              id: String(data.id ?? d.id),
              groupId: String(data.groupId ?? activeGroupId),
              senderId: String(data.senderId ?? ''),
              senderName: String(data.senderName ?? 'Listener'),
              senderUsername: String(data.senderUsername ?? ''),
              text: String(data.text ?? ''),
              sharedTrack: data.sharedTrack as SharedTrackPayload | undefined,
              createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
            };
          })
          .reverse();
        setMessages(list);
        setMessagesLoading(false);
        const latestMsg = list[list.length - 1];
        if (latestMsg && latestMsg.senderId === user.uid) {
          markGroupAsRead(activeGroupId);
        }
        window.requestAnimationFrame(() => {
          scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        });
      },
      (error) => {
        setMessagesLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, `chatGroups/${activeGroupId}/messages`);
        } catch {
          // Already logged
        }
      }
    );

    return () => unsubscribe();
  }, [user, activeGroupId, activeGroupMemberReady, markGroupAsRead]);

  useEffect(() => {
    if (tab === 'live' && activeLiveRoomMessages.length > 0) {
      window.requestAnimationFrame(() => {
        liveScrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      });
    }
  }, [tab, activeLiveRoomMessages.length]);

  const roomSlot1: GroupListeningRoom | null = useMemo(
    () => activeGroupRooms.find((r) => r.slot === 1) ?? null,
    [activeGroupRooms]
  );
  const roomSlot2: GroupListeningRoom | null = useMemo(
    () => activeGroupRooms.find((r) => r.slot === 2) ?? null,
    [activeGroupRooms]
  );

  const selectedLiveRoom = useMemo(
    () => liveRooms.find((r) => r.id === selectedLiveRoomId) ?? null,
    [liveRooms, selectedLiveRoomId]
  );

  const handleSend = async (e?: React.FormEvent, attachTrack?: Track | null) => {
    if (e) e.preventDefault();
    if (!activeGroup || sending) return;
    const text = attachTrack ? '' : messageInput.trim();
    if (!text && !attachTrack) return;

    setSending(true);
    setFeedback(null);
    try {
      await sendMessage(activeGroup.id, text, attachTrack);
      if (!attachTrack) setMessageInput('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to send message.' });
    } finally {
      setSending(false);
    }
  };

  const handleSendInvite = async () => {
    if (!activeGroup || !selectedFriend || inviteBusy) return;
    setInviteBusy(true);
    setFeedback(null);
    try {
      await sendGroupInvite(activeGroup.id, selectedFriend, inviteRole, invitePerms);
      setFeedback({
        type: 'ok',
        text: `Invited @${selectedFriend.username} as ${inviteRole}.`,
      });
      setSelectedFriend(null);
      setInviteRole('member');
      setInvitePerms({ ...DEFAULT_MEMBER_PERMISSIONS });
      setInviteOpen(false);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to send invite.' });
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRespondInvite = async (inviteId: string, accept: boolean) => {
    setRespondingInviteId(inviteId);
    setFeedback(null);
    try {
      await respondToGroupInvite(inviteId, accept);
      setFeedback({
        type: 'ok',
        text: accept ? 'Joined group!' : 'Invitation declined.',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not update invite.' });
    } finally {
      setRespondingInviteId(null);
    }
  };

  const handleToggleMemberPermission = async (
    targetUid: string,
    nextRole: GroupMemberRole,
    nextPerms: GroupMemberPermissions
  ) => {
    if (!activeGroup) return;
    setMemberActionUid(targetUid);
    setFeedback(null);
    try {
      await updateMemberPermissions(activeGroup.id, targetUid, nextRole, nextPerms);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not update permissions.' });
    } finally {
      setMemberActionUid(null);
    }
  };

  const handleRemoveMember = async (targetUid: string, username: string) => {
    if (!activeGroup) return;
    setMemberActionUid(targetUid);
    setFeedback(null);
    try {
      await removeGroupMember(activeGroup.id, targetUid);
      setFeedback({ type: 'ok', text: `Removed @${username} from the group.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not remove member.' });
    } finally {
      setMemberActionUid(null);
    }
  };

  const handleLeaveOrDelete = async () => {
    if (!activeGroup || !user) return;
    try {
      if (activeGroup.ownerId === user.uid) {
        await deleteGroup(activeGroup.id);
        setConfirmDelete(false);
      } else {
        await leaveGroup(activeGroup.id);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    }
  };

  const cycleGroup = (delta: -1 | 1) => {
    if (groups.length <= 1) return;
    const currentIdx = activeGroupIndex >= 0 ? activeGroupIndex : 0;
    const nextIdx = (currentIdx + delta + groups.length) % groups.length;
    setActiveGroupId(groups[nextIdx].id);
  };

  const handleStarterSearch = async () => {
    const q = starterQuery.trim();
    if (!q || starterSearching) return;
    setStarterSearching(true);
    setLiveFeedback(null);
    try {
      const { status, data } = await searchCatalogue<Track>(q, 'tracks', 6, {
        provider: 'all',
        reason: 'live_room_starter',
      });
      if (status >= 400) throw new Error(data.error || 'Search failed.');
      const items = (data.items ?? []).filter(
        (t) => t.providerId !== 'local' && !t.streamUrl?.startsWith('blob:') && !t.isDemoSynth
      );
      setStarterResults(items);
    } catch (err) {
      setLiveFeedback(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setStarterSearching(false);
    }
  };

  const handleCreateLiveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveTitleInput.trim() || creatingLive) return;
    setCreatingLive(true);
    setLiveFeedback(null);
    try {
      const newId = await createLiveRoom({
        title: liveTitleInput.trim(),
        description: liveDescInput.trim(),
        initialTrack: starterSelected,
      });
      setSelectedLiveRoomId(newId);
      setCreateLiveOpen(false);
      setLiveTitleInput('');
      setLiveDescInput('');
      setStarterQuery('');
      setStarterResults([]);
      setStarterSelected(null);
    } catch (err) {
      setLiveFeedback(err instanceof Error ? err.message : 'Could not start live room.');
    } finally {
      setCreatingLive(false);
    }
  };

  const handleSelectLiveRoom = async (roomId: string) => {
    setSelectedLiveRoomId(roomId);
    await joinLiveRoom(roomId);
  };

  const handleSendLiveChat = async (e?: React.FormEvent, attachTrack?: Track | null) => {
    if (e) e.preventDefault();
    if (!selectedLiveRoom || sendingLiveChat) return;
    const text = attachTrack ? '' : liveChatInput.trim();
    if (!text && !attachTrack) return;
    setSendingLiveChat(true);
    setLiveFeedback(null);
    try {
      await sendLiveRoomMessage(selectedLiveRoom.id, text, attachTrack);
      if (!attachTrack) setLiveChatInput('');
    } catch (err) {
      setLiveFeedback(err instanceof Error ? err.message : 'Could not send chat message.');
    } finally {
      setSendingLiveChat(false);
    }
  };

  const canSharePersonal = Boolean(
    currentTrack &&
      currentTrack.providerId !== 'local' &&
      !currentTrack.streamUrl?.startsWith('blob:') &&
      !currentTrack.isDemoSynth
  );

  const renderGroupSwitcherHeader = () => {
    if (!user) return null;
    if (chatLoading) {
      return (
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3 text-xs text-[#A1A1AA]">
          <span>Loading your chat groups…</span>
        </div>
      );
    }
    if (groups.length === 0) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
            <MessageSquare className="h-4 w-4 text-[#71717A]" />
            <span>No chat groups yet — create your first group to chat & share 2 private music rooms.</span>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--accent-color)] px-3 py-1.5 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90"
          >
            <Plus className="h-3.5 w-3.5" />
            Create group
          </button>
        </div>
      );
    }
    if (!activeGroup || !user) return null;

    const myPerms = getGroupMemberPermissions(activeGroup, user.uid);
    const myRole = getGroupMemberRole(activeGroup, user.uid);
    const isOwner = activeGroup.ownerId === user.uid;
    const canInviteFriends = isOwner || myRole === 'admin' || myPerms.canInvite;
    const canManageMembers = isOwner || myRole === 'admin' || myPerms.canRemoveMembers;

    const availableFriends = directoryUsers.filter((candidate) => {
      if (activeGroup.memberIds.includes(candidate.uid)) return false;
      if (outgoingPendingInviteUids.has(candidate.uid)) return false;
      const rawQ = friendFilter.trim().toLowerCase();
      if (!rawQ) return true;
      const q = rawQ.startsWith('@') ? rawQ.slice(1) : rawQ;
      if (!q) return true;
      const uLower = (candidate.usernameLower || candidate.username).toLowerCase();
      const nameLower = candidate.displayName.toLowerCase();
      const matchesQuery = (text: string) => {
        if (text.startsWith(q)) return true;
        const words = text.split(/[\s_.-]+/);
        return words.some((w) => w.startsWith(q));
      };
      return matchesQuery(uLower) || matchesQuery(nameLower);
    });

    return (
      <div className="space-y-3 border-b border-white/[0.08] p-3.5 sm:p-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 sm:gap-3">
          {/* Aligned Left/Right Arrow + Dropdown Group Switcher (desktop & mobile) */}
          <div
            ref={dropdownRef}
            className="relative flex w-full min-w-0 max-w-full flex-nowrap items-stretch gap-1.5 sm:w-auto sm:flex-1 sm:max-w-[440px]"
          >
            {groups.length > 1 && (
              <button
                type="button"
                onClick={() => cycleGroup(-1)}
                aria-label="Previous chat group"
                className="hud-btn flex h-11 w-10 shrink-0 items-center justify-center border-2 border-[#2C2C36] bg-[#0F0F12] text-[#7E7E90] transition-colors hover:border-[#FF2A3B] hover:text-[#FF2A3B]"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setGroupMenuOpen((prev) => !prev)}
              aria-expanded={groupMenuOpen}
              aria-label="Switch chat group"
              className="hud-btn flex h-11 min-w-0 flex-1 items-center gap-2.5 overflow-hidden border-2 border-[#2C2C36] bg-[#0F0F12] px-3 text-left transition-colors hover:border-[#FF2A3B] sm:px-3.5"
            >
              <div className="relative flex h-7 w-7 shrink-0 items-center justify-center border border-[#2C2C36] bg-[#16161C] text-[#FF2A3B]">
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                {groups.some((g) => g.id !== activeGroup.id && unreadGroupIds.has(g.id)) && (
                  <span
                    aria-label="Unread messages in another group"
                    className="absolute -right-1 -top-1 h-2 w-2 bg-[#FF2A3B] ring-2 ring-[#0F0F12]"
                  />
                )}
              </div>
              <div className="min-w-0 flex-1 overflow-hidden">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-display text-xs font-bold text-[#E6E6EE] sm:text-sm">
                    {activeGroup.name}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-[#7E7E90] tabular-nums">
                    {activeGroup.memberIds.length}
                  </span>
                </div>
                <p className="truncate font-mono text-[10px] text-[#7E7E90]">
                  {Object.values(activeGroup.memberUsernames)
                    .map((u) => `@${u}`)
                    .join(', ')}
                </p>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[#FF5533] transition-transform duration-150 ${
                  groupMenuOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {groups.length > 1 && (
              <button
                type="button"
                onClick={() => cycleGroup(1)}
                aria-label="Next chat group"
                className="hud-btn flex h-11 w-10 shrink-0 items-center justify-center border-2 border-[#2C2C36] bg-[#0F0F12] text-[#7E7E90] transition-colors hover:border-[#FF2A3B] hover:text-[#FF2A3B]"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            {/* Group Switcher Popover */}
            {groupMenuOpen && (
              <div className="absolute left-0 top-[calc(100%+8px)] z-30 w-[min(340px,calc(100vw-40px))] overflow-hidden rounded-2xl border border-white/[0.1] bg-[#09090C] shadow-[0_20px_60px_rgba(0,0,0,0.85)]">
                <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Your Chat Groups ({groups.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setGroupMenuOpen(false);
                      openCreateModal();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#E34855] px-2.5 py-1 text-[11px] font-semibold text-[#09090C] hover:bg-[#E34855]/90"
                  >
                    <Plus className="h-3 w-3" />
                    New
                  </button>
                </div>
                <div className="max-h-72 space-y-1 overflow-y-auto p-1.5">
                  {groups.map((grp) => {
                    const selected = grp.id === activeGroup.id;
                    const hasUnread = unreadGroupIds.has(grp.id);
                    return (
                      <button
                        key={grp.id}
                        type="button"
                        onClick={() => {
                          setActiveGroupId(grp.id);
                          setGroupMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors ${
                          selected
                            ? 'border border-[#E34855]/40 bg-[#761B2B]/25 text-[#F4F1F2]'
                            : 'border border-transparent text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {selected && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                            )}
                            <p className={`truncate text-xs ${hasUnread ? 'font-bold text-[#F4F1F2]' : 'font-semibold'}`}>
                              {grp.name}
                            </p>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-[#71717A]">
                            {grp.lastMessageText || grp.description || 'No messages yet'}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {hasUnread && (
                            <span
                              aria-label={`Unread messages in ${grp.name}`}
                              className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.75)]"
                            />
                          )}
                          <span className="font-mono text-[10px] text-[#A1A1AA] tabular-nums">
                            {grp.memberIds.length}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Group Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {canInviteFriends && (
              <button
                type="button"
                onClick={() => {
                  setMembersOpen(false);
                  setInviteOpen((prev) => !prev);
                }}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  inviteOpen
                    ? 'border-[#E34855]/60 bg-[#761B2B]/30 text-[#F4F1F2]'
                    : 'border-white/[0.08] bg-[#19191F] text-[#F4F1F2] hover:border-[#E34855]/45'
                }`}
              >
                <UserPlus className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
                Add Friends
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setInviteOpen(false);
                setMembersOpen((prev) => !prev);
              }}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                membersOpen
                  ? 'border-[#E34855]/60 bg-[#761B2B]/30 text-[#F4F1F2]'
                  : 'border-white/[0.08] bg-[#19191F] text-[#A1A1AA] hover:border-[#E34855]/45 hover:text-[#F4F1F2]'
              }`}
            >
              <Shield className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
              Members &amp; Roles
            </button>

            {isOwner ? (
              !confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete group"
                  title="Delete group"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] text-[#A1A1AA] hover:border-[#E34855]/45 hover:bg-[#761B2B]/25 hover:text-[#F4F1F2]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleLeaveOrDelete}
                  className="min-h-[36px] rounded-xl bg-[#E34855] px-2.5 py-1.5 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90"
                >
                  Confirm
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={handleLeaveOrDelete}
                aria-label="Leave group"
                title="Leave group"
                className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-white/[0.08] px-2.5 py-1.5 text-xs text-[#A1A1AA] hover:bg-[#19191F] hover:text-[#F4F1F2]"
              >
                <LogOut className="h-3.5 w-3.5" />
                Leave
              </button>
            )}
          </div>
        </div>

        {/* Add Friends Picker + Role & Permissions */}
        {inviteOpen && canInviteFriends && (
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#09090C] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#F4F1F2]">
                Invite registered users
              </p>
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                aria-label="Close invite picker"
                className="text-[#A1A1AA] hover:text-[#F4F1F2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#71717A]" />
              <input
                type="text"
                value={friendFilter}
                onChange={(e) => setFriendFilter(e.target.value)}
                placeholder="Filter friends by name or @username…"
                className="h-10 w-full rounded-lg border border-white/[0.08] bg-[#121217] pl-8 pr-3 text-xs text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
              />
            </div>

            {directoryLoading ? (
              <p className="py-3 text-center text-xs text-[#A1A1AA]">Loading friends…</p>
            ) : availableFriends.length === 0 ? (
              <p className="py-3 text-center text-xs text-[#A1A1AA]">
                No eligible users available to invite right now.
              </p>
            ) : (
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                {availableFriends.map((candidate) => {
                  const chosen = selectedFriend?.uid === candidate.uid;
                  return (
                    <button
                      key={candidate.uid}
                      type="button"
                      onClick={() => setSelectedFriend(chosen ? null : candidate)}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors ${
                        chosen
                          ? 'border-[#E34855]/60 bg-[#761B2B]/25 text-[#F4F1F2]'
                          : 'border-white/[0.06] bg-[#121217] text-[#F4F1F2] hover:border-white/20'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        {candidate.avatarUrl ? (
                          <SafeImage
                            src={candidate.avatarUrl}
                            alt={candidate.displayName}
                            className="h-8 w-8 shrink-0 rounded-full border border-white/[0.08]"
                          />
                        ) : (
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-[#19191F] text-xs font-semibold text-[#A1A1AA]">
                            {candidate.displayName.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-[#F4F1F2]">
                            {candidate.displayName}
                          </p>
                          <p className="truncate font-mono text-[11px] text-[#A1A1AA]">
                            @{candidate.username}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium ${
                          chosen ? 'bg-[#E34855] text-[#09090C]' : 'bg-[#19191F] text-[#A1A1AA]'
                        }`}
                      >
                        {chosen ? 'Selected' : 'Select'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {selectedFriend && (
              <div className="space-y-3 rounded-xl border border-[#E34855]/30 bg-[#121217] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#F4F1F2]">
                    Role for @{selectedFriend.username}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {(['member', 'admin'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setInviteRole(r);
                          setInvitePerms(
                            r === 'admin'
                              ? { ...DEFAULT_ADMIN_PERMISSIONS }
                              : { ...DEFAULT_MEMBER_PERMISSIONS }
                          );
                        }}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition-colors ${
                          inviteRole === r
                            ? 'bg-[#E34855] text-[#09090C]'
                            : 'border border-white/[0.08] bg-[#19191F] text-[#A1A1AA] hover:text-[#F4F1F2]'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-3">
                  {(
                    [
                      ['canInvite', 'Invite friends'],
                      ['canManageRooms', 'Manage rooms'],
                      ['canRemoveMembers', 'Remove members'],
                    ] as const
                  ).map(([permKey, label]) => (
                    <label
                      key={permKey}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.06] bg-[#09090C] px-2.5 py-2 text-[11px] text-[#F4F1F2]"
                    >
                      <input
                        type="checkbox"
                        checked={invitePerms[permKey]}
                        onChange={(e) =>
                          setInvitePerms((prev) => ({ ...prev, [permKey]: e.target.checked }))
                        }
                        className="accent-[#E34855]"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSendInvite}
                    disabled={inviteBusy}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#E34855] px-4 py-2 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {inviteBusy ? 'Sending…' : `Send Invite to @${selectedFriend.username}`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Members & Roles Panel */}
        {membersOpen && (
          <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#09090C] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#F4F1F2]">
                Members &amp; Roles ({activeGroup.memberIds.length})
              </p>
              <button
                type="button"
                onClick={() => setMembersOpen(false)}
                aria-label="Close members list"
                className="text-[#A1A1AA] hover:text-[#F4F1F2]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {activeGroup.memberIds.map((memberId) => {
                const username = activeGroup.memberUsernames[memberId] ?? 'listener';
                const memberIsOwner = memberId === activeGroup.ownerId;
                const role = getGroupMemberRole(activeGroup, memberId);
                const perms = getGroupMemberPermissions(activeGroup, memberId);
                const busy = memberActionUid === memberId;

                return (
                  <div
                    key={memberId}
                    className="space-y-2 rounded-xl border border-white/[0.06] bg-[#121217] px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-[#F4F1F2]">
                          @{username}
                        </span>
                        {memberId === user.uid && (
                          <span className="text-[10px] text-[#A1A1AA]">(you)</span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            memberIsOwner || role === 'admin'
                              ? 'border border-[#E34855]/35 bg-[#761B2B]/30 text-[#F4F1F2]'
                              : 'border border-white/[0.08] bg-[#19191F] text-[#A1A1AA]'
                          }`}
                        >
                          {memberIsOwner ? 'Owner' : role}
                        </span>
                      </div>

                      {canManageMembers && !memberIsOwner && memberId !== user.uid && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const nextRole: GroupMemberRole = role === 'admin' ? 'member' : 'admin';
                              const nextPerms =
                                nextRole === 'admin'
                                  ? { ...DEFAULT_ADMIN_PERMISSIONS }
                                  : { ...DEFAULT_MEMBER_PERMISSIONS };
                              handleToggleMemberPermission(memberId, nextRole, nextPerms);
                            }}
                            className="rounded-lg border border-white/[0.08] bg-[#19191F] px-2.5 py-1 text-[11px] font-medium text-[#F4F1F2] hover:border-[#E34855]/45 disabled:opacity-50"
                          >
                            {role === 'admin' ? 'Set Member' : 'Make Admin'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRemoveMember(memberId, username)}
                            aria-label={`Remove @${username}`}
                            className="rounded-lg border border-white/[0.08] bg-[#19191F] px-2 py-1 text-[11px] text-[#E34855] hover:bg-[#761B2B]/25 disabled:opacity-50"
                          >
                            Remove
                          </button>
                        </div>
                      )}
                    </div>

                    {!memberIsOwner && (
                      <div className="flex flex-wrap gap-2 text-[11px] text-[#A1A1AA]">
                        {(
                          [
                            ['canInvite', 'Invite'],
                            ['canManageRooms', 'Rooms'],
                            ['canRemoveMembers', 'Manage members'],
                          ] as const
                        ).map(([key, label]) =>
                          canManageMembers && memberId !== user.uid ? (
                            <label key={key} className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={perms[key]}
                                disabled={busy}
                                onChange={(e) =>
                                  handleToggleMemberPermission(memberId, role, {
                                    ...perms,
                                    [key]: e.target.checked,
                                  })
                                }
                                className="accent-[#E34855]"
                              />
                              <span>{label}</span>
                            </label>
                          ) : (
                            perms[key] && (
                              <span key={key} className="text-[10px] text-[#71717A]">
                                • {label}
                              </span>
                            )
                          )
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {feedback && (
          <p className={`text-xs ${feedback.type === 'ok' ? 'text-emerald-300' : 'text-[#E34855]'}`}>
            {feedback.text}
          </p>
        )}
      </div>
    );
  };

  const renderRoomSlotPanel = (slot: 1 | 2) => {
    if (!activeGroup) return null;
    const roomDoc = slot === 2 ? roomSlot2 : roomSlot1;
    const roomId: 'room_1' | 'room_2' = slot === 2 ? 'room_2' : 'room_1';
    const isJoined =
      activeRoomSession?.kind === 'group' &&
      activeRoomSession.groupId === activeGroup.id &&
      activeRoomSession.roomId === roomId;
    const listenerList = roomDoc ? getRoomActiveListenerList(roomDoc.activeListeners) : [];
    const listenerCount = listenerList.length;
    const myPerms = user ? getGroupMemberPermissions(activeGroup, user.uid) : null;
    const canManageRooms = Boolean(
      user && (activeGroup.ownerId === user.uid || myPerms?.canManageRooms)
    );

    return (
      <RoomPlayerQueuePanel
        target={{ kind: 'group', groupId: activeGroup.id, roomId }}
        title={roomDoc?.name || `Music Room ${slot}`}
        subtitle={`Private room ${slot} of 2 · ${activeGroup.name} members only · queue continuously`}
        canRename={canManageRooms}
        onRename={(nextName) => renameGroupRoom(activeGroup.id, slot, nextName)}
        currentTrack={roomDoc?.currentTrack ?? null}
        isPlaying={Boolean(roomDoc?.isPlaying)}
        positionSec={roomDoc?.positionSec ?? 0}
        queue={roomDoc?.queue ?? []}
        isJoined={isJoined}
        canControl={canManageRooms}
        canAddTracks={Boolean(user && activeGroup.memberIds.includes(user.uid))}
        canSkipOrControlQueue={false}
        currentUserId={user?.uid ?? null}
        activeListenerCount={listenerCount}
        activeListeners={listenerList}
        hostId={roomDoc?.hostId ?? activeGroup.ownerId}
        adminUsername={roomDoc?.hostUsername}
        onJoinOrLeave={() => {
          if (isJoined) {
            leaveRoom();
            return;
          }
          return joinGroupRoom(activeGroup.id, slot);
        }}
      />
    );
  };

  return (
    <div className="min-w-0 max-w-full space-y-6 overflow-x-clip">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1F2]">Social & Groups</h1>
          <p className="mt-1 max-w-2xl text-sm text-[#A1A1AA]">
            Private chat groups with 2 synchronized music rooms each, plus public live rooms open to listeners worldwide.
          </p>
        </div>
        {user && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#E34855] px-4 py-2.5 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Group
          </button>
        )}
      </div>

      {chatError && (
        <div
          role="alert"
          className="flex min-w-0 items-center justify-between gap-3 rounded-2xl border border-[#E34855]/30 bg-[#761B2B]/25 px-4 py-3 text-xs text-[#F4F1F2]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#E34855]" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{chatError}</span>
          </div>
          <button type="button" onClick={clearChatError} className="shrink-0 font-medium text-[#A1A1AA] hover:text-[#F4F1F2]">
            Dismiss
          </button>
        </div>
      )}

      {/* Primary Section Tabs */}
      <div className="flex w-full max-w-full flex-wrap items-center gap-1 rounded-xl border border-white/[0.08] bg-[#121217] p-1 sm:w-fit">
        <button
          type="button"
          onClick={() => setTab('groups')}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap sm:px-4 ${
            tab === 'groups'
              ? 'border border-[#E34855]/40 bg-[#761B2B]/30 text-[#F4F1F2]'
              : 'border border-transparent text-[#A1A1AA] hover:text-[#F4F1F2]'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
          Chat Groups
          {(hasUnreadChat || hasPendingInvites) && tab !== 'groups' && (
            <span
              aria-label="Unread messages or pending group invites"
              className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.75)]"
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('rooms')}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap sm:px-4 ${
            tab === 'rooms'
              ? 'border border-[#E34855]/40 bg-[#761B2B]/30 text-[#F4F1F2]'
              : 'border border-transparent text-[#A1A1AA] hover:text-[#F4F1F2]'
          }`}
        >
          <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
          Listening Rooms
          {activeRoomSession?.kind === 'group' && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setTab('live')}
          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap sm:px-4 ${
            tab === 'live'
              ? 'border border-[#E34855]/40 bg-[#761B2B]/30 text-[#F4F1F2]'
              : 'border border-transparent text-[#A1A1AA] hover:text-[#F4F1F2]'
          }`}
        >
          <Globe className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          Live Rooms
          {liveRooms.some((r) => r.isPlaying) && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Pending Group Invites Notification Box */}
      {user && tab === 'groups' && pendingInvites.length > 0 && (
        <section
          aria-label="Pending group invitations"
          className="space-y-2.5 rounded-2xl border border-[#E34855]/35 bg-[#761B2B]/15 p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.8)]" />
              <h2 className="font-display text-sm font-bold text-[#F4F1F2]">
                Group Invitations ({pendingInvites.length})
              </h2>
            </div>
          </div>

          <div className="space-y-2">
            {pendingInvites.map((inv) => {
              const busy = respondingInviteId === inv.id;
              const permSummary = [
                inv.permissions.canInvite ? 'Invite friends' : null,
                inv.permissions.canManageRooms ? 'Manage rooms' : null,
                inv.permissions.canRemoveMembers ? 'Manage members' : null,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <div
                  key={inv.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#121217] px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-xs font-semibold text-[#F4F1F2]">
                        {inv.groupName}
                      </span>
                      <span className="rounded-md border border-[#E34855]/30 bg-[#761B2B]/25 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#F4F1F2]">
                        {inv.role}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#A1A1AA]">
                      Invited by @{inv.fromUsername}
                      {permSummary ? ` · ${permSummary}` : ' · Chat & listen'}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRespondInvite(inv.id, false)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.08] bg-[#19191F] px-3 py-1.5 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2] disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Decline
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRespondInvite(inv.id, true)}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#E34855] px-3 py-1.5 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {busy ? 'Joining…' : 'Accept'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 1: PRIVATE CHAT GROUPS + 2 MUSIC ROOMS PER GROUP */}
      {tab === 'groups' && (
        !user ? (
          <section className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#121217] p-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[#E34855]">
                <Users className="h-4.5 w-4.5" aria-hidden="true" />
                <span className="text-xs font-semibold uppercase tracking-wider">Private Chat Groups</span>
              </div>
              <h2 className="text-base font-semibold text-[#F4F1F2]">Log in to chat &amp; join private rooms</h2>
              <p className="max-w-xl text-sm leading-relaxed text-[#A1A1AA]">
                You can browse Public Live Rooms freely anytime. Sign in with Google when you want a unique @username for private chat groups and private music rooms.
              </p>
            </div>
            <button
              type="button"
              onClick={() => signInWithGoogle().catch(() => undefined)}
              disabled={authBusy}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#E34855] px-5 py-3 text-sm font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50 whitespace-nowrap"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              {authBusy ? 'Signing in…' : 'Log in / Sign up'}
            </button>
          </section>
        ) : (
          <section className="flex min-h-[540px] min-w-0 max-w-full flex-col overflow-visible border-2 border-[#2C2C36] bg-[#16161C]">
            {renderGroupSwitcherHeader()}

            {!activeGroup ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <Users className="h-8 w-8 text-[#71717A]" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-[#F4F1F2]">Create a chat group to start</p>
                <p className="mt-1 max-w-sm text-xs text-[#A1A1AA]">
                  Every group includes private real-time chat plus 2 dedicated Music Rooms you can join anytime.
                </p>
              </div>
            ) : (
              <>
                {/* Group Chat & 2-Slot Music Rooms Navigation Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#09090C]/70 px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setGroupPaneView('chat')}
                      className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        groupPaneView === 'chat'
                          ? 'bg-[#E34855] font-semibold text-[#09090C]'
                          : 'border border-white/[0.08] bg-[#19191F] text-[#A1A1AA] hover:text-[#F4F1F2]'
                      }`}
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Group Chat
                      {unreadGroupIds.has(activeGroup.id) && groupPaneView !== 'chat' && (
                        <span
                          aria-label="Unread messages in this group"
                          className="h-2 w-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.75)]"
                        />
                      )}
                    </button>

                    {([1, 2] as const).map((slot) => {
                      const roomKey: 'room_1' | 'room_2' = slot === 2 ? 'room_2' : 'room_1';
                      const r = slot === 2 ? roomSlot2 : roomSlot1;
                      const isLive = Boolean(r?.isPlaying);
                      const isSynced =
                        activeRoomSession?.kind === 'group' &&
                        activeRoomSession.groupId === activeGroup.id &&
                        activeRoomSession.roomId === roomKey;
                      return (
                        <button
                          key={roomKey}
                          type="button"
                          onClick={() => {
                            setGroupPaneView(roomKey);
                            setRoomsTabSlot(slot);
                          }}
                          className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                            groupPaneView === roomKey
                              ? 'border border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                              : isSynced
                              ? 'border border-emerald-500/35 bg-[#19191F] text-emerald-300'
                              : 'border border-white/[0.08] bg-[#19191F] text-[#A1A1AA] hover:border-[#E34855]/45 hover:text-[#F4F1F2]'
                          }`}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${
                              isSynced || isLive ? 'bg-emerald-400' : 'bg-[#71717A]'
                            }`}
                          />
                          <span className="truncate max-w-[140px]">
                            {r?.name || `Music Room ${slot}`}
                          </span>
                          {r?.currentTrack && (
                            <span className="hidden truncate text-[10px] text-[#A1A1AA] md:inline max-w-[110px]">
                              · {r.currentTrack.title}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <span className="text-[11px] text-[#71717A]">
                    2 private music rooms synced for members
                  </span>
                </div>

                {groupPaneView === 'chat' ? (
                  <>
                    {/* Chat Messages Stream */}
                    <div className="flex-1 max-h-[54vh] space-y-3 overflow-y-auto p-4">
                      {messagesLoading ? (
                        <p className="py-8 text-center text-xs text-[#A1A1AA]">Loading messages…</p>
                      ) : messages.length === 0 ? (
                        <p className="py-10 text-center text-xs text-[#A1A1AA]">
                          No messages yet. Say hello, share a song, or hop into Music Room 1 or 2 above!
                        </p>
                      ) : (
                        messages.map((msg) => {
                          const mine = msg.senderId === user.uid;
                          return (
                            <div
                              key={msg.id}
                              className={`flex min-w-0 max-w-full flex-col ${mine ? 'items-end' : 'items-start'}`}
                            >
                              <p className="mb-1 max-w-full truncate px-1 text-[10px] text-[#A1A1AA]">
                                {mine
                                  ? 'You'
                                  : `${msg.senderName} (@${activeGroup?.memberUsernames?.[msg.senderId] || msg.senderUsername})`}
                              </p>
                              <div
                                className={`min-w-0 max-w-[88%] space-y-2 overflow-hidden rounded-2xl px-3.5 py-2.5 text-sm sm:max-w-[82%] ${
                                  mine
                                    ? 'border border-[#E34855]/35 bg-[#761B2B]/35 text-[#F4F1F2]'
                                    : 'border border-white/[0.08] bg-[#19191F] text-[#F4F1F2]'
                                }`}
                              >
                                {msg.text && (
                                  <p className="leading-relaxed break-words [overflow-wrap:anywhere]">{msg.text}</p>
                                )}

                                {msg.sharedTrack && (
                                  <button
                                    type="button"
                                    onClick={() => playTrack(sharedTrackToTrack(msg.sharedTrack!))}
                                    className={`flex w-full items-center gap-3 rounded-xl border border-white/[0.08] p-2 text-left transition-colors ${
                                      mine
                                        ? 'bg-[#09090C]/60 hover:bg-[#09090C]/85'
                                        : 'bg-[#121217] hover:bg-[#09090C]'
                                    }`}
                                  >
                                    {msg.sharedTrack.artworkUrl ? (
                                      <SafeImage
                                        src={msg.sharedTrack.artworkUrl}
                                        alt={msg.sharedTrack.title}
                                        className="h-10 w-10 shrink-0 rounded-lg"
                                      />
                                    ) : (
                                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#19191F] text-[#E34855]">
                                        <Music2 className="h-4 w-4" />
                                      </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-xs font-semibold text-[#F4F1F2]">
                                        {msg.sharedTrack.title}
                                      </p>
                                      <p className="truncate text-[11px] text-[#A1A1AA]">
                                        {msg.sharedTrack.artist}
                                      </p>
                                    </div>
                                    <Play className="h-4 w-4 shrink-0 text-[#E34855]" aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                      <div ref={scrollEndRef} />
                    </div>

                    {/* Composer */}
                    <form
                      onSubmit={(e) => handleSend(e)}
                      className="flex items-center gap-2 border-t border-white/[0.08] bg-[#09090C] p-3"
                    >
                      {canSharePersonal && currentTrack && (
                        <button
                          type="button"
                          onClick={() => handleSend(undefined, currentTrack)}
                          disabled={sending}
                          title={`Share "${currentTrack.title}"`}
                          aria-label={`Share ${currentTrack.title}`}
                          className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#121217] px-3 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/45 hover:bg-[#19191F] disabled:opacity-40 whitespace-nowrap"
                        >
                          <Music2 className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
                          <span className="hidden sm:inline">Share song</span>
                        </button>
                      )}

                      <input
                        type="text"
                        value={messageInput}
                        onChange={(e) => setMessageInput(e.target.value)}
                        maxLength={1000}
                        placeholder="Write a message…"
                        className="h-11 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-[#121217] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sending || !messageInput.trim()}
                        aria-label="Send message"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-40"
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </form>
                  </>
                ) : (
                  <div className="min-w-0 max-w-full overflow-visible p-4">
                    {renderRoomSlotPanel(groupPaneView === 'room_2' ? 2 : 1)}
                  </div>
                )}
              </>
            )}
          </section>
        )
      )}

      {/* TAB 2: DEDICATED GROUP LISTENING ROOMS HUB (2 PRIVATE ROOMS PER GROUP) */}
      {tab === 'rooms' && (
        !user ? (
          <section className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#121217] p-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[#E34855]">
                <Radio className="h-4.5 w-4.5" aria-hidden="true" />
                <span className="text-xs font-semibold uppercase tracking-wider">Private Listening Rooms</span>
              </div>
              <h2 className="text-base font-semibold text-[#F4F1F2]">Log in to use group music rooms</h2>
              <p className="max-w-xl text-sm leading-relaxed text-[#A1A1AA]">
                Every private chat group includes 2 synchronized music rooms where members can queue tracks and listen together.
              </p>
            </div>
            <button
              type="button"
              onClick={() => signInWithGoogle().catch(() => undefined)}
              disabled={authBusy}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#E34855] px-5 py-3 text-sm font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50 whitespace-nowrap"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              {authBusy ? 'Signing in…' : 'Log in / Sign up'}
            </button>
          </section>
        ) : (
          <section className="min-w-0 max-w-full overflow-visible border-2 border-[#2C2C36] bg-[#16161C]">
            {renderGroupSwitcherHeader()}

            {activeGroup && (
              <div className="min-w-0 max-w-full space-y-5 overflow-visible p-4">
                {/* Side-by-Side Private Room Cards */}
                <div className="grid min-w-0 gap-3 md:grid-cols-2">
                  {([1, 2] as const).map((slot) => {
                    const roomKey: 'room_1' | 'room_2' = slot === 2 ? 'room_2' : 'room_1';
                    const r = slot === 2 ? roomSlot2 : roomSlot1;
                    const isFocused = roomsTabSlot === slot;
                    const listenerCount = r ? getRoomActiveListenerList(r.activeListeners).length : 0;
                    const isJoined =
                      activeRoomSession?.kind === 'group' &&
                      activeRoomSession.groupId === activeGroup.id &&
                      activeRoomSession.roomId === roomKey;
                    return (
                      <div
                        key={roomKey}
                        onClick={() => setRoomsTabSlot(slot)}
                        className={`min-w-0 w-full cursor-pointer overflow-hidden rounded-2xl border p-4 transition-colors ${
                          isFocused
                            ? 'border-[#E34855]/60 bg-[#09090C]'
                            : 'border-white/[0.08] bg-[#09090C]/60 hover:border-white/20'
                        }`}
                      >
                        <div className="flex min-w-0 items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 overflow-hidden">
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  r?.isPlaying || isJoined ? 'bg-emerald-400' : 'bg-[#71717A]'
                                }`}
                              />
                              <p className="truncate font-display text-sm font-bold text-[#F4F1F2]">
                                {r?.name || `Music Room ${slot}`}
                              </p>
                              <span className="shrink-0 font-mono text-[10px] text-[#71717A]">
                                #{slot}/2
                              </span>
                            </div>
                            <p className="mt-1 truncate text-xs text-[#A1A1AA]">
                              {r?.currentTrack
                                ? `${r.currentTrack.title} — ${r.currentTrack.artist}`
                                : 'Idle · pick or queue a track below'}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRoomsTabSlot(slot);
                              if (isJoined) {
                                leaveRoom();
                              } else {
                                joinGroupRoom(activeGroup.id, slot).catch(() => undefined);
                              }
                            }}
                            className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                              isJoined
                                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : 'bg-[#E34855] text-[#09090C] hover:bg-[#E34855]/90'
                            }`}
                          >
                            {isJoined ? 'Listening' : 'Join'}
                          </button>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#71717A]">
                          <span className="truncate">
                            {listenerCount > 0
                              ? `${listenerCount} listening · ${r?.queue.length ?? 0} queued`
                              : r?.currentTrack && !r.isPlaying
                              ? `Paused at ${formatDuration(r.positionSec)} · ${r.queue.length} queued`
                              : `Empty · ${r?.queue.length ?? 0} queued`}
                          </span>
                          <span className="shrink-0">{isFocused ? 'Selected below' : 'Click to open'}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Focused Room Controls & Queue Builder */}
                {renderRoomSlotPanel(roomsTabSlot)}
              </div>
            )}
          </section>
        )
      )}

      {/* TAB 3: PUBLIC WORLDWIDE LIVE ROOMS (REPLACES OLD LIVE ACTIVITY) */}
      {tab === 'live' && (
        <div className="min-w-0 max-w-full space-y-5 overflow-visible">
          {/* Header & Start Public Room CTA */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#121217] p-4">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
                <h2 className="font-display text-base font-bold text-[#F4F1F2]">
                  Worldwide Live Rooms
                </h2>
                <span className="shrink-0 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  {liveRooms.length} PUBLIC
                </span>
              </div>
              <p className="text-xs text-[#A1A1AA] break-words">
                Anyone can tune in live and chat worldwide. Room admins control the queue, and admin automatically hands over if the host leaves.
              </p>
            </div>

            {user ? (
              <button
                type="button"
                onClick={() => setCreateLiveOpen((prev) => !prev)}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-[#E34855] px-4 py-2 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {createLiveOpen ? 'Cancel' : 'Start Live Room'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => signInWithGoogle().catch(() => undefined)}
                disabled={authBusy}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-[#E34855] px-4 py-2 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign in to Host or Chat
              </button>
            )}
          </div>

          {liveFeedback && (
            <p role="alert" className="text-xs text-[#E34855] break-words [overflow-wrap:anywhere]">
              {liveFeedback}
            </p>
          )}

          {/* Start New Public Live Room Form */}
          {createLiveOpen && user && (
            <form
              onSubmit={handleCreateLiveRoom}
              className="min-w-0 max-w-full space-y-4 overflow-hidden rounded-2xl border border-[#E34855]/35 bg-[#121217] p-4 sm:p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-sm font-bold text-[#F4F1F2]">
                  Launch a Public Live Room
                </h3>
                <span className="shrink-0 text-[11px] text-[#A1A1AA]">Open worldwide</span>
              </div>

              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={liveTitleInput}
                  onChange={(e) => setLiveTitleInput(e.target.value)}
                  maxLength={60}
                  required
                  placeholder="Room title (e.g. Midnight Hindi Lofi)"
                  className="h-11 w-full min-w-0 rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
                />
                <input
                  type="text"
                  value={liveDescInput}
                  onChange={(e) => setLiveDescInput(e.target.value)}
                  maxLength={200}
                  placeholder="Vibe / note (optional)"
                  className="h-11 w-full min-w-0 rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
                />
              </div>

              {/* Optional starter song search */}
              <div className="min-w-0 space-y-2 overflow-hidden rounded-xl border border-white/[0.08] bg-[#09090C] p-3">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#A1A1AA]">
                    Starter song (optional — or pick after opening)
                  </span>
                  {starterSelected && (
                    <button
                      type="button"
                      onClick={() => setStarterSelected(null)}
                      className="max-w-full truncate text-[11px] text-[#E34855] hover:underline"
                    >
                      Clear: {starterSelected.title}
                    </button>
                  )}
                </div>
                <div className="flex min-w-0 gap-2">
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#71717A]" />
                    <input
                      type="text"
                      value={starterQuery}
                      onChange={(e) => setStarterQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleStarterSearch();
                        }
                      }}
                      placeholder="Search first song to spin…"
                      className="h-10 w-full min-w-0 rounded-lg border border-white/[0.08] bg-[#121217] pl-8 pr-3 text-xs text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleStarterSearch}
                    disabled={starterSearching || !starterQuery.trim()}
                    className="h-10 shrink-0 rounded-lg border border-white/[0.08] bg-[#19191F] px-3 text-xs font-medium text-[#F4F1F2] hover:border-[#E34855]/45 disabled:opacity-40"
                  >
                    {starterSearching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Search'}
                  </button>
                </div>
                {starterResults.length > 0 && (
                  <div className="max-h-36 space-y-1 overflow-y-auto pt-1">
                    {starterResults.map((tr) => {
                      const picked = starterSelected?.id === tr.id;
                      return (
                        <button
                          key={tr.id}
                          type="button"
                          onClick={() => setStarterSelected(tr)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs ${
                            picked
                              ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                              : 'border border-transparent hover:bg-[#19191F] text-[#F4F1F2]'
                          }`}
                        >
                          <span className="truncate font-medium">
                            {tr.title} — {tr.artist}
                          </span>
                          <span className="shrink-0 text-[10px] text-[#A1A1AA]">
                            {picked ? 'Selected' : 'Pick'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={creatingLive || !liveTitleInput.trim()}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#E34855] px-5 py-2 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50"
                >
                  <Radio className="h-4 w-4" />
                  {creatingLive ? 'Launching…' : 'Go Live'}
                </button>
              </div>
            </form>
          )}

          {/* Directory of Public Live Rooms */}
          {liveRoomsLoading ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#121217] px-6 py-10 text-center text-xs text-[#A1A1AA]">
              Scanning active public rooms…
            </div>
          ) : liveRooms.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/[0.12] bg-[#121217] px-6 py-12 text-center">
              <Globe className="mx-auto h-7 w-7 text-[#71717A]" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-[#F4F1F2]">No public live rooms active right now</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#A1A1AA]">
                Be the first to start a global room! Listeners everywhere can tune in to your queue and chat below.
              </p>
            </div>
          ) : (
            <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {liveRooms.map((room) => {
                const isSelected = selectedLiveRoom?.id === room.id;
                const isSynced =
                  activeRoomSession?.kind === 'live' && activeRoomSession.roomId === room.id;
                const listenerCount = getRoomActiveListenerList(room.activeListeners).length;
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => handleSelectLiveRoom(room.id)}
                    className={`flex min-w-0 w-full flex-col justify-between overflow-hidden rounded-2xl border p-4 text-left transition-colors ${
                      isSelected
                        ? 'border-[#E34855]/60 bg-[#19191F]'
                        : 'border-white/[0.08] bg-[#121217] hover:border-white/20 hover:bg-[#19191F]/70'
                    }`}
                  >
                    <div className="min-w-0 w-full space-y-1.5">
                      <div className="flex min-w-0 w-full items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              room.isPlaying ? 'bg-emerald-400' : 'bg-[#71717A]'
                            }`}
                          />
                          <p className="truncate font-display text-sm font-bold text-[#F4F1F2]">
                            {room.title}
                          </p>
                        </div>
                        {isSynced && (
                          <span className="shrink-0 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                            TUNED IN
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-[#A1A1AA]">
                        {room.currentTrack
                          ? `${room.currentTrack.title} — ${room.currentTrack.artist}`
                          : room.description || `Admin: @${room.hostUsername}`}
                      </p>
                    </div>

                    <div className="mt-3 flex min-w-0 w-full items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5 text-[11px] text-[#71717A]">
                      <span className="min-w-0 truncate">Admin: @{room.hostUsername}</span>
                      <span className="shrink-0">
                        {listenerCount > 0
                          ? `${listenerCount} listening · ${room.queue.length} queued`
                          : room.currentTrack && !room.isPlaying
                          ? `Paused ${formatDuration(room.positionSec)}`
                          : `Empty · ${room.queue.length} queued`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Live Room: Top Song Bar -> Queue & Admin Controls -> Community Chat Below */}
          {selectedLiveRoom && (() => {
            const isLiveAdmin = Boolean(user && selectedLiveRoom.hostId === user.uid);
            const liveListenerList = getRoomActiveListenerList(selectedLiveRoom.activeListeners);
            const liveListenerCount = liveListenerList.length;
            return (
            <div className="min-w-0 max-w-full space-y-4 overflow-visible">
              <RoomPlayerQueuePanel
                target={{ kind: 'live', roomId: selectedLiveRoom.id }}
                title={selectedLiveRoom.title}
                subtitle={`Public Live Room · Admin: @${selectedLiveRoom.hostUsername}${
                  selectedLiveRoom.description ? ` · ${selectedLiveRoom.description}` : ''
                }`}
                canDelete={isLiveAdmin}
                onDelete={() => deleteLiveRoom(selectedLiveRoom.id)}
                currentTrack={selectedLiveRoom.currentTrack}
                isPlaying={selectedLiveRoom.isPlaying}
                positionSec={selectedLiveRoom.positionSec}
                queue={selectedLiveRoom.queue}
                isJoined={
                  activeRoomSession?.kind === 'live' &&
                  activeRoomSession.roomId === selectedLiveRoom.id
                }
                canControl={isLiveAdmin}
                canAddTracks={isLiveAdmin}
                canSkipOrControlQueue={isLiveAdmin}
                currentUserId={user?.uid ?? null}
                activeListenerCount={liveListenerCount}
                activeListeners={liveListenerList}
                hostId={selectedLiveRoom.hostId}
                adminUsername={selectedLiveRoom.hostUsername}
                onJoinOrLeave={() => {
                  const isJoined =
                    activeRoomSession?.kind === 'live' &&
                    activeRoomSession.roomId === selectedLiveRoom.id;
                  if (isJoined) {
                    leaveRoom();
                    return;
                  }
                  return joinLiveRoom(selectedLiveRoom.id);
                }}
              />

              {/* Community Chat Below */}
              <section className="flex min-w-0 max-w-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121217]">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                    <h3 className="truncate text-xs font-semibold text-[#F4F1F2]">
                      Room Chat · {selectedLiveRoom.title}
                    </h3>
                  </div>
                  <span className="shrink-0 text-[11px] text-[#71717A]">
                    Public stream chat
                  </span>
                </div>

                <div className="max-h-72 min-h-[180px] min-w-0 space-y-2.5 overflow-x-hidden overflow-y-auto p-3.5 sm:p-4">
                  {activeLiveMessagesLoading ? (
                    <p className="py-6 text-center text-xs text-[#A1A1AA]">Loading room chat…</p>
                  ) : activeLiveRoomMessages.length === 0 ? (
                    <p className="py-8 text-center text-xs text-[#A1A1AA]">
                      No chat messages in this live room yet. Say hi to fellow listeners!
                    </p>
                  ) : (
                    activeLiveRoomMessages.map((msg) => {
                      const mine = Boolean(user && msg.senderId === user.uid);
                      return (
                        <div
                          key={msg.id}
                          className={`flex min-w-0 max-w-full flex-col ${mine ? 'items-end' : 'items-start'}`}
                        >
                          <p className="mb-0.5 max-w-full truncate px-1 text-[10px] text-[#A1A1AA]">
                            {mine ? 'You' : `${msg.senderName} (@${msg.senderUsername})`}
                          </p>
                          <div
                            className={`min-w-0 max-w-[88%] space-y-1.5 overflow-hidden rounded-2xl px-3.5 py-2 text-xs sm:max-w-[82%] sm:text-sm ${
                              mine
                                ? 'border border-[#E34855]/35 bg-[#761B2B]/35 text-[#F4F1F2]'
                                : 'border border-white/[0.08] bg-[#19191F] text-[#F4F1F2]'
                            }`}
                          >
                            {msg.text && (
                              <p className="leading-relaxed break-words [overflow-wrap:anywhere]">{msg.text}</p>
                            )}
                            {msg.sharedTrack && (
                              <button
                                type="button"
                                onClick={() => playTrack(sharedTrackToTrack(msg.sharedTrack!))}
                                className="flex w-full items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#09090C]/70 p-2 text-left hover:bg-[#09090C]"
                              >
                                <Music2 className="h-4 w-4 shrink-0 text-[#E34855]" />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-xs font-semibold text-[#F4F1F2]">
                                    {msg.sharedTrack.title}
                                  </p>
                                  <p className="truncate text-[10px] text-[#A1A1AA]">
                                    {msg.sharedTrack.artist}
                                  </p>
                                </div>
                                <Play className="h-3.5 w-3.5 shrink-0 text-[#E34855]" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={liveScrollEndRef} />
                </div>

                {user ? (
                  <form
                    onSubmit={(e) => handleSendLiveChat(e)}
                    className="flex items-center gap-2 border-t border-white/[0.08] bg-[#09090C] p-3"
                  >
                    {canSharePersonal && currentTrack && (
                      <button
                        type="button"
                        onClick={() => handleSendLiveChat(undefined, currentTrack)}
                        disabled={sendingLiveChat}
                        title={`Share "${currentTrack.title}"`}
                        className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#121217] px-3 text-xs font-medium text-[#F4F1F2] hover:border-[#E34855]/45 whitespace-nowrap"
                      >
                        <Music2 className="h-3.5 w-3.5 text-[#E34855]" />
                        <span className="hidden sm:inline">Share song</span>
                      </button>
                    )}

                    <input
                      type="text"
                      value={liveChatInput}
                      onChange={(e) => setLiveChatInput(e.target.value)}
                      maxLength={1000}
                      placeholder={`Chat inside ${selectedLiveRoom.title}…`}
                      className="h-11 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-[#121217] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={sendingLiveChat || !liveChatInput.trim()}
                      aria-label="Send live room chat message"
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-40"
                    >
                      <Send className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#09090C] px-4 py-3 text-xs">
                    <span className="text-[#A1A1AA]">
                      Listening as guest. Sign in to chat or host your own Live Room.
                    </span>
                    <button
                      type="button"
                      onClick={() => signInWithGoogle().catch(() => undefined)}
                      disabled={authBusy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#E34855] px-3 py-1.5 text-xs font-semibold text-[#09090C]"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      Sign in
                    </button>
                  </div>
                )}
              </section>
            </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
