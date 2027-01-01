import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  deleteUser,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isFirebaseConfigured,
  OperationType,
  testFirestoreConnection,
} from '../lib/firebase';
import { LocalAuthProvider } from './LocalSocialProviders';
import { trackAnalyticsEvent } from '../lib/analytics';
import type { EqPresetId } from '../types/music';
import type { UserPrivacySettings, UserProfile } from '../types/social';

export const DEFAULT_PRIVACY_SETTINGS: UserPrivacySettings = {
  shareActivity: false,
  shareRecentlyPlayed: false,
  showOnlineStatus: true,
  allowGroupInvites: true,
  publicProfile: false,
};

const ANALYTICS_ADMIN_USERNAMES = new Set(['admin', 'lkg']);

export function isAnalyticsAdminUsername(username?: string | null): boolean {
  if (!username) return false;
  return ANALYTICS_ADMIN_USERNAMES.has(username.trim().toLowerCase());
}

export interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  clearAuthError: () => void;
  profile: UserProfile | null;
  isAnalyticsAdmin: boolean;
  preferences: UserPrivacySettings;
  eqPresetPref: EqPresetId;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  saveProfile: (input: {
    displayName: string;
    username: string;
    bio: string;
    avatarUrl?: string;
    favoriteArtists: string[];
    musicInterests: string[];
  }) => Promise<void>;
  updatePreferences: (patch: Partial<UserPrivacySettings> & { eqPreset?: EqPresetId }) => Promise<void>;
  deleteAccount: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeUsername(raw: string, fallbackUid: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 22);
  if (cleaned.length >= 3) return cleaned;
  return `listener_${fallbackUid.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)}`;
}

function FirebaseAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [preferences, setPreferences] = useState<UserPrivacySettings>(DEFAULT_PRIVACY_SETTINGS);
  const [eqPresetPref, setEqPresetPref] = useState<EqPresetId>('flat');

  useEffect(() => {
    testFirestoreConnection();
  }, []);

  const ensureUserDocs = useCallback(async (firebaseUser: User) => {
    const uid = firebaseUser.uid;
    const userPath = `users/${uid}`;
    const prefPath = `userPreferences/${uid}`;

    let resolvedUsername = '';
    let resolvedUsernameLower = '';
    let resolvedDisplayName = 'Justice Listener';
    let resolvedAvatarUrl: string | undefined;
    let resolvedAllowInvites = DEFAULT_PRIVACY_SETTINGS.allowGroupInvites;
    let isNewSignup = false;

    try {
      const userSnap = await getDoc(doc(db, 'users', uid));
      if (userSnap.exists()) {
        const data = userSnap.data();
        resolvedUsername = String(data.username ?? '');
        resolvedUsernameLower = String(data.usernameLower || resolvedUsername).toLowerCase();
        resolvedDisplayName = String(data.displayName ?? 'Justice Listener');
        resolvedAvatarUrl = typeof data.avatarUrl === 'string' && data.avatarUrl ? data.avatarUrl : undefined;

        // Backfill usernameLower and canonical /usernames/{usernameLower} reservation for legacy accounts
        if (resolvedUsernameLower && (!data.usernameLower || data.usernameLower !== resolvedUsernameLower)) {
          runTransaction(db, async (tx) => {
            const handleRef = doc(db, 'usernames', resolvedUsernameLower);
            const handleSnap = await tx.get(handleRef);
            if (!handleSnap.exists()) {
              tx.set(handleRef, { uid, createdAt: serverTimestamp() });
            }
            tx.update(doc(db, 'users', uid), {
              usernameLower: resolvedUsernameLower,
              updatedAt: serverTimestamp(),
            });
          }).catch(() => undefined);
        }

        setProfile({
          uid: data.uid,
          displayName: data.displayName,
          username: resolvedUsername,
          usernameLower: resolvedUsernameLower,
          bio: data.bio ?? '',
          avatarUrl: data.avatarUrl,
          favoriteArtists: Array.isArray(data.favoriteArtists) ? data.favoriteArtists : [],
          musicInterests: Array.isArray(data.musicInterests) ? data.musicInterests : [],
          privacy: DEFAULT_PRIVACY_SETTINGS,
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
        });
      } else {
        isNewSignup = true;
        const baseHandle = sanitizeUsername(
          firebaseUser.displayName ?? firebaseUser.email?.split('@')[0] ?? 'listener',
          uid
        );
        const uniqueSuffix = uid.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4) || '01';
        let chosenUsername = baseHandle;
        const displayName = (firebaseUser.displayName?.trim() || 'Justice Listener').slice(0, 60);
        const avatarUrl = firebaseUser.photoURL?.slice(0, 500);

        await runTransaction(db, async (tx) => {
          const candidateRef = doc(db, 'usernames', baseHandle);
          const candidateSnap = await tx.get(candidateRef);
          if (candidateSnap.exists() && candidateSnap.data().uid !== uid) {
            chosenUsername = `${baseHandle.slice(0, 24)}_${uniqueSuffix}`;
          }
          const finalLower = chosenUsername.toLowerCase();
          tx.set(doc(db, 'usernames', finalLower), {
            uid,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(db, 'users', uid), {
            uid,
            displayName,
            username: chosenUsername,
            usernameLower: finalLower,
            bio: '',
            ...(avatarUrl ? { avatarUrl } : {}),
            favoriteArtists: [],
            musicInterests: [],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });

        resolvedUsername = chosenUsername;
        resolvedUsernameLower = chosenUsername.toLowerCase();
        resolvedDisplayName = displayName;
        resolvedAvatarUrl = avatarUrl;

        setProfile({
          uid,
          displayName,
          username: chosenUsername,
          usernameLower: resolvedUsernameLower,
          bio: '',
          avatarUrl,
          favoriteArtists: [],
          musicInterests: [],
          privacy: DEFAULT_PRIVACY_SETTINGS,
          createdAt: new Date().toISOString(),
        });
      }
      trackAnalyticsEvent({ type: 'user_seen', uid, isNewSignup });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    }

    try {
      const prefSnap = await getDoc(doc(db, 'userPreferences', uid));
      if (prefSnap.exists()) {
        const d = prefSnap.data();
        resolvedAllowInvites = Boolean(d.allowGroupInvites);
        setPreferences({
          shareActivity: Boolean(d.shareActivity),
          shareRecentlyPlayed: Boolean(d.shareRecentlyPlayed),
          showOnlineStatus: Boolean(d.showOnlineStatus),
          allowGroupInvites: resolvedAllowInvites,
          publicProfile: Boolean(d.publicProfile),
        });
        if (d.eqPreset) {
          setEqPresetPref(d.eqPreset as EqPresetId);
        }
      } else {
        await setDoc(doc(db, 'userPreferences', uid), {
          userId: uid,
          ...DEFAULT_PRIVACY_SETTINGS,
          eqPreset: 'flat',
          updatedAt: serverTimestamp(),
        });
        setPreferences(DEFAULT_PRIVACY_SETTINGS);
        setEqPresetPref('flat');
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, prefPath);
    }

    if (resolvedUsername) {
      setDoc(doc(db, 'userDirectory', uid), {
        uid,
        username: resolvedUsername,
        usernameLower: resolvedUsernameLower || resolvedUsername.toLowerCase(),
        displayName: resolvedDisplayName.slice(0, 60) || resolvedUsername,
        ...(resolvedAvatarUrl && resolvedAvatarUrl.length <= 35000 ? { avatarUrl: resolvedAvatarUrl } : {}),
        allowGroupInvites: resolvedAllowInvites,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (nextUser) {
        try {
          await ensureUserDocs(nextUser);
        } catch (err) {
          setAuthError(err instanceof Error ? 'Unable to load your cloud profile.' : 'Profile sync error.');
        }
      } else {
        setProfile(null);
        setPreferences(DEFAULT_PRIVACY_SETTINGS);
        setEqPresetPref('flat');
      }
      setAuthReady(true);
    });
    return unsub;
  }, [ensureUserDocs]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      const msg = error instanceof Error ? error.message : 'Google sign-in failed.';
      if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname || window.location.origin : 'this domain';
        const projectId = auth?.app?.options?.projectId || 'your Firebase project';
        setAuthError(
          `Domain "${host}" is not authorized in Firebase Auth (${projectId}). Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains.`
        );
      } else if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signOut(auth);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Sign-out failed.');
    } finally {
      setAuthBusy(false);
    }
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
      if (!user || !profile) return;
      const uid = user.uid;
      const displayName = input.displayName.trim().slice(0, 60);
      const username = input.username.trim();
      const usernameLower = username.toLowerCase();
      const bio = input.bio.trim().slice(0, 240);
      const nextAvatarUrl =
        input.avatarUrl !== undefined ? input.avatarUrl.trim().slice(0, 35000) : undefined;
      const favoriteArtists = input.favoriteArtists
        .map((s) => s.trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, 10);
      const musicInterests = input.musicInterests
        .map((s) => s.trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 12);

      if (!displayName) {
        throw new Error('Display name cannot be empty.');
      }
      if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
        throw new Error('Username must be 3–30 letters, numbers, or underscores.');
      }

      setAuthError(null);
      setAuthBusy(true);
      try {
        await runTransaction(db, async (tx) => {
          const userRef = doc(db, 'users', uid);
          const userSnap = await tx.get(userRef);
          if (!userSnap.exists()) {
            throw new Error('Profile document missing.');
          }
          const existingData = userSnap.data();
          const prevLower = String(existingData.usernameLower || existingData.username || '').toLowerCase();

          const newHandleRef = doc(db, 'usernames', usernameLower);
          const newHandleSnap = await tx.get(newHandleRef);
          if (newHandleSnap.exists() && newHandleSnap.data().uid !== uid) {
            throw new Error(`@${username} is already taken. Usernames are unique ignoring case.`);
          }

          if (prevLower && prevLower !== usernameLower) {
            const oldHandleRef = doc(db, 'usernames', prevLower);
            const oldHandleSnap = await tx.get(oldHandleRef);
            if (oldHandleSnap.exists() && oldHandleSnap.data().uid === uid) {
              tx.delete(oldHandleRef);
            }
          }
          if (!newHandleSnap.exists()) {
            tx.set(newHandleRef, { uid, createdAt: serverTimestamp() });
          }

          tx.update(userRef, {
            displayName,
            username,
            usernameLower,
            bio,
            ...(nextAvatarUrl !== undefined ? { avatarUrl: nextAvatarUrl } : {}),
            favoriteArtists,
            musicInterests,
            updatedAt: serverTimestamp(),
          });
        });

        setProfile((prev) =>
          prev
            ? {
                ...prev,
                displayName,
                username,
                usernameLower,
                bio,
                ...(nextAvatarUrl !== undefined ? { avatarUrl: nextAvatarUrl || undefined } : {}),
                favoriteArtists,
                musicInterests,
              }
            : prev
        );

        const directoryAvatar =
          nextAvatarUrl !== undefined ? nextAvatarUrl || undefined : profile.avatarUrl;
        setDoc(doc(db, 'userDirectory', uid), {
          uid,
          username,
          usernameLower,
          displayName,
          ...(directoryAvatar && directoryAvatar.length <= 35000 ? { avatarUrl: directoryAvatar } : {}),
          allowGroupInvites: preferences.allowGroupInvites,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);

        const groupsSnap = await getDocs(
          query(collection(db, 'chatGroups'), where('memberIds', 'array-contains', uid), limit(50))
        ).catch(() => null);
        if (groupsSnap && !groupsSnap.empty) {
          const batch = writeBatch(db);
          groupsSnap.docs.forEach((gDoc) => {
            batch.update(gDoc.ref, {
              [`memberUsernames.${uid}`]: username,
              updatedAt: serverTimestamp(),
            });
          });
          await batch.commit().catch(() => undefined);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to save profile.';
        setAuthError(message);
        if (message.includes('Missing or insufficient permissions')) {
          handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
        }
        throw error;
      } finally {
        setAuthBusy(false);
      }
    },
    [user, profile, preferences.allowGroupInvites]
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
      const prefPath = `userPreferences/${user.uid}`;
      try {
        await updateDoc(doc(db, 'userPreferences', user.uid), {
          ...nextPrivacy,
          eqPreset: nextEq,
          updatedAt: serverTimestamp(),
        });
        if (patch.allowGroupInvites !== undefined && profile) {
          setDoc(doc(db, 'userDirectory', user.uid), {
            uid: user.uid,
            username: profile.username,
            usernameLower: (profile.usernameLower || profile.username).toLowerCase(),
            displayName: (profile.displayName || profile.username).slice(0, 60),
            ...(profile.avatarUrl && profile.avatarUrl.length <= 35000
              ? { avatarUrl: profile.avatarUrl }
              : {}),
            allowGroupInvites: nextPrivacy.allowGroupInvites,
            updatedAt: serverTimestamp(),
          }).catch(() => undefined);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, prefPath);
      }
    },
    [user, profile, preferences, eqPresetPref]
  );

  const deleteAccount = useCallback(async () => {
    if (!user) return;
    const uid = user.uid;
    setAuthError(null);
    setAuthBusy(true);

    try {
      // Clean up owned subcollections in bounded batches
      const subDeletes: Array<{ col: string; field: string }> = [
        { col: 'playlists', field: 'ownerId' },
        { col: 'likedTracks', field: 'userId' },
        { col: 'listeningEvents', field: 'userId' },
      ];

      for (const { col, field } of subDeletes) {
        const snap = await getDocs(
          query(collection(db, 'users', uid, col), where(field, '==', uid), limit(100))
        );
        if (!snap.empty) {
          const batch = writeBatch(db);
          snap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }

      if (profile?.username) {
        await deleteDoc(doc(db, 'usernames', (profile.usernameLower || profile.username).toLowerCase()));
      }
      await deleteDoc(doc(db, 'tasteProfiles', uid)).catch(() => undefined);
      await deleteDoc(doc(db, 'userDirectory', uid)).catch(() => undefined);
      await deleteDoc(doc(db, 'userPreferences', uid));
      await deleteDoc(doc(db, 'users', uid));
      await deleteUser(user);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to delete account.';
      setAuthError(
        msg.includes('requires-recent-login')
          ? 'Please sign out, sign back in with Google, and try deleting your account again.'
          : msg
      );
      throw error;
    } finally {
      setAuthBusy(false);
    }
  }, [user, profile]);

  const clearAuthError = useCallback(() => setAuthError(null), []);
  const isAnalyticsAdmin = Boolean(
    user && isAnalyticsAdminUsername(profile?.usernameLower || profile?.username)
  );

  return (
    <AuthContext.Provider
      value={{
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
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  if (!isFirebaseConfigured) {
    return <LocalAuthProvider>{children}</LocalAuthProvider>;
  }
  return <FirebaseAuthProvider>{children}</FirebaseAuthProvider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider.');
  return ctx;
}
