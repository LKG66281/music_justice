import { AlertCircle, Camera, LogIn, LogOut, Mic, Plus, RotateCcw, Save, ShieldCheck, Trash2, User, Volume2, X } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { usePlayer } from '../../context/PlayerContext';
import { apiFetch } from '../../lib/apiOrigin';
import { db, isFirebaseConfigured } from '../../lib/firebase';
import { getTopTasteCategories, TASTE_CATEGORIES } from '../../lib/tasteProfile';
import {
  DEFAULT_WAKE_LANG,
  DEFAULT_WAKE_WORDS,
  getAvailableLocalVoices,
  getDefaultPreferredVoice,
  isSpeechSynthesisSupported,
  loadSelectedTtsVoiceUri,
  loadWakeWordConfig,
  MAX_WAKE_WORDS,
  sanitizeWakePhrase,
  saveSelectedTtsVoiceUri,
  saveWakeWordConfig,
  speakReply,
  WAKE_LANGUAGE_OPTIONS,
  type WakeLanguageCode,
  type WakeWordConfig,
} from '../../lib/voiceAssistant';
import type { UserPrivacySettings } from '../../types/social';
import { PWAInstallButton } from '../PWAInstallButton';
import { SafeImage } from '../SafeImage';

const WAKE_SUGGESTIONS = ['bhai', 'hey bhai', 'suno', 'hey justice', 'hello'];

async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (JPG, PNG, or WebP).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = objectUrl;
    });

    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image processing is not supported in this browser.');
    }

    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, ((img.naturalWidth || img.width) - minSide) / 2);
    const sy = Math.max(0, ((img.naturalHeight || img.height) - minSide) / 2);

    ctx.fillStyle = '#09090C';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    let dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    if (dataUrl.length > 30000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.65);
    }
    if (dataUrl.length > 34000) {
      throw new Error('Photo is still too large after compression. Try another image.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function ProfileScreen() {
  const {
    user,
    authReady,
    authBusy,
    authError,
    clearAuthError,
    profile,
    preferences,
    signInWithGoogle,
    signOutUser,
    saveProfile,
    updatePreferences,
    deleteAccount,
  } = useAuth();
  const { recentEvents, tasteProfile, clearListeningEvents, resetTasteProfile } = usePlayer();

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [bio, setBio] = useState('');
  const [artistsText, setArtistsText] = useState('');
  const [interestsText, setInterestsText] = useState('');
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [wakeConfig, setWakeConfig] = useState<WakeWordConfig>(() => loadWakeWordConfig());
  const [newWakePhrase, setNewWakePhrase] = useState('');
  const [wakeHint, setWakeHint] = useState<string | null>(null);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>(() =>
    getAvailableLocalVoices()
  );
  const [selectedVoiceUri, setSelectedVoiceUri] = useState<string>(() =>
    loadSelectedTtsVoiceUri()
  );
  const [photoBusy, setPhotoBusy] = useState(false);
  const [usernameStatus, setUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isSpeechSynthesisSupported()) return;
    const syncVoices = () => {
      const list = getAvailableLocalVoices();
      setAvailableVoices(list);
      const saved = loadSelectedTtsVoiceUri();
      if (saved && list.some((v) => v.voiceURI === saved)) {
        setSelectedVoiceUri(saved);
      } else {
        const def = getDefaultPreferredVoice(list);
        if (def) {
          setSelectedVoiceUri(def.voiceURI);
          saveSelectedTtsVoiceUri(def.voiceURI);
        }
      }
    };
    syncVoices();
    const synth = window.speechSynthesis;
    synth.addEventListener?.('voiceschanged', syncVoices);
    return () => {
      synth.removeEventListener?.('voiceschanged', syncVoices);
    };
  }, []);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setUsername(profile.username);
      setBio(profile.bio);
      setArtistsText(profile.favoriteArtists.join(', '));
      setInterestsText(profile.musicInterests.join(', '));
    }
  }, [profile]);

  useEffect(() => {
    const trimmed = username.trim();
    if (!user || !profile || !trimmed) {
      setUsernameStatus('idle');
      return;
    }
    const lower = trimmed.toLowerCase();
    const currentLower = (profile.usernameLower || profile.username || '').toLowerCase();
    if (lower === currentLower) {
      setUsernameStatus('idle');
      return;
    }
    if (!/^[a-zA-Z0-9_]{3,30}$/.test(trimmed)) {
      setUsernameStatus('invalid');
      return;
    }
    let cancelled = false;
    setUsernameStatus('checking');
    const timer = window.setTimeout(() => {
      if (!isFirebaseConfigured) {
        apiFetch(`/api/social/usernames/check?username=${encodeURIComponent(trimmed)}&uid=${encodeURIComponent(user.uid)}`)
          .then((r) =>
            r.ok && (r.headers.get('content-type') || '').includes('application/json')
              ? r.json()
              : { status: 'idle' as const },
          )
          .then((res: { status?: 'available' | 'taken' | 'invalid' }) => {
            if (!cancelled) setUsernameStatus(res.status || 'idle');
          })
          .catch(() => {
            if (!cancelled) setUsernameStatus('idle');
          });
        return;
      }
      getDoc(doc(db, 'usernames', lower))
        .then((snap) => {
          if (cancelled) return;
          if (snap.exists() && snap.data().uid !== user.uid) {
            setUsernameStatus('taken');
          } else {
            setUsernameStatus('available');
          }
        })
        .catch(() => {
          if (!cancelled) setUsernameStatus('idle');
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [username, user, profile]);

  const searchEventCount = useMemo(
    () => recentEvents.filter((e) => e.eventType === 'search_performed').length,
    [recentEvents]
  );
  const playlistAddCount = useMemo(
    () => recentEvents.filter((e) => e.eventType === 'playlist_added').length,
    [recentEvents]
  );
  const topTaste = useMemo(() => getTopTasteCategories(tasteProfile, 12), [tasteProfile]);
  const maxTasteScore = topTaste[0]?.score ?? 1;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMessage(null);
    setSaveError(null);
    if (usernameStatus === 'taken') {
      setSaveError(`@${username.trim()} is already taken. Usernames are unique ignoring case.`);
      return;
    }
    if (usernameStatus === 'invalid') {
      setSaveError('Username must be 3–30 letters, numbers, or underscores.');
      return;
    }
    try {
      await saveProfile({
        displayName,
        username,
        bio,
        favoriteArtists: artistsText.split(','),
        musicInterests: interestsText.split(','),
      });
      setSaveMessage('Profile saved.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save profile.');
    }
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !profile) return;
    setSaveMessage(null);
    setSaveError(null);
    setPhotoBusy(true);
    try {
      const compressed = await compressAvatarFile(file);
      await saveProfile({
        displayName: displayName.trim() || profile.displayName,
        username: username.trim() || profile.username,
        bio,
        avatarUrl: compressed,
        favoriteArtists: artistsText.split(','),
        musicInterests: interestsText.split(','),
      });
      setSaveMessage('Profile photo updated.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not update profile photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleResetPhoto = async () => {
    if (!user || !profile) return;
    setSaveMessage(null);
    setSaveError(null);
    setPhotoBusy(true);
    try {
      await saveProfile({
        displayName: displayName.trim() || profile.displayName,
        username: username.trim() || profile.username,
        bio,
        avatarUrl: user.photoURL ?? '',
        favoriteArtists: artistsText.split(','),
        musicInterests: interestsText.split(','),
      });
      setSaveMessage('Restored default photo.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not restore photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const togglePrivacy = (key: keyof UserPrivacySettings) => {
    updatePreferences({ [key]: !preferences[key] }).catch(() => undefined);
  };

  const handleDeleteAccount = async () => {
    try {
      await deleteAccount();
      setConfirmDelete(false);
    } catch {
      // Error surfaced via authError
    }
  };

  const addWakePhrase = (raw: string) => {
    const clean = sanitizeWakePhrase(raw);
    if (clean.length < 2) {
      setWakeHint('Type at least 2 characters for a wake word.');
      return;
    }
    if (wakeConfig.words.includes(clean)) {
      setWakeHint(`"${clean}" is already active.`);
      return;
    }
    if (wakeConfig.words.length >= MAX_WAKE_WORDS) {
      setWakeHint(`Maximum ${MAX_WAKE_WORDS} wake words reached. Remove one first.`);
      return;
    }
    const next = saveWakeWordConfig({ ...wakeConfig, words: [...wakeConfig.words, clean] });
    setWakeConfig(next);
    setNewWakePhrase('');
    setWakeHint(`Added "${clean}" — active immediately.`);
  };

  const removeWakePhrase = (phrase: string) => {
    if (wakeConfig.words.length <= 1) {
      setWakeHint('Keep at least 1 wake word active.');
      return;
    }
    const next = saveWakeWordConfig({
      ...wakeConfig,
      words: wakeConfig.words.filter((w) => w !== phrase),
    });
    setWakeConfig(next);
    setWakeHint(`Removed "${phrase}".`);
  };

  const changeWakeLang = (lang: WakeLanguageCode) => {
    const next = saveWakeWordConfig({ ...wakeConfig, lang });
    setWakeConfig(next);
    setWakeHint(lang === 'en-IN' ? 'Switched to English + Hinglish.' : 'Switched to English (US).');
  };

  const resetWakeDefaults = () => {
    const next = saveWakeWordConfig({ words: [...DEFAULT_WAKE_WORDS], lang: DEFAULT_WAKE_LANG });
    setWakeConfig(next);
    setWakeHint('Reset wake words to defaults.');
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1F2]">Profile & Privacy</h1>
        <p className="mt-1 max-w-2xl text-sm text-[#A1A1AA]">
          Manage your Firebase account, unique username, privacy defaults, and evolving listening-preference profile.
        </p>
      </div>

      {authError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--accent-color)]/30 bg-[var(--accent-soft)]/25 p-4 text-sm text-[#F4F1F2]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[#E34855]" aria-hidden="true" />
            <p>{authError}</p>
          </div>
          <button
            type="button"
            onClick={clearAuthError}
            className="text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Authentication / Account Card */}
      {!authReady ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#121217] p-6 text-sm text-[#A1A1AA]">
          Checking sign-in session…
        </div>
      ) : !user ? (
        <section className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#121217] p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[#F4F1F2]">Sign in to sync across devices</h2>
            <p className="max-w-xl text-sm leading-relaxed text-[#A1A1AA]">
              Sign in with Google to save your profile, unique username, privacy settings, playlists, favourites, and lightweight listening events to Cloud Firestore.
            </p>
          </div>
          <button
            type="button"
            onClick={signInWithGoogle}
            disabled={authBusy}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#E34855] px-5 py-3 text-sm font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50 whitespace-nowrap"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            {authBusy ? 'Signing in…' : 'Continue with Google'}
          </button>
        </section>
      ) : (
        <section className="space-y-6 rounded-2xl border border-white/[0.08] bg-[#121217] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
            <div className="flex min-w-0 items-center gap-4">
              <div className="relative shrink-0">
                {(profile?.avatarUrl || user.photoURL) ? (
                  <SafeImage
                    src={profile?.avatarUrl || user.photoURL || undefined}
                    alt={profile?.displayName ?? 'Profile picture'}
                    className="h-16 w-16 rounded-full border border-white/[0.1]"
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/[0.08] bg-[#19191F] text-[#A1A1AA]">
                    <User className="h-6 w-6" aria-hidden="true" />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={photoBusy || authBusy}
                  aria-label="Upload profile photo"
                  title="Change profile photo"
                  className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full border border-[#09090C] bg-[#E34855] text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-50"
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoSelected}
                  className="hidden"
                />
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-lg font-semibold text-[#F4F1F2]">{profile?.displayName ?? user.displayName}</h2>
                <p className="truncate text-xs text-[#A1A1AA]">
                  @{profile?.username ?? 'setting_up'} · {user.email}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    disabled={photoBusy || authBusy}
                    className="text-xs font-medium text-[#E34855] hover:underline disabled:opacity-50"
                  >
                    {photoBusy ? 'Uploading…' : 'Change photo'}
                  </button>
                  {profile?.avatarUrl && profile.avatarUrl !== (user.photoURL ?? '') && (
                    <button
                      type="button"
                      onClick={handleResetPhoto}
                      disabled={photoBusy || authBusy}
                      className="text-xs text-[#A1A1AA] hover:text-[#F4F1F2] disabled:opacity-50"
                    >
                      · Use Google photo
                    </button>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={signOutUser}
              disabled={authBusy}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-3.5 py-2 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/45 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </button>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-[#F4F1F2]">Display name</span>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={60}
                  className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] focus:border-[var(--accent-color)] focus:outline-none"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-[#F4F1F2]">Unique username</span>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (saveError) setSaveError(null);
                  }}
                  maxLength={30}
                  className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 font-mono text-sm text-[#F4F1F2] focus:border-[var(--accent-color)] focus:outline-none"
                />
                {usernameStatus === 'checking' && (
                  <p className="text-[11px] text-[#A1A1AA]">Checking handle availability…</p>
                )}
                {usernameStatus === 'available' && (
                  <p className="text-[11px] text-emerald-300">@{username.trim()} is available.</p>
                )}
                {usernameStatus === 'taken' && (
                  <p className="text-[11px] text-[var(--accent-color)]">
                    @{username.trim()} is already taken (unique ignoring case).
                  </p>
                )}
                {usernameStatus === 'invalid' && (
                  <p className="text-[11px] text-[var(--accent-color)]">
                    Use 3–30 letters, numbers, or underscores.
                  </p>
                )}
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[#F4F1F2]">Bio</span>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={2}
                maxLength={240}
                placeholder="Share a short note about what you enjoy listening to…"
                className="w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 py-2.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
              />
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-[#F4F1F2]">Favorite artists (comma-separated)</span>
                <input
                  type="text"
                  value={artistsText}
                  onChange={(e) => setArtistsText(e.target.value)}
                  placeholder="Up to 10 artists"
                  className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
                />
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-medium text-[#F4F1F2]">Music interests (comma-separated)</span>
                <input
                  type="text"
                  value={interestsText}
                  onChange={(e) => setInterestsText(e.target.value)}
                  placeholder="e.g. Hindi Indie, Ambient, Acoustic"
                  className="h-11 w-full rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[var(--accent-color)] focus:outline-none"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="text-xs">
                {saveMessage && <span className="text-emerald-300">{saveMessage}</span>}
                {saveError && <span className="text-[var(--accent-color)]">{saveError}</span>}
              </div>
              <button
                type="submit"
                disabled={authBusy || usernameStatus === 'taken' || usernameStatus === 'invalid'}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#F4F1F2] px-4 py-2.5 text-xs font-semibold text-[#09090C] transition-colors hover:bg-white disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save profile
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Privacy Controls */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4.5 w-4.5 text-[#E34855]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[#F4F1F2]">Privacy controls</h2>
          </div>
          <span className="text-xs text-[#A1A1AA]">
            {user ? 'Synced to Firestore' : 'Local preview until signed in'}
          </span>
        </div>

        <div className="divide-y divide-white/[0.06]">
          {(
            [
              {
                key: 'shareActivity',
                label: 'Share live listening activity',
                hint: 'Off by default. Lets consented group members see your current track.',
              },
              {
                key: 'shareRecentlyPlayed',
                label: 'Show recently played on profile',
                hint: 'Off by default. Keeps your listening history private.',
              },
              {
                key: 'publicProfile',
                label: 'Make profile discoverable',
                hint: 'Off by default. Controls visibility of bio and public playlists.',
              },
              {
                key: 'showOnlineStatus',
                label: 'Show online status in groups',
                hint: 'Disable anytime to browse quietly.',
              },
              {
                key: 'allowGroupInvites',
                label: 'Allow group invitations',
                hint: 'Restrict unwanted group invitations.',
              },
            ] as const
          ).map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-4 py-3.5">
              <div>
                <p className="text-sm font-medium text-[#F4F1F2]">{item.label}</p>
                <p className="text-xs text-[#A1A1AA]">{item.hint}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preferences[item.key]}
                aria-label={item.label}
                onClick={() => togglePrivacy(item.key)}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                  preferences[item.key] ? 'bg-[#E34855]' : 'bg-white/[0.14]'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full transition-transform ${
                    preferences[item.key] ? 'left-[22px] bg-[#09090C]' : 'left-0.5 bg-[#F4F1F2]'
                  }`}
                />
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* AI Personalization: Voice & Wake Words */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Mic className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[#E34855]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-[#F4F1F2]">Voice & Wake Words</h2>
              <p className="text-xs text-[#A1A1AA]">
                Set up to {MAX_WAKE_WORDS} custom voice phrases to summon Justice — works in English and Hinglish (like “bhai” or “suno”). Changes apply live without reloading.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-lg border border-white/[0.08] bg-[#19191F] px-2.5 py-1 font-mono text-[11px] font-medium text-[#F4F1F2] tabular-nums">
              {wakeConfig.words.length} / {MAX_WAKE_WORDS}
            </span>
            <button
              type="button"
              onClick={resetWakeDefaults}
              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-white/[0.08] bg-[#19191F] px-2.5 py-1 text-[11px] font-medium text-[#A1A1AA] transition-colors hover:border-[#E34855]/45 hover:text-[#F4F1F2]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Reset
            </button>
          </div>
        </div>

        {/* Active wake words */}
        <div className="flex flex-wrap gap-2">
          {wakeConfig.words.map((phrase) => (
            <span
              key={phrase}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E34855]/35 bg-[#761B2B]/25 px-3 py-1.5 text-xs font-medium text-[#F4F1F2]"
            >
              <span>“{phrase}”</span>
              <button
                type="button"
                onClick={() => removeWakePhrase(phrase)}
                aria-label={`Remove wake word ${phrase}`}
                className="rounded-full p-0.5 text-[#A1A1AA] transition-colors hover:bg-white/10 hover:text-[#F4F1F2]"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>

        {/* Add wake word input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addWakePhrase(newWakePhrase);
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={newWakePhrase}
            onChange={(e) => {
              setNewWakePhrase(e.target.value);
              if (wakeHint) setWakeHint(null);
            }}
            maxLength={32}
            disabled={wakeConfig.words.length >= MAX_WAKE_WORDS}
            placeholder={
              wakeConfig.words.length >= MAX_WAKE_WORDS
                ? `Limit of ${MAX_WAKE_WORDS} reached — remove one to add`
                : 'Add a wake word (e.g. bhai, hey bhai, suno)'
            }
            className="h-11 flex-1 rounded-xl border border-white/[0.08] bg-[#09090C] px-3.5 text-sm text-[#F4F1F2] placeholder:text-[#71717A] focus:border-[#E34855] focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={wakeConfig.words.length >= MAX_WAKE_WORDS || sanitizeWakePhrase(newWakePhrase).length < 2}
            className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#E34855] px-4 text-xs font-semibold text-[#09090C] transition-colors hover:bg-[#E34855]/90 disabled:opacity-45 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add phrase
          </button>
        </form>

        {/* Quick suggestions */}
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-[#A1A1AA]">Quick add:</span>
          {WAKE_SUGGESTIONS.filter((s) => !wakeConfig.words.includes(s)).map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={wakeConfig.words.length >= MAX_WAKE_WORDS}
              onClick={() => addWakePhrase(suggestion)}
              className="rounded-lg border border-white/[0.08] bg-[#19191F] px-2.5 py-1 font-medium text-[#A1A1AA] transition-colors hover:border-[#E34855]/45 hover:text-[#F4F1F2] disabled:opacity-40"
            >
              + {suggestion}
            </button>
          ))}
        </div>

        {/* Recognition language */}
        <div className="border-t border-white/[0.08] pt-4">
          <p className="mb-2 text-xs font-medium text-[#F4F1F2]">Voice recognition language</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {WAKE_LANGUAGE_OPTIONS.map((opt) => {
              const active = wakeConfig.lang === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => changeWakeLang(opt.id)}
                  className={`min-h-[44px] rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                    active
                      ? 'border-[#E34855]/55 bg-[#761B2B]/25 text-[#F4F1F2]'
                      : 'border-white/[0.08] bg-[#19191F] text-[#A1A1AA] hover:text-[#F4F1F2]'
                  }`}
                >
                  <p className="text-xs font-semibold text-[#F4F1F2]">{opt.label}</p>
                  <p className="mt-0.5 text-[11px] text-[#A1A1AA]">{opt.hint}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Local TTS Voice */}
        <div className="border-t border-white/[0.08] pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-[#F4F1F2]">Justice reply voice</p>
              <p className="mt-0.5 text-[11px] text-[#A1A1AA]">
                Used automatically when you ask something while no music is playing.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                speakReply('Hi, this is how Justice sounds when no music is playing.')
              }
              disabled={!isSpeechSynthesisSupported()}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-3 py-1.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/45 disabled:opacity-40 whitespace-nowrap"
            >
              <Volume2 className="h-3.5 w-3.5 text-[#E34855]" aria-hidden="true" />
              Test voice
            </button>
          </div>
          {availableVoices.length > 0 ? (
            <select
              aria-label="Justice reply voice"
              value={selectedVoiceUri}
              onChange={(e) => {
                const nextUri = e.target.value;
                setSelectedVoiceUri(nextUri);
                saveSelectedTtsVoiceUri(nextUri);
                const chosen = availableVoices.find((v) => v.voiceURI === nextUri);
                if (chosen) {
                  setWakeHint(`Saved reply voice: ${chosen.name}`);
                }
              }}
              className="min-h-[44px] w-full rounded-xl border border-white/[0.08] bg-[#19191F] px-3.5 py-2.5 text-xs text-[#F4F1F2] focus:border-[#E34855] focus:outline-none"
            >
              {availableVoices.map((voice) => (
                <option key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.name} ({voice.lang}){voice.localService ? ' · Local' : ''}
                </option>
              ))}
            </select>
          ) : (
            <p className="rounded-xl border border-white/[0.08] bg-[#19191F] px-3.5 py-2.5 text-xs text-[#A1A1AA]">
              Using your device default speech voice (no extra local voices detected yet).
            </p>
          )}
        </div>

        {wakeHint && <p className="text-xs text-emerald-300">{wakeHint}</p>}
      </section>

      {/* Compact Music Taste Variables */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F4F1F2]">Your music taste</h2>
            <p className="text-xs text-[#A1A1AA]">
              Lightweight {TASTE_CATEGORIES.length}-category counters updated automatically as you listen, like, skip, or search
              {user ? ' (saved to your account).' : ' (saved locally on this device).'}
            </p>
          </div>
          <button
            type="button"
            onClick={resetTasteProfile}
            disabled={tasteProfile.totalSignals === 0}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-3 py-1.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[#E34855]/45 disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Reset taste
          </button>
        </div>

        {topTaste.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/[0.1] bg-[#19191F]/50 px-4 py-6 text-center text-xs text-[#A1A1AA]">
            Play, like, or search for a few songs to build your compact taste profile across Romantic, Bollywood, Lo-Fi, Pop, Rock, Jazz, and more.
          </p>
        ) : (
          <div className="grid gap-3 border-t border-white/[0.08] pt-4 sm:grid-cols-2">
            {topTaste.map((item) => {
              const pct = Math.max(8, Math.round((item.score / maxTasteScore) * 100));
              return (
                <div key={item.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#F4F1F2]">{item.label}</span>
                    <span className="font-mono text-[#A1A1AA] tabular-nums">{item.score}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-[#E34855] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Real Recommendation Profile summary */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#121217] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#F4F1F2]">Activity summary</h2>
            <p className="text-xs text-[#A1A1AA]">
              Saved searches, playlist additions, and overall taste signals.
            </p>
          </div>
          <button
            type="button"
            onClick={clearListeningEvents}
            disabled={recentEvents.length === 0 && tasteProfile.totalSignals === 0}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#19191F] px-3 py-1.5 text-xs font-medium text-[#F4F1F2] transition-colors hover:border-[var(--accent-color)]/45 disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear history
          </button>
        </div>

        <div className="grid gap-4 border-t border-white/[0.08] pt-4 sm:grid-cols-3">
          <div>
            <p className="text-xs text-[#A1A1AA]">Searches saved</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#F4F1F2] tabular-nums">
              {searchEventCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#A1A1AA]">Playlist additions</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#F4F1F2] tabular-nums">
              {playlistAddCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#A1A1AA]">Taste signals</p>
            <p className="mt-1 font-mono text-2xl font-semibold text-[#F4F1F2] tabular-nums">
              {tasteProfile.totalSignals}
            </p>
          </div>
        </div>
      </section>

      {/* Account Deletion */}
      {user && (
        <section className="rounded-2xl border border-[#E34855]/30 bg-[#761B2B]/15 p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F1F2]">Delete account</h2>
              <p className="mt-1 text-xs text-[#A1A1AA]">
                Permanently deletes your profile, username reservation, playlists, favourites, listening events, and preferences.
              </p>
            </div>
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="min-h-[44px] shrink-0 rounded-lg border border-[#E34855]/40 bg-[#121217] px-4 py-2 text-xs font-medium text-[#E34855] transition-colors hover:bg-[#761B2B]/35 hover:text-[#F4F1F2] whitespace-nowrap"
              >
                Delete account
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="min-h-[44px] rounded-lg border border-white/[0.08] bg-[#19191F] px-3.5 py-2 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F1F2]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDeleteAccount}
                  disabled={authBusy}
                  className="min-h-[44px] rounded-lg bg-[#E34855] px-3.5 py-2 text-xs font-semibold text-[#09090C] hover:bg-[#E34855]/90 disabled:opacity-50"
                >
                  Confirm delete
                </button>
              </div>
            )}
          </div>
        </section>
      )}
      {/* App Shortcut */}
      <div className="sm:max-w-xs">
        <PWAInstallButton />
      </div>
    </div>
  );
}
