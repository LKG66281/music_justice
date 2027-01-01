import {
  AlertCircle,
  BookmarkPlus,
  CheckCircle2,
  Compass,
  Info,
  LogIn,
  Maximize2,
  Mic,
  Minimize2,
  Search,
  Send,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useChat } from '../context/ChatContext';
import { usePlayer } from '../context/PlayerContext';
import { useRooms } from '../context/RoomsContext';
import { useWakeWordVoice } from '../hooks/useWakeWordVoice';
import { sendAssistantMessage, type AssistantResponse } from '../lib/api';
import {
  buildAssistantAppContext,
  executeAssistantActions,
  matchPlaylistChoiceFromReply,
  playSavedPlaylist,
  type AssistantExecutorDeps,
  type AssistantPlaylistRef,
} from '../lib/assistantActions';
import { trackAnalyticsEvent } from '../lib/analytics';
import {
  formatTasteSummaryForAI,
  getTopTasteCategories,
  serializeMoodWeightsForAI,
} from '../lib/tasteProfile';
import {
  isSpeechSynthesisSupported,
  speakReply,
  speakSequence,
  stopSpeaking,
} from '../lib/voiceAssistant';
import { getMoodPoolSize, getMoodPrompts, inferRobotMood, MOOD_LABELS } from '../lib/moodPrompts';
import { dispatchRobotCommand } from '../lib/robotEvents';
import type { AssistantAction, AssistantActionResult } from '../types/assistant';
import { RobotMascot } from './RobotMascot';

const PLAYBACK_OR_QUEUE_ACTION_TYPES = new Set<AssistantAction['type']>([
  'search_and_play',
  'add_to_queue',
  'clear_queue',
  'control_playback',
  'play_playlist',
  'play_catalog_playlist',
  'import_youtube_playlist',
  'join_group_room',
  'join_live_room',
  'add_to_room_queue',
  'control_room_playback',
]);

function isPlaybackOrQueueCommand(
  actions: AssistantAction[] | undefined,
  actionResults: AssistantActionResult[]
): boolean {
  if (actionResults.some((r) => PLAYBACK_OR_QUEUE_ACTION_TYPES.has(r.type))) return true;
  if (actions?.some((a) => PLAYBACK_OR_QUEUE_ACTION_TYPES.has(a.type))) return true;
  if (actions?.some((a) => a.type === 'create_live_room' && Boolean(a.query?.trim()))) return true;
  if (actionResults.some((r) => r.type === 'create_live_room' && /playing "/i.test(r.summary))) return true;
  return false;
}

function isExplicitPauseOrStopCommand(
  actions: AssistantAction[] | undefined,
  actionResults: AssistantActionResult[]
): boolean {
  if (
    actions?.some(
      (a) =>
        (a.type === 'control_playback' && a.command === 'pause') ||
        (a.type === 'control_room_playback' && (a.command === 'pause' || a.command === 'leave'))
    )
  ) {
    return true;
  }
  if (actionResults.some((r) => r.type === 'control_playback' && /^paused playback/i.test(r.summary))) {
    return true;
  }
  if (actionResults.some((r) => r.type === 'control_room_playback' && /^left listening room/i.test(r.summary))) {
    return true;
  }
  return false;
}

function didStartFreshPlayback(actionResults: AssistantActionResult[]): boolean {
  return actionResults.some(
    (r) =>
      r.status === 'success' &&
      (['search_and_play', 'play_playlist', 'play_catalog_playlist', 'import_youtube_playlist', 'join_group_room', 'join_live_room'].includes(r.type) ||
        (r.type === 'create_live_room' && /playing "/i.test(r.summary)))
  );
}

interface FloatingChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  fromVoice?: boolean;
  structured?: AssistantResponse;
  actionResults?: AssistantActionResult[];
  savedPlaylistId?: string;
}

export function FloatingAIChat({
  isOpen,
  onToggle,
  onClose,
}: {
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const { user, signInWithGoogle, authBusy } = useAuth();
  const { groups, activeGroupId, setActiveGroupId, createGroup, addMemberByUsername, sendMessage } = useChat();
  const rooms = useRooms();
  const player = usePlayer();

  const [expanded, setExpanded] = useState(false);
  const [danceNonce, setDanceNonce] = useState(0);
  const [promptOffset, setPromptOffset] = useState(0);
  const [sensorsNote, setSensorsNote] = useState<string | null>(null);
  const [messages, setMessages] = useState<FloatingChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [runningActions, setRunningActions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPlaylistChoice, setPendingPlaylistChoice] = useState<{
    candidates: AssistantPlaylistRef[];
    promptText: string;
  } | null>(null);
  const [pendingMergeDelete, setPendingMergeDelete] = useState<{
    sources: AssistantPlaylistRef[];
    mergedTitle: string;
    promptText: string;
  } | null>(null);
  const [robotStatus, setRobotStatus] = useState<string | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const pendingChoiceRef = useRef<{
    candidates: AssistantPlaylistRef[];
    promptText: string;
  } | null>(null);
  const pendingMergeDeleteRef = useRef<{
    sources: AssistantPlaylistRef[];
    mergedTitle: string;
    promptText: string;
  } | null>(null);
  const choiceSafetyTimerRef = useRef<number | null>(null);
  const mergeDeleteSafetyTimerRef = useRef<number | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const sensorsNoteTimerRef = useRef<number | null>(null);

  const showSensorsNote = useCallback((note: string, durationMs: number) => {
    if (sensorsNoteTimerRef.current !== null) {
      window.clearTimeout(sensorsNoteTimerRef.current);
      sensorsNoteTimerRef.current = null;
    }
    setSensorsNote(note);
    sensorsNoteTimerRef.current = window.setTimeout(() => {
      sensorsNoteTimerRef.current = null;
      setSensorsNote(null);
    }, durationMs);
  }, []);

  const flashRobotStatus = useCallback((text: string, durationMs = 4500) => {
    const clean = text.trim();
    if (!clean) return;
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setRobotStatus(clean.length > 140 ? `${clean.slice(0, 137)}…` : clean);
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null;
      setRobotStatus(null);
    }, durationMs);
  }, []);

  useEffect(
    () => () => {
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
      if (sensorsNoteTimerRef.current !== null) {
        window.clearTimeout(sensorsNoteTimerRef.current);
        sensorsNoteTimerRef.current = null;
      }
    },
    []
  );

  const topTaste = useMemo(
    () => getTopTasteCategories(player.tasteProfile, 3),
    [player.tasteProfile]
  );

  const robotMood = useMemo(
    () =>
      inferRobotMood({
        currentTrack: player.currentTrack,
        topCategories: topTaste.map((t) => t.label),
        isPlaying: player.isPlaying,
      }),
    [player.currentTrack, player.isPlaying, topTaste]
  );

  const moodPrompts = useMemo(
    () => getMoodPrompts(robotMood, 4, promptOffset),
    [robotMood, promptOffset]
  );

  const executorDeps = useMemo<AssistantExecutorDeps>(
    () => ({
      currentTrack: player.currentTrack,
      queue: player.queue,
      likedIds: player.likedIds,
      recentEvents: player.recentEvents,
      tasteProfile: player.tasteProfile,
      tasteWeights: serializeMoodWeightsForAI(player.tasteProfile),
      trackCache: player.trackCache,
      isPlaying: player.isPlaying,
      volume: player.volume,
      activeScreen: player.activeScreen,
      setActiveScreen: player.setActiveScreen,
      setSearchSeedQuery: player.setSearchSeedQuery,
      setFocusedPlaylistId: player.setFocusedPlaylistId,
      setActiveCatalogPlaylistSource: player.setActiveCatalogPlaylistSource,
      playTrack: player.playTrack,
      addToQueue: player.addToQueue,
      clearQueue: player.clearQueue,
      togglePlayPause: player.togglePlayPause,
      nextTrack: player.nextTrack,
      prevTrack: player.prevTrack,
      toggleShuffle: player.toggleShuffle,
      toggleMute: player.toggleMute,
      setVolume: player.setVolume,
      toggleLike: player.toggleLike,
      createPlaylist: player.createPlaylist,
      renamePlaylist: player.renamePlaylist,
      deletePlaylist: player.deletePlaylist,
      playlists: player.playlists,
      localFiles: player.localFiles,
      addTrackToPlaylist: player.addTrackToPlaylist,
      removeTrackFromPlaylist: player.removeTrackFromPlaylist,
      reorderPlaylistTracks: player.reorderPlaylistTracks,
      mergePlaylists: player.mergePlaylists,
      rememberTrack: player.rememberTrack,
      onRequestPlaylistChoice: (candidates, promptText) => {
        requestChoiceRef.current(candidates, promptText);
      },
      onRequestDeleteMergedSources: (sources, mergedTitle, promptText) => {
        requestMergeDeleteRef.current(sources, mergedTitle, promptText);
      },
      onProgress: (statusText) => {
        flashRobotStatus(statusText, 5000);
      },
      onDanceRobot: () => {
        setDanceNonce((n) => n + 1);
      },
      onBeforeStartPlayback: () => ensureArmedForPlaybackRef.current(),
      groups,
      activeGroupId,
      setActiveGroupId,
      createGroup,
      addMemberByUsername,
      sendGroupMessage: sendMessage,
      activeGroupRooms: rooms.activeGroupRooms,
      liveRooms: rooms.liveRooms,
      activeRoomSession: rooms.activeRoomSession,
      activeGroupRoomDoc: rooms.activeGroupRoomDoc,
      activeLiveRoomDoc: rooms.activeLiveRoomDoc,
      joinGroupRoom: rooms.joinGroupRoom,
      createLiveRoom: rooms.createLiveRoom,
      joinLiveRoom: rooms.joinLiveRoom,
      leaveRoom: rooms.leaveRoom,
      playTrackInRoom: rooms.playTrackInRoom,
      enqueueTrackInRoom: rooms.enqueueTrackInRoom,
      startRoomQueue: rooms.startRoomQueue,
      skipRoomNext: rooms.skipRoomNext,
      clearRoomQueue: rooms.clearRoomQueue,
      sendLiveRoomMessage: rooms.sendLiveRoomMessage,
      requestSocialTab: rooms.requestSocialTab,
      tasteSummary: formatTasteSummaryForAI(player.tasteProfile) || undefined,
      isSignedIn: Boolean(user),
      currentUserId: user?.uid ?? null,
    }),
    [player, groups, activeGroupId, setActiveGroupId, createGroup, addMemberByUsername, sendMessage, rooms, user, flashRobotStatus]
  );

  // Refs for fresh state inside asynchronous voice wake / auto-submit callbacks
  const executorDepsRef = useRef(executorDeps);
  const messagesRef = useRef(messages);
  const userRef = useRef(user);
  const isPlayingRef = useRef(player.isPlaying);
  const resumePlaybackRef = useRef(player.resumePlayback);
  const wasMediaPlayingBeforeCommandRef = useRef<boolean | null>(null);
  const tasteRef = useRef(player.tasteProfile);
  const busyRef = useRef(loading || runningActions);
  const onToggleRef = useRef(onToggle);
  const isOpenRef = useRef(isOpen);

  executorDepsRef.current = executorDeps;
  messagesRef.current = messages;
  userRef.current = user;
  isPlayingRef.current = player.isPlaying;
  resumePlaybackRef.current = player.resumePlayback;
  tasteRef.current = player.tasteProfile;
  busyRef.current = loading || runningActions;
  onToggleRef.current = onToggle;
  isOpenRef.current = isOpen;

  const resetPlaybackSnapshot = useCallback(() => {
    wasMediaPlayingBeforeCommandRef.current = null;
  }, []);

  const notifyVoiceDoneRef = useRef<() => void>(() => undefined);
  const setSpeakingStateRef = useRef<(s: boolean) => void>(() => undefined);
  const setThinkingRef = useRef<() => void>(() => undefined);
  const setSearchingRef = useRef<() => void>(() => undefined);
  const ensureArmedForPlaybackRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const startFollowUpRef = useRef<
    (options?: { emptyTimeoutMs?: number; silenceMs?: number; onTimeout?: () => void }) => void
  >(() => undefined);
  const requestChoiceRef = useRef<(candidates: AssistantPlaylistRef[], promptText: string) => void>(
    () => undefined
  );
  const requestMergeDeleteRef = useRef<
    (sources: AssistantPlaylistRef[], mergedTitle: string, promptText: string) => void
  >(() => undefined);

  const clearChoiceTimers = useCallback(() => {
    if (choiceSafetyTimerRef.current !== null) {
      window.clearTimeout(choiceSafetyTimerRef.current);
      choiceSafetyTimerRef.current = null;
    }
  }, []);

  const clearMergeDeleteTimers = useCallback(() => {
    if (mergeDeleteSafetyTimerRef.current !== null) {
      window.clearTimeout(mergeDeleteSafetyTimerRef.current);
      mergeDeleteSafetyTimerRef.current = null;
    }
  }, []);

  const resolvePlaylistChoice = useCallback(
    async (chosen: AssistantPlaylistRef, reason: 'user' | 'random') => {
      clearChoiceTimers();
      pendingChoiceRef.current = null;
      setPendingPlaylistChoice(null);
      stopSpeaking();

      const wasPlaying =
        wasMediaPlayingBeforeCommandRef.current !== null
          ? wasMediaPlayingBeforeCommandRef.current
          : isPlayingRef.current;
      const outcome = await playSavedPlaylist(chosen, executorDepsRef.current);
      const text =
        reason === 'random'
          ? `Didn't hear a choice — randomly picking "${chosen.title}". ${outcome.message}`
          : outcome.message;
      setMessages((prev) => [
        ...prev,
        {
          id: `pl_${Date.now()}`,
          role: 'assistant',
          text,
          actionResults: [
            {
              id: `act_pl_${Date.now()}`,
              type: 'play_playlist',
              status: outcome.played ? 'success' : 'info',
              summary: outcome.message,
            },
          ],
        },
      ]);
      flashRobotStatus(outcome.message, 4500);

      // Rule 2: Auto-resume if media was playing and got paused without starting the playlist
      if (wasPlaying && !outcome.played && !isPlayingRef.current) {
        await ensureArmedForPlaybackRef.current();
        resumePlaybackRef.current();
      }
      resetPlaybackSnapshot();
      // Rule 1: Playback action — always silent (no TTS)
      notifyVoiceDoneRef.current();
    },
    [clearChoiceTimers, flashRobotStatus, resetPlaybackSnapshot]
  );

  const handleRequestPlaylistChoice = useCallback(
    (candidates: AssistantPlaylistRef[], promptText: string) => {
      clearChoiceTimers();
      const payload = { candidates, promptText };
      pendingChoiceRef.current = payload;
      setPendingPlaylistChoice(payload);
      flashRobotStatus(promptText, 12000);

      const beginFiveSecMic = () => {
        if (!pendingChoiceRef.current) return;
        clearChoiceTimers();
        startFollowUpRef.current({
          emptyTimeoutMs: 5000,
          silenceMs: 1600,
          onTimeout: () => {
            const active = pendingChoiceRef.current;
            if (!active || active.candidates.length === 0) return;
            const randomPick =
              active.candidates[Math.floor(Math.random() * active.candidates.length)];
            resolvePlaylistChoice(randomPick, 'random').catch(() => undefined);
          },
        });
      };

      const wasPlaying =
        wasMediaPlayingBeforeCommandRef.current !== null
          ? wasMediaPlayingBeforeCommandRef.current
          : isPlayingRef.current;
      wasMediaPlayingBeforeCommandRef.current = wasPlaying;

      if (!wasPlaying && isSpeechSynthesisSupported()) {
        setSpeakingStateRef.current(true);
        const parts = [
          ...candidates.map((c, idx) => `Option ${idx + 1}: ${c.title}.`),
          'Which playlist should I play?',
        ];
        const totalSpeakLen = parts.join(' ').length;
        const safetyMs = Math.max(9000, Math.min(30000, totalSpeakLen * 105 + 3500));

        let started = false;
        const startOnce = () => {
          if (started) return;
          started = true;
          beginFiveSecMic();
        };
        choiceSafetyTimerRef.current = window.setTimeout(startOnce, safetyMs);
        speakSequence(
          parts,
          undefined,
          startOnce
        );
      } else {
        beginFiveSecMic();
      }
    },
    [clearChoiceTimers, flashRobotStatus, resolvePlaylistChoice]
  );

  const resolveMergeDelete = useCallback(
    (shouldDelete: boolean) => {
      const active = pendingMergeDeleteRef.current;
      clearMergeDeleteTimers();
      pendingMergeDeleteRef.current = null;
      setPendingMergeDelete(null);
      stopSpeaking();

      if (!active) {
        notifyVoiceDoneRef.current();
        return;
      }

      let confirmText: string;
      let summaryText: string;
      if (shouldDelete) {
        for (const src of active.sources) {
          executorDepsRef.current.deletePlaylist?.(src.id);
        }
        confirmText =
          active.sources.length === 1
            ? `Deleted the old playlist "${active.sources[0].title}". Only "${active.mergedTitle}" remains.`
            : `Deleted the old playlists. Only "${active.mergedTitle}" remains.`;
        summaryText = `Deleted ${active.sources.map((s) => `"${s.title}"`).join(', ')}.`;
      } else {
        confirmText = 'Okay, keeping the original playlists.';
        summaryText = 'Kept the original playlists.';
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `md_${Date.now()}`,
          role: 'assistant',
          text: confirmText,
          actionResults: [
            {
              id: `act_md_${Date.now()}`,
              type: 'delete_playlist',
              status: shouldDelete ? 'success' : 'info',
              summary: summaryText,
            },
          ],
        },
      ]);

      flashRobotStatus(confirmText, 5000);
      const wasPlaying =
        wasMediaPlayingBeforeCommandRef.current !== null
          ? wasMediaPlayingBeforeCommandRef.current
          : isPlayingRef.current;
      if (wasPlaying && !isPlayingRef.current) {
        void ensureArmedForPlaybackRef.current().finally(() => {
          resumePlaybackRef.current();
        });
      }
      resetPlaybackSnapshot();
      if (!wasPlaying && isSpeechSynthesisSupported()) {
        setSpeakingStateRef.current(true);
        speakReply(
          confirmText,
          undefined,
          () => setSpeakingStateRef.current(false)
        );
      } else {
        notifyVoiceDoneRef.current();
      }
    },
    [clearMergeDeleteTimers, flashRobotStatus, resetPlaybackSnapshot]
  );

  const handleRequestMergeDelete = useCallback(
    (sources: AssistantPlaylistRef[], mergedTitle: string, promptText: string) => {
      clearMergeDeleteTimers();
      const payload = { sources, mergedTitle, promptText };
      pendingMergeDeleteRef.current = payload;
      setPendingMergeDelete(payload);
      flashRobotStatus(promptText, 9500);

      const beginFiveSecMic = () => {
        if (!pendingMergeDeleteRef.current) return;
        clearMergeDeleteTimers();
        startFollowUpRef.current({
          emptyTimeoutMs: 5000,
          silenceMs: 1600,
          onTimeout: () => {
            if (!pendingMergeDeleteRef.current) return;
            resolveMergeDelete(false);
          },
        });
      };

      const wasPlaying =
        wasMediaPlayingBeforeCommandRef.current !== null
          ? wasMediaPlayingBeforeCommandRef.current
          : isPlayingRef.current;
      wasMediaPlayingBeforeCommandRef.current = wasPlaying;

      if (!wasPlaying && isSpeechSynthesisSupported()) {
        setSpeakingStateRef.current(true);
        let started = false;
        const startOnce = () => {
          if (started) return;
          started = true;
          beginFiveSecMic();
        };
        mergeDeleteSafetyTimerRef.current = window.setTimeout(startOnce, 7000);
        speakReply(
          promptText,
          undefined,
          startOnce
        );
      } else {
        beginFiveSecMic();
      }
    },
    [clearMergeDeleteTimers, flashRobotStatus, resolveMergeDelete]
  );

  requestChoiceRef.current = handleRequestPlaylistChoice;
  requestMergeDeleteRef.current = handleRequestMergeDelete;

  useEffect(() => {
    return () => {
      clearChoiceTimers();
      clearMergeDeleteTimers();
    };
  }, [clearChoiceTimers, clearMergeDeleteTimers]);

  const handleSend = useCallback(async (promptText?: string, opts?: { fromVoice?: boolean }) => {
    const text = (promptText ?? input).trim();
    const fromVoice = Boolean(opts?.fromVoice);
    if (!text) return;

    // Intercept replies to the active 5-second post-merge delete confirmation prompt!
    const pendingMerge = pendingMergeDeleteRef.current;
    if (pendingMerge) {
      const isNo = /\b(no|nope|nah|keep|don't|dont|leave|nahi|nahin|na|rehne|mat)\b/i.test(text);
      const isYes =
        /\b(yes|yeah|yep|yup|sure|ok|okay|delete|remove|haan|ha|han|hata|hatao|kar\s*do|kardo)\b/i.test(
          text
        );
      if (isNo || isYes) {
        if (!promptText) setInput('');
        setMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text, fromVoice }]);
        resolveMergeDelete(!isNo && isYes);
        return;
      }
      const looksLikeNewCommand =
        /\b(pause|stop|mute|unmute|skip|next|previous|clear|volume|open|search|create|make|send|like|play|add|move|rename|shuffle|merge)\b/i.test(
          text
        );
      if (!looksLikeNewCommand) {
        if (!promptText) setInput('');
        setMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text, fromVoice }]);
        resolveMergeDelete(false);
        return;
      }
      clearMergeDeleteTimers();
      pendingMergeDeleteRef.current = null;
      setPendingMergeDelete(null);
    }

    // Intercept replies to the active 5-second playlist disambiguation prompt!
    const pending = pendingChoiceRef.current;
    if (pending) {
      const matched = matchPlaylistChoiceFromReply(text, pending.candidates);
      if (matched) {
        if (!promptText) setInput('');
        setMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text, fromVoice }]);
        await resolvePlaylistChoice(matched, 'user');
        return;
      }
      // If user issued a completely unrelated command, clear the pending chooser and continue normally
      const looksLikeNewCommand =
        /\b(pause|stop|mute|unmute|skip|next|previous|clear|volume|open|search|create|make|send|like|remove)\b/i.test(
          text
        );
      if (!looksLikeNewCommand) {
        if (!promptText) setInput('');
        setMessages((prev) => [...prev, { id: `u_${Date.now()}`, role: 'user', text, fromVoice }]);
        const randomPick =
          pending.candidates[Math.floor(Math.random() * pending.candidates.length)];
        await resolvePlaylistChoice(randomPick, 'random');
        return;
      }
      clearChoiceTimers();
      pendingChoiceRef.current = null;
      setPendingPlaylistChoice(null);
    }

    if (busyRef.current) return;

    // Direct local dance command ("dance", "bro, dance", "do a dance", "dance together")
    if (/^(?:hey\s+justice[\s,]+)?(?:bro[\s,]+)?(?:please\s+)?(?:do\s+a\s+)?dance(?:\s+together|\s+with\s+(?:the\s+)?girl)?(?:\s+bro|\s+please|\s+for\s+me)?[.!?]*$/i.test(text)) {
      if (!promptText) setInput('');
      const withFriend = /\b(together|girl|friend)\b/i.test(text);
      const reply = withFriend
        ? 'Dual 5-step dance activated with Girl Robot!'
        : 'Disco mode activated — hitting all 5 dance moves!';
      setMessages((prev) => [
        ...prev,
        { id: `u_${Date.now()}`, role: 'user', text, fromVoice },
        {
          id: `a_${Date.now() + 1}`,
          role: 'assistant',
          text: reply,
          actionResults: [
            {
              id: `act_dance_${Date.now()}`,
              type: 'control_robot',
              status: 'success',
              summary: withFriend
                ? 'Girl Robot joined — synced 5-step dance activated!'
                : 'Grooving through a 5-step dance routine!',
            },
          ],
        },
      ]);
      trackAnalyticsEvent({
        type: 'ai_query',
        uid: userRef.current?.uid,
        kind: 'non_playback',
      });
      const wasPlaying =
        fromVoice && wasMediaPlayingBeforeCommandRef.current !== null
          ? wasMediaPlayingBeforeCommandRef.current
          : isPlayingRef.current;
      dispatchRobotCommand({
        action: withFriend ? 'dual_dance' : 'dance',
        withFriend,
      });
      flashRobotStatus(withFriend ? 'Dual 5-step dance!' : '5-step dance!', 3500);
      if (wasPlaying && !isPlayingRef.current) {
        await ensureArmedForPlaybackRef.current();
        resumePlaybackRef.current();
      }
      resetPlaybackSnapshot();
      notifyVoiceDoneRef.current();
      return;
    }

    if (!userRef.current) {
      resetPlaybackSnapshot();
      if (!isOpenRef.current) onToggleRef.current();
      notifyVoiceDoneRef.current();
      return;
    }

    setError(null);
    const userMsg: FloatingChatMsg = { id: `u_${Date.now()}`, role: 'user', text, fromVoice };
    const nextHistory = [...messagesRef.current, userMsg];
    setMessages(nextHistory);
    if (!promptText) setInput('');
    busyRef.current = true;
    setLoading(true);
    setThinkingRef.current();

    // Snapshot playback state before executing the command (preserve wake snapshot for voice commands)
    const wasPlayingBefore =
      fromVoice && wasMediaPlayingBeforeCommandRef.current !== null
        ? wasMediaPlayingBeforeCommandRef.current
        : isPlayingRef.current;
    wasMediaPlayingBeforeCommandRef.current = wasPlayingBefore;

    try {
      const response = await sendAssistantMessage({
        message: text,
        history: nextHistory.slice(-8).map((m) => ({ role: m.role, text: m.text })),
        playerContext: buildAssistantAppContext(executorDepsRef.current),
        tasteSummary: formatTasteSummaryForAI(tasteRef.current) || undefined,
        tasteWeights: serializeMoodWeightsForAI(tasteRef.current),
      });

      const assistantId = `a_${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: 'assistant',
          text: response.reply,
          structured: response,
        },
      ]);
      setLoading(false);

      let askedPlaylistChoice = false;
      let askedMergeDelete = false;
      let actionResults: AssistantActionResult[] = [];
      if (response.actions && response.actions.length > 0) {
        setRunningActions(true);
        setSearchingRef.current();
        const prevChoice = pendingChoiceRef.current;
        const prevMergeAsk = pendingMergeDeleteRef.current;
        actionResults = await executeAssistantActions(
          response.actions,
          executorDepsRef.current,
          text
        );
        askedPlaylistChoice = Boolean(
          pendingChoiceRef.current && pendingChoiceRef.current !== prevChoice
        );
        askedMergeDelete = Boolean(
          pendingMergeDeleteRef.current && pendingMergeDeleteRef.current !== prevMergeAsk
        );
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, actionResults } : m))
        );
        setRunningActions(false);
      }

      const isSongCommand = actionResults.some((r) =>
        [
          'search_and_play',
          'add_to_queue',
          'play_playlist',
          'join_group_room',
          'join_live_room',
          'create_live_room',
          'add_to_room_queue',
        ].includes(r.type)
      );
      trackAnalyticsEvent({
        type: 'ai_query',
        uid: userRef.current?.uid,
        kind: isSongCommand ? 'song_command' : 'non_playback',
      });

      if (askedPlaylistChoice || askedMergeDelete) {
        return;
      }

      const uniqueSummaries = Array.from(
        new Set(actionResults.map((r) => r.summary.trim()).filter(Boolean))
      );
      const narration =
        uniqueSummaries.length > 0 ? uniqueSummaries.join(' ') : response.reply.trim();

      if (narration) {
        flashRobotStatus(narration, 5500);
      }

      const isPlaybackOrQueue = isPlaybackOrQueueCommand(response.actions, actionResults);
      const explicitPauseOrStop = isExplicitPauseOrStopCommand(response.actions, actionResults);
      const startedFreshTrack = didStartFreshPlayback(actionResults);

      // Rule 2: Arm mic FIRST, then auto-resume if media was playing before the command and got paused
      if (wasPlayingBefore && !explicitPauseOrStop && !startedFreshTrack && !isPlayingRef.current) {
        await ensureArmedForPlaybackRef.current();
        resumePlaybackRef.current();
      }

      // Strict 3-rule TTS gate:
      // 1. Playback & queue actions -> Silent
      // 2. Song was playing before command -> Silent (+ auto-resume above)
      // 3. Nothing playing before command AND non-playback task -> Spoken reply allowed
      const allowTts =
        !wasPlayingBefore && !isPlaybackOrQueue && isSpeechSynthesisSupported() && Boolean(narration);
      resetPlaybackSnapshot();
      if (allowTts) {
        setSpeakingStateRef.current(true);
        speakReply(
          narration.slice(0, 260),
          undefined,
          () => setSpeakingStateRef.current(false)
        );
      } else {
        notifyVoiceDoneRef.current();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Music Assistant right now.');
      if (wasPlayingBefore && !isPlayingRef.current) {
        await ensureArmedForPlaybackRef.current();
        resumePlaybackRef.current();
      }
      resetPlaybackSnapshot();
      if (!isOpenRef.current) onToggleRef.current();
      notifyVoiceDoneRef.current();
    } finally {
      busyRef.current = false;
      setLoading(false);
      setRunningActions(false);
    }
  }, [clearChoiceTimers, clearMergeDeleteTimers, flashRobotStatus, input, resetPlaybackSnapshot, resolveMergeDelete, resolvePlaylistChoice]);

  const handleWakeDetected = useCallback(() => {
    // Capture whether media is currently playing BEFORE any command executes.
    // Never pause active playback on wake detection so music/video keeps playing cleanly.
    wasMediaPlayingBeforeCommandRef.current = isPlayingRef.current;
    showSensorsNote('Listening…', 1800);
  }, [showSensorsNote]);

  const handleWakeCancelled = useCallback(() => {
    resetPlaybackSnapshot();
  }, [resetPlaybackSnapshot]);

  const handleVoiceCommandReady = useCallback(
    (command: string) => {
      if (!userRef.current) {
        resetPlaybackSnapshot();
        if (!isOpenRef.current) onToggleRef.current();
        notifyVoiceDoneRef.current();
        return;
      }
      handleSend(command, { fromVoice: true });
    },
    [handleSend, resetPlaybackSnapshot]
  );

  const voice = useWakeWordVoice({
    onWakeDetected: handleWakeDetected,
    onCommandReady: handleVoiceCommandReady,
    onWakeCancelled: handleWakeCancelled,
    isMediaPlaying: player.isPlaying,
  });

  notifyVoiceDoneRef.current = voice.notifyProcessingDone;
  setSpeakingStateRef.current = voice.setSpeakingState;
  setThinkingRef.current = voice.setThinking;
  setSearchingRef.current = voice.setSearching;
  startFollowUpRef.current = voice.startFollowUpListening;
  ensureArmedForPlaybackRef.current = voice.ensureArmedForPlayback;

  // Pre-arm mic recognition BEFORE PlayerContext starts the next auto-advanced track
  // instead of re-opening the mic +650ms after the new track has already begun playing.
  const setBeforeAutoAdvanceHandler = player.setBeforeAutoAdvanceHandler;
  useEffect(() => {
    setBeforeAutoAdvanceHandler(() => ensureArmedForPlaybackRef.current());
    return () => setBeforeAutoAdvanceHandler(null);
  }, [setBeforeAutoAdvanceHandler]);

  useEffect(() => {
    if (isOpen) {
      window.requestAnimationFrame(() => {
        const container = messagesScrollRef.current;
        if (container) {
          container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
        }
      });
    }
  }, [isOpen, messages.length, loading, runningActions, voice.liveTranscript, pendingPlaylistChoice, pendingMergeDelete]);

  const enableTiltSensor = async () => {
    const devOrient = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        const res = await devOrient.requestPermission();
        showSensorsNote(res === 'granted' ? 'Tilt sensor enabled' : 'Motion permission denied', 2600);
      } catch {
        showSensorsNote('Motion sensor unavailable', 2600);
      }
    } else if ('DeviceOrientationEvent' in window) {
      showSensorsNote('Tilt your phone left or right to move the robot', 2600);
    } else {
      showSensorsNote('Tilt sensors not available on this device', 2600);
    }
  };

  const handleSaveDraft = (msg: FloatingChatMsg) => {
    const draft = msg.structured?.playlistDraft;
    if (!draft || msg.savedPlaylistId) return;
    const created = player.createPlaylist(draft.title, draft.description, 'ai_draft');
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, savedPlaylistId: created.id } : m))
    );
  };

  return (
    <>
      <RobotMascot
        isOpen={isOpen}
        isPlaying={player.isPlaying}
        hasBottomPlayer={Boolean(player.currentTrack)}
        robotMode={player.robotMode}
        dynamicMode={player.dynamicMode}
        mood={
          voice.mode === 'thinking' || voice.mode === 'searching'
            ? 'focused'
            : robotMood
        }
        danceNonce={danceNonce}
        voiceMode={voice.mode}
        statusText={robotStatus}
        liveTranscript={voice.liveTranscript}
        silenceProgress={voice.silenceProgress}
        onTap={onToggle}
      />

      {isOpen && (
        <aside
          role="dialog"
          aria-label="Justice music assistant"
          className={`hud-panel hud-reticles fixed left-3 right-3 z-50 flex flex-col overflow-hidden border-[#2C2C36] bg-[#16161C] shadow-[0_24px_80px_rgba(0,0,0,0.85)] transition-all duration-200 sm:left-auto sm:right-4 md:right-6 ${
            expanded
              ? player.currentTrack
                ? 'bottom-[calc(7.75rem+env(safe-area-inset-bottom,0px))] h-[calc(100dvh-10rem)] max-h-[calc(100dvh-9.25rem)] sm:w-[min(700px,calc(100vw-32px))] md:bottom-[92px] md:h-[min(760px,calc(100dvh-152px))] md:max-h-[calc(100dvh-152px)] md:w-[min(1040px,calc(100vw-288px))]'
                : 'bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] h-[calc(100dvh-7rem)] max-h-[calc(100dvh-6.25rem)] sm:w-[min(700px,calc(100vw-32px))] md:bottom-[24px] md:h-[min(780px,calc(100dvh-88px))] md:max-h-[calc(100dvh-88px)] md:w-[min(1040px,calc(100vw-288px))]'
              : player.currentTrack
              ? 'bottom-[calc(7.75rem+env(safe-area-inset-bottom,0px))] h-[min(540px,calc(100dvh-10rem))] max-h-[calc(100dvh-9.25rem)] sm:w-[min(600px,calc(100vw-32px))] md:bottom-[178px] md:h-[min(580px,calc(100dvh-236px))] md:max-h-[calc(100dvh-236px)] md:w-[min(820px,calc(100vw-288px))]'
              : 'bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] h-[min(560px,calc(100dvh-7rem))] max-h-[calc(100dvh-6.25rem)] sm:w-[min(600px,calc(100vw-32px))] md:bottom-[108px] md:h-[min(620px,calc(100dvh-168px))] md:max-h-[calc(100dvh-168px)] md:w-[min(820px,calc(100vw-288px))]'
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b-2 border-[#2C2C36] bg-[#0F0F12] px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
                  voice.mode === 'listening'
                    ? 'bg-[var(--accent-color)] text-[#09090C]'
                    : 'border border-[var(--accent-color)]/30 bg-[var(--accent-soft)]/25 text-[var(--accent-color)]'
                }`}
              >
                {voice.mode === 'listening' ? (
                  <Mic className="h-4 w-4 animate-pulse" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate font-display text-sm font-bold text-[#F4F1F2]">
                  Justice Assistant
                </p>
                <p className="truncate text-[11px] text-[#A1A1AA]">
                  {sensorsNote
                    ? sensorsNote
                    : voice.mode === 'listening'
                    ? 'Listening… pause 3s to send'
                    : voice.mode === 'searching'
                    ? 'Searching…'
                    : voice.mode === 'thinking'
                    ? 'Thinking…'
                    : voice.mode === 'speaking'
                    ? 'Speaking…'
                    : `Always listening · say ${voice.wakeWords.slice(0, 2).map((w) => `"${w}"`).join(' / ')}`}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  player.setActiveScreen('profile');
                  onClose();
                }}
                aria-label="Customize wake words"
                title="Customize wake words (up to 5)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
              {player.dynamicMode && (
                <button
                  type="button"
                  onClick={enableTiltSensor}
                  aria-label="Enable tilt sensor for robot"
                  title="Tilt sensor"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
                >
                  <Compass className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-label={expanded ? 'Shrink panel' : 'Expand panel'}
                title={expanded ? 'Compact view' : 'Expand view'}
                className="hidden h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2] sm:flex"
              >
                {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Music Assistant"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#A1A1AA] transition-colors hover:bg-[#19191F] hover:text-[#F4F1F2]"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>

          {!user ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-7 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#19191F] text-[#E34855]">
                <LogIn className="h-6 w-6" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <h2 className="font-display text-base font-bold text-[#F4F1F2]">
                  Sign in to use Music Assistant
                </h2>
                <p className="max-w-sm text-xs leading-relaxed text-[#A1A1AA]">
                  Guests can keep listening, searching, and exploring freely. Sign in with Google to use automatic voice commands, manage your playlists &amp; library, clear your queue, and send group messages.
                </p>
              </div>
              <button
                type="button"
                onClick={() => signInWithGoogle().catch(() => undefined)}
                disabled={authBusy}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#E34855] px-5 py-2.5 text-sm font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50"
              >
                <LogIn className="h-4 w-4" aria-hidden="true" />
                {authBusy ? 'Signing in…' : 'Log in / Sign up'}
              </button>
            </div>
          ) : (
            <>
              {/* Messages */}
              <div ref={messagesScrollRef} className="flex-1 space-y-3.5 overflow-y-auto p-4">
                {voice.voiceError && (
                  <div
                    role="alert"
                    className="flex items-start justify-between gap-2 rounded-xl border border-[#F18A48]/35 bg-[#F18A48]/10 p-3 text-xs text-[#F4F1F2]"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F18A48]" aria-hidden="true" />
                      <span>{voice.voiceError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={voice.clearVoiceError}
                      aria-label="Dismiss voice alert"
                      className="text-[#A1A1AA] hover:text-[#F4F1F2]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {messages.length === 0 && !error && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-[#FF5533]">
                        <span className="h-1.5 w-1.5 bg-[#FF2A3B]" aria-hidden="true" />
                        Mood: {MOOD_LABELS[robotMood]}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setPromptOffset((prev) => (prev + 4) % getMoodPoolSize(robotMood))
                        }
                        aria-label="Shuffle prompt suggestions"
                        title="Shuffle suggestions"
                        className="hud-btn inline-flex min-h-[28px] items-center gap-1 border border-[#2C2C36] bg-[#0F0F12] px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[#E6E6EE] transition-colors hover:border-[#FF2A3B] hover:text-[#FF2A3B] focus-visible:border-[#FF2A3B] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#FF2A3B]"
                      >
                        <Shuffle className="h-3 w-3" aria-hidden="true" />
                        <span>Shuffle</span>
                      </button>
                    </div>
                    <p className="text-xs leading-relaxed text-[#7E7E90]">
                      Say <strong className="text-[#E6E6EE]">&ldquo;{voice.wakeWords[0] ?? 'hey justice'}&rdquo;</strong> anytime or tap a suggestion below.
                    </p>
                    <div className="grid gap-2">
                      {moodPrompts.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => handleSend(prompt)}
                          className="hud-btn border border-[#2C2C36] bg-[#0F0F12] px-3.5 py-2.5 text-left text-xs text-[#E6E6EE] transition-colors hover:border-[#FF2A3B] hover:bg-[#4A0E16]/30 focus-visible:border-[#FF2A3B] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#FF2A3B]"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`space-y-2.5 rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'ml-10 border border-[#E34855]/35 bg-[#761B2B]/35 text-[#F4F1F2]'
                        : 'mr-4 border border-white/[0.08] bg-[#19191F] text-[#F4F1F2]'
                    }`}
                  >
                    <p className="break-words">{msg.text}</p>

                    {msg.actionResults && msg.actionResults.length > 0 && (
                      <div className="space-y-1.5 border-t border-white/[0.08] pt-2.5">
                        {msg.actionResults.map((res) => (
                        <div
                            key={res.id}
                            className={`flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                              res.status === 'success'
                                ? 'border border-emerald-500/20 bg-emerald-500/10 text-emerald-200'
                                : res.status === 'error'
                                ? 'border border-[#E34855]/30 bg-[#761B2B]/25 text-[#F4F1F2]'
                                : 'bg-[#121217] text-[#A1A1AA]'
                            }`}
                          >
                            {res.status === 'success' ? (
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : res.status === 'error' ? (
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#E34855]" aria-hidden="true" />
                            ) : (
                              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{res.summary}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {msg.structured?.playlistDraft && (
                      <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-[#121217] p-3">
                        <p className="text-xs font-semibold text-[#F4F1F2]">
                          {msg.structured.playlistDraft.title}
                        </p>
                        <p className="text-xs text-[#A1A1AA]">
                          {msg.structured.playlistDraft.description}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleSaveDraft(msg)}
                          disabled={Boolean(msg.savedPlaylistId)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-2.5 py-1.5 text-xs font-medium text-[#F4F1F2] hover:border-[#E34855]/45 hover:bg-[#761B2B]/20 disabled:opacity-50"
                        >
                          <BookmarkPlus className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
                          {msg.savedPlaylistId ? 'Saved' : 'Save Draft'}
                        </button>
                      </div>
                    )}

                    {msg.structured && msg.structured.searchQueries.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {msg.structured.searchQueries.slice(0, 4).map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => {
                              player.setSearchSeedQuery(q);
                              player.setActiveScreen('search');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#121217] px-2.5 py-1 text-xs text-[#A1A1AA] hover:border-[#E34855]/40 hover:text-[#F4F1F2]"
                          >
                            <Search className="h-3 w-3" aria-hidden="true" />
                            {q}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {(loading || runningActions) && (
                  <div className="mr-10 rounded-xl border border-white/[0.08] bg-[#19191F] px-3.5 py-2.5 text-xs text-[#A1A1AA]">
                    {runningActions ? 'Searching…' : 'Thinking…'}
                  </div>
                )}

                {pendingMergeDelete && (
                  <div className="space-y-2.5 rounded-2xl border border-[#F18A48]/40 bg-[#F18A48]/10 p-3.5 text-xs">
                    <p className="font-medium text-[#F4F1F2]">
                      {pendingMergeDelete.promptText}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          voice.resetToArmed();
                          resolveMergeDelete(true);
                        }}
                        className="rounded-xl border border-[#E34855]/50 bg-[#761B2B]/40 px-3 py-1.5 font-medium text-[#F4F1F2] transition-colors hover:bg-[#E34855]/30"
                      >
                        Delete old playlists
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          voice.resetToArmed();
                          resolveMergeDelete(false);
                        }}
                        className="rounded-xl border border-white/[0.08] bg-[#19191F] px-3 py-1.5 font-medium text-[#F4F1F2] transition-colors hover:border-white/25 hover:bg-[#121217]"
                      >
                        Keep originals
                      </button>
                    </div>
                  </div>
                )}

                {pendingPlaylistChoice && (
                  <div className="space-y-2.5 rounded-2xl border border-[#E34855]/40 bg-[#761B2B]/20 p-3.5 text-xs">
                    <p className="font-medium text-[#F4F1F2]">
                      {pendingPlaylistChoice.promptText}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {pendingPlaylistChoice.candidates.map((pl, idx) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => {
                            voice.resetToArmed();
                            resolvePlaylistChoice(pl, 'user').catch(() => undefined);
                          }}
                          className="rounded-xl border border-white/[0.08] bg-[#19191F] px-3 py-1.5 font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855] hover:bg-[#761B2B]/35"
                        >
                          {idx + 1}. {pl.title} ({pl.trackIds.length})
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          voice.resetToArmed();
                          const randomPick =
                            pendingPlaylistChoice.candidates[
                              Math.floor(Math.random() * pendingPlaylistChoice.candidates.length)
                            ];
                          resolvePlaylistChoice(randomPick, 'random').catch(() => undefined);
                        }}
                        className="rounded-xl border border-white/[0.08] bg-[#121217] px-3 py-1.5 font-medium text-[#A1A1AA] transition-colors hover:text-[#F4F1F2]"
                      >
                        Pick randomly
                      </button>
                    </div>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-[#F18A48]/35 bg-[#F18A48]/10 p-3 text-xs leading-relaxed text-[#F4F1F2]"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F18A48]" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}
                <div ref={endRef} />
              </div>

              {/* Passive Voice Listening Indicator inside Drawer */}
              {voice.mode === 'listening' && (
                <div className="border-t border-[#E34855]/35 bg-[#761B2B]/20 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <Mic className="h-4 w-4 shrink-0 animate-pulse text-[#E34855]" aria-hidden="true" />
                    <p className="truncate text-xs font-medium text-[#F4F1F2]">
                      {voice.liveTranscript.trim() || 'Listening… speak now'}
                    </p>
                  </div>
                  {voice.liveTranscript.trim() && (
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.1]">
                      <div
                        className="h-full rounded-full bg-[#E34855] transition-[width] duration-75"
                        style={{ width: `${Math.max(0, (1 - voice.silenceProgress) * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Composer: Text Input (voice listening runs automatically) */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleSend();
                }}
                className="flex items-center gap-2 border-t border-white/[0.08] bg-[#09090C] p-3"
              >
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Type a command or just call Justice…"
                  className="h-11 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-[#121217] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF2A3B]"
                />
                <button
                  type="submit"
                  disabled={loading || runningActions || !input.trim()}
                  aria-label="Send message to Justice"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-40"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </>
          )}
        </aside>
      )}
    </>
  );
}
