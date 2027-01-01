import { useCallback, useEffect, useRef, useState } from 'react';
import { trackAnalyticsEvent } from '../lib/analytics';
import {
  detectWakeWord,
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  loadWakeWordConfig,
  playVoiceChime,
  stopSpeaking,
  WAKE_CONFIG_EVENT,
  type SpeechRecognitionLike,
  type WakeWordConfig,
} from '../lib/voiceAssistant';

export type VoiceMode = 'armed' | 'listening' | 'thinking' | 'searching' | 'speaking';

const SILENCE_SUBMIT_MS = 3000;
const EMPTY_LISTENING_TIMEOUT_MS = 9000;
const WATCHDOG_INTERVAL_MS = 2500;
const START_STALL_MS = 3800;
const STALE_ARMED_ACTIVITY_MS = 45_000;
const MAX_SPEAKING_BUSY_MS = 32_000;
const MAX_THINKING_BUSY_MS = 32_000;
const ABORT_COOLDOWN_MS = 380;

interface UseWakeWordVoiceOptions {
  onWakeDetected: () => void;
  onCommandReady: (command: string) => void;
  onWakeCancelled?: () => void;
  isMediaPlaying?: boolean;
}

export function useWakeWordVoice({
  onWakeDetected,
  onCommandReady,
  onWakeCancelled,
  isMediaPlaying = false,
}: UseWakeWordVoiceOptions) {
  const supported = isSpeechRecognitionSupported();
  const [wakeConfig, setWakeConfig] = useState<WakeWordConfig>(() => loadWakeWordConfig());
  const [mode, setMode] = useState<VoiceMode>('armed');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [silenceProgress, setSilenceProgress] = useState(0); // 0 -> 1 as 3s elapses
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const modeRef = useRef<VoiceMode>('armed');
  const modeEnteredAtRef = useRef<number>(Date.now());
  const recStartedRef = useRef(false);
  const sessionCreatedAtRef = useRef<number>(0);
  const lastActivityAtRef = useRef<number>(0);
  const wakeConfigRef = useRef<WakeWordConfig>(wakeConfig);
  const commandTextRef = useRef('');
  const listeningPrefixRef = useRef('');
  const wakeResultStartRef = useRef<number | null>(null);
  const consumedResultUntilRef = useRef(0);
  const restartTimerRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const emptyTimeoutRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const silenceStartedAtRef = useRef<number | null>(null);
  const activeSilenceMsRef = useRef(SILENCE_SUBMIT_MS);
  const activeEmptyTimeoutMsRef = useRef(EMPTY_LISTENING_TIMEOUT_MS);
  const onEmptyTimeoutRef = useRef<(() => void) | null>(null);
  const permissionDeniedRef = useRef(false);
  const armedWaitersRef = useRef<Array<() => void>>([]);
  const isUnmountedRef = useRef(false);
  const isMediaPlayingRef = useRef(isMediaPlaying);
  isMediaPlayingRef.current = isMediaPlaying;

  const isBusyMode = (m: VoiceMode) => m === 'thinking' || m === 'searching' || m === 'speaking';

  const flushArmedWaiters = useCallback(() => {
    if (armedWaitersRef.current.length === 0) return;
    const waiters = armedWaitersRef.current;
    armedWaitersRef.current = [];
    waiters.forEach((fn) => fn());
  }, []);

  const onWakeRef = useRef(onWakeDetected);
  const onCommandRef = useRef(onCommandReady);
  const onWakeCancelledRef = useRef(onWakeCancelled);
  onWakeRef.current = onWakeDetected;
  onCommandRef.current = onCommandReady;
  onWakeCancelledRef.current = onWakeCancelled;
  wakeConfigRef.current = wakeConfig;

  const setSyncedMode = useCallback((next: VoiceMode) => {
    modeRef.current = next;
    modeEnteredAtRef.current = Date.now();
    if (next === 'armed') {
      lastActivityAtRef.current = Date.now();
    }
    setMode(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (emptyTimeoutRef.current !== null) {
      window.clearTimeout(emptyTimeoutRef.current);
      emptyTimeoutRef.current = null;
    }
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    silenceStartedAtRef.current = null;
    setSilenceProgress(0);
  }, []);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const stopRecognitionInstance = useCallback((): boolean => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    recStartedRef.current = false;
    consumedResultUntilRef.current = 0;
    if (!rec) return false;
    try {
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onaudioend = null;
      rec.onspeechstart = null;
      rec.onspeechend = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.abort();
    } catch {
      // Ignore
    }
    return true;
  }, []);

  const resetListeningState = useCallback(() => {
    clearTimers();
    commandTextRef.current = '';
    listeningPrefixRef.current = '';
    wakeResultStartRef.current = null;
    activeSilenceMsRef.current = SILENCE_SUBMIT_MS;
    activeEmptyTimeoutMsRef.current = EMPTY_LISTENING_TIMEOUT_MS;
    onEmptyTimeoutRef.current = null;
    setLiveTranscript('');
  }, [clearTimers]);

  const startRecognitionLoopRef = useRef<(initialMode: 'armed' | 'listening') => void>(() => undefined);

  const scheduleRestart = useCallback(
    (delayMs = 240) => {
      if (isUnmountedRef.current || permissionDeniedRef.current) return;
      if (isBusyMode(modeRef.current)) return;
      clearRestartTimer();
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        if (isUnmountedRef.current || permissionDeniedRef.current) return;
        if (isBusyMode(modeRef.current)) return;
        const targetMode: 'armed' | 'listening' =
          modeRef.current === 'listening' ? 'listening' : 'armed';
        startRecognitionLoopRef.current(targetMode);
      }, delayMs);
    },
    [clearRestartTimer]
  );

  const returnToArmed = useCallback(() => {
    resetListeningState();
    setSyncedMode('armed');
    if (!permissionDeniedRef.current && !isUnmountedRef.current) {
      startRecognitionLoopRef.current('armed');
    }
  }, [resetListeningState, setSyncedMode]);

  const submitCommand = useCallback(
    (raw?: string) => {
      const text = (raw ?? commandTextRef.current).trim();
      resetListeningState();

      if (!text) {
        playVoiceChime('cancel');
        onWakeCancelledRef.current?.();
        returnToArmed();
        return;
      }

      playVoiceChime('send');
      clearRestartTimer();
      stopRecognitionInstance();
      setSyncedMode('thinking');
      onCommandRef.current(text);
    },
    [clearRestartTimer, resetListeningState, returnToArmed, setSyncedMode, stopRecognitionInstance]
  );

  const scheduleSilenceSubmit = useCallback(
    (hasText: boolean) => {
      clearTimers();
      if (hasText) {
        const submitMs = activeSilenceMsRef.current;
        silenceStartedAtRef.current = Date.now();
        countdownIntervalRef.current = window.setInterval(() => {
          if (!silenceStartedAtRef.current) return;
          const elapsed = Date.now() - silenceStartedAtRef.current;
          setSilenceProgress(Math.max(0, Math.min(1, elapsed / submitMs)));
        }, 75);
        silenceTimerRef.current = window.setTimeout(() => {
          submitCommand();
        }, submitMs);
      } else {
        const emptyMs = activeEmptyTimeoutMsRef.current;
        const hasCustomTimeout = Boolean(onEmptyTimeoutRef.current);
        if (hasCustomTimeout) {
          silenceStartedAtRef.current = Date.now();
          countdownIntervalRef.current = window.setInterval(() => {
            if (!silenceStartedAtRef.current) return;
            const elapsed = Date.now() - silenceStartedAtRef.current;
            setSilenceProgress(Math.max(0, Math.min(1, elapsed / emptyMs)));
          }, 75);
        }
        emptyTimeoutRef.current = window.setTimeout(() => {
          if (modeRef.current === 'listening' && !commandTextRef.current.trim()) {
            const timeoutCb = onEmptyTimeoutRef.current;
            onEmptyTimeoutRef.current = null;
            if (timeoutCb) {
              clearTimers();
              clearRestartTimer();
              stopRecognitionInstance();
              setLiveTranscript('');
              timeoutCb();
            } else {
              playVoiceChime('cancel');
              onWakeCancelledRef.current?.();
              returnToArmed();
            }
          }
        }, emptyMs);
      }
    },
    [clearRestartTimer, clearTimers, returnToArmed, stopRecognitionInstance, submitCommand]
  );

  const startRecognitionLoop = useCallback(
    (initialMode: 'armed' | 'listening') => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        setVoiceError('Voice recognition is not supported in this browser. Try Chrome or Edge.');
        flushArmedWaiters();
        return;
      }
      if (isUnmountedRef.current || permissionDeniedRef.current) {
        flushArmedWaiters();
        return;
      }
      if (isBusyMode(modeRef.current)) {
        flushArmedWaiters();
        return;
      }

      clearRestartTimer();
      const hadActive = stopRecognitionInstance();
      if (hadActive) {
        // Brief cooldown so Chrome/Android releases the native audio capture handle before re-opening
        scheduleRestart(ABORT_COOLDOWN_MS);
        return;
      }

      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = wakeConfigRef.current.lang;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;
      recStartedRef.current = false;
      consumedResultUntilRef.current = 0;
      const now = Date.now();
      sessionCreatedAtRef.current = now;
      lastActivityAtRef.current = now;

      rec.onstart = () => {
        if (recognitionRef.current !== rec) return;
        recStartedRef.current = true;
        lastActivityAtRef.current = Date.now();
        setVoiceError(null);
        permissionDeniedRef.current = false;
        if (initialMode === 'armed' && modeRef.current === 'armed') {
          flushArmedWaiters();
        }
      };

      rec.onaudiostart = () => {
        if (recognitionRef.current !== rec) return;
        recStartedRef.current = true;
        lastActivityAtRef.current = Date.now();
      };

      rec.onspeechstart = () => {
        if (recognitionRef.current !== rec) return;
        lastActivityAtRef.current = Date.now();
      };

      rec.onresult = (event) => {
        if (recognitionRef.current !== rec) return;
        lastActivityAtRef.current = Date.now();
        const currentMode = modeRef.current;

        if (currentMode === 'armed') {
          // Include 1 preceding segment (if not yet consumed) so phrases split across STT boundaries still match
          const scanStart = Math.max(consumedResultUntilRef.current, Math.max(0, event.resultIndex - 1));
          let combined = '';
          for (let i = scanStart; i < event.results.length; i += 1) {
            combined += ` ${event.results[i][0]?.transcript ?? ''}`;
          }
          const wake = detectWakeWord(combined, wakeConfigRef.current.words);
          if (!wake.matched) return;

          consumedResultUntilRef.current = event.results.length;
          stopSpeaking();
          playVoiceChime('wake');
          onWakeRef.current();

          listeningPrefixRef.current = '';
          wakeResultStartRef.current = scanStart;
          commandTextRef.current = wake.commandAfter;
          setLiveTranscript(wake.commandAfter);
          setSyncedMode('listening');
          scheduleSilenceSubmit(Boolean(wake.commandAfter));
          return;
        }

        if (currentMode === 'listening') {
          let spoken = '';
          const startIdx = wakeResultStartRef.current;

          if (startIdx !== null) {
            let fullFromWake = '';
            for (let i = startIdx; i < event.results.length; i += 1) {
              fullFromWake += ` ${event.results[i][0]?.transcript ?? ''}`;
            }
            const parsed = detectWakeWord(fullFromWake, wakeConfigRef.current.words);
            if (parsed.matched) {
              spoken = parsed.commandAfter;
            } else {
              for (let i = Math.max(0, startIdx); i < event.results.length; i += 1) {
                spoken += ` ${event.results[i][0]?.transcript ?? ''}`;
              }
              spoken = spoken.trim();
            }
          } else {
            for (let i = 0; i < event.results.length; i += 1) {
              spoken += ` ${event.results[i][0]?.transcript ?? ''}`;
            }
            spoken = spoken.trim();
          }

          const prefix = listeningPrefixRef.current;
          const merged = prefix ? (spoken ? `${prefix} ${spoken}` : prefix) : spoken;
          if (merged !== commandTextRef.current) {
            commandTextRef.current = merged;
            setLiveTranscript(merged);
          }
          scheduleSilenceSubmit(Boolean(merged.trim()));
        }
      };

      rec.onerror = (event) => {
        if (recognitionRef.current !== rec) return;
        const code = event.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          trackAnalyticsEvent({ type: 'device_error', kind: 'mic' });
          permissionDeniedRef.current = true;
          stopRecognitionInstance();
          setVoiceError('Microphone access is blocked. Allow microphone permission in your browser so Justice can listen automatically.');
          flushArmedWaiters();
          return;
        }
        if (code === 'no-speech') {
          // Some browsers emit no-speech without firing onend afterward; keep recovery alive if still idle
          if (!isBusyMode(modeRef.current) && !isUnmountedRef.current && !permissionDeniedRef.current) {
            clearRestartTimer();
            restartTimerRef.current = window.setTimeout(() => {
              restartTimerRef.current = null;
              if (
                recognitionRef.current === rec &&
                !isBusyMode(modeRef.current) &&
                !isUnmountedRef.current &&
                !permissionDeniedRef.current
              ) {
                startRecognitionLoopRef.current(modeRef.current === 'listening' ? 'listening' : 'armed');
              }
            }, 900);
          }
          return;
        }
        if (code === 'audio-capture') {
          trackAnalyticsEvent({ type: 'device_error', kind: 'mic' });
          setVoiceError('No active microphone detected. Retrying automatically…');
          stopRecognitionInstance();
          scheduleRestart(1500);
          return;
        }
        if (code === 'network') {
          trackAnalyticsEvent({ type: 'device_error', kind: 'mic' });
          stopRecognitionInstance();
          scheduleRestart(1200);
          return;
        }
        if (code === 'aborted') {
          stopRecognitionInstance();
          scheduleRestart(ABORT_COOLDOWN_MS);
        }
      };

      rec.onend = () => {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
          recStartedRef.current = false;
        }
        if (isUnmountedRef.current || permissionDeniedRef.current) return;
        if (isBusyMode(modeRef.current)) return;

        if (modeRef.current === 'listening') {
          if (commandTextRef.current.trim()) {
            // Preserve partial transcript and restart STT cleanly so mid-sentence drops don't cut off capture
            listeningPrefixRef.current = commandTextRef.current.trim();
            wakeResultStartRef.current = null;
            if (silenceTimerRef.current === null) {
              scheduleSilenceSubmit(true);
            }
            scheduleRestart(220);
            return;
          }
          wakeResultStartRef.current = null;
          scheduleSilenceSubmit(false);
          scheduleRestart(220);
          return;
        }

        // Armed mode — keep listening continuously without ever dropping off
        scheduleRestart(220);
      };

      try {
        rec.start();
      } catch {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
        scheduleRestart(450);
      }
    },
    [
      clearRestartTimer,
      flushArmedWaiters,
      scheduleRestart,
      scheduleSilenceSubmit,
      setSyncedMode,
      stopRecognitionInstance,
    ]
  );

  startRecognitionLoopRef.current = startRecognitionLoop;

  // Always-on automatic startup + screen wake / visibility / focus / online / gesture recovery + self-healing watchdog
  useEffect(() => {
    isUnmountedRef.current = false;
    if (!supported) {
      setVoiceError('Voice recognition is not supported in this browser. Try Chrome or Edge.');
      return;
    }

    const ensureAlwaysListening = (forceRefresh = false) => {
      if (isUnmountedRef.current || isBusyMode(modeRef.current)) return;
      if (forceRefresh) {
        permissionDeniedRef.current = false;
      }
      if (permissionDeniedRef.current) return;

      const now = Date.now();
      const sessionAge = now - sessionCreatedAtRef.current;
      // On screen-wake / focus / resume, refresh idle armed recognizers only when media is NOT actively playing
      if (
        forceRefresh &&
        recognitionRef.current &&
        recStartedRef.current &&
        modeRef.current === 'armed' &&
        !isMediaPlayingRef.current &&
        sessionAge > 8000
      ) {
        startRecognitionLoopRef.current('armed');
        return;
      }

      if (!recognitionRef.current) {
        const target: 'armed' | 'listening' =
          modeRef.current === 'listening' ? 'listening' : 'armed';
        startRecognitionLoopRef.current(target);
      }
    };

    // Start immediately when user enters the website
    ensureAlwaysListening(true);

    const handleVisibility = () => {
      if (!document.hidden) {
        ensureAlwaysListening(true);
      }
    };
    const handleWakeEvent = () => {
      ensureAlwaysListening(true);
    };
    const handleGesture = () => {
      if (permissionDeniedRef.current) return;
      if (!recognitionRef.current && !isBusyMode(modeRef.current)) {
        ensureAlwaysListening(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleWakeEvent);
    window.addEventListener('pageshow', handleWakeEvent);
    window.addEventListener('online', handleWakeEvent);
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('touchstart', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });

    let micPermStatus: PermissionStatus | null = null;
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (isUnmountedRef.current) return;
          micPermStatus = status;
          if (status.state === 'granted' && !recognitionRef.current) {
            ensureAlwaysListening(true);
          }
          status.onchange = () => {
            if (status.state === 'granted') {
              setVoiceError(null);
              ensureAlwaysListening(true);
            } else if (status.state === 'denied') {
              permissionDeniedRef.current = true;
              stopRecognitionInstance();
              setVoiceError('Microphone access is blocked. Allow microphone permission in your browser so Justice can listen automatically.');
            }
          };
        })
        .catch(() => undefined);
    }

    // Periodic self-healing watchdog:
    // 1. Unsticks hung thinking/searching/speaking states so the mic never stays permanently paused
    // 2. Restarts stalled SpeechRecognition instances that failed to start
    // 3. Proactively refreshes idle armed sessions before browser continuous-STT streams silently freeze
    const watchdogId = window.setInterval(() => {
      if (isUnmountedRef.current || document.hidden) return;
      const now = Date.now();

      if (isBusyMode(modeRef.current)) {
        const busyLimit =
          modeRef.current === 'speaking' ? MAX_SPEAKING_BUSY_MS : MAX_THINKING_BUSY_MS;
        if (now - modeEnteredAtRef.current > busyLimit) {
          stopSpeaking();
          resetListeningState();
          setSyncedMode('armed');
          if (!permissionDeniedRef.current) {
            startRecognitionLoopRef.current('armed');
          }
        }
        return;
      }

      if (permissionDeniedRef.current) return;

      if (!recognitionRef.current) {
        if (restartTimerRef.current === null) {
          const target: 'armed' | 'listening' =
            modeRef.current === 'listening' ? 'listening' : 'armed';
          startRecognitionLoopRef.current(target);
        }
        return;
      }

      // Case A: rec.start() hung without firing onstart / onerror / onend
      if (!recStartedRef.current && now - sessionCreatedAtRef.current > START_STALL_MS) {
        const target: 'armed' | 'listening' =
          modeRef.current === 'listening' ? 'listening' : 'armed';
        startRecognitionLoopRef.current(target);
        return;
      }

      // Case B: armed continuous-STT session went silently stale while media is NOT playing
      if (
        modeRef.current === 'armed' &&
        recStartedRef.current &&
        !isMediaPlayingRef.current &&
        now - lastActivityAtRef.current > STALE_ARMED_ACTIVITY_MS
      ) {
        startRecognitionLoopRef.current('armed');
      }
    }, WATCHDOG_INTERVAL_MS);

    return () => {
      isUnmountedRef.current = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleWakeEvent);
      window.removeEventListener('pageshow', handleWakeEvent);
      window.removeEventListener('online', handleWakeEvent);
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('touchstart', handleGesture);
      window.removeEventListener('keydown', handleGesture);
      if (micPermStatus) micPermStatus.onchange = null;
      window.clearInterval(watchdogId);
      clearTimers();
      clearRestartTimer();
      stopRecognitionInstance();
      stopSpeaking();
    };
  }, [supported, clearRestartTimer, clearTimers, resetListeningState, setSyncedMode, stopRecognitionInstance]);

  // Listen live for custom wake-word or recognition-language updates from Profile settings
  useEffect(() => {
    const handleConfigChange = (event: Event) => {
      const detail = (event as CustomEvent<WakeWordConfig>).detail;
      const next = detail ?? loadWakeWordConfig();
      const prevLang = wakeConfigRef.current.lang;
      wakeConfigRef.current = next;
      setWakeConfig(next);
      if (prevLang !== next.lang && modeRef.current === 'armed' && !permissionDeniedRef.current) {
        startRecognitionLoopRef.current('armed');
      }
    };
    window.addEventListener(WAKE_CONFIG_EVENT, handleConfigChange);
    return () => window.removeEventListener(WAKE_CONFIG_EVENT, handleConfigChange);
  }, []);

  const startFollowUpListening = useCallback(
    (options?: { emptyTimeoutMs?: number; silenceMs?: number; onTimeout?: () => void }) => {
      if (!supported || permissionDeniedRef.current) {
        if (options?.onTimeout) {
          clearTimers();
          const emptyMs = options.emptyTimeoutMs ?? 5000;
          silenceStartedAtRef.current = Date.now();
          countdownIntervalRef.current = window.setInterval(() => {
            if (!silenceStartedAtRef.current) return;
            const elapsed = Date.now() - silenceStartedAtRef.current;
            setSilenceProgress(Math.max(0, Math.min(1, elapsed / emptyMs)));
          }, 75);
          emptyTimeoutRef.current = window.setTimeout(() => {
            clearTimers();
            options.onTimeout?.();
          }, emptyMs);
        }
        return;
      }

      setVoiceError(null);
      stopSpeaking();
      playVoiceChime('wake');
      clearTimers();
      clearRestartTimer();
      commandTextRef.current = '';
      listeningPrefixRef.current = '';
      wakeResultStartRef.current = null;
      activeSilenceMsRef.current = options?.silenceMs ?? 1600;
      activeEmptyTimeoutMsRef.current = options?.emptyTimeoutMs ?? 5000;
      onEmptyTimeoutRef.current = options?.onTimeout ?? null;
      setLiveTranscript('');
      setSyncedMode('listening');
      startRecognitionLoop('listening');
      scheduleSilenceSubmit(false);
    },
    [supported, clearRestartTimer, clearTimers, scheduleSilenceSubmit, setSyncedMode, startRecognitionLoop]
  );

  const resetToArmed = useCallback(() => {
    stopSpeaking();
    returnToArmed();
  }, [returnToArmed]);

  const notifyProcessingDone = useCallback(() => {
    if (isBusyMode(modeRef.current) || modeRef.current === 'listening') {
      returnToArmed();
    }
  }, [returnToArmed]);

  const setSpeakingState = useCallback(
    (speaking: boolean) => {
      if (speaking) {
        clearRestartTimer();
        stopRecognitionInstance();
        setSyncedMode('speaking');
      } else {
        notifyProcessingDone();
      }
    },
    [clearRestartTimer, notifyProcessingDone, setSyncedMode, stopRecognitionInstance]
  );

  const ensureArmedForPlayback = useCallback(async (): Promise<void> => {
    if (!supported || permissionDeniedRef.current || isUnmountedRef.current) {
      return;
    }
    if (modeRef.current === 'armed' && recognitionRef.current && recStartedRef.current) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(safetyTimer);
        window.setTimeout(resolve, 120);
      };
      const safetyTimer = window.setTimeout(done, 2200);
      armedWaitersRef.current.push(done);
      // Do not abort a recognizer that is already mid-startup in armed mode — wait for its onstart.
      if (modeRef.current === 'armed' && recognitionRef.current && !recStartedRef.current) {
        return;
      }
      setSyncedMode('armed');
      startRecognitionLoop('armed');
    });
  }, [setSyncedMode, startRecognitionLoop, supported]);

  const refreshBetweenTracks = useCallback(() => {
    try {
      if (
        !supported ||
        isUnmountedRef.current ||
        document.hidden ||
        permissionDeniedRef.current ||
        modeRef.current !== 'armed' ||
        recognitionRef.current !== null
      ) {
        return;
      }
      startRecognitionLoopRef.current('armed');
    } catch {
      // Never let mic refresh issues interrupt playback
    }
  }, [supported]);

  return {
    supported,
    wakeWords: wakeConfig.words,
    wakeLang: wakeConfig.lang,
    mode,
    liveTranscript,
    silenceProgress,
    voiceError,
    clearVoiceError: () => setVoiceError(null),
    startFollowUpListening,
    resetToArmed,
    setThinking: () => {
      clearRestartTimer();
      stopRecognitionInstance();
      setSyncedMode('thinking');
    },
    setSearching: () => {
      clearRestartTimer();
      stopRecognitionInstance();
      setSyncedMode('searching');
    },
    setSpeakingState,
    notifyProcessingDone,
    ensureArmedForPlayback,
    refreshBetweenTracks,
  };
}
